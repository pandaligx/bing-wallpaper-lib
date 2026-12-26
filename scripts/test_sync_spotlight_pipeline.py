"""Regression coverage for the full, strict Spotlight snapshot used by Actions."""
from contextlib import redirect_stdout
from hashlib import sha256
from io import StringIO
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import spotlight_cards as cards
import sync_spotlight as live
import sync_spotlight_github as history
from test_sync_spotlight import jpeg, row


class GalleryTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.data = Path(temp.name)
        self.originals = self.data / "verified"
        self.table = self.data / "spotlight-bytes.tsv"
        self.raw = jpeg(3840, 2160)
        self.digest = sha256(self.raw).hexdigest()
        self.photo = dict(row("f", "2026-12-12"), id="spotlight-" + self.digest, width=3840, height=2160)
        for name in cards.INDEXES:
            live.merge(self.data / name, [self.photo])

    def build(self):
        with redirect_stdout(StringIO()):
            cards.generate(self.data, 32, originals=self.originals, lengths_path=self.table)

    def test_two_markets_one_original_and_no_repeat_download_to_build_pages(self):
        ad = {"landscapeImage": {"asset": self.photo["url"]}}
        feed = json.dumps({"batchrsp": {"items": [{"item": json.dumps({"ad": ad})}]}}).encode()
        with patch.object(live, "fetch", side_effect=[feed, self.raw, feed]) as fetch:
            records = live.collect(self.photo["date"], originals=self.originals)
        self.assertEqual(fetch.call_count, 3)
        self.assertEqual(records[0]["markets"], ["CN", "US"])
        with patch.object(cards, "get_original", side_effect=AssertionError("unnecessary request")):
            self.build()
            pages = [json.loads((self.data / name).read_bytes())["images"][0]["card"] for name in cards.INDEXES]
            self.assertEqual(len(set(pages)), 1)
            self.assertEqual(self.table.read_bytes(), f"{self.digest}\t{len(self.raw)}\n".encode())
            (self.originals / self.digest).unlink()
            self.build()

    def test_lengths_can_be_backfilled_without_replacing_immutable_pages(self):
        with patch.object(cards, "get_original", return_value=self.raw) as get:
            self.build()
            self.table.unlink()
            with patch.object(cards, "write_page", side_effect=AssertionError("unexpected repack")):
                self.build()
            self.assertEqual(get.call_count, 2)
            self.assertEqual(cards.read_lengths(self.table), {self.photo["id"]: len(self.raw)})

    def test_reject_truncated_or_swapped_original_and_no_partial_index(self):
        live.remember_original(self.originals, self.digest, self.raw[:-10])
        with self.assertRaisesRegex(ValueError, "refusing to publish"):
            self.build()
        self.assertFalse(self.table.exists())
        self.assertNotIn("card", json.loads((self.data / cards.INDEXES[0]).read_bytes())["images"][0])

    def test_missing_or_damaged_poster_repaired_from_local_page(self):
        with patch.object(cards, "get_original", return_value=self.raw) as get:
            self.build()
            path, = (self.data / "spotlight-cards").glob("*.tiny")
            expected = path.read_bytes()
            # An internally rehashed poster for a different photo must also fail.
            bad = bytes(32) + expected[68:]
            path.write_bytes(b"SPT1" + sha256(bytes.fromhex(path.stem) + bad).digest() + bad)
            self.build()
            self.assertEqual(path.read_bytes(), expected)
            path.unlink()
            self.build()
            self.assertEqual(path.read_bytes(), expected)
            self.assertEqual(get.call_count, 1)

    def test_encoder_failure_cannot_advance_a_strict_snapshot(self):
        with patch.object(cards, "get_original", return_value=self.raw), \
                patch.object(cards, "ensure_posters", side_effect=OSError("encoder")), \
                self.assertRaises(OSError):
            self.build()
        self.assertFalse(self.table.exists())
        for name in cards.INDEXES:
            self.assertNotIn("card", json.loads((self.data / name).read_bytes())["images"][0])

    def test_table_rejects_duplicates_invalid_counts_and_digest_mismatch(self):
        for size in ["0", "-1", "33554433", "7\n" + self.digest + "\t7", "not-a-size", "1"]:
            self.table.write_text(f"{self.digest}\t{size}\n", encoding="ascii")
            with self.subTest(size=size), patch.object(cards, "get_original", return_value=self.raw), \
                    self.assertRaises(ValueError):
                self.build()

    def test_history_reads_only_the_pinned_complete_git_blob(self):
        oid = "f" * 40
        with patch.object(history, "git", return_value=str(len(self.raw))) as size, \
                patch.object(subprocess, "check_output", return_value=self.raw) as fetch:
            self.assertEqual(history.blob_bytes(self.data, oid), self.raw)
            size.assert_called_once_with(self.data, "cat-file", "-s", oid)
            self.assertEqual(fetch.call_args.args[0][-3:], ["cat-file", "blob", oid])
            fetch.return_value = self.raw[:-1]
            with self.assertRaisesRegex(ValueError, "Incomplete"):
                history.blob_bytes(self.data, oid)
        with patch.object(history, "git", return_value=str(live.MAX_IMAGE + 1)), \
                patch.object(subprocess, "check_output", side_effect=AssertionError("oversized blob")):
            with self.assertRaisesRegex(ValueError, "size"):
                history.blob_bytes(self.data, oid)
            with self.assertRaisesRegex(ValueError, "blob ID"):
                history.blob_bytes(self.data, "HEAD")

    def test_history_skips_unchanged_sources_and_requires_one_reachable_origin(self):
        index = self.data / history.DEFAULT_INDEX.name
        doc = json.loads(index.read_bytes())
        doc["revisions"] = {name: "a" * 40 for name in history.SOURCES}
        doc["images"][0]["url"] = ("https://raw.githubusercontent.com/GYGKHD/WinWall-Archiver/"
                                   + "a" * 40 + "/img/2026-03-18.jpg")
        old = json.dumps(doc).encode()
        index.write_bytes(old)
        offline = subprocess.TimeoutExpired("git", 40)
        with patch.object(history, "remote_head", return_value="a" * 40), \
                patch.object(history, "git", side_effect=AssertionError("unexpected clone")), \
                patch.object(live, "warning") as warning, redirect_stdout(StringIO()):
            history.sync_archives(self.data / "history", index)
            warning.assert_not_called()
        with patch.object(history, "remote_head", side_effect=offline), patch.object(live, "warning"), \
                self.assertRaisesRegex(ValueError, "unavailable"):
            history.sync_archives(self.data / "history", index)
        self.assertEqual(index.read_bytes(), old)


if __name__ == "__main__":
    unittest.main()
