from contextlib import redirect_stdout
import hashlib
from io import BytesIO, StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from PIL import Image

import spotlight_cards as cards
import sync_spotlight as sync
import sync_spotlight_github as history


def row(key, day):
    return dict(id="spotlight-" + key * 64, date=day, title="Landscape",
                description="", copyright="", width=3840, height=2160,
                url="https://res.public.onecdn.static.microsoft/creativeservice/image.jpg")


def jpeg(width, height):
    data = BytesIO()
    Image.new("RGB", (width, height), "teal").save(data, "JPEG")
    return data.getvalue()


class SpotlightTests(unittest.TestCase):
    def test_rotation_keeps_primary_markets_and_covers_all_24_each_day(self):
        rounds = [sync.scheduled_markets(hour) for hour in range(2, 24, 4)]
        for markets in rounds:
            self.assertEqual(markets[:2], sync.MARKETS)
            self.assertLessEqual(len(markets), 6)
        self.assertCountEqual([m for batch in rounds for m in batch[2:]], sync.EXTRA_MARKETS)
        self.assertEqual(len({m[0] for batch in rounds for m in batch}), 24)

    def test_github_original_is_verified_before_indexing(self):
        for width, height in [(3840, 2160), (1920, 1080), (2560, 1440), (1080, 1920), (100, 125)]:
            data = jpeg(width, height)
            blob = hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()
            result = history.inspect(data, blob)
            if width == 3840:
                self.assertEqual(result["id"], "spotlight-" + hashlib.sha256(data).hexdigest())
                self.assertEqual((result["width"], result["height"]), (width, height))
            else:
                self.assertIsNone(result)
            with self.assertRaises(ValueError):
                history.inspect(data, "a" * 40)

    def test_verified_hd_is_skipped_and_never_indexed(self):
        hd = jpeg(1920, 1080)
        example = dict(row("f", "2026-12-20"), width=1920, height=1080,
                       id="spotlight-" + hashlib.sha256(hd).hexdigest())
        with self.assertRaises(ValueError):
            cards.make_card(example, hd)
        with self.assertRaises(ValueError):
            sync.validate(example)
        ad = {"landscapeImage": {"asset": example["url"]}}
        feed = json.dumps({"batchrsp": {"items": [{"item": json.dumps({"ad": ad})}]}}).encode()
        with patch.object(sync, "fetch", side_effect=[feed, hd, feed]) as fetch:
            self.assertEqual(sync.collect("2026-12-20"), [])
            self.assertEqual(fetch.call_count, 3)
        self.assertTrue(sync.is_uhd(7680, 4320))
        for dims in [(3840, 1600), (2560, 1440), (2160, 3840), (30000, 13000)]:
            self.assertFalse(sync.is_uhd(*dims))

    def test_only_immutable_dated_originals_are_accepted(self):
        base = "https://raw.githubusercontent.com/GYGKHD/WinWall-Archiver/"
        for suffix in ("2026-03-18", "2026%E5%B9%B42%E6%9C%883%E6%97%A5"):
            url = base + "7" * 40 + "/img/" + suffix + ".jpg"
            self.assertEqual(history.original_url(url), url)
        for path in ("main/img/2026-03-18.jpg", "7"*40 + "/img/2026-02-31.jpg",
                     "7"*40 + "/img/2026-03-18.jpg?source=1", "7"*40 + "/img/../2026-03-18.jpg"):
            with self.assertRaises(ValueError):
                history.original_url(base + path)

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
        photo = jpeg(3840, 2160)
        with patch.object(sync, "fetch", return_value=photo):
            self.assertEqual(sync.read_image("sample"),
                             (hashlib.sha256(photo).hexdigest(), 3840, 2160))
        for data in (jpeg(1, 1), jpeg(1080, 1920), photo[:-50], b"<html></html>"):
            with patch.object(sync, "fetch", return_value=data), self.assertRaises((ValueError, OSError)):
                sync.read_image("sample")

    @patch.object(sync, "warning")
    def test_ignore_portrait_and_preserve_4k_on_partial_market_failure(self, warning):
        ad = {"landscapeImage": {"asset": row("b", "2026-12-03")["url"]},
              "portraitImage": {"asset": "https://cdn-dynmedia-1.microsoft.com/no-portrait"}}
        items = {"batchrsp": {"items": [{"item": "{"}, {"item": json.dumps({"ad": ad})}]}}
        with patch.object(sync, "fetch", side_effect=[json.dumps(items).encode(), jpeg(3840, 2160),
                                                      TimeoutError()]):
            photos = sync.collect("2026-12-04")
            self.assertEqual(len(photos), 1)
            self.assertNotIn("portrait", photos[0])
            self.assertEqual(photos[0]["markets"], ["CN"])
            self.assertEqual([call.args[0] for call in warning.call_args_list],
                             ["CN item 0", "US"])

    def test_microsoft_url_overrides_only_location_and_preserves_history(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "index.json"
            old = dict(row("b", "2020-02-03"), date_kind="observed", capture="https://web.archive.org/web/",
                       url="https://cdn-dynmedia-1.microsoft.com/a.jpg")
            sync.merge(path, [old])
            recent = row("b", "2026-12-11")
            sync.merge(path, [recent])
            actual, = json.loads(path.read_bytes())["images"]
            self.assertEqual((actual["url"], actual["date"], actual["capture"]),
                             (recent["url"], old["date"], old["capture"]))

    def test_cards_are_immutable_deduplicated_and_never_original_bytes(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / cards.INDEXES[0]
            raw = jpeg(3840, 2160)
            entry = dict(row("a", "2026-12-11"), id="spotlight-" + hashlib.sha256(raw).hexdigest(),
                         width=3840, height=2160)
            sync.merge(path, [entry])
            with patch.object(cards, "get_original", return_value=raw) as request, redirect_stdout(StringIO()):
                cards.generate(root, 32)
                first = path.read_bytes()
                cards.generate(root, 32)
                self.assertEqual(first, path.read_bytes())
                self.assertEqual(request.call_count, 1)
            key = json.loads(first)["images"][0]["card"]
            page = (root / "spotlight-cards" / (key + ".bin")).read_bytes()
            self.assertEqual(hashlib.sha256(page).hexdigest(), key)
            self.assertEqual(page[:4], b"SPC1")
            self.assertEqual(page[4:36], hashlib.sha256(raw).digest())
            self.assertEqual(int.from_bytes(page[36:40], "little"), len(page) - 40)
            self.assertNotIn(raw, page)
            with Image.open(BytesIO(page[40:])) as image:
                self.assertEqual(image.size, (384, 216))
            tiny = root / "spotlight-cards" / (key + ".tiny")
            packed = tiny.read_bytes()
            self.assertEqual(packed[:4], b"SPT1")
            self.assertEqual(packed[4:36], hashlib.sha256(bytes.fromhex(key) + packed[36:]).digest())
            self.assertEqual(packed[36:68], page[4:36])
            self.assertEqual(int.from_bytes(packed[68:72], "little"), len(packed) - 72)
            with Image.open(BytesIO(packed[72:])) as image:
                self.assertEqual((image.format, image.size), ("WEBP", (128, 72)))
            tiny.write_bytes(packed[:-4])
            with patch.object(cards, "get_original") as request, redirect_stdout(StringIO()):
                cards.generate(root, 32)
                request.assert_not_called()
                self.assertEqual(tiny.read_bytes(), packed)

    def test_optional_poster_failure_does_not_drop_the_card_index(self):
        with TemporaryDirectory() as folder, redirect_stdout(StringIO()):
            root = Path(folder)
            path = root / cards.INDEXES[0]
            raw = jpeg(3840, 2160)
            photo = dict(row("a", "2026-12-11"), id="spotlight-" + hashlib.sha256(raw).hexdigest(),
                         width=3840, height=2160)
            sync.merge(path, [photo])
            with patch.object(cards, "get_original", return_value=raw), \
                    patch.object(cards, "ensure_posters", side_effect=OSError("codec")), \
                    patch.object(sync, "warning") as warning:
                cards.generate(root, 32)
                warning.assert_called_once()
            self.assertIn("card", json.loads(path.read_bytes())["images"][0])
            cards.generate(root, 32)
            self.assertEqual(len(list((root / "spotlight-cards").glob("*.tiny"))), 1)

    def test_corrupt_or_misassigned_page_is_rebuilt(self):
        with TemporaryDirectory() as folder, redirect_stdout(StringIO()):
            root = Path(folder)
            directory = root / "spotlight-cards"
            directory.mkdir()
            path = root / cards.INDEXES[0]
            raw = jpeg(3840, 2160)
            photo_id = "spotlight-" + hashlib.sha256(raw).hexdigest()
            other = cards.write_page(directory, [("spotlight-" + "0" * 64, jpeg(384, 216))])
            sync.merge(path, [dict(row("a", "2026-12-11"), id=photo_id, width=3840, height=2160, card=other)])
            with patch.object(cards, "get_original", return_value=raw) as request:
                cards.generate(root, 32)
                key = json.loads(path.read_bytes())["images"][0]["card"]
                self.assertNotEqual(key, other)
                self.assertEqual(cards.page_members(directory, key), {photo_id})
                page = directory / (key + ".bin")
                page.write_bytes(page.read_bytes()[:-1])
                cards.generate(root, 32)
                self.assertEqual(request.call_count, 2)
                self.assertEqual(cards.page_members(directory, key), {photo_id})

    def test_cards_reject_retired_or_unpinned_sources(self):
        for source in (
            "https://raw.githubusercontent.com/strayerM/spotlight/main/Assets/" + "0" * 64 + ".jpg",
            "https://raw.githubusercontent.com/other/spotlight/" + "0" * 40 + "/" + "0" * 64 + ".jpg",
            "https://archive.org/download/retired/other.jpg",
            "https://archive.org/download/retired/../unrelated",
        ):
            with self.assertRaises(ValueError):
                cards.get_original(source)

    def test_changed_bytes_cannot_become_a_card(self):
        with patch.object(cards, "get_original", return_value=jpeg(3840, 2160)):
            with self.assertRaises(ValueError):
                cards.make_card(row("a", "2026-12-11"))

    @patch.object(sync, "warning")
    def test_bad_market_does_not_become_a_successful_sync(self, warning):
        items = {"batchrsp": {"items": [{"item": json.dumps({"ad": {"title": "No image"}})}]}}
        with patch.object(sync, "fetch", return_value=json.dumps(items).encode()), self.assertRaises(ValueError):
            sync.collect("2026-12-03")
        self.assertEqual(warning.call_count, 2)


if __name__ == "__main__":
    unittest.main()
