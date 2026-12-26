"""Validate 4K originals from dated captures of Microsoft Spotlight feeds."""
import argparse
import base64
import json
from pathlib import Path
import re
import subprocess
from urllib.parse import parse_qs, urlsplit

import sync_spotlight as sync


def read(url, limit):
    # curl uses the platform's trusted certificates, including Windows Schannel.
    return subprocess.check_output([
        "curl", "--fail", "--silent", "--show-error", "--location", "--max-redirs", "5",
        "--proto", "=https", "--proto-redir", "=https", "--max-time", "50",
        "--retry", "2", "--max-filesize", str(limit), url,
    ])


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
        try:
            digest, w, h = sync.read_image(url)
        except sync.BelowUhd:
            continue
        if landscape.get("sha256") and base64.b64decode(landscape["sha256"]).hex() != digest:
            raise ValueError("Microsoft capture checksum mismatch")
        out = dict(id="spotlight-" + digest, date=f"{stamp[:4]}-{stamp[4:6]}-{stamp[6:8]}",
                   date_kind="observed", capture=replay, url=url, width=w, height=h,
                   title=ad.get("title") or ad.get("title_text", {}).get("tx", ""),
                   copyright=ad.get("copyright") or ad.get("copyright_text", {}).get("tx", ""),
                   description=ad.get("description") or "")
        yield out


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--index", required=True, type=Path)
    parser.add_argument("--replay", action="append", required=True)
    args = parser.parse_args()
    for replay in args.replay:
        photos = list(microsoft_capture(replay))
        added = sync.merge(args.index, photos) if photos else 0
        print(f"Historical Microsoft originals added: {added}")
