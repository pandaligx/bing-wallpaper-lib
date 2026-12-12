"""Offline mirror checks against two disposable Git repositories."""
from contextlib import redirect_stdout
from io import StringIO
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import check_gitcode_mirror as mirror


def git(directory, *args, timestamp=1700000000):
    epoch = f"@{timestamp} +0000"
    cmd = ["git", "-c", "user.name=Mirror test", "-c", "user.email=test@example.org",
           "-c", "commit.gpgSign=false", "-c", "tag.gpgSign=false", *args]
    subprocess.run(cmd, check=True, cwd=directory, capture_output=True,
                   env=dict(os.environ, GIT_AUTHOR_DATE=epoch, GIT_COMMITTER_DATE=epoch))


class MirrorTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.source = Path(tmp.name) / "upstream"
        self.replica = Path(tmp.name) / "replica"
        git(tmp.name, "init", "-b", "main", str(self.source))
        git(self.source, "config", "uploadpack.allowFilter", "true")
        git(self.source, "commit", "--allow-empty", "-m", "base")
        git(self.source, "tag", "v1")
        git(tmp.name, "clone", str(self.source), str(self.replica))

    def compare(self, scheduled=True):
        return mirror.compare(self.source.as_uri(), self.replica.as_uri(), scheduled=scheduled)[0]

    def test_exact_refs_pass_but_a_missing_or_moved_tag_fails(self):
        self.assertEqual(self.compare(False), "ok")
        git(self.source, "tag", "v2")
        self.assertEqual(self.compare(), "error")
        git(self.replica, "commit", "--allow-empty", "-m", "other")
        git(self.replica, "tag", "v2")
        self.assertEqual(self.compare(), "error")

    def test_new_commits_cannot_hide_oldest_pending_change(self):
        now = 1800000000
        git(self.source, "commit", "--allow-empty", "-m", "archive", timestamp=now)
        with patch.object(mirror.time, "time", return_value=now + 100):
            self.assertEqual(self.compare(), "warning")
            self.assertEqual(self.compare(False), "error")
        git(self.source, "commit", "--allow-empty", "-m", "later", timestamp=now + mirror.MAX_LAG - 1)
        with patch.object(mirror.time, "time", return_value=now + mirror.MAX_LAG):
            self.assertEqual(self.compare(), "error")
        git(self.replica, "pull", "--ff-only")
        self.assertEqual(self.compare(), "ok")

    def test_unrelated_mirror_is_not_an_ordinary_delay(self):
        git(self.replica, "commit", "--allow-empty", "-m", "unrelated")
        with self.assertRaisesRegex(ValueError, "not an ancestor"):
            self.compare()

    def test_public_ref_outage_is_retried_and_never_reported_as_success(self):
        with patch.object(mirror.os, "getenv", return_value=None), \
                patch.object(mirror, "refs", side_effect=subprocess.TimeoutExpired("git", 45)) as lookup, \
                patch.object(mirror.time, "sleep"), \
                patch.object(mirror.time, "monotonic", side_effect=[0, 1, 1, 65]), \
                redirect_stdout(StringIO()):
            self.assertFalse(mirror.check(scheduled=True, wait=60))
            self.assertEqual(lookup.call_count, 2)


if __name__ == "__main__":
    unittest.main()
