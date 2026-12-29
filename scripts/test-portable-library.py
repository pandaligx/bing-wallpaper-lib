"""Exercise the unmodified AppImage with real pointer input on an isolated X11 display."""
import hashlib
import io
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time

from PIL import Image, ImageChops, ImageStat


def command(*args):
    return subprocess.check_output(args, timeout=10)


def wait_for(name, predicate, timeout=25):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if process.poll() is not None:
            raise RuntimeError(f"AppImage exited during {name}")
        if value := predicate():
            return value
        time.sleep(.25)
    raise TimeoutError(name)


def window():
    try:
        found = command("xdotool", "search", "--onlyvisible", "--name", "必应每日壁纸库")
        return found.decode().splitlines()[-1]
    except subprocess.CalledProcessError:
        return None


def shot(label=None):
    raw = command("import", "-silent", "-window", handle, "png:-")
    image = Image.open(io.BytesIO(raw)).convert("RGB")
    if label:
        image.save(out / f"{label}.png")
    return image


def click(x, y):
    print("click", round(x), round(y), flush=True)
    command("xdotool", "mousemove", "--window", handle, str(round(x)), str(round(y)), "click", "1")
    time.sleep(.7)


def load(name):
    file = library / name
    return json.loads(file.read_text()) if file.is_file() else []


def pixels(image):
    w, h = image.size
    return image.crop((w // 4, h // 4, w * 3 // 4, h * 3 // 4)).resize((48, 27))


def present():
    # Compare visible center pixels against the actual downloaded image.
    crop = shot().crop((left, top, left + width, top + height))
    difference = ImageChops.difference(reference, pixels(crop))
    return max(ImageStat.Stat(difference).mean) < 30


def saved():
    rows = load("download-history.json")
    if any(row["state"] == "Failed" for row in rows):
        raise RuntimeError("Download failed: " + str([row.get("error") for row in rows]))
    return len(rows) == 1 and rows[0]["date"] == date and rows[0]["state"] == "Done"


assert os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted" and "DISPLAY" in os.environ
app, out = map(lambda path: Path(path).resolve(), sys.argv[1:])
out.mkdir(exist_ok=True, parents=True)
profile = Path(tempfile.mkdtemp(dir=os.environ["RUNNER_TEMP"], prefix="check-library-"))
library = profile / "data/BingWallpaperLib"
config = profile / "config/BingWallpaperLib"
config.mkdir(parents=True)
(config / "settings.json").write_text(json.dumps(dict(
    language="english", theme_preference="light", download_resolution="one_k",
    auto_update_enabled=False, background_resident_enabled=False,
)))
(config / "update-region").write_text("international")
env = dict(os.environ, APPIMAGE_EXTRACT_AND_RUN="1", XDG_CURRENT_DESKTOP="GNOME",
           XDG_CONFIG_HOME=str(profile / "config"), XDG_DATA_HOME=str(profile / "data"),
           XDG_CACHE_HOME=str(profile / "cache"), BING_WALLPAPER_CONFIRM_WINDOW="1")
print("AppImage", hashlib.sha256(app.read_bytes()).hexdigest(), flush=True)
handle = None
process = subprocess.Popen([app], env=env, start_new_session=True)
try:
    handle = wait_for("visible AppImage", window, 60)
    time.sleep(3)
    home = shot("01-library")
    w, h = home.size
    assert w >= 880 and h >= 580, home.size
    # The unscaled, English gallery on the 1440x900 test monitor. The
    # window may be smaller than the monitor. Use the native viewer layout.
    x = w / 2
    width = min(w - 32, 1400, round((h - 108) * 16 / 9))
    height = round(width * 9 / 16)
    left, top = (w - width) // 2, (h - height - 44) // 2
    bar = top + height + 26
    print("window", w, h, "preview", width, height, "actions", x, bar, flush=True)
    click(x + 95, h * .29)
    time.sleep(1)
    shot("02-preview")
    # On GNOME the per-screen lock action is absent. The middle button
    # is Favorite. Test the actual file before pressing Download.
    click(x, bar)
    entries = wait_for("persisted favorite", lambda: load("favorites.json"))
    assert len(entries) == 1, entries
    date = entries[0]
    click(x + 28, bar)
    wait_for("one completed download", saved, 140)
    files = list((library / "Wallpapers").glob("*.jpg"))
    assert len(files) == 1, files
    original = files[0]
    digest = hashlib.sha256(original.read_bytes()).hexdigest()
    with Image.open(original) as photo:
        photo.load()
        assert photo.width >= 1280 and photo.height >= 720
        reference = pixels(photo.convert("RGB"))
        print("verified", date, photo.size, digest, flush=True)
    wait_for("preview of the downloaded image", present)
    shot("03-loaded")
    click(x, bar)
    wait_for("favorite removed", lambda: not load("favorites.json"))
    click(left + width - 22, top + 22)
    time.sleep(.6)
    click(78, 214)  # Local library
    time.sleep(1)
    shot("04-local")
    click(345, 196)
    wait_for("local preview matching the original image", present)
    shot("05-local-preview")
    # Previous, Next, Apply, Delete.
    click(x + 42, bar)
    shot("06-delete")
    assert hashlib.sha256(original.read_bytes()).hexdigest() == digest
    click(x + 62, h / 2 + 17)
    wait_for("explicit deletion", lambda: not original.exists())
    shot("07-deleted")
    print("PASS: packaged preview, favorite, download, local preview and confirmed deletion")
except BaseException:
    if handle and process.poll() is None:
        shot("error")
    raise
finally:
    if process.poll() is None:
        os.killpg(process.pid, signal.SIGTERM)
    process.wait(timeout=15)
