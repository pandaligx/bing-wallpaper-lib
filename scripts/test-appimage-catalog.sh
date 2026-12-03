#!/usr/bin/env bash
# Start the exact package offline in Ubuntu 22.04 with no system GTK 4.
set -euo pipefail
image=$(realpath "$1")
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
cat > "$root/Dockerfile" <<'DOCKER'
FROM ubuntu:22.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends xvfb xauth x11-utils dbus-x11 && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home tester
USER tester
DOCKER
tag="bing-appimage-jammy:${GITHUB_RUN_ID:-local}"
docker build -q -t "$tag" "$root" >/dev/null
docker run --rm --network none -i -v "$image:/tmp/Wallpaper.AppImage:ro" \
  -e APPIMAGE_EXTRACT_AND_RUN=1 -e BING_WALLPAPER_CONFIRM_WINDOW=1 \
  "$tag" xvfb-run -a dbus-run-session -- bash -se <<'TEST'
set -eu
if ldconfig -p | grep -F 'libgtk-4.so.1'; then exit 1; fi
/tmp/Wallpaper.AppImage > /tmp/window.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
for i in {1..75}; do
  if grep -Fq 'BING-WALLPAPER-WINDOW-READY' /tmp/window.log && xwininfo -root -tree | grep -F '必应每日壁纸库' >/dev/null; then
    sleep 3
    kill -0 "$pid"
    echo "PASS: Ubuntu 22.04, no host GTK 4, no network, mapped application window"
    exit 0
  fi
  kill -0 "$pid" 2>/dev/null || break
  sleep 1
done
cat /tmp/window.log >&2
exit 1
TEST
