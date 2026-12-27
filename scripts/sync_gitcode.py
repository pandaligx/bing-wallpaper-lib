"""Publish the public GitHub refs to GitCode, using ordinary, fast-forward-only pushes."""
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from check_gitcode_mirror import (
    AtomicUnsupported, Conflict, GITCODE, GITHUB, HEADS, MAIN, TAGS,
    TemporaryError, git, pending, refs, report, run,
)

PUSH = "https://gcw_qWIjmve7@gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib.git"


def fetch_snapshot(repo, upstream, updates):
    # A fresh bare repo contains only Git objects. No upstream files are checked out or run.
    git("init", "--bare", "-q", cwd=repo)
    names = sorted(updates)
    git("fetch", "--quiet", "--no-tags", "--no-recurse-submodules", upstream,
        *(f"{name}:refs/snapshot/{name}" for name in names), cwd=repo, timeout=300)
    fetched = git("for-each-ref", "--format=%(objectname) %(refname)", "refs/snapshot", cwd=repo)
    actual = {}
    for line in fetched.splitlines():
        oid, name = line.split(" ", 1)
        actual[name.removeprefix("refs/snapshot/")] = oid
    if actual != updates:
        raise TemporaryError("GitHub changed during fetch")


def is_ancestor(repo, old, new):
    # Absence of the old commit from a full, non-shallow source history also means divergence.
    for args in (("cat-file", "-e", old + "^{commit}"), ("merge-base", "--is-ancestor", old, new)):
        rc = subprocess.run(["git", "--no-replace-objects", *args], cwd=repo,
                            capture_output=True, timeout=60).returncode
        if rc == 1 or (rc == 128 and args[0] == "cat-file"):
            return False
        if rc:
            raise TemporaryError("Could not validate commit ancestry")
    return True


def push(repo, destination, updates, token):
    env = {}
    if token:
        if destination != GITCODE:
            raise Conflict("Unexpected mirror destination")
        helper = repo.parent / "gitcode-askpass"
        # Only the GitCode HTTPS password prompt can request this job-scoped credential.
        helper.write_text("""#!/bin/sh
case "$1" in
  "Password for 'https://gcw_qWIjmve7@gitcode.com'"*) printf '%s\\n' "$GITCODE_TOKEN" ;;
  *) exit 1 ;;
esac
""", encoding="utf-8")
        helper.chmod(0o700)
        env = {"GIT_ASKPASS": str(helper), "GITCODE_TOKEN": token}
        destination = PUSH
    # No implicit refs, deletions, pruning, '+' refspecs or forced updates.
    specs = [f"{oid}:{name}" for name, oid in sorted(updates.items())]
    options = dict(cwd=repo, timeout=300, extra_env=env)
    try:
        git("push", "--atomic", "--porcelain", "--no-follow-tags", destination, *specs, **options)
    except AtomicUnsupported:
        # Only for servers without atomic push. Each update still uses normal Git conflict checks.
        print("Server lacks atomic push support. Verifying every ref after regular push.")
        git("push", "--porcelain", "--no-follow-tags", destination, *specs, **options)


def synchronize(upstream, destination, token=None):
    source, replica = refs(upstream), refs(destination)
    updates = pending(source, replica)
    report(source, replica, updates)
    if not updates:
        return
    skipped = set()
    with TemporaryDirectory(prefix="gitcode-forward-") as temp:
        repo = Path(temp) / "objects"
        repo.mkdir()
        fetch_snapshot(repo, upstream, updates)
        for ref, oid in updates.items():
            if ref.startswith(HEADS) and ref in replica and not is_ancestor(repo, replica[ref], oid):
                if ref == MAIN:
                    raise Conflict("GitCode main diverged from GitHub. No refs were pushed.")
                skipped.add(ref)
        if skipped:
            print(f"::warning::Preserved {len(skipped)} divergent non-main branch(es).")
        safe = {k: v for k, v in updates.items() if k not in skipped}
        if safe:
            if refs(upstream) != source or refs(destination) != replica:
                raise TemporaryError("Refs changed before push")
            push(repo, destination, safe, token)
    # Always re-read anonymously. This also covers a new commit arriving while the push ran.
    published, current = refs(destination), refs(upstream)
    if current != source or pending(current, published).keys() - skipped:
        raise TemporaryError("Not all source changes are public yet")
    if any(published.get(k) != replica[k] for k in skipped):
        raise TemporaryError("A protected branch changed during verification")
    print(f"Verified public main {published[MAIN]}, {sum(k.startswith(TAGS) for k in current)} "
          f"tags, {len(safe)} updates, {len(skipped)} protected branches.")


if __name__ == "__main__":
    # Credentials stay on the protected worker. No CLI inputs control either remote.
    credential = os.environ.pop("GITCODE_TOKEN", "")
    if not credential:
        raise SystemExit("Missing GitCode write credential in desktop-release")
    raise SystemExit(run(lambda: synchronize(GITHUB, GITCODE, credential)))
