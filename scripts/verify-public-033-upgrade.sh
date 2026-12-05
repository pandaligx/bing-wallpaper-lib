#!/usr/bin/env bash
set -euo pipefail
destination=$(mktemp -d)
export XDG_CONFIG_HOME="$destination/config" XDG_DATA_HOME="$destination/data" XDG_CACHE_HOME="$destination/cache"
export XDG_CURRENT_DESKTOP=GNOME APPIMAGE_EXTRACT_AND_RUN=1 LANG=C.UTF-8
config="$XDG_CONFIG_HOME/BingWallpaperLib"
stage="$XDG_DATA_HOME/BingWallpaperLib/updates/$SITE/0.3.3"
mkdir -p "$config"
icewm >"$destination/icewm.log" 2>&1 &
for i in {1..30}; do
  if xprop -root _NET_SUPPORTING_WM_CHECK | grep -q 'window id'; then break; fi
  sleep .2
done
case "$SITE" in
  GitCode) repo=https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib; region=cn ;;
  GitHub) repo=https://github.com/pandaligx/bing-wallpaper-lib; region=international ;;
  *) exit 2 ;;
esac
printf '%s' "$region" > "$config/update-region"
canonical=BingWallpaperLib-v0.3.3-linux-x86_64.AppImage
sha=11b2d591607dcbbf4f45eef0c6e20f91a5d037091da2c07e933a7c05c87c453d
download() { curl -fsSL --retry-all-errors --retry 3 --max-time 150 --proto '=https' --proto-redir '=https' "$1" -o "$2"; }
download "$repo/releases/download/v0.3.2/BingWallpaperLib-v0.3.2-linux-x86_64.AppImage" "$destination/installed.AppImage"
echo "d583841a037b6508b1b4679af28a1181ba8001965b17827402f4b995779cdc61  $destination/installed.AppImage" | sha256sum -c
chmod +x "$destination/installed.AppImage"
# No staged files are supplied. Both the signed manifest and AppImage must be
# downloaded by the unmodified desktop 0.3.2 automatic-update code.
test ! -e "$stage"
setsid env GDK_DEBUG=gl-egl "$destination/installed.AppImage" >"$destination/old.log" 2>&1 &
old_pid=$!
for i in {1..180}; do
  if [[ -f "$stage/$canonical" ]]; then break; fi
  if ! kill -0 "$old_pid" 2>/dev/null; then break; fi
  sleep 2
done
if [[ ! -f "$stage/$canonical" ]]; then
  tail -30 "$destination/old.log"
  find "$destination" -name diagnostics.log -exec tail -10 {} \;
  exit 1
fi
echo "$sha  $stage/$canonical" | sha256sum -c
echo "76269fbbae53cab7783917b8e4cd1c238c0569821914e28f3aae443746963dde  $stage/signed-release.json" | sha256sum -c
kill -TERM -- "-$old_pid" 2>/dev/null || true
wait "$old_pid" || true
printf '1' | timeout 240 "$destination/installed.AppImage" --install-wallpaper-update 0.3.3 >"$destination/installer.log"
grep -Fx 'BING-WALLPAPER-STAGED' "$destination/installer.log"
echo "$sha  $destination/installed.AppImage" | sha256sum -c
for i in {1..35}; do
  window=$(xdotool search --onlyvisible --name '必应每日壁纸库|Bing (Daily )?Wallpaper Library' 2>/dev/null | head -n1 || true)
  if [[ -n "$window" ]]; then
    sleep 5
    xwininfo -id "$window" >"$destination/window.txt"
    grep -F 'Map State: IsViewable' "$destination/window.txt"
    mkdir -p evidence
    cp "$destination/window.txt" evidence/
    import -window root evidence/desktop.png
    echo "$SITE: production 0.3.2 authenticated and installed the catalog AppImage, and its new window opened"
    exit 0
  fi
  sleep 1
done
xwininfo -root -tree
ps -u "$USER" -o pid,comm | tail -70
exit 1
