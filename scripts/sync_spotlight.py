"""Collect original Windows Spotlight images from Microsoft into the project's index."""

import argparse
from http.client import HTTPException
from datetime import date, datetime, timezone
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from time import sleep
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from PIL import Image


FEED = "https://fd.api.iris.microsoft.com/v4/api/selection"
ASSETS = {"res.public.onecdn.static.microsoft", "img-prod-cms-rt-microsoft-com.akamaized.net",
          "cdn-dynmedia-1.microsoft.com"}
MARKETS = (("CN", "zh-CN"), ("US", "en-US"))
# The job runs every four hours. Always keep CN and US, then rotate a
# bounded set of additional feeds to avoid making 24 requests every run.
EXTRA_MARKETS = (
    ("JP", "ja-JP"), ("GB", "en-GB"), ("DE", "de-DE"), ("FR", "fr-FR"),
    ("CA", "en-CA"), ("AU", "en-AU"), ("IT", "it-IT"), ("KR", "ko-KR"),
    ("IN", "en-IN"), ("ES", "es-ES"), ("BR", "pt-BR"), ("NL", "nl-NL"),
    ("MX", "es-MX"), ("TW", "zh-TW"), ("NZ", "en-NZ"), ("SE", "sv-SE"),
    ("NO", "nb-NO"), ("CH", "de-CH"), ("ZA", "en-ZA"), ("AT", "de-AT"),
    ("BE", "fr-BE"), ("HK", "zh-HK"),
)
HISTORY_COLLECTIONS = ("153-dcjoz-uw", "z-save-windows-spotlight-images-as-wallpapers-windows-central")
INDEX = Path(__file__).resolve().parents[1] / "assets/data/windows-spotlight.json"
MAX_IMAGE = 32 * 1024 * 1024


def check_url(url, hosts):
    parts = urlsplit(url)
    if (parts.scheme != "https" or parts.hostname not in hosts or parts.port not in (None, 443)
            or parts.username is not None or parts.password is not None):
        raise ValueError(f"Unexpected Spotlight origin: {parts.hostname}")
    return url


class TrustedRedirect(HTTPRedirectHandler):
    def __init__(self, hosts):
        self.hosts = hosts

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        check_url(newurl, self.hosts)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch(url, hosts, limit):
    req = Request(check_url(url, hosts), headers={"User-Agent": "BingWallpaperLib-Spotlight/1"})
    for attempt in range(3):
        try:
            with build_opener(TrustedRedirect(hosts)).open(req, timeout=25) as response:
                data = response.read(limit + 1)
                if len(data) > limit:
                    raise ValueError("Oversize Spotlight response")
                return data
        except (HTTPException, URLError, OSError) as error:
            if attempt == 2 or (isinstance(error, HTTPError)
                                and error.code != 429 and error.code < 500):
                raise
            sleep(2 ** (attempt + 1))


def remember_original(directory, digest, data):
    """Keep a verified JPEG only until this run has generated its derivatives."""
    if directory is not None:
        directory.mkdir(exist_ok=True, parents=True)
        (directory / digest).write_bytes(data)


def read_image(url, portrait=False, *, originals=None):
    data = fetch(url, ASSETS, MAX_IMAGE)
    with Image.open(BytesIO(data)) as image:
        w, h = image.size
        if (image.format != "JPEG" or w * h > 64_000_000
                or min(w, h) < 1080 or max(w, h) < 1920 or h == w or (h > w) != portrait):
            raise ValueError(f"Unexpected original image: {image.format} {w}x{h}")
        image.load()
    digest = sha256(data).hexdigest()
    if not portrait:
        remember_original(originals, digest, data)
    return digest, w, h


SOURCE_ERRORS = (HTTPException, OSError, ValueError, TypeError, KeyError, Image.DecompressionBombError)


def warning(scope, error):
    # Do not echo arbitrary feed strings, URLs or workflow commands from an ad.
    code = f" HTTP {error.code}" if isinstance(error, HTTPError) else ""
    print(f"::warning::Spotlight {scope}: {type(error).__name__}{code}")


def asset(ad, name):
    image = ad.get(name)
    return image.get("asset") if isinstance(image, dict) else None


