"""Exercise real pushes between isolated local Git repositories. No network or auth needed."""
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import check_gitcode_mirror as check
import sync_gitcode as sync


def git(directory, *args):
    cmd = ["git", "-c", "user.name=Mirror test", "-c", "user.email=test@example.org",
           "-c", "commit.gpgSign=false", "-c", "tag.gpgSign=false", *args]
    result = subprocess.run(cmd, cwd=directory, encoding="utf-8", capture_output=True)
    if result.returncode:
        raise RuntimeError(f"Local git {args[0]} failed: {result.stderr.strip()}")
    return result.stdout.strip()


class MirrorTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.source = Path(tmp.name) / "source"
        self.replica = Path(tmp.name) / "replica.git"
        git(tmp.name, "init", "-b", "main", str(self.source))
        self.commit("base")
        git(self.source, "tag", "v0.3.5")
        git(tmp.name, "clone", "--bare", str(self.source), str(self.replica))
        self.a, self.b = self.source.as_uri(), self.replica.as_uri()

    def commit(self, message):
        git(self.source, "commit", "--allow-empty", "-m", message)
        return git(self.source, "rev-parse", "HEAD")

    def transfer(self):
        sync.synchronize(self.a, self.b)

    def test_no_op_has_no_write_or_fetch(self):
        with patch.object(sync, "push") as write, patch.object(sync, "fetch_snapshot") as fetch:
            self.transfer()
            write.assert_not_called()
            fetch.assert_not_called()

    def test_main_bot_branch_and_both_tag_types(self):
        for message in ("daily wallpaper", "Spotlight refresh"):
            self.commit(message)
        git(self.source, "branch", "codex/verify-0.3.5")
        git(self.source, "tag", "-a", "v0.3.6", "-m", "release")
        git(self.source, "tag", "linux-appimage-r2")
        self.transfer()
        self.assertEqual(check.refs(self.a), check.refs(self.b))
        git(self.source, "branch", "-d", "codex/verify-0.3.5")
        git(self.source, "tag", "-d", "linux-appimage-r2")
        before = check.refs(self.b)
        self.transfer()
        self.assertEqual(before, check.refs(self.b))

    def test_divergent_main_prevents_any_write(self):
        old = self.commit("not on new branch")
        git(self.replica, "fetch", self.a, old + ":refs/heads/main")
        git(self.source, "switch", "-c", "replacement", "HEAD~1")
        self.commit("different history")
        git(self.source, "branch", "-m", "main", "old-main")
        git(self.source, "branch", "-m", "main")
        git(self.source, "tag", "v0.3.6")
        before = check.refs(self.b)
        with self.assertRaisesRegex(check.Conflict, "diverged"):
            self.transfer()
        self.assertEqual(before, check.refs(self.b))

    def test_conflicting_annotated_tag_aborts_before_push(self):
        self.commit("new")
        git(self.replica, "tag", "v2", "main")
        git(self.source, "tag", "-a", "v2", "-m", "different")
        before = check.refs(self.b)
        with self.assertRaisesRegex(check.Conflict, "tag"):
            self.transfer()
        self.assertEqual(before, check.refs(self.b))

    def test_fork_does_not_block_main_and_extra_refs_are_preserved(self):
        start = git(self.source, "rev-parse", "HEAD")
        git(self.source, "branch", "codex/experiment")
        tip = self.commit("advance")
        git(self.replica, "fetch", self.a, tip + ":refs/heads/codex/experiment")
        git(self.replica, "branch", "private-work", "main")
        self.transfer()
        after = check.refs(self.b)
        self.assertEqual(after[check.MAIN], tip)
        self.assertEqual(after["refs/heads/codex/experiment"], tip)
        self.assertEqual(after["refs/heads/private-work"], start)

    def test_mid_flight_commit_replans_before_push(self):
        self.commit("first")
        fetch = sync.fetch_snapshot
        once = [True]

        def race(*args):
            fetch(*args)
            if once:
                once.pop()
                self.commit("arrived during transfer")

        with patch.object(sync, "fetch_snapshot", side_effect=race), patch.object(sync, "push", wraps=sync.push) as writer:
            check.retry(self.transfer, delays=(0,))
            self.assertEqual(writer.call_count, 1)
        self.assertEqual(check.refs(self.a), check.refs(self.b))

    def test_push_ack_lost_does_not_repeat_a_confirmed_write(self):
        self.commit("accepted")
        real_push = sync.push

        def lose_ack(*args):
            real_push(*args)
            raise check.TemporaryError("lost acknowledgement")

        with patch.object(sync, "push", side_effect=lose_ack) as writer:
            check.retry(self.transfer, delays=(0,))
            self.assertEqual(writer.call_count, 1)
        self.assertEqual(check.refs(self.a), check.refs(self.b))

    def test_stale_public_reads_are_retried(self):
        original = check.refs(self.b)
        self.commit("changed")
        with patch.object(sync, "refs", return_value=original), patch.object(sync, "push") as writer:
            self.transfer()
            writer.assert_not_called()
        mirror_reads = [original, original, original]
        with patch.object(sync, "refs", side_effect=lambda u: mirror_reads.pop() if u == self.b and mirror_reads else check.refs(u)), \
                patch.object(sync, "push", wraps=sync.push) as writer:
            check.retry(self.transfer, delays=(0,))
            self.assertEqual(writer.call_count, 1)
        self.assertEqual(check.refs(self.a), check.refs(self.b))

    def test_outage_is_not_a_success_and_cannot_write(self):
        with patch.object(sync, "refs", side_effect=subprocess.TimeoutExpired("git", 45)) as lookup, \
                patch.object(sync, "push") as writer, redirect_stdout(StringIO()):
            with self.assertRaises(check.TemporaryError):
                check.retry(self.transfer, delays=(0, 0))
            self.assertEqual(lookup.call_count, 3)
            writer.assert_not_called()

    def test_probe_reports_bot_push_and_post_check_fails_if_missed(self):
        dest = self.source.parent / "output.txt"
        with patch.object(check, "GITHUB", self.a), patch.object(check, "GITCODE", self.b):
            check.check(dest)
            self.commit("bot")
            check.check(dest)
            self.assertEqual(dest.read_text().splitlines(), ["pending=false", "pending=true"])
            with self.assertRaises(check.TemporaryError):
                check.check()

    def test_credential_never_sent_to_another_destination(self):
        with self.assertRaises(check.Conflict), patch.object(sync, "git") as command:
            sync.push(self.replica, self.b, {}, "test-only")
        command.assert_not_called()

    def test_regular_push_fallback_only_for_atomic_capability(self):
        updates = {check.MAIN: "1"*40}
        with patch.object(sync, "git", side_effect=[check.AtomicUnsupported(), ""]) as gitcmd:
            sync.push(self.replica, self.b, updates, None)
        self.assertEqual(gitcmd.call_count, 2)
        second = gitcmd.call_args_list[-1].args
        self.assertEqual(second, ("push", "--porcelain", "--no-follow-tags", self.b, "1"*40 + ":" + check.MAIN))
        with self.assertRaises(check.TemporaryError), patch.object(sync, "git", side_effect=check.TemporaryError()) as gitcmd:
            sync.push(self.replica, self.b, updates, None)
        gitcmd.assert_called_once()


if __name__ == "__main__":
    unittest.main()
