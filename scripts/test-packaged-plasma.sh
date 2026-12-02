#!/usr/bin/env bash
# Run with a private session bus and X server on a disposable Actions runner.
set -euo pipefail
[[ "${RUNNER_ENVIRONMENT:-}" == github-hosted && -n "$DISPLAY" ]]
image=$(realpath "$1")
work=$(mktemp -d "$RUNNER_TEMP/packaged-plasma.XXXXXX")
evidence="$RUNNER_TEMP/plasma-evidence"
export XDG_RUNTIME_DIR="$work/runtime" XDG_CONFIG_HOME="$work/config"
export XDG_DATA_HOME="$work/data" XDG_CACHE_HOME="$work/cache"
export XDG_CURRENT_DESKTOP=KDE KDE_SESSION_VERSION=5 QT_QUICK_BACKEND=software
export LIBGL_ALWAYS_SOFTWARE=1 APPIMAGE_EXTRACT_AND_RUN=1
mkdir -m 700 "$XDG_RUNTIME_DIR"
profile="$XDG_CONFIG_HOME/BingWallpaperLib"
mkdir -p "$profile" "$evidence"
dbus-update-activation-environment DISPLAY XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME XDG_CURRENT_DESKTOP KDE_SESSION_VERSION
kwin_x11 --replace >"$evidence/kwin.log" 2>&1 &
kwin=$!
plasmashell >"$evidence/plasma.log" 2>&1 &
shell=$!
trap 'kill "$shell" "$kwin" 2>/dev/null || true' EXIT
plasma() {
  gdbus call --session --dest org.kde.plasmashell --object-path /PlasmaShell --method org.kde.PlasmaShell.evaluateScript "$1"
}
for i in {1..60}; do
  if plasma 'if (desktopsForActivity(currentActivity()).length) print("READY")' 2>/dev/null | grep -q READY; then break; fi
  sleep 1
