#!/usr/bin/env bash
set -euo pipefail
destination=$(mktemp -d)
export XDG_CONFIG_HOME="$destination/config" XDG_DATA_HOME="$destination/data" XDG_CACHE_HOME="$destination/cache"
export XDG_CURRENT_DESKTOP=GNOME APPIMAGE_EXTRACT_AND_RUN=1 LANG=C.UTF-8
config="$XDG_CONFIG_HOME/BingWallpaperLib"
stage="$XDG_DATA_HOME/BingWallpaperLib/updates/$SITE/0.3.3"
mkdir -p "$config" "$stage"
icewm >"$destination/icewm.log" 2>&1 &
for i in {1..30}; do
  if xprop -root _NET_SUPPORTING_WM_CHECK | grep -q 'window id'; then break; fi
  sleep .2
done
case "$SITE" in
  GitCode) api=https://api.gitcode.com/api/v5/repos/gcw_qWIjmve7/bing-wallpaper-lib; region=cn ;;
  GitHub) api=https://api.github.com/repos/pandaligx/bing-wallpaper-lib; region=international ;;
  *) exit 2 ;;
esac
printf '%s' "$region" > "$config/update-region"
canonical=BingWallpaperLib-v0.3.3-linux-x86_64.AppImage
sha=11b2d591607dcbbf4f45eef0c6e20f91a5d037091da2c07e933a7c05c87c453d
download() { curl -fsSL --retry 3 --max-time 150 --proto '=https' --proto-redir '=https' "$1" -o "$2"; }
release="$destination/release.json"
for i in {1..45}; do
  download "$api/releases?per_page=50" "$destination/index"
  jq '[.[]|select((.draft|not) and (.prerelease|not)) | select(.tag_name|test("^v[0-9]+\\.[0-9]+\\.[0-9]+$"))]|sort_by(.tag_name|ltrimstr("v")|split(".")|map(tonumber))|last' "$destination/index" > "$release"
  jq -e '.tag_name=="v0.3.3"' "$release" >/dev/null
  url=$(jq -er '[.assets[]|select(.name=="signed-release.json")]|select(length==1)|.[0].browser_download_url' "$release")
  if download "$url" "$stage/signed-release.json" && jq -r '.payload | @base64d | fromjson | .artifacts[] | select(.os=="linux") | .sha256' "$stage/signed-release.json" | grep -qx "$sha"; then break; fi
  sleep 35
done
linux_url=$(jq -er --arg n "$canonical" '[.assets[]|select(.name==$n)]|select(length==1)|.[0].browser_download_url' "$release")
download "$linux_url" "$stage/$canonical"
echo "$sha  $stage/$canonical" | sha256sum -c
download "https://github.com/pandaligx/bing-wallpaper-lib/releases/download/v0.3.2/BingWallpaperLib-v0.3.2-linux-x86_64.AppImage" "$destination/installed.AppImage"
echo "d583841a037b6508b1b4679af28a1181ba8001965b17827402f4b995779cdc61  $destination/installed.AppImage" | sha256sum -c
chmod +x "$destination/installed.AppImage"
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