def scheduled_markets(utc_hour):
    return MARKETS + EXTRA_MARKETS[utc_hour // 4::6]


def collect(today, markets=MARKETS, *, originals=None):
    found, verified = {}, {}
    for country, locale in markets:
        query = urlencode(dict(placement=88000820, bcnt=4, country=country, locale=locale, fmt="json"))
        try:
            payload = json.loads(fetch(f"{FEED}?{query}", {"fd.api.iris.microsoft.com"}, 4_000_000))
            items = payload["batchrsp"]["items"]
            if not isinstance(items, list) or not items:
                raise ValueError("Empty market")
        except SOURCE_ERRORS as error:
            warning(country, error)
            continue
        usable = 0
        for index, item in enumerate(items[:16]):
            try:
                ad = json.loads(item["item"])["ad"]
                if not isinstance(ad, dict):
                    raise ValueError("Malformed item")
                url = asset(ad, "landscapeImage")
                if not isinstance(url, str) or not url:
                    continue
                if url not in verified:
                    verified[url] = read_image(url, originals=originals)
                key, w, h = verified[url]
                if key in found:
                    if country not in found[key]["markets"]:
                        found[key]["markets"].append(country)
                    usable += 1
                    continue
                row = dict(id="spotlight-" + key, date=today, url=url, width=w, height=h, markets=[country])
                for field in ("title", "description", "copyright"):
                    value = ad.get(field)
                    row[field] = value if isinstance(value, str) and len(value) <= 4096 else ""
                validate(row)
            except SOURCE_ERRORS as error:
                warning(f"{country} item {index}", error)
                continue
            portrait = asset(ad, "portraitImage")
            if isinstance(portrait, str) and portrait:
                try:
                    _, pw, ph = read_image(portrait, portrait=True)
                    row.update(portrait=portrait, portrait_width=pw, portrait_height=ph)
                except SOURCE_ERRORS as error:
                    warning(f"{country} optional portrait {index}", error)
            found[key] = row
            usable += 1
        if not usable:
            warning(f"{country} no valid originals", ValueError())
    if not found:
        raise ValueError("No verified Spotlight originals from any market. Keeping the previous index.")
    return list(found.values())


def validate(row):
    if not re.fullmatch(r"spotlight-[0-9a-f]{64}", row["id"]):
        raise ValueError("Invalid Spotlight identifier")
    date.fromisoformat(row["date"])
    if urlsplit(row["url"]).hostname == "archive.org":
        check_url(row["url"], {"archive.org"})
        path = urlsplit(row["url"]).path
        if not any(path.startswith(f"/download/{item}/") for item in HISTORY_COLLECTIONS):
            raise ValueError("Unknown historical wallpaper collection")
        if row.get("date_kind") not in ("collection", "observed") or not row.get("capture"):
            raise ValueError("Archived wallpaper lacks dated provenance")
    else:
        check_url(row["url"], ASSETS)
    if row["width"] < 1920 or row["height"] < 1080 or row["width"] <= row["height"]:
        raise ValueError("Invalid landscape dimensions")
    if row.get("portrait"):
        check_url(row["portrait"], ASSETS)
        if row["portrait_width"] < 1080 or row["portrait_height"] <= row["portrait_width"]:
            raise ValueError("Invalid portrait dimensions")


def merge(path, incoming):
    if not incoming:
        raise ValueError("Empty Spotlight feed")
    previous = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"version": 1, "images": []}
    if previous["version"] != 1 or not isinstance(previous["images"], list):
        raise ValueError("Unknown Spotlight index format")
    existing = {}
    for row in previous["images"]:
        validate(row)
        if row["id"] in existing:
            raise ValueError("Duplicate ID in existing index")
        existing[row["id"]] = row
    added = 0
    changed = False
    for row in incoming:
        validate(row)
        if row["id"] not in existing:
            existing[row["id"]] = row
            added += 1
            changed = True
        else:
            saved = existing[row["id"]]
            # The same SHA may have been collected from an older archive.
            # Prefer Microsoft's current address, retaining the earliest date and evidence.
            if urlsplit(row["url"]).hostname in ASSETS and row["url"] != saved["url"]:
                saved["url"] = row["url"]
                changed = True
            for field in ("portrait", "portrait_width", "portrait_height", "title", "description", "copyright"):
                if row.get(field) and not saved.get(field):
                    saved[field] = row[field]
                    changed = True
            if row.get("identity_evidence") and not saved.get("identity_evidence"):
                saved["identity_evidence"] = row["identity_evidence"]
                changed = True
            if row.get("capture") and row["date"] < saved["date"]:
                saved["date"] = row["date"]
                saved["capture"] = row["capture"]
                saved["date_kind"] = row.get("date_kind", "observed")
                changed = True
            markets = sorted(set(saved.get("markets", [])) | set(row.get("markets", [])))
            if markets != saved.get("markets", []):
                saved["markets"] = markets
                changed = True
    if changed:
        rows = sorted(existing.values(), key=lambda r: (r["date"], r["id"]), reverse=True)
        with NamedTemporaryFile("w", dir=path.parent, delete=False, encoding="utf-8", newline="\n") as out:
            tmp = Path(out.name)
            try:
                json.dump(dict(version=1, images=rows), out, ensure_ascii=False, indent=2)
                out.write("\n")
            except BaseException:
                out.close()
                tmp.unlink(missing_ok=True)
                raise
        try:
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)
    return added


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--index", type=Path, default=INDEX)
    parser.add_argument("--originals", type=Path, help="Temporary verified JPEG directory")
    args = parser.parse_args()
    now = datetime.now(timezone.utc)
    records = collect(now.date().isoformat(), scheduled_markets(now.hour), originals=args.originals)
    print(f"Validated {len(records)} distinct originals, added {merge(args.index, records)}.")
