#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
pnpm -C "$root/glass" install --frozen-lockfile --ignore-scripts
pnpm -C "$root/glass" run build
export BING_WALLPAPER_REQUIRE_GLASS=1
cd "$root/desktop"
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-"$root/target/nsh-cargo"}
out="$root/target/nsh-release"
mkdir -p "$out"
version=$(node -p "require('./nsh.json').version")
manifest=ext/wallpaper-native/Cargo.toml
[[ "$1" == linux ]]
cargo build --locked --release --manifest-path "$manifest" --bin bing-wallpaper-task
export BING_WALLPAPER_TASK="$CARGO_TARGET_DIR/release/bing-wallpaper-task"
export BING_APPIMAGETOOL=${NSH_APPIMAGETOOL:-$(command -v appimagetool)}
NSH_APPIMAGETOOL="$root/scripts/nsh-appimagetool.sh" nsh package --target linux --format appimage
# NSH 0.11.1 builds its packaged GUI in the fat-LTO Cargo profile named runner.
# The separate scheduled task still uses release and does not link GTK.
gtk_deps=$(find "$CARGO_TARGET_DIR" "$root/desktop/.nsh" -type f -path '*/runner/*' -name 'nsh_platform_linux-*.d' \
  -exec grep -Fq '/linux/nsh-platform-linux/src/image.rs' {} \; -print)
if [[ -z "$gtk_deps" ]]; then
  echo 'AppImage did not build with the project GTK image callback fix' >&2
  exit 1
fi
cp .nsh/out/BingWallpaperLib-x86_64.AppImage "$out/BingWallpaperLib-v$version-linux-x86_64.AppImage"
