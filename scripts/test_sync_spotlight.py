import hashlib
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from PIL import Image

import sync_spotlight as sync
import sync_spotlight_github as history
from import_spotlight_history import eligible


def row(key, day):
    return dict(id="spotlight-" + key * 64, date=day, title="Landscape",
                description="", copyright="", width=3840, height=2160,
                url="https://res.public.onecdn.static.microsoft/creativeservice/image.jpg")


def jpeg(width, height):
    data = BytesIO()
    Image.new("RGB", (width, height), "teal").save(data, "JPEG")
    return data.getvalue()


class SpotlightTests(unittest.TestCase):
    def test_github_original_is_verified_before_indexing(self):
        for width, height in [(1920, 1080), (1080, 1920), (100, 125)]:
            data = jpeg(width, height)
            blob = hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()
            result = history.inspect(data, blob)
            if width == 1920:
                self.assertEqual(result["id"], "spotlight-" + hashlib.sha256(data).hexdigest())
                self.assertEqual((result["width"], result["height"]), (width, height))
            else:
                self.assertIsNone(result)
            with self.assertRaises(ValueError):
                history.inspect(data, "a" * 40)

    def test_mixed_wallpaper_folder_requires_independent_dated_evidence(self):
        archive = dict(url="https://archive.org/download/z-save-windows-spotlight-images-as-wallpapers-windows-central/a.jpg",
                       capture="https://archive.org/details/z-save-windows-spotlight-images-as-wallpapers-windows-central")
        self.assertFalse(eligible(archive))
        self.assertFalse(eligible(dict(archive, identity_evidence="https://example.com/file.jpg")))
        self.assertTrue(eligible(dict(archive, identity_evidence="https://github.com/liuyal/SpotLightSaver/blob/" +
                                     "a" * 40 + "/2021/04/01/photo.png")))

    def test_earlier_proof_survives_the_next_live_refresh(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "index.json"
            live = row("a", "2026-12-03")
            historical = dict(live, date="2021-04-01", date_kind="observed", capture="https://web.archive.org/web/")
            sync.merge(path, [live])
            sync.merge(path, [historical])
            sync.merge(path, [live])
            self.assertEqual(json.loads(path.read_bytes())["images"][0]["date"], "2021-04-01")

    def test_first_seen_and_multiple_images_per_day(self):
        with TemporaryDirectory() as tmp:
            index = Path(tmp) / "index.json"
            a, b = row("a", "2026-12-03"), row("b", "2026-12-03")
            self.assertEqual(sync.merge(index, [a, b, a]), 2)
            old = index.read_bytes()
            self.assertEqual(sync.merge(index, [dict(a, date="2026-12-04")]), 0)
            self.assertEqual(index.read_bytes(), old)
            self.assertEqual(sync.merge(index, [row("c", "2026-12-04")]), 1)
            records = json.loads(index.read_bytes())["images"]
            self.assertEqual([r["id"] for r in records], ["spotlight-" + k * 64 for k in "cba"])
            self.assertEqual(records[-1]["date"], "2026-12-03")

    def test_failure_preserves_last_good_snapshot(self):
        with TemporaryDirectory() as tmp:
            index = Path(tmp) / "index.json"
            a = row("a", "2026-12-03")
            sync.merge(index, [a])
            old = index.read_bytes()
            for bad in ([], [dict(a, date="2026-02-30")], [dict(a, width=1)],
                        [dict(a, url="https://example.org/picture.jpg")]):
                with self.assertRaises(ValueError):
                    sync.merge(index, bad)
                self.assertEqual(index.read_bytes(), old)
            index.write_bytes(b'{"images":[')
            with self.assertRaises(ValueError):
                sync.merge(index, [a])
            self.assertEqual(index.read_bytes(), b'{"images":[')

    def test_checks_decoded_pixels_and_actual_bytes(self):
        photo = jpeg(1920, 1080)
        with patch.object(sync, "fetch", return_value=photo):
            self.assertEqual(sync.read_image("sample"),
                             (hashlib.sha256(photo).hexdigest(), 1920, 1080))
        for data in (jpeg(1, 1), jpeg(1080, 1920), photo[:-50], b"<html></html>"):
            with patch.object(sync, "fetch", return_value=data), self.assertRaises((ValueError, OSError)):
                sync.read_image("sample")

    def test_bad_market_does_not_become_a_successful_sync(self):
        items = {"batchrsp": {"items": [{"item": json.dumps({"ad": {"title": "No image"}})}]}}
        with patch.object(sync, "fetch", return_value=json.dumps(items).encode()), self.assertRaises(ValueError):
            sync.collect("2026-12-03")


if __name__ == "__main__":
    unittest.main()
