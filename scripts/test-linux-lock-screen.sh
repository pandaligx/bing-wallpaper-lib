#!/usr/bin/env bash
set -euo pipefail
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
export XDG_CONFIG_HOME="$root/profile" XDG_CACHE_HOME="$root/profile" XDG_DATA_HOME="$root/profile"
export BING_WALLPAPER_TEST_PROFILE="$root/profile" XDG_CURRENT_DESKTOP=KDE
reader=$(command -v kreadconfig6 || command -v kreadconfig5)
writer=$(command -v kwriteconfig6 || command -v kwriteconfig5)
"$reader" --help >/dev/null
"$writer" --help >/dev/null
data="$root/profile/BingWallpaperLib"
mkdir -p "$data/Wallpapers"
cp scripts/fixtures/appearance/snow.jpg "$data/Wallpapers/Library snow.jpg"
echo '{"language":"english","auto_update_enabled":false}' > "$data/settings.json"
printf '[Wallpaper]\nImage=desktop-original\n' > "$root/profile/plasma-org.kde.plasma.desktop-appletsrc"
nsh test desktop/App.tsx <<'JS'
await app.setViewport(1100,800);
await app.waitFor("latest-photo");
await app.press("nav-local");
await app.waitFor("lock-local-Library snow.jpg");
await app.press("lock-local-Library snow.jpg");
await app.waitFor("Lock screen updated");
JS
[[ $("$reader" --file kscreenlockerrc --group Greeter --key WallpaperPlugin) == org.kde.image ]]
image=$("$reader" --file kscreenlockerrc --group Greeter --group Wallpaper --group org.kde.image --group General --key Image)
[[ $image == "file://$data/Wallpapers/Library%20snow.jpg" ]]
grep -Fxq 'Image=desktop-original' "$root/profile/plasma-org.kde.plasma.desktop-appletsrc"
echo "PASS KDE lock-screen file, photo URI and independent desktop setting"
