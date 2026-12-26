#!/usr/bin/env bash
# NSH 0.11.1 invokes appimagetool --no-appstream APPDIR IMAGE after assembling APPDIR.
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
install -m755 "$(dirname "$0")/linux-AppRun" "$appdir/AppRun"
# The AppImage extractor can create its staging directories with mode 0700.
find "$appdir" -type d -exec chmod a+rx {} +
exec "$BING_APPIMAGETOOL" "$@"
