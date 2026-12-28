"""Measure visible preview transitions in a foreground release exe at a real refresh rate."""
import argparse
from contextlib import contextmanager, nullcontext
import ctypes
from ctypes import wintypes
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import statistics
import struct
import subprocess
import time

from PIL import ImageChops, ImageGrab, ImageStat

spec = importlib.util.spec_from_file_location("win", Path(__file__).with_name("test-windows-window-motion.py"))
win = importlib.util.module_from_spec(spec)
spec.loader.exec_module(win)


def display():
    mode = ctypes.create_string_buffer(220)
    struct.pack_into("H", mode, 68, len(mode))
    if not win.u.EnumDisplaySettingsW(None, -1, mode):
        raise ctypes.WinError()
    return mode, struct.unpack_from("I", mode, 184)[0]


def near_rate(actual, hz):
    return actual == hz or (hz == 60 and actual == 59)


def refresh(mode, hz):
    dimensions = struct.unpack_from("III", mode, 168)  # bits per pixel, width, height
    index = 0
    statuses = []
    while True:
        wanted = ctypes.create_string_buffer(len(mode))
        struct.pack_into("H", wanted, 68, len(wanted))
        if not win.u.EnumDisplaySettingsW(None, index, wanted):
            break
        index += 1
        rate = struct.unpack_from("I", wanted, 184)[0]
        if not near_rate(rate, hz) or struct.unpack_from("III", wanted, 168) != dimensions:
            continue
        status = win.u.ChangeDisplaySettingsW(wanted, 2)
        if not status:
            status = win.u.ChangeDisplaySettingsW(wanted, 0)
        if not status:
            break
        statuses.append((rate, status))
    time.sleep(1)
    if not near_rate(display()[1], hz):
        raise RuntimeError(f"Display did not switch to {hz} Hz; tested modes: {statuses}")


@contextmanager
def full_photo_motion():
    """Exercise explicit animation even when Windows has reduced motion enabled."""
    path = Path(os.environ["LOCALAPPDATA"]) / "BingWallpaperLib" / "settings.json"
    original = path.read_bytes()
    settings = json.loads(original)
    old = settings.copy()
    settings["photo_motion"] = "full"
    def write(data):
        temp = path.with_name("settings.preview-test.tmp")
        with temp.open("xb") as f:
            f.write(data)
        os.replace(temp, path)
    write(json.dumps(settings, ensure_ascii=False).encode("utf-8"))
    try:
        yield
    finally:
        current = json.loads(path.read_bytes())
        if current == settings:
            write(original)
        elif current.get("photo_motion") == "full":
            if "photo_motion" in old:
                current["photo_motion"] = old["photo_motion"]
            else:
                del current["photo_motion"]
            write(json.dumps(current, ensure_ascii=False).encode("utf-8"))


def caption_hits(hwnd):
    """Check actual title-bar hit targets, including when a modal covers the window."""
    client = wintypes.RECT()
    origin = wintypes.POINT()
    if not win.u.GetClientRect(hwnd, ctypes.byref(client)) or not win.u.ClientToScreen(hwnd, ctypes.byref(origin)):
        raise ctypes.WinError()
    scale = win.u.GetDpiForWindow(hwnd) / 96
    if not scale:
        raise ctypes.WinError()
    # The NSH Windows caption band is 32 logical points high with 46-point buttons.
    y = origin.y + round(16 * scale)
    hits = []
    for offset in (23, 69, 115):
        x = origin.x + client.right - round(offset * scale)
        result = ctypes.c_size_t()
        if not win.u.SendMessageTimeoutW(hwnd, 0x84, 0, ((y & 0xffff) << 16) | (x & 0xffff),
                                        2, 2000, ctypes.byref(result)):
            raise RuntimeError("Caption hit test timed out")
        hits.append(result.value)
    return hits


