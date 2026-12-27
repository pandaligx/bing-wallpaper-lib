"""Compare public source refs without credentials. No history rewrites or deletions."""
import argparse
import os
from pathlib import Path
import re
import subprocess
import sys
import time

GITHUB = "https://github.com/pandaligx/bing-wallpaper-lib.git"
GITCODE = "https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib.git"
MAIN = "refs/heads/main"
HEADS = "refs/heads/"
TAGS = "refs/tags/"


class Conflict(Exception):
    """The owner must resolve a divergence. Retrying cannot fix it."""


class TemporaryError(Exception):
    """A remote changed or was unreachable. Read the public refs again."""


def git(*args, cwd=None, timeout=60, extra_env=None):
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", LC_ALL="C")
    env.pop("GITCODE_TOKEN", None)
    if extra_env:
        env.update(extra_env)
    result = subprocess.run(
        ["git", "--no-replace-objects", "-c", "credential.helper=",
         "-c", "http.followRedirects=false", *args],
        timeout=timeout, capture_output=True, cwd=cwd, env=env,
    )
    if result.returncode:
        # Never copy remote error text, credentials or signed URLs into CI logs.
        if b"does not support --atomic" in result.stderr and args[0] == "push":
            raise AtomicUnsupported
        raise TemporaryError(f"git {args[0]} failed (exit {result.returncode})")
    return result.stdout.decode("utf-8")


class AtomicUnsupported(Exception):
    pass


def refs(url):
    raw = git("ls-remote", "--refs", url, HEADS + "*", TAGS + "*")
    entries = {}
    for line in raw.splitlines():
        oid, sep, name = line.partition("\t")
        if (not sep or not re.fullmatch(r"[0-9a-f]{40}", oid)
                or not name.startswith((HEADS, TAGS)) or name in entries):
            raise TemporaryError("Invalid public ref response")
        entries[name] = oid
    if MAIN not in entries or not any(r.startswith(TAGS) for r in entries):
        raise TemporaryError("Missing main or tag list, refusing to write")
    return entries


def pending(source, replica):
    # Deleting a ref on GitHub never deletes the GitCode copy.
    if any(k.startswith(TAGS) and replica[k] != source[k] for k in source.keys() & replica.keys()):
        raise Conflict("A GitCode tag points to a different object. No tags were replaced.")
    return {k: v for k, v in source.items() if replica.get(k) != v}


def report(source, replica, changes):
    count = sum(r.startswith(TAGS) for r in source)
    print(f"Main GitHub {source[MAIN]}, GitCode {replica[MAIN]}. "
          f"Checked {len(source)-count} branches and {count} tags. "
          f"{len(changes)} pending, {len(replica.keys()-source.keys())} GitCode-only refs retained.",
          flush=True)


def retry(action, delays=(5, 15, 30, 60)):
    for delay in (*delays, None):
        try:
            return action()
        except (TemporaryError, subprocess.TimeoutExpired, OSError) as exc:
            if delay is None:
                raise TemporaryError("Retry budget exhausted. Check service availability and mirror write access.") from exc
            reason = str(exc) if isinstance(exc, TemporaryError) else type(exc).__name__
            print(f"{reason}. Reading both remotes again in {delay}s.", flush=True)
            time.sleep(delay)


def check(output_file=None):
    source, replica = refs(GITHUB), refs(GITCODE)
    changes = pending(source, replica)
    report(source, replica, changes)
    if output_file:
        with Path(output_file).open("a", encoding="utf-8") as out:
            print("pending=" + str(bool(changes)).lower(), file=out)
    elif changes:
        # The transport reports protected divergent development branches individually.
        # A delayed main, a missing branch or an absent release tag always fails verification.
        if any(r == MAIN or r.startswith(TAGS) or r not in replica for r in changes):
            raise TemporaryError("Public main, tags or new branches are still behind")
        print("::warning::Development branches differ. Check the transfer run for protected forks.")


def run(action):
    try:
        retry(action)
    except (Conflict, TemporaryError) as exc:
        print(f"::error::{exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--probe", action="store_true", help="Write pending status to GitHub Actions")
    options = parser.parse_args()
    output = os.environ["GITHUB_OUTPUT"] if options.probe else None
    raise SystemExit(run(lambda: check(output)))
