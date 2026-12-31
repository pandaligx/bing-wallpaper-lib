#!/usr/bin/env bash
set -euo pipefail
[[ "$RUNNER_ENVIRONMENT" == github-hosted && "$RUNNER_OS" == Linux ]]
[[ $PREVIOUS_VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $TARGET_VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
destination=$(mktemp -d)
export XDG_CONFIG_HOME="$destination/config" XDG_DATA_HOME="$destination/data" XDG_CACHE_HOME="$destination/cache"
export XDG_CURRENT_DESKTOP=GNOME APPIMAGE_EXTRACT_AND_RUN=1 LANG=C.UTF-8
config="$XDG_CONFIG_HOME/BingWallpaperLib"
stage="$XDG_DATA_HOME/BingWallpaperLib/updates/$SITE/$TARGET_VERSION"
mkdir -p "$config"
icewm >"$destination/icewm.log" 2>&1 &
for i in {1..30}; do
  if xprop -root _NET_SUPPORTING_WM_CHECK | grep -q 'window id'; then break; fi
  sleep .2
done
case "$SITE" in
  GitCode) other=GitHub; repo=https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib; region=cn ;;
  GitHub) other=GitCode; repo=https://github.com/pandaligx/bing-wallpaper-lib; region=international ;;
  *) exit 2 ;;
esac
printf '%s' "$region" > "$config/update-region"
canonical=BingWallpaperLib-v${TARGET_VERSION}-linux-x86_64.AppImage
sha=$LINUX_SHA
echo "$SITE downloading the $PREVIOUS_VERSION predecessor"
download() { curl -fsSL --retry-all-errors --retry 3 --connect-timeout 20 --max-time 210 --proto '=https' --proto-redir '=https' "$1" -o "$2"; }
download "$repo/releases/download/v$PREVIOUS_VERSION/BingWallpaperLib-v${PREVIOUS_VERSION}-linux-x86_64.AppImage" "$destination/installed.AppImage"
echo "$PREVIOUS_LINUX_SHA  $destination/installed.AppImage" | sha256sum -c
chmod +x "$destination/installed.AppImage"
# No staged files are supplied. Both the signed manifest and AppImage must be
# downloaded by the unmodified predecessor using its own automatic-update code.
test ! -e "$stage"
setsid "$destination/installed.AppImage" >"$destination/old.log" 2>&1 &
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
echo "$MANIFEST_SHA  $stage/signed-release.json" | sha256sum -c
test ! -e "$XDG_DATA_HOME/BingWallpaperLib/updates/$other"
kill -TERM -- "-$old_pid" 2>/dev/null || true
wait "$old_pid" || true
if printf '0' | timeout 180 "$destination/installed.AppImage" --install-wallpaper-update "$TARGET_VERSION" >"$destination/cancel.log" 2>&1; then
  echo 'Cancellation was ignored'
  exit 1
fi
grep -Fx 'BING-WALLPAPER-STAGED' "$destination/cancel.log"
grep -q '^BING-WALLPAPER-ERROR ' "$destination/cancel.log"
echo "$PREVIOUS_LINUX_SHA  $destination/installed.AppImage" | sha256sum -c
echo "$sha  $stage/$canonical" | sha256sum -c
echo "$SITE cancellation kept the old program and verified download intact"
printf '1' | timeout 240 "$destination/installed.AppImage" --install-wallpaper-update "$TARGET_VERSION" >"$destination/installer.log"
grep -Fx 'BING-WALLPAPER-STAGED' "$destination/installer.log"
echo "$sha  $destination/installed.AppImage" | sha256sum -c
for i in {1..35}; do
  window=$(xdotool search --onlyvisible --name '必应每日壁纸库|Bing (Daily )?Wallpaper Library' 2>/dev/null | head -n1 || true)
  if [[ -n "$window" ]]; then
    sleep 5
    xwininfo -id "$window" >"$destination/window.txt"
    grep -F 'Map State: IsViewable' "$destination/window.txt"
    test "$(cat "$config/update-region")" = "$region"
    test ! -e "$config/last-update-error"
    echo "$sha  $destination/installed.AppImage" | sha256sum -c
    if compgen -G "$destination/.bing-wallpaper-upgrade-*" >/dev/null; then
      echo "Update staging directory was not reclaimed"
      exit 1
    fi
    mkdir -p evidence
    cp "$destination/window.txt" evidence/
    import -window root evidence/desktop.png
    echo "$SITE: production $PREVIOUS_VERSION authenticated and installed $TARGET_VERSION, and its new window opened"
    exit 0
  fi
  sleep 1
done
xwininfo -root -tree
ps -u "$USER" -o pid,comm | tail -70
exit 1
