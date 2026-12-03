import hashlib
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from PIL import Image

import sync_spotlight as sync


def row(key, day):
    return dict(id="spotlight-" + key * 64, date=day, title="Landscape",
                description="", copyright="", width=3840, height=2160,
                url="https://res.public.onecdn.static.microsoft/creativeservice/image.jpg")


def jpeg(width, height):
    data = BytesIO()
    Image.new("RGB", (width, height), "teal").save(data, "JPEG")
    return data.getvalue()


class SpotlightTests(unittest.TestCase):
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
