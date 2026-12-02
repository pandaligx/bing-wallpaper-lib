"""Measure posted wheel input to the first changed gallery pixels on the same Windows clock."""
import argparse
import bisect
import ctypes
import importlib.util
import json
import math
import os
from pathlib import Path
import statistics
import subprocess
import time

spec = importlib.util.spec_from_file_location("win", Path(__file__).with_name("test-windows-window-motion.py"))
win = importlib.util.module_from_spec(spec)
spec.loader.exec_module(win)

def resize_round_trips(hwnd):
    live = win.w.BOOL()
    if not win.u.SystemParametersInfoW(38, 0, ctypes.byref(live), 0):
        raise ctypes.WinError()
    if not live and not win.u.SystemParametersInfoW(37, 1, None, 0):
        raise ctypes.WinError()
    try:
        left, top, right, bottom = win.bounds(hwnd)
        corner = (right - 3, bottom - 3)
        for gesture in range(10):
            win.u.SetCursorPos(*corner)
            time.sleep(.07)
            if win.u.SendMessageW(hwnd, 0x84, 0, (corner[1] << 16) | corner[0]) != 17:
                raise RuntimeError("Missing resize grip")
            win.u.mouse_event(2, 0, 0, 0, 0)
            try:
                time.sleep(.10)
                for delta in (24, 48, 72, 96, 72, 48, 24, 0):
                    win.u.SetCursorPos(corner[0] + delta, corner[1] + delta)
                    time.sleep(.04)
                    if delta in (96, 0):
                        ready = time.monotonic() + .6
                        while abs(win.bounds(hwnd)[2] - right - delta) > 3:
                            if time.monotonic() >= ready:
                                raise RuntimeError(f"Grip {gesture+1}: expected right edge {right+delta}, observed {win.bounds(hwnd)[2]}")
                            time.sleep(.008)
            finally:
                win.u.mouse_event(4, 0, 0, 0, 0)
            time.sleep(.12)
            if win.bounds(hwnd) != (left, top, right, bottom):
                raise RuntimeError("Window did not return to the original client")
    finally:
        if not live:
            win.u.SystemParametersInfoW(37, 0, None, 0)


def measure(exe, observer, destination, after_resize):
    with subprocess.Popen([str(exe.resolve())], env={**os.environ, "BING_WALLPAPER_CONFIRM_WINDOW":"1"}) as child:
        probe = None
        pointer = win.w.POINT()
        win.u.GetCursorPos(ctypes.byref(pointer))
        try:
            deadline = time.monotonic() + 40
            hwnd = None
            while time.monotonic() < deadline and child.poll() is None:
                hwnd = win.window_for(child.pid)
                if hwnd: break
                time.sleep(.1)
            if not hwnd: raise RuntimeError("Expected a new visible application window")
            win.focus(hwnd)
            l,t,r,b = win.bounds(hwnd)
            x,y=l+(r-l)*2//3,t+(b-t)*2//3
            win.u.SetCursorPos(x,y)
            pos = (x & 65535) | ((y & 65535) << 16)
            def wheel(delta):
                if win.u.GetForegroundWindow() != hwnd: raise RuntimeError("Window lost focus")
                if not win.u.PostMessageW(hwnd,0x020A,(delta & 65535)<<16,pos): raise ctypes.WinError()
            time.sleep(8)
            if after_resize:
                resize_round_trips(hwnd)
                win.u.SetCursorPos(x,y)
            for _ in range(10):
                wheel(-480)
                time.sleep(.14)
            time.sleep(3)
            # Warm the same two rows before measuring and let smooth scrolling settle.
            for d in (120,-120,120,-120):
                wheel(d)
                time.sleep(.7)
            destination.parent.mkdir(exist_ok=True,parents=True)
            win.ImageGrab.grab((l,t,r,b), all_screens=True).save(destination.with_suffix(".png"))
            probe=subprocess.Popen([str(observer.resolve()),str(hwnd),"23","--timestamps"],stdout=subprocess.PIPE,text=True)
            freq=int(probe.stdout.readline().split()[1])
            if probe.stdout.readline().strip()!="ready": raise RuntimeError("Pixel sampler failed")
            time.sleep(.6)
            events=[]
            for i in range(24):
                q=ctypes.c_longlong()
                ctypes.windll.kernel32.QueryPerformanceCounter(ctypes.byref(q))
                wheel(120 if i%2==0 else -120)
                events.append(q.value)
                time.sleep(.70 + (i%5)*.0011)
            changes=list(map(int,probe.stdout.read().splitlines()))
            if probe.wait(timeout=4): raise RuntimeError("Pixel sampler failed during measurement")
            records=[]
            for tick in events:
                ix=bisect.bisect_left(changes,tick)
                quiet=ix==0 or tick-changes[ix-1]>=freq*.12
                delay=(changes[ix]-tick)*1000/freq if ix<len(changes) else None
                records.append({"quiet":quiet,"firstChangeMs":delay,"changesNext120ms":bisect.bisect_right(changes,tick+freq*.120)-ix})
            valid=sorted(rec["firstChangeMs"] for rec in records if rec["quiet"] and rec["firstChangeMs"] is not None and rec["firstChangeMs"]<200)
            result={"executable":exe.name,"resizeRoundTrips":10 if after_resize else 0,"samples":len(valid),"trials":len(records),"medianMs":statistics.median(valid) if valid else None,"p95Ms":valid[math.ceil(.95*len(valid))-1] if valid else None,"records":records}
            destination.parent.mkdir(exist_ok=True,parents=True)
            destination.write_text(json.dumps(result,indent=2),encoding="utf8")
            print({k:v for k,v in result.items() if k!="records"},flush=True)
            if len(valid)<20: raise RuntimeError("Too few isolated responses")
        finally:
            win.u.SetCursorPos(pointer.x,pointer.y)
            if probe and probe.poll() is None: probe.terminate();probe.wait()
            if child.poll() is None: child.terminate()
if __name__=="__main__":
    ap=argparse.ArgumentParser()
    for n in ("exe","observer","output"):ap.add_argument(n,type=Path)
    ap.add_argument("--after-resize",action="store_true",help="First complete ten real grip gestures returning to the original size")
    a=ap.parse_args();measure(a.exe,a.observer,a.output,a.after_resize)
