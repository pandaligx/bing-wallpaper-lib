"""Generate the gallery's low-resolution JPEG index from verified Spotlight originals.

Each immutable page holds up to 32 cards in browsing order. A missing origin can
be retried later without invalidating cached pages. Never publish original bytes.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit
from urllib.request import Request, build_opener

from PIL import Image

import sync_spotlight as live
import sync_spotlight_github as history

DATA = live.INDEX.parent
SUPPLEMENT = "windows-spotlight-supplement.json"
INDEXES = (live.INDEX.name, history.DEFAULT_INDEX.name, "windows-spotlight-history-2024.json", SUPPLEMENT)
# Keep additional origins separate from older clients' closed list of hosts and repositories.
EXTRA_REPOS = {
    "strayerM/spotlight": r"Assets/[0-9a-f]{64}\.jpg",
    "enderson1941/spotlight_pic": r"[0-9a-f]{64}\.jpg",
    "c437yuyang/win10_daily_lock_screen_wallpapers": r"[0-9a-f]{64}\.jpg",
    "tugudush/windows-spotlight": r"[0-9a-f]{64}\.jpg",
    "vallimuthuraja/Spotlight-Gallery": r"(?:images/)?[0-9a-f]{64}\.jpg",
    "ttom921/WindowsSpotlight": r"(?:2019-09-0[23]|2020-07-03)\.jpg",
    "javandijkhuizen/spotlight": r"[0-9]{4}\.jpg",
    "liyonghuan/windows-lockscreen-wallpaper": r"images/[0-9a-f]{64}\.jpg",
    "GYGKHD/WinWall-Archiver": r"img/(?:2026-03-18|2026%E5%B9%B4[12]%E6%9C%88[0-9]{1,2}%E6%97%A5)\.jpg",
}
ARCHIVE_2023 = "1496e-9c-1-8f-1b-dcf-4-4f-34-c-39f-6b-843a-36"
ARCHIVE_ZIP = "win-10-spotlight-2016-to-6-1-2025/Win10_Spotlight%202016%20to%206-1-2025.zip"
MAX_CARD = 96 * 1024
PAGE_SIZE = 32
GITHUB_2024 = r"leeskyler-top/win-spotlight-wallpaper/9262cf1e839d7f65bb38237923958e7b484d47b2/imgs/[0-9a-f]{64}\.jpeg\.jpeg"


def get_original(url):
    parts = urlsplit(url)
    if parts.hostname in live.ASSETS:
        return live.fetch(url, live.ASSETS, live.MAX_IMAGE)
    if parts.hostname == "raw.githubusercontent.com":
        path = parts.path.lstrip("/")
        if parts.query or parts.fragment or not (re.fullmatch(GITHUB_2024, path) or any(
                re.fullmatch(re.escape(repo) + "/[0-9a-f]{40}/" + pattern, path)
                for repo, pattern in (history.SOURCES | EXTRA_REPOS).items())):
            raise ValueError("Unrecognized historical repository")
        return live.fetch(url, {parts.hostname}, live.MAX_IMAGE)
    live.check_url(url, {"archive.org"})
    if not (any(parts.path.startswith(f"/download/{item}/") for item in live.HISTORY_COLLECTIONS)
            or re.fullmatch("/download/" + re.escape(ARCHIVE_2023) + r"/[0-9a-f-]{36}\.jpg", parts.path)
            or re.fullmatch("/download/" + re.escape(ARCHIVE_ZIP) + r"/[0-9a-f]{32}\.jpg", parts.path)):
        raise ValueError("Unrecognized archive")

    class ArchiveRedirect(live.TrustedRedirect):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            host = urlsplit(newurl).hostname or ""
            if not host.endswith(".archive.org") and host != "archive.org":
                raise ValueError("Untrusted archive mirror")
            self.hosts = {host}
            return super().redirect_request(req, fp, code, msg, headers, newurl)

    with build_opener(ArchiveRedirect({"archive.org"})).open(Request(url), timeout=20) as res:
        return res.read(live.MAX_IMAGE + 1)


def make_card(row, raw=None):
    if raw is None:
        raw = get_original(row["url"])
    if len(raw) > live.MAX_IMAGE or row["id"] != "spotlight-" + sha256(raw).hexdigest():
        raise ValueError("Original checksum differs from the index")
    with Image.open(BytesIO(raw)) as source:
        if (source.format != "JPEG" or source.size != (row["width"], row["height"])
                or source.width * source.height > 64_000_000):
            raise ValueError("Original dimensions differ from the index")
        source.draft("RGB", (384, 216))
        source.thumbnail((384, 216), Image.Resampling.LANCZOS)
        output = BytesIO()
        source.convert("RGB").save(output, "JPEG", quality=77, optimize=True)
    data = output.getvalue()
    if not 0 < len(data) <= MAX_CARD:
        raise ValueError("Invalid card length")
    return data


def attempt(row, originals):
    try:
        # Always recheck the digest and decoded dimensions, even on a cache hit.
        path = originals / row["id"][10:] if originals else None
        raw = path.read_bytes() if path and path.is_file() else get_original(row["url"])
        return row["id"], make_card(row, raw), len(raw)
    except live.SOURCE_ERRORS as error:
        live.warning("card " + row["id"][:20], error)
        return row["id"], None, 0


def atomic(path, data):
    with NamedTemporaryFile(dir=path.parent, delete=False) as out:
        out.write(data)
    os.replace(out.name, path)


def write_page(directory, page):
    data = b"SPC1" + b"".join(bytes.fromhex(key[10:]) + len(card).to_bytes(4, "little") + card
                            for key, card in page)
    key = sha256(data).hexdigest()
    atomic(directory / (key + ".bin"), data)
    return key


def page_members(directory, key, *, posters=False, decode=False):
    """Verify page checksums, all frame boundaries and the exact list of IDs."""
    path = directory / (key + (".tiny" if posters else ".bin"))
    try:
        with path.open("rb") as stream:
            payload = stream.read(4 * 1024 * 1024 + 1)
    except FileNotFoundError:
        return set()
    if not 4 < len(payload) <= 4 * 1024 * 1024:
        return set()
    if posters:
        if (payload[:4] != b"SPT1"
                or sha256(bytes.fromhex(key) + payload[36:]).digest() != payload[4:36]):
            return set()
        cursor, expected, width, height = 36, "WEBP", 128, 72
    else:
        if payload[:4] != b"SPC1" or sha256(payload).hexdigest() != key:
            return set()
        cursor, expected, width, height = 4, "JPEG", 384, 216
    members = set()
    while cursor < len(payload):
        if cursor + 36 > len(payload) or len(members) == PAGE_SIZE:
            return set()
        identifier = "spotlight-" + payload[cursor:cursor + 32].hex()
        size = int.from_bytes(payload[cursor + 32:cursor + 36], "little")
        cursor += 36
        if identifier in members or not 4 <= size <= MAX_CARD or cursor + size > len(payload):
            return set()
        image = payload[cursor:cursor + size]
        if posters:
            if len(image) < 12 or image[:4] != b"RIFF" or image[8:12] != b"WEBP":
                return set()
        elif not (image.startswith(b"\xff\xd8") and image.endswith(b"\xff\xd9")):
            return set()
        if decode:
            try:
                with Image.open(BytesIO(image)) as source:
                    if source.format != expected or source.width > width or source.height > height:
                        return set()
                    source.load()
            except live.SOURCE_ERRORS:
                return set()
        members.add(identifier)
        cursor += size
    return members


def ensure_posters(directory, key, expected, *, decode=False):
    """Rebuild corrupt or incomplete offline layers from the local JPEG page."""
    dest = directory / (key + ".tiny")
    if expected and page_members(directory, key, posters=True, decode=decode) == expected:
        return
    page = (directory / (key + ".bin")).read_bytes()
    if sha256(page).hexdigest() != key:
        raise ValueError("Card page changed while building previews")
    cursor, payload = 4, bytearray()
    while cursor < len(page):
        photo = page[cursor:cursor + 32]
        size = int.from_bytes(page[cursor + 32:cursor + 36], "little")
        cursor += 36
        with Image.open(BytesIO(page[cursor:cursor + size])) as source:
            if source.format != "JPEG" or source.width > 384 or source.height > 216:
                raise ValueError("Invalid preview source")
            source.thumbnail((128, 72), Image.Resampling.LANCZOS)
            dest_image = BytesIO()
            source.convert("RGB").save(dest_image, "WEBP", quality=40, method=4)
        tile = dest_image.getvalue()
        payload.extend(photo + len(tile).to_bytes(4, "little") + tile)
        cursor += size
    atomic(dest, b"SPT1" + sha256(bytes.fromhex(key) + payload).digest() + payload)
    if page_members(directory, key, posters=True, decode=True) != expected:
        raise ValueError("Generated poster page does not match its thumbnail page")


def read_lengths(path):
    lengths = {}
    if not path.is_file():
        return lengths
    for line in path.read_text(encoding="ascii").splitlines():
        key, size = line.split("\t")
        if not re.fullmatch("[0-9a-f]{64}", key) or not size.isdecimal() or not 0 < int(size) <= live.MAX_IMAGE:
            raise ValueError("Invalid original length record")
        identifier = "spotlight-" + key
        if identifier in lengths:
            raise ValueError("Duplicate original length record")
        lengths[identifier] = int(size)
    return lengths


def generate(data, limit, *, originals=None, lengths_path=None):
    # CI supplies the byte table and requires a complete, buildable snapshot.
    # Manual, limited backfills can still be run without that file.
    strict = lengths_path is not None
    lengths = read_lengths(lengths_path) if strict else {}
    directory = data / "spotlight-cards"
    directory.mkdir(exist_ok=True)
    documents, rows, known, members = {}, {}, {}, {}
    for name in INDEXES:
        path = data / name
        if not strict and not path.exists():
            continue
        doc = json.loads(path.read_bytes())
        if strict and (doc.get("version") != 1 or not doc.get("images")
                       or path.stat().st_size > 32 * 1024 * 1024):
            raise ValueError(f"Invalid Spotlight snapshot: {name}")
        documents[path] = doc
        seen = set()
        for row in doc["images"]:
            if not re.fullmatch("spotlight-[0-9a-f]{64}", row["id"]) or row["id"] in seen:
                raise ValueError(f"Invalid or repeated image ID: {name}")
            seen.add(row["id"])
            rows.setdefault(row["id"], row)
            key = row.get("card")
            if isinstance(key, str) and re.fullmatch("[0-9a-f]{64}", key):
                if key not in members:
                    members[key] = page_members(directory, key, decode=strict)
                if row["id"] in members[key]:
                    known[row["id"]] = key
    missing = [r for k, r in rows.items() if k not in known or (strict and k not in lengths)]
    missing.sort(key=lambda r: (r["date"], r["id"]), reverse=True)
    if limit <= 0:
        raise ValueError("Invalid gallery page limit")
    page, added = [], 0
    with ThreadPoolExecutor(max_workers=5) as pool:
        for key, card, size in pool.map(partial(attempt, originals=originals), missing[:limit]):
            if card is None:
                continue
            if lengths.setdefault(key, size) != size:
                raise ValueError("Stored original length differs from verified JPEG")
            if key in known:
                continue
            page.append((key, card))
            if len(page) == PAGE_SIZE:
                digest = write_page(directory, page)
                known.update((k, digest) for k, _ in page)
                added += len(page)
                print(f"Verified {added} thumbnails", flush=True)
                page = []
    if page:
        digest = write_page(directory, page)
        known.update((k, digest) for k, _ in page)
        added += len(page)
    if strict:
        incomplete = rows.keys() - (known.keys() & lengths.keys())
        if incomplete:
            raise ValueError(f"{len(incomplete)} originals lack verified thumbnails or lengths, refusing to publish")
    elif missing and not added:
        print("::warning::No verified cards available. Kept previous index.")
    for key in sorted(set(known.values())):
        try:
            if key not in members or not members[key]:
                members[key] = page_members(directory, key, decode=strict)
            if not members[key]:
                raise ValueError("Invalid generated thumbnail page")
            ensure_posters(directory, key, members[key], decode=strict)
        except live.SOURCE_ERRORS as error:
            if strict:
                raise
            live.warning("poster " + key[:12], error)
    if strict:
        table = "".join(f"{key[10:]}\t{size}\n" for key, size in sorted(lengths.items())).encode()
        if not lengths_path.exists() or lengths_path.read_bytes() != table:
            atomic(lengths_path, table)
        print(f"Verified {len(rows)} originals with byte counts and {len(set(known.values()))} complete page pairs.")
    for path, doc in documents.items():
        changed = False
        for row in doc["images"]:
            key = known.get(row["id"])
            if key and row.get("card") != key:
                row["card"] = key
                changed = True
        if changed:
            atomic(path, (json.dumps(doc, ensure_ascii=False, indent=2) + "\n").encode())
    print(f"Added {added} cards, {len(known)}/{len(rows)} indexed.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=DATA)
    parser.add_argument("--limit", type=int, default=128)
    parser.add_argument("--originals", type=Path, help="Temporary verified JPEG directory")
    parser.add_argument("--lengths", type=Path, help="Require a complete gallery and update the byte index")
    args = parser.parse_args()
    generate(args.data, args.limit, originals=args.originals, lengths_path=args.lengths)