def sample(exe, observer, output):
    child = subprocess.Popen([str(exe)], env={**os.environ, "BING_WALLPAPER_CONFIRM_WINDOW": "1"})
    probe = None
    try:
        for _ in range(200):
            hwnd = win.window_for(child.pid)
            if hwnd or child.poll() is not None:
                break
            time.sleep(.1)
        if not hwnd:
            raise RuntimeError("The measured exe did not open its own window")
        win.focus(hwnd)
        left, top, right, bottom = win.bounds(hwnd)
        width, height = right - left, bottom - top
        # The first row under the hero. This click stays inside the picture.
        x, y = left + width * 42 // 100, top + height * 64 // 100
        win.u.SetCursorPos(x, y)
        time.sleep(5)
        output.parent.mkdir(parents=True, exist_ok=True)
        ImageGrab.grab((left, top, right, top + 45)).save(output.with_suffix(".toolbar.png"))
        def sidebar():
            return ImageGrab.grab((left+12, top+46, left+136, top+178)).convert("L")
        original = sidebar()
        caption = caption_hits(hwnd)
        if caption != [20, 9, 8]:
            raise RuntimeError(f"Missing native caption buttons before preview: {caption}")
        def difference():
            return ImageStat.Stat(ImageChops.difference(original, sidebar())).mean[0]
        probe = subprocess.Popen([str(observer), str(hwnd), "22", "--timestamps"],
                                 stdout=subprocess.PIPE, text=True)
        freq = int(probe.stdout.readline().split()[1])
        if probe.stdout.readline().strip() != "ready":
            raise RuntimeError("Desktop sampler unavailable")
        events = []
        def mark(name):
            tick = ctypes.c_longlong()
            ctypes.windll.kernel32.QueryPerformanceCounter(ctypes.byref(tick))
            events.append((name, tick.value))
        for n in range(6):
            if win.u.GetForegroundWindow() != hwnd:
                raise RuntimeError("Preview test lost foreground focus")
            mark("open")
            win.u.mouse_event(2, 0, 0, 0, 0)
            win.u.mouse_event(4, 0, 0, 0, 0)
            time.sleep(.8)
            if difference() < 10:
                raise RuntimeError(f"Preview did not open on iteration {n+1}")
            if caption_hits(hwnd) != [1, 1, 1]:
                raise RuntimeError(f"Window controls still active over preview {n+1}")
            for direction, amount in [("zoomIn", 120), ("zoomOut", -120)]:
                mark(direction)
                win.u.mouse_event(0x800, 0, 0, amount, 0)
                time.sleep(.45)
            mark("close")
            win.u.keybd_event(27, 0, 0, 0)
            win.u.keybd_event(27, 0, 2, 0)
            time.sleep(.75)
            if caption_hits(hwnd) != caption:
                raise RuntimeError(f"Window controls did not return after preview {n+1}")
            if difference() > 12:
                raise RuntimeError(f"Preview did not return to the gallery on iteration {n+1}")
        timestamps = list(map(int, probe.stdout.read().splitlines()))
        if probe.wait(timeout=3):
            raise RuntimeError("Incomplete visible-frame measurement")
        records = []
        for name, start in events:
            times = [(t-start)*1000/freq for t in timestamps if 0 <= (t-start)/freq < .42]
            records.append(dict(action=name, visibleMs=[round(t, 2) for t in times]))
        result = dict(exe=str(exe), sha256=hashlib.sha256(exe.read_bytes()).hexdigest(),
                      refreshHz=display()[1], size=[width, height], events=records,
                      captionHitTests={"gallery": caption, "preview": [1, 1, 1], "roundTrips": 6})
        summary = {}
        for name in ("open", "close", "zoomIn", "zoomOut"):
            seq = [r["visibleMs"] for r in records if r["action"] == name]
            gaps = sorted(b-a for times in seq for a,b in zip(times, times[1:]))
            summary[name] = dict(visibleFrames=[len(s) for s in seq],
                firstChangeMs=[s[0] if s else None for s in seq],
                medianFrames=statistics.median(map(len, seq)),
                p95GapMs=round(gaps[math.ceil(.95*len(gaps))-1],2) if gaps else None)
        result["summary"] = summary
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(json.dumps(result, indent=2), encoding="utf8")
        print(json.dumps(summary))
        if any(min(summary[action]["visibleFrames"]) == 0 for action in ("zoomIn", "zoomOut")):
            raise RuntimeError("A zoom gesture produced no visible frame change")
    finally:
        if probe and probe.poll() is None:
            probe.terminate()
            probe.wait()
        if child.poll() is None:
            child.terminate()
            child.wait()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe", type=Path)
    parser.add_argument("observer", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--hz", type=int, default=60)
    parser.add_argument("--full-motion", action="store_true")
    args = parser.parse_args()
    old, previous = display()
    mouse = wintypes.POINT()
    win.u.GetCursorPos(ctypes.byref(mouse))
    try:
        if previous != args.hz:
            refresh(old, args.hz)
        with full_photo_motion() if args.full_motion else nullcontext():
            sample(args.exe.resolve(), args.observer.resolve(), args.output)
    finally:
        win.u.SetCursorPos(mouse.x, mouse.y)
        if previous != args.hz and near_rate(display()[1], args.hz):
            refresh(old, previous)
        print(f"Display now {display()[1]} Hz (started at {previous} Hz)")
