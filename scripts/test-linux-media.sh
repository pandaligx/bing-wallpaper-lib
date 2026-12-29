#!/usr/bin/env bash
# Only touches a disposable GitHub runner. The release AppImage does not
# bundle mpv, xwinwrap, FFmpeg, or a diagnostic runtime.
set -euo pipefail
[[ "${RUNNER_ENVIRONMENT:-}" == github-hosted && -n "${RUNNER_TEMP:-}" ]]
work=$(mktemp -d "$RUNNER_TEMP/native-provider.XXXXXX")
manifest="$PWD/desktop/ext/wallpaper-native/Cargo.toml"
export BING_WALLPAPER_TEST_PROFILE="$work/profile"
test_case() {
  local name=$1
  cargo test --manifest-path "$manifest" --locked --lib -- --ignored --exact "$name" --nocapture | tee "$work/case.log"
  grep -Fq 'test result: ok. 1 passed; 0 failed' "$work/case.log"
}

# Perform a real failed settings write on a separate tiny filesystem without
# filling the runner's normal disk or changing the release settings.
export BWL_FULL_DISK_TEST="$work/full"
mkdir "$BWL_FULL_DISK_TEST"
sudo mount -t tmpfs -o size=1m,mode=0700,uid="$(id -u)",nodev,nosuid,noexec tmpfs "$BWL_FULL_DISK_TEST"
trap 'sudo umount "$BWL_FULL_DISK_TEST"' EXIT
test_case preferences::tests::out_of_space_does_not_truncate_existing_settings
sudo umount "$BWL_FULL_DISK_TEST"
trap - EXIT

sudo apt-get install -y --no-install-recommends mpv ffmpeg libx11-dev libxext-dev libxrender-dev xvfb xauth
revision=391519d3bb53e981218de41a37d1f0f95aef3d17
git init --quiet "$work/provider"
git -C "$work/provider" fetch --depth=1 https://github.com/mmhobi7/xwinwrap.git "$revision"
[[ "$(git -C "$work/provider" rev-parse FETCH_HEAD)" == "$revision" ]]
git -C "$work/provider" show "$revision:xwinwrap.c" > "$work/xwinwrap.c"
cc -O2 "$work/xwinwrap.c" -o "$work/xwinwrap" -lX11 -lXext -lXrender
sudo install -m 755 "$work/xwinwrap" /usr/local/bin/xwinwrap
export BWL_MOTION_X11_TEST="$work/silent video.mp4"
ffmpeg -v error -f lavfi -i 'testsrc2=s=640x360:r=24' -t 8 -pix_fmt yuv420p -c:v libx264 -an "$BWL_MOTION_X11_TEST"
export XDG_SESSION_TYPE=x11 XDG_CURRENT_DESKTOP=KDE LIBGL_ALWAYS_SOFTWARE=1
unset WAYLAND_DISPLAY
xvfb-run -a dbus-run-session -- cargo test --locked --manifest-path "$manifest" --lib -- --ignored --exact \
  motion::desktop::backend::tests::x11_player_decodes_pauses_resumes_and_exits_with_its_wrapper --nocapture | tee "$work/x11.log"
grep -Fq 'test result: ok. 1 passed; 0 failed' "$work/x11.log"
# In this capability case deliberately advertise an Xwayland display as
# well. Real GNOME Shell static wallpaper is tested in installed-desktops.
WAYLAND_DISPLAY=wayland-test DISPLAY=:93 XDG_CURRENT_DESKTOP=GNOME XDG_SESSION_TYPE=wayland \
  test_case motion::desktop::backend::tests::gnome_wayland_does_not_attempt_an_xwayland_wallpaper