done
convert -size 1280x800 xc:'#202020' "$work/baseline.png"
plasma "desktopsForActivity(currentActivity()).forEach(d=>{ d.wallpaperPlugin='org.kde.image'; d.currentConfigGroup=['Wallpaper','org.kde.image','General']; d.writeConfig('Image','file://$work/baseline.png'); });"
current='desktopsForActivity(currentActivity()).forEach(d=>{d.currentConfigGroup=["Wallpaper","org.kde.image","General"]; print(d.readConfig("Image"));});'
plasma "$current" | grep -F 'baseline.png'
sleep 4
import -window root -silent "$evidence/before.png"
printf '%s\n' '{"auto_wallpaper_enabled":true,"auto_wallpaper_hour":0,"auto_wallpaper_minute":0,"download_resolution":"one_k"}' >"$profile/settings.json"
"$image" --daily-wallpaper
observed=$(plasma "$current")
[[ "$observed" == *BingWallpaperLib/Wallpapers/*.jpg* ]]
jq -e '.last_auto_wallpaper_date != null' "$profile/settings.json" >/dev/null
sleep 4
import -window root -silent "$evidence/after.png"
/usr/bin/python3 - "$evidence" "$XDG_DATA_HOME" <<'PY'
import pathlib, sys
from PIL import Image, ImageChops
folder, data = map(pathlib.Path, sys.argv[1:])
photos = list((data / "BingWallpaperLib/Wallpapers").glob("*.jpg"))
assert len(photos) == 1, photos
with Image.open(photos[0]) as photo:
    photo.load()
    print("Applied image:", photo.size)
before, after = [Image.open(folder / name).convert("RGB") for name in ("before.png", "after.png")]
diff = ImageChops.difference(before, after).resize((160,100))
changed = sum(max(pixel) > 20 for pixel in diff.getdata()) / 16000
assert changed > 0.20, f"Desktop pixels changed only {changed:.1%}"
print(f"PASS · packaged AppImage changed {changed:.1%} of the Plasma desktop")
PY

# KWin sends the same close request as the title-bar button. Check the dialog
# and the restored sidebar in the installed runner, with a real tray host.
/usr/bin/python3 - "$image" "$profile/settings.json" "$evidence" <<'PY'
import io, json, os, signal, subprocess, sys, time
from pathlib import Path
from PIL import Image, ImageChops, ImageOps, ImageStat

image, settings, evidence = map(Path, sys.argv[1:])
def output(*args):
    return subprocess.check_output(args, text=True).strip()

def frame(window):
    data = subprocess.check_output(["import", "-silent", "-window", window, "png:-"], timeout=8)
    return Image.open(io.BytesIO(data)).convert("RGB")

def sidebar_edges(shot):
    area = shot.convert("L").crop((36, 40, 168, 170))
    return ImageStat.Stat(ImageChops.difference(area.crop((0,0,131,130)), area.crop((1,0,132,130)))).rms[0]

def words(area):
    stream = io.BytesIO()
    area.resize((area.width*2, area.height*2)).save(stream, "PNG")
    return subprocess.check_output(["tesseract","stdin","stdout","--psm","6"],
        input=stream.getvalue(), stderr=subprocess.DEVNULL, timeout=8).decode().lower()

def button_label(shot, left, right, white_text):
    # The packaged window uses the default font and the centered, two-button exit dialog.
    x, y = shot.width//2, shot.height//2
    ink = shot.crop((x+left,y+3,x+right,y+43)).convert("L")
    if white_text:
        ink = ImageOps.invert(ink)
    glyphs = ink.point(lambda level: 0 if level < 128 else 255)
    return words(ImageOps.expand(glyphs, border=5, fill=255))

def wait_frame(window, name, accept):
    deadline = time.monotonic() + 18
    last = None
    while time.monotonic() < deadline:
        last = frame(window)
        if accept(last):
            last.save(evidence / (name + ".png"))
            return last
        time.sleep(0.25)
    last.save(evidence / (name + "-timeout.png"))
    raise AssertionError(f"{name}: sidebar edge RMS {sidebar_edges(last):.2f}")

for theme in ("light", "dark"):
    config = json.loads(settings.read_text())
    config.update(language="english", theme_preference=theme, background_resident_enabled=False, auto_update_enabled=False)
    settings.write_text(json.dumps(config))
    with (evidence / (theme + "-runner.log")).open("w") as log:
        app = subprocess.Popen([str(image)], stdout=log, stderr=log, start_new_session=True)
        try:
            deadline = time.monotonic() + 45
            window = None
            while app.poll() is None and time.monotonic() < deadline:
                for line in output("wmctrl", "-lp").splitlines():
                    fields = line.split(None, 4)
                    if len(fields) == 5 and fields[2].isdigit() and int(fields[2]) and os.getpgid(int(fields[2])) == app.pid:
                        window = fields[0]
                        break
                if window: break
                time.sleep(0.25)
            assert window, "AppImage did not map a window on Plasma"
            subprocess.run(["wmctrl","-ia",window], check=True)
            def gallery(shot):
                labels = words(shot.crop((25,30,195,200)))
                return "home" in labels and ("favorites" in labels or "archive" in labels)
            home = wait_frame(window, theme+"-library", gallery)
            baseline = sidebar_edges(home)
            assert baseline > 6, baseline
            hud = words(home.crop((home.width-320,50,home.width-18,151)))
            assert not ("fps" in hud and any(word in hud for word in ("p95","heap","mem","core"))), hud
            subprocess.run(["wmctrl","-ic",window], check=True)
            def dialog_visible(shot):
                if sidebar_edges(shot) >= baseline*.35:
                    return False
                # Backdrop blur starts before the dialog's opening animation finishes.
                return ("cancel" in button_label(shot, -116, -20, theme=="dark")
                        and "exit application" in button_label(shot, 14, 125, True))
            alert = wait_frame(window, theme+"-exit", dialog_visible)
            x, y = alert.width//2, alert.height//2
            alert.crop((x-160,y-80,x+160,y+64)).save(evidence / (theme + "-dialog.png"))
            subprocess.run(["xdotool","key","Escape"], check=True)
            restored = sidebar_edges(wait_frame(window, theme+"-restored", lambda shot: sidebar_edges(shot)>baseline*.8 and gallery(shot)))
            print(f"PASS · {theme} KWin close and cancel, sidebar {baseline:.2f} -> {sidebar_edges(alert):.2f} -> {restored:.2f}")
        finally:
            if app.poll() is None: os.killpg(app.pid, signal.SIGTERM)
            app.wait(timeout=15)
PY
