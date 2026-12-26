"""Index original Windows Spotlight files at immutable commits in the dated UHD archive."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import date
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
import subprocess
from time import sleep
from urllib.parse import quote, unquote, urlsplit

from PIL import Image
import sync_spotlight as sync


SOURCES = {
    "GYGKHD/WinWall-Archiver": r"img/(?:[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{4}年[0-9]{1,2}月[0-9]{1,2}日)\.jpg",
}
DEFAULT_INDEX = sync.INDEX.with_name("windows-spotlight-history.json")


def git(repo, *args):
    return subprocess.check_output(["git", "-c", "safe.directory=" + repo.resolve().as_posix(),
                                    "-c", "core.quotePath=false", "-C", str(repo), *args], encoding="utf-8", timeout=180)


def blob_bytes(repo, blob):
    """Read the object pinned by ls-tree, independent of GitHub's raw CDN."""
    if not re.fullmatch("[0-9a-f]{40}", blob):
        raise ValueError("Invalid blob ID")
    size = int(git(repo, "cat-file", "-s", blob))
    if not 0 < size <= sync.MAX_IMAGE:
        raise ValueError("Unexpected blob size")
    data = subprocess.check_output(
        ["git", "-c", "safe.directory=" + repo.resolve().as_posix(),
         "-C", str(repo), "cat-file", "blob", blob], timeout=120)
    if len(data) != size:
        raise ValueError("Incomplete Git object")
    return data


def file_day(path):
    year, month, day = map(int, re.findall(r"[0-9]+", path))
    return date(year, month, day).isoformat()


def original_url(url):
    parts = urlsplit(sync.check_url(url, {"raw.githubusercontent.com"}))
    path = unquote(parts.path)
    if not (parts.query or parts.fragment) and quote(path) == parts.path:
        for repo, pattern in SOURCES.items():
            match = re.fullmatch("/" + re.escape(repo) + "/[0-9a-f]{40}/(" + pattern + ")", path)
            if match:
                file_day(match[1])
                return url
    raise ValueError("Unrecognized historical repository or file")


def candidates(repo, name, revision):
    files = {}
    # Only regular files present at this revision. Keep the first commit that
    # actually contains these bytes at this path, including replacements.
    for line in git(repo, "ls-tree", "-r", revision).splitlines():
        meta, path = line.split("\t", 1)
        mode, kind, blob = meta.split()
        if mode == "100644" and kind == "blob" and re.fullmatch(SOURCES[name], path):
            files[(blob, path)] = None
    log = git(repo, "log", "--reverse", "--format=@%H %cs", "--raw", "--no-abbrev",
              "--no-renames", "--diff-filter=AM", revision)
    for line in log.splitlines():
        if line.startswith("@"):
            commit, stamp = line[1:].split()
        elif line.startswith(":") and "\t" in line:
            meta, path = line.split("\t", 1)
            blob = meta.split()[3]
            key = blob, path
            if key in files and files[key] is None:
                day = file_day(path)
                if day > stamp:
                    raise ValueError(f"Observation postdates its commit: {name}/{path}")
                files[key] = (name, commit, path, day, blob)
    if not files or None in files.values():
        raise ValueError(f"Missing dated Git evidence in {name}")
    return list(files.values())


def inspect(data, blob):
    actual = hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()
    if actual != blob:
        raise ValueError(f"Git blob mismatch: {blob}")
    with Image.open(BytesIO(data)) as image:
        width, height = image.size
        if image.format != "JPEG" or not sync.is_uhd(width, height):
            return None
        image.load()
        exif = image.getexif()
        title = exif.get(270)
        credit = exif.get(33432) or exif.get(315)
    return dict(id="spotlight-" + hashlib.sha256(data).hexdigest(), width=width, height=height,
                title=title.strip()[:200] if isinstance(title, str) else "",
                copyright=credit.strip()[:300] if isinstance(credit, str) else "", description="")


def remote_head(remote):
    for attempt in range(3):
        try:
            text = subprocess.check_output(["git", "ls-remote", "--exit-code", remote, "HEAD"],
                                           timeout=40, encoding="ascii")
            revision, ref = text.split()
            if ref != "HEAD" or not re.fullmatch("[0-9a-f]{40}", revision):
                raise ValueError("Unrecognized historical revision")
            return revision
        except (OSError, subprocess.SubprocessError):
            if attempt == 2:
                raise
            sleep(2 ** (attempt + 1))


