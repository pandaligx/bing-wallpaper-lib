#!/usr/bin/env bash
# NSH 0.8.0 invokes appimagetool --no-appstream APPDIR IMAGE after assembling APPDIR.
set -euo pipefail
[[ $# -eq 3 && "$1" == "--no-appstream" && -f "$2/AppRun" ]]
appdir=$2
install -Dm755 "$BING_WALLPAPER_TASK" "$appdir/usr/libexec/bing-wallpaper-task"
bash "$(dirname "$0")/bundle-appimage-runtime.sh" "$appdir"
# Even the English interface displays Chinese titles from the Bing archive.
font_root=${BING_NOTO_CJK_ROOT:-/}
resources="$appdir/usr/share/bing-wallpaper"
install -Dm644 "$font_root/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc" "$resources/fonts/NotoSansCJK-Regular.ttc"
install -Dm644 "$font_root/usr/share/doc/fonts-noto-cjk/copyright" "$resources/licenses/fonts-noto-cjk"
cat > "$resources/fonts.conf" <<'FONTCONFIG'
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
  <dir prefix="relative">fonts</dir>
</fontconfig>
FONTCONFIG
cat > "$appdir/AppRun" <<'RUN'
#!/bin/sh
dir=$(dirname "$(readlink -f "$0")")
app="$dir/usr/lib/cn.lgxng.bingwallpaperlib"
case "${1:-}" in
  --daily-wallpaper|--scheduled-wallpaper|--install-wallpaper-update) program="$dir/usr/libexec/bing-wallpaper-task" ;;
  *) export FONTCONFIG_FILE="$dir/usr/share/bing-wallpaper/fonts.conf"
     export XDG_DATA_DIRS="$dir/usr/share:${XDG_DATA_DIRS:-/usr/local/share:/usr/share}"
     program="$app/BingWallpaperLib" ;;
esac
# Scope the private libraries to this process. System tools launched by the
# wallpaper and settings actions must still resolve libraries from the host.
exec "$app/ld-linux-x86-64.so.2" --library-path "$app/runtime" "$program" "$@"
RUN
# The AppImage extractor can create its staging directories with mode 0700.
find "$appdir" -type d -exec chmod a+rx {} +
exec "$BING_APPIMAGETOOL" "$@"
