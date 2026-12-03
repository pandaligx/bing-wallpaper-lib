#!/usr/bin/env bash
# Run inside the offline Ubuntu 22.04 X11 session created by the desktop workflow.
set -euo pipefail
image=$(realpath "$1")
source /etc/os-release
[[ "$ID" == ubuntu && "$VERSION_ID" == 22.04 && $(id -u) != 0 ]]
command -v xwininfo >/dev/null
[[ "$(ip -o link show | cut -d: -f2 | xargs)" == lo ]]
if ldconfig -p | grep -F 'libgtk-4.so.1' >/dev/null; then exit 1; fi
session=$(mktemp -d)
export XDG_CONFIG_HOME="$session/config" XDG_DATA_HOME="$session/data" XDG_CACHE_HOME="$session/cache"
export APPIMAGE_EXTRACT_AND_RUN=1 BING_WALLPAPER_CONFIRM_WINDOW=1
if [[ $# -gt 1 ]]; then
  mkdir -p "$XDG_CONFIG_HOME/BingWallpaperLib"
  printf '%s\n' '{"language":"english","theme_preference":"light","auto_update_enabled":false}' > "$XDG_CONFIG_HOME/BingWallpaperLib/settings.json"
fi
"$image" > "$session/window.log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; rm -rf -- "$session"' EXIT
for i in {1..75}; do
  if grep -Fq 'BING-WALLPAPER-WINDOW-READY' "$session/window.log" && xwininfo -root -tree | grep -F '必应每日壁纸库' >/dev/null; then
    sleep 3
    kill -0 "$pid"
    echo "PASS: Ubuntu 22.04, no host GTK 4, no network, mapped application window"
    if [[ $# -gt 1 ]]; then
      /usr/bin/python3 scripts/test-offline-spotlight.py "$2"
    fi
    exit 0
  fi
  kill -0 "$pid" 2>/dev/null || break
  sleep 1
done
cat "$session/window.log" >&2
exit 1
