"""Find earlier dated observations of already-verified images by exact file content."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import date
import hashlib
import json
from pathlib import Path
import re
from urllib.parse import quote

from import_spotlight_history import read
import sync_spotlight as sync


def observations(tree, repo, commit, snapshot_date, sizes):
    if tree.get("sha") != commit or tree.get("truncated"):
        raise ValueError("Incomplete or mismatched Git tree")
    for f in tree["tree"]:
        name = f["path"]
        if f.get("type") != "blob" or f.get("size") not in sizes or not name.lower().endswith((".jpg", ".jpeg", ".png")):
            continue
        observed = snapshot_date
        if repo == "liuyal/SpotLightSaver":
            m = re.fullmatch(r"(\d{4})/(\d{2})/(\d{2})/[0-9a-f]{64}\.png", name)
            if not m:
                continue
            observed = date.fromisoformat("-".join(m.groups())).isoformat()
            if observed > snapshot_date:
                raise ValueError("An observation postdates its source revision")
        yield f, repo, commit, observed


def inspect(candidate):
    f, repo, commit, observed = candidate
    path = repo + "/" + commit + "/" + quote(f["path"], safe="/")
    raw = read("https://raw.githubusercontent.com/" + path, sync.MAX_IMAGE)
    git_hash = hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()
    if len(raw) != f["size"] or git_hash != f["sha"]:
        raise ValueError("Git object mismatch: " + path)
    return ("spotlight-" + hashlib.sha256(raw).hexdigest(), observed,
            f"https://github.com/{repo}/blob/{commit}/" + quote(f["path"], safe="/"))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--index", type=Path, required=True)
    p.add_argument("--tree", type=Path, required=True)
    p.add_argument("--repo", choices=("liuyal/SpotLightSaver", "OsaPL/SpotlightWallpapers",
                                     "tugudush/windows-spotlight", "ttom921/WindowsSpotlight",
                                     "Ringisel/Landscape-pictures-for-background"), required=True)
    p.add_argument("--commit", required=True)
    p.add_argument("--commit-date", type=date.fromisoformat, required=True)
    p.add_argument("--inventory", type=Path, action="append", required=True)
    args = p.parse_args()
    index = {r["id"]: r for r in json.loads(args.index.read_bytes())["images"]}
    known_sha1 = {row.get("source_sha1") for row in index.values()}
    sizes = {int(f["size"]) for inv in args.inventory for f in json.loads(inv.read_bytes())["files"]
             if f.get("sha1") and f["sha1"] in known_sha1}
    candidates = observations(json.loads(args.tree.read_text(encoding="utf-8-sig")), args.repo,
                              args.commit, args.commit_date.isoformat(), sizes)
    updates = []
    with ThreadPoolExecutor(max_workers=3) as pool:
        for key, earlier, source in pool.map(inspect, candidates):
            if key in index:
                row = dict(index[key], identity_evidence=source)
                if earlier < row["date"]:
                    row.update(date=earlier, date_kind="observed", capture=source)
                updates.append(row)
                index[key] = row
    if updates:
        sync.merge(args.index, updates)
    print(f"{args.repo}: {len(updates)} original files matched earlier dated observations.")
