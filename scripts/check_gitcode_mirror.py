"""Read-only check of the public GitCode Pull mirror, independent of image collection."""
import argparse
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
import time

GITHUB = "https://github.com/pandaligx/bing-wallpaper-lib.git"
GITCODE = "https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib.git"
MAIN = "refs/heads/main"
MAX_LAG = 24 * 60 * 60  # One full daily history refresh.


def git(*args, cwd=None, timeout=45):
    return subprocess.check_output(["git", *args], cwd=cwd, timeout=timeout, encoding="utf-8")


def refs(site):
    output = git("ls-remote", "--refs", site, MAIN, "refs/tags/v*")
    result = {}
    for line in output.splitlines():
        sha, name = line.split("\t")
        if not re.fullmatch("[0-9a-f]{40}", sha):
            raise ValueError("Invalid remote hash")
        result[name] = sha
    if MAIN not in result or len(result) < 2:
        raise ValueError("The public main branch or version tags are missing.")
    return result


def outstanding(origin, tip, mirror):
    # Only fetch GitHub commit metadata when the public mirror is behind.
    with TemporaryDirectory() as tmp:
        git("init", "-q", "--bare", cwd=tmp)
        git("fetch", "-q", "--no-tags", "--filter=tree:0", origin, MAIN, cwd=tmp, timeout=120)
        # Do not try to lazy-fetch an unknown GitCode SHA into the partial clone.
        history = git("rev-list", tip, cwd=tmp).splitlines()
        if mirror not in history:
            raise ValueError("GitCode main is not an ancestor of GitHub main.")
        stamps = git("log", "--first-parent", "--format=%ct", f"{mirror}..{tip}", cwd=tmp).splitlines()
        return len(stamps), int(stamps[-1])


def compare(origin, replica, *, scheduled=False):
    mirror, source = refs(replica), refs(origin)
    tip, copy = source.pop(MAIN), mirror.pop(MAIN)
    details = f"GitHub {tip}, GitCode {copy}."
    if source != mirror:
        count = sum(source.get(k) != mirror.get(k) for k in source.keys() | mirror.keys())
        return "error", f"{details} {count} version tags missing or different."
    if tip == copy:
        return "ok", f"Public main {tip} and {len(source)} version tags match."
    if not scheduled:
        return "error", f"{details} Waiting for exact parity."
    count, oldest = outstanding(origin, tip, copy)
    lag = max(0, int(time.time()) - oldest)
    state = "warning" if lag < MAX_LAG else "error"
    return state, (f"{details} {count} pending main commits, oldest {lag // 60} min. "
                   "Check Repository mirroring > Pull in GitCode if this persists.")


def check(*, scheduled, wait):
    deadline = time.monotonic() + wait
    while True:
        try:
            state, message = compare(GITHUB, GITCODE, scheduled=scheduled)
        except (OSError, subprocess.SubprocessError, ValueError) as exc:
            state = "error"
            message = str(exc) if isinstance(exc, ValueError) else f"Public Git lookup failed ({type(exc).__name__})."
        if state != "error" or time.monotonic() >= deadline:
            if summary := os.getenv("GITHUB_STEP_SUMMARY"):
                with Path(summary).open("a", encoding="utf-8") as out:
                    out.write(message + "\n")
            print(message if state == "ok" else f"::{state}::{message}")
            return state != "error"
        print(message, flush=True)
        time.sleep(min(15 if scheduled else 120, max(0, deadline - time.monotonic())))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scheduled", action="store_true")
    parser.add_argument("--wait", type=int, default=0, help="Maximum seconds to wait for exact refs")
    args = parser.parse_args()
    raise SystemExit(0 if check(scheduled=args.scheduled, wait=args.wait) else 1)