def sync_archives(checkouts, index, *, originals=None):
    checkouts.mkdir(exist_ok=True, parents=True)
    previous = json.loads(index.read_bytes()) if index.exists() else {"version": 1, "images": []}
    if previous["version"] != 1:
        raise ValueError("Unsupported historical index")
    rows = {r["id"]: r for r in previous["images"]}
    if len(rows) != len(previous["images"]):
        raise ValueError("Duplicate ID in Spotlight history")
    for photo in rows.values():
        if not sync.is_uhd(photo["width"], photo["height"]):
            raise ValueError("Non-4K record in history")
        original_url(photo["url"])
    revisions = {k: v for k, v in previous.get("revisions", {}).items() if k in SOURCES}
    reachable = 0
    work = []
    for name in SOURCES:
        remote = "https://github.com/" + name + ".git"
        # An unchanged immutable revision needs neither a clone nor a rescan.
        try:
            head = remote_head(remote)
        except (OSError, subprocess.SubprocessError) as error:
            if name not in revisions:
                raise
            sync.warning(name + " unavailable, retaining last verified revision", error)
            continue
        reachable += 1
        if revisions.get(name) == head:
            continue
        repo = checkouts / name.split("/")[1]
        if repo.exists():
            git(repo, "fetch", "--quiet", "--no-tags", remote, "HEAD")
            revision = git(repo, "rev-parse", "FETCH_HEAD").strip()
        else:
            subprocess.run(["git", "clone", "--quiet", "--bare", "--single-branch", "--no-tags",
                            f"--filter=blob:limit={sync.MAX_IMAGE + 1}", remote, str(repo)], check=True, timeout=180)
            revision = git(repo, "rev-parse", "HEAD").strip()
        revisions[name] = revision
        if previous.get("revisions", {}).get(name) != revision:
            work.extend(candidates(repo, name, revision))
    if not reachable:
        raise ValueError("All Spotlight history sources unavailable, retaining the previous archive")
    if previous.get("revisions") == revisions:
        print(f"Unchanged revisions ({reachable}/{len(SOURCES)} reachable). Retained {len(rows)} originals.")
        return

    receipts = checkouts / "verified-blobs"
    receipts.mkdir(exist_ok=True)
    # A repeated blob has already been verified against its Git object. Avoid
    # downloading the entire archive again when a source adds one new file.
    known = {row["git_blob"]: row for row in rows.values() if row.get("git_blob")}

    def verify(item):
        name, commit, path, day, blob = item
        path = quote(path)
        url = original_url(f"https://raw.githubusercontent.com/{name}/{commit}/{path}")
        receipt = receipts / blob
        saved = known.get(blob)
        if saved:
            if saved["date"] <= day:
                return None
            meta = {field: saved[field] for field in ("id", "width", "height", "title",
                                                      "copyright", "description", "card") if field in saved}
        elif receipt.exists():
            meta = json.loads(receipt.read_bytes())
        else:
            data = blob_bytes(checkouts / name.split("/")[1], blob)
            meta = inspect(data, blob)
            if meta is not None:
                sync.remember_original(originals, meta["id"][10:], data)
            receipt.write_text(json.dumps(meta), encoding="utf-8")
        if meta is not None and sync.is_uhd(meta["width"], meta["height"]):
            return dict(meta, url=url, date=day, date_kind="file", git_blob=blob,
                        capture=f"https://github.com/{name}/blob/{commit}/{path}")
        return None

    # An identical Git blob needs one read. Keep its oldest proven observation.
    by_blob = {}
    for item in sorted(work, key=lambda x: (x[3], x[0], x[2])):
        by_blob.setdefault(item[4], item)
    with ThreadPoolExecutor(max_workers=6) as pool:
        for number, row in enumerate(pool.map(verify, by_blob.values()), 1):
            if row and (row["id"] not in rows or row["date"] < rows[row["id"]]["date"]):
                rows[row["id"]] = row
            if number % 100 == 0:
                print(f"Checked {number}/{len(by_blob)} distinct files", flush=True)
    if not rows:
        raise ValueError("No verified historical images")
    ordered = sorted(rows.values(), key=lambda r: (r["date"], r["id"]), reverse=True)
    tmp = index.with_suffix(".tmp")
    tmp.write_text(json.dumps(dict(version=1, revisions=revisions, images=ordered),
                              indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    tmp.replace(index)
    print(f"Published {len(ordered)} verified originals to {index}.", flush=True)


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--checkouts", type=Path, required=True)
    args.add_argument("--index", type=Path, default=DEFAULT_INDEX)
    args.add_argument("--originals", type=Path, help="Temporary verified JPEG directory")
    options = args.parse_args()
    sync_archives(options.checkouts, options.index, originals=options.originals)
