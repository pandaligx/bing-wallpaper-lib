"""Exercise driver loss and software-only startup in a packaged Windows app."""
import argparse
import ctypes
from ctypes import wintypes
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import time

from PIL import ImageChops, ImageGrab, ImageStat

spec = importlib.util.spec_from_file_location("winmotion", Path(__file__).with_name("test-windows-window-motion.py"))
win = importlib.util.module_from_spec(spec)
spec.loader.exec_module(win)


def wait_for(read, description, timeout=20):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = read()
        if value:
            return value
        time.sleep(.1)
    raise RuntimeError(f"Timed out waiting for {description}")


def exercise(exe, output, software_only):
    output.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ, BING_WALLPAPER_CONFIRM_WINDOW="1", NSH_WINDOWS_FORCE_WARP="1" if software_only else "0")
    log = output / "graphics.log"
    with log.open("wb") as stream:
        child = subprocess.Popen([str(exe), "--fps"], env=env, stderr=stream, stdout=stream)
    try:
        hwnd = wait_for(lambda: win.window_for(child.pid), "the packaged window")
        win.focus(hwnd)
        def backend(name, after=0):
            def current():
                if child.poll() is not None:
                    raise RuntimeError(f"App exited with {child.returncode}")
                generations = re.findall(rf"renderer={name} generation=(\d+)", log.read_text(errors="replace"))
                return next((int(n) for n in generations if int(n) > after), None)
            return wait_for(current, name + " renderer")

        left, top, right, bottom = win.bounds(hwnd)
        width, height = right-left, bottom-top
        def picture():
            # The gallery grid is below the carousel; its pixels are stable at rest.
            return ImageGrab.grab((left+width//3, top+height*3//5, left+width*3//4, top+height*4//5)).convert("RGB").resize((160, 80))

        def gallery():
            image = picture()
            return image if min(ImageStat.Stat(image).stddev) > 18 else None

        def distance(a, b):
            return sum(ImageStat.Stat(ImageChops.difference(a, b)).mean) / 3

        def interact(label):
            wait_for(gallery, "painted gallery")
            time.sleep(.4)
            # Network thumbnails may finish between opening and returning.
            # The navigation rail only changes when the modal blurs it.
            def rail():
                return ImageGrab.grab((left+12, top+46, left+136, top+178)).convert("RGB")
            initial = rail()
            win.u.SetCursorPos(left+width*42//100, top+height*64//100)
            win.u.mouse_event(2, 0, 0, 0, 0)
            win.u.mouse_event(4, 0, 0, 0, 0)
            wait_for(lambda: distance(initial, rail()) > 10, "visible preview")
            time.sleep(.45)
            preview = rail()
            win.u.keybd_event(27, 0, 0, 0)
            win.u.keybd_event(27, 0, 2, 0)
            wait_for(lambda: distance(initial, rail()) < 9, "return to the gallery")
            return dict(stage=label, previewPixelDifference=round(distance(initial, preview), 2))

        if software_only:
            backend("software")
            return [interact("cold software startup")]
        generation = backend("hardware")
        wait_for(gallery, "painted hardware gallery")
        # An occluded, healthy HWND can miss the same signals. Put a separate
        # foreground window over it and verify this does not replace its device.
        create = win.u.CreateWindowExW
        create.restype = wintypes.HWND
        create.argtypes = [wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
                           ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                           wintypes.HWND, wintypes.HMENU, wintypes.HINSTANCE, ctypes.c_void_p]
        cover = create(0, "STATIC", "Graphics recovery test", 0x90000000,
                       left, top, width, height, None, None, None, None)
        if not cover:
            raise ctypes.WinError()
        try:
            win.focus(cover)
            # Synchronous dispatch ensures the following check runs after the handler.
            win.u.SendMessageW(hwnd, 0x8000 + 14, generation, 3)
            time.sleep(.6)
            if "renderer=software" in log.read_text(errors="replace"):
                raise RuntimeError("An occluded healthy window switched to WARP")
        finally:
            win.u.DestroyWindow(cover)
            win.focus(hwnd)
        # Deliver the same notification as three consecutive missed DXGI wakes.
        # It changes this process only. No display driver or system mode is altered.
        if not win.u.PostMessageW(hwnd, 0x8000 + 14, generation, 3):
            raise ctypes.WinError()
        generation = backend("software", generation)
        stages = [interact("live fallback to software")]
        if not win.u.PostMessageW(hwnd, 0x007E, 32, 0):
            raise ctypes.WinError()
        backend("hardware", generation)
        stages.append(interact("restored hardware"))
        return stages
    finally:
        if child.poll() is None:
            child.terminate()
            child.wait(10)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    pointer = wintypes.POINT()
    win.u.GetCursorPos(ctypes.byref(pointer))
    try:
        live = exercise(args.exe.resolve(), args.output / "live", False)
        cold = exercise(args.exe.resolve(), args.output / "cold", True)
        result = json.dumps(live + cold, indent=2)
        (args.output / "results.json").write_text(result, encoding="utf8")
        print(result)
    finally:
        win.u.SetCursorPos(pointer.x, pointer.y)
