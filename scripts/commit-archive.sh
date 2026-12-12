#!/usr/bin/env bash
# One clean Actions checkout per run. Never stage the downloaded originals.
set -euo pipefail
case "$1" in
  bing)
    message="sync wallpaper archive"
    git add -- assets/data/zxyongyo-bing-wallpaper.json
    ;;
  microsoft|history|cards)
    message="sync Windows Spotlight gallery ($1)"
    git add -- assets/data/windows-spotlight.json \
      assets/data/windows-spotlight-history.json \
      assets/data/windows-spotlight-history-2024.json \
      assets/data/windows-spotlight-supplement.json \
      ':(glob)assets/data/spotlight-cards/*.bin' \
      ':(glob)assets/data/spotlight-cards/*.tiny' \
      desktop/ext/wallpaper-native/spotlight-bytes.tsv
    ;;
  *) echo "::error::Unknown archive source"; exit 1 ;;
esac

report() {
  echo "$1" | tee -a "$GITHUB_STEP_SUMMARY"
}

if git diff --cached --quiet; then
  report "No archive changes."
  exit 0
fi
git diff --cached --check
git diff --cached --stat
if [[ "$GITHUB_REF" != "refs/heads/$DEFAULT_BRANCH" ]]; then
  report "Dry run completed. Only the default branch can publish archives."
  exit 0
fi

git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
git commit -m "chore: $message"
branch="refs/heads/$DEFAULT_BRANCH"
for attempt in 1 2 3 4; do
  if git fetch --quiet --no-tags origin "$branch"; then
    if git merge-base --is-ancestor HEAD FETCH_HEAD; then
      report "Already published $(git rev-parse HEAD)."
      exit 0
    fi
    if (( attempt == 4 )); then break; fi
    # Never rebase a verified index over another edit to the same gallery.
    if ! git merge-base --is-ancestor HEAD^ FETCH_HEAD ||
       ! git diff --quiet HEAD^ FETCH_HEAD -- assets/data desktop/ext/wallpaper-native/spotlight-bytes.tsv; then
      echo "::error::Archive changed upstream during verification. Retry with a fresh checkout."
      exit 1
    fi
    git rebase FETCH_HEAD
    if git push origin "HEAD:$branch"; then
      report "Published $(git rev-parse HEAD)."
      exit 0
    fi
  fi
  if (( attempt < 4 )); then sleep "$((attempt * 3))"; fi
done
echo "::error::Could not confirm the archive push after retries."
exit 1
