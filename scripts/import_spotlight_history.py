"""Index public wallpaper files where a dated source and original-file digest are available.

Only metadata and links are published. Archived capture dates and collection dates
describe the source, not a Microsoft release date for each photograph.
"""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import date
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
import subprocess
from urllib.parse import parse_qs, quote, urlsplit

from PIL import Image
import sync_spotlight as sync


def read(url, limit):
    # curl uses the platform's trusted certificates, including Windows Schannel.
    return subprocess.check_output([
        "curl", "--fail", "--silent", "--show-error", "--location", "--max-redirs", "5",
        "--proto", "=https", "--proto-redir", "=https", "--max-time", "50",
        "--retry", "2", "--max-filesize", str(limit), url,
    ])


def public_files(item):
    data = json.loads(read("https://archive.org/metadata/" + item, 8_000_000))
    metadata = data["metadata"]
    if metadata["identifier"] != item or data.get("is_dark") or str(
            metadata.get("access-restricted-item", "")).lower() == "true":
        raise ValueError(f"Restricted or unavailable collection: {item}")
    day = (metadata["date"] if item == "153-dcjoz-uw" else metadata["publicdate"])[:10]
    date.fromisoformat(day)
    for f in data["files"]:
        name = f["name"]
        if (f.get("source") == "original" and str(f.get("private", "")).lower() != "true"
                and not name.startswith("_") and "/" not in name and name.lower().endswith(".jpg")
                and re.fullmatch("[0-9a-f]{40}", f.get("sha1", ""))
                and 0 < int(f.get("size", 0)) <= sync.MAX_IMAGE):
            yield item, day, f


def archived_file(candidate):
    item, day, f = candidate
    url = f"https://archive.org/download/{item}/" + quote(f["name"], safe="")
    data = read(url, sync.MAX_IMAGE)
    if len(data) != int(f["size"]) or hashlib.sha1(data).hexdigest() != f["sha1"]:
        raise ValueError("Historical file does not match its inventory: " + url)
    with Image.open(BytesIO(data)) as photo:
        w, h = photo.size
        if photo.format != "JPEG" or w <= h or w < 1920 or h < 1080 or w * h > 64_000_000:
            return None
        photo.load()
        exif = photo.getexif()
        title = exif.get(270)
        credit = exif.get(33432) or exif.get(315)
    return dict(id="spotlight-" + hashlib.sha256(data).hexdigest(), date=day,
                date_kind="collection", capture="https://archive.org/details/" + item,
                title=title.strip()[:200] if isinstance(title, str) else "",
                description="", copyright=credit.strip()[:300] if isinstance(credit, str) else "",
                width=w, height=h, url=url, source_sha1=f["sha1"])


def microsoft_capture(replay):
    # Published Wayback snapshots of Microsoft's desktop/lock-screen placements.
    parts = urlsplit(replay)
    if parts.netloc != "web.archive.org" or parts.scheme != "https":
        raise ValueError("Unknown replay origin")
    match = re.fullmatch(r"/web/(\d{14})id_/(https?://(?:fd\.api\.iris\.microsoft\.com/v4/api/selection|arc\.msn\.com/v3/Delivery/Placement))", parts.path, re.I)
    if not match:
        raise ValueError("Invalid Microsoft capture")
    query = parse_qs(parts.query)
    if not (query.get("placement") == ["88000820"] or query.get("pid") == ["209567"]):
        raise ValueError("Capture is outside the known Spotlight placements")
    stamp = match[1]
    records = json.loads(read(replay, 4_000_000))["batchrsp"].get("items", [])
    for row in records:
        payload = json.loads(row["item"])
        ad = payload["ad"]
        if not any(r.get("u") in ("DesktopSpotlightSurface", "LockScreenHotSpots") for r in payload.get("rdr", [])):
            continue
        landscape = ad.get("landscapeImage") or ad.get("image_fullscreen_001_landscape", {})
        url = landscape.get("asset") or landscape.get("u")
        digest, w, h = sync.read_image(url)
        if landscape.get("sha256") and base64.b64decode(landscape["sha256"]).hex() != digest:
            raise ValueError("Microsoft capture checksum mismatch")
        out = dict(id="spotlight-" + digest, date=f"{stamp[:4]}-{stamp[4:6]}-{stamp[6:8]}",
                   date_kind="observed", capture=replay, url=url, width=w, height=h,
                   title=ad.get("title") or ad.get("title_text", {}).get("tx", ""),
                   copyright=ad.get("copyright") or ad.get("copyright_text", {}).get("tx", ""),
                   description=ad.get("description") or "")
        portrait = ad.get("portraitImage") or ad.get("image_fullscreen_001_portrait", {})
        asset = portrait.get("asset") or portrait.get("u")
        if asset:
            portrait_hash, pw, ph = sync.read_image(asset, portrait=True)
            if portrait.get("sha256") and base64.b64decode(portrait["sha256"]).hex() != portrait_hash:
                raise ValueError("Microsoft portrait checksum mismatch")
            out.update(portrait=asset, portrait_width=pw, portrait_height=ph)
        yield out


def eligible(row):
    """The 2024 shared folder also contains ordinary desktop images."""
    mixed = "/download/z-save-windows-spotlight-images-as-wallpapers-windows-central/"
    if mixed not in row["url"]:
        return True
    evidence = row.get("identity_evidence") or row.get("capture") or ""
    return bool(re.fullmatch(r"https://github\.com/(?:liuyal/SpotLightSaver|OsaPL/SpotlightWallpapers|tugudush/windows-spotlight|ttom921/WindowsSpotlight|Ringisel/Landscape-pictures-for-background)/blob/[0-9a-f]{40}/.+", evidence))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--index", required=True, type=Path)
    parser.add_argument("--collection", choices=sync.HISTORY_COLLECTIONS)
    parser.add_argument("--replay", action="append", default=[])
    parser.add_argument("--promote", type=Path, help="Merge corroborated staging records into the selected index")
    parser.add_argument("--limit", type=int, help="Maximum original files to inspect for a trial run")
    args = parser.parse_args()
    if args.promote:
        candidates = json.loads(args.promote.read_bytes())["images"]
        verified = [p for p in candidates if eligible(p)]
        print(f"{len(verified)} eligible, {len(candidates) - len(verified)} excluded, "
              f"{sync.merge(args.index, verified)} newly indexed.")
    elif not args.collection and not args.replay:
        parser.error("select a collection or a dated Microsoft replay")
    if args.collection:
        originals = list(public_files(args.collection))
        if args.limit:
            originals = originals[:args.limit]
        if args.index.exists():
            previous = json.loads(args.index.read_bytes())["images"]
            hashes = {p.get("source_sha1") for p in previous if p.get("capture") == "https://archive.org/details/" + args.collection}
            originals = [row for row in originals if row[2]["sha1"] not in hashes]
        with ThreadPoolExecutor(max_workers=3) as pool:
            for start in range(0, len(originals), 12):
                verified = [p for p in pool.map(archived_file, originals[start:start + 12]) if p]
                added = sync.merge(args.index, verified) if verified else 0
                print(f"{min(start + 12, len(originals))}/{len(originals)} checked; {added} new", flush=True)
    for replay in args.replay:
        print(f"Historical Microsoft originals added: {sync.merge(args.index, list(microsoft_capture(replay)))}")
