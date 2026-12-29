#!/usr/bin/env bash
# Stage the ELF dependencies of this specific native GUI and its scheduled worker.
set -euo pipefail
export LC_ALL=C
appdir=$(realpath "$1")
app="$appdir/usr/lib/cn.lgxng.bingwallpaperlib"
worker="$appdir/usr/libexec/bing-wallpaper-task"
node "$(dirname "$0")/check-desktop-sqlite.mjs" "$app/BingWallpaperLib" "$worker"
libs="$app/runtime"
licenses="$appdir/usr/share/bing-wallpaper/licenses/runtime"
mkdir -p "$libs" "$licenses"

loader=$(readelf -lW "$app/BingWallpaperLib" | sed -n 's/.*interpreter: \([^]]*\)\].*/\1/p')
[[ -f "$loader" && ${loader##*/} == ld-linux-x86-64.so.2 ]]
# NSH looks for nsh/bundle.nshc next to /proc/self/exe. When invoked via the
# dynamic linker, Linux makes the linker itself /proc/self/exe.
install -m755 "$loader" "$app/${loader##*/}"
dependencies=$(ldd "$app/BingWallpaperLib" && ldd "$worker")
if grep -Fq 'not found' <<< "$dependencies"; then
  echo "$dependencies" >&2
  exit 1
fi
declare -A packages=()
while read -r soname path; do
  install -m644 "$path" "$libs/$soname"
  resolved=$(realpath "$path")
  owner=$(dpkg-query -S "$resolved" 2>/dev/null || dpkg-query -S "${resolved#/usr}" 2>/dev/null)
  packages["${owner%%:*}"]=1
done < <(awk '$2=="=>" && $3 ~ /^\// {print $1, $3}' <<< "$dependencies" | sort -u)
[[ -s "$libs/libgtk-4.so.1" && -s "$libs/libc.so.6" ]]
for package in "${!packages[@]}"; do
  install -m644 "/usr/share/doc/$package/copyright" "$licenses/$package"
done
schemas="$appdir/usr/share/glib-2.0/schemas"
mkdir -p "$schemas"
cp /usr/share/glib-2.0/schemas/org.gtk.*.gschema.xml "$schemas/"
glib-compile-schemas --strict "$schemas"
