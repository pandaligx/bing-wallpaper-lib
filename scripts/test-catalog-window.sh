#!/usr/bin/env bash
# Run as a desktop user inside the catalog-sized Xvfb display.
set -euo pipefail
image=$(realpath "$1")
evidence=$(realpath -m "$2")
mkdir -p "$evidence"
export LANG=C.UTF-8 WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1
unset APPIMAGE_EXTRACT_AND_RUN
icewm >"$evidence/icewm.log" 2>&1 &
wm=$!
app=''
trap '[[ -z "$app" ]] || kill "$app" 2>/dev/null || true; kill "$wm" 2>/dev/null || true' EXIT
for i in {1..30}; do xprop -root _NET_SUPPORTING_WM_CHECK | grep -q 'window id' && break; sleep .2; done
firejail --quiet --noprofile --net=none ip -brief link >"$evidence/interfaces.txt"
grep -Eq '^lo[[:space:]]' "$evidence/interfaces.txt"
if grep -Ev '^lo[[:space:]]|^$' "$evidence/interfaces.txt"; then exit 1; fi
firejail --quiet --noprofile --net=none --appimage "$image" >"$evidence/startup.log" 2>&1 &
app=$!
for i in {1..45}; do
  kill -0 "$app" 2>/dev/null || break
  window=$(xdotool search --onlyvisible --name '^必应每日壁纸库$' 2>/dev/null | head -n 1 || :)
  if [[ -n "$window" ]]; then
    sleep 8
    kill -0 "$app" 2>/dev/null || break
    xwininfo -id "$window" >"$evidence/window.txt"
    grep -q 'Map State: IsViewable' "$evidence/window.txt"
    import -window root "$evidence/desktop.png"
    echo "PASS: offline AppImage mapped window $window and survived the first frames"
    exit 0
  fi
  sleep 1
done
cat "$evidence/startup.log" >&2
exit 1
