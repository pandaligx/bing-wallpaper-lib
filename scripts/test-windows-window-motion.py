"""Exercise the real Win32 move/size loops immediately after scrolling a packaged app."""
import argparse
import ctypes as c
import json
import math
import multiprocessing as mp
import os
import statistics
import subprocess
import threading
import time
from ctypes import wintypes as w
from pathlib import Path

from PIL import ImageGrab

u = c.WinDLL("user32", use_last_error=True)
u.SetProcessDpiAwarenessContext(c.c_void_p(-4))
u.GetForegroundWindow.restype = w.HWND
u.WindowFromPoint.argtypes = [w.POINT]
u.WindowFromPoint.restype = w.HWND
u.GetAncestor.argtypes = [w.HWND, w.UINT]
u.GetAncestor.restype = w.HWND
u.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
timer = c.WinDLL("winmm")


def window_for(pid):
    found = []
    @c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
    def visit(hwnd, _):
        process = w.DWORD()
        u.GetWindowThreadProcessId(hwnd, c.byref(process))
        if process.value == pid and u.IsWindowVisible(hwnd) and u.GetWindowTextLengthW(hwnd):
            found.append(hwnd)
        return True
    u.EnumWindows(visit, 0)
    return found[0] if found else None


def bounds(hwnd):
    r = w.RECT()
    if not u.GetWindowRect(hwnd, c.byref(r)):
        raise RuntimeError("Window closed")
    return r.left, r.top, r.right, r.bottom


def focus(hwnd):
    front = u.GetForegroundWindow()
    owner = u.GetWindowThreadProcessId(front, None)
    ours = c.windll.kernel32.GetCurrentThreadId()
    joined = owner != ours and u.AttachThreadInput(ours, owner, True)
    try:
        u.BringWindowToTop(hwnd)
        u.SetForegroundWindow(hwnd)
    finally:
        if joined:
            u.AttachThreadInput(ours, owner, False)
    if u.GetForegroundWindow() != hwnd:
        raise RuntimeError("Test window must be in the foreground")


def observe_picture(hwnd, kind, output, ready, done, results):
    black = blank = count = 0
    try:
        while not done.is_set():
            left, top, right, bottom = bounds(hwnd)
            box = (left+(right-left)//3, top+(bottom-top)//4,
                   right-(right-left)//5, bottom-(bottom-top)//5)
            frame = ImageGrab.grab(bbox=box, all_screens=True)
            pixels = frame.resize((48, 32)).convert("L").tobytes()
            nearly_black = sum(p <= 10 for p in pixels) > len(pixels)*.98
            flat = statistics.pstdev(pixels) < 2
            count += 1
            black += nearly_black
            blank += flat
            if (nearly_black or flat) and not (output / (kind+"-blank.png")).exists():
                frame.save(output / (kind+"-blank.png"))
            ready.set()
        results.put((count,black,blank,None))
    except Exception as e:
        ready.set()
        results.put((count,black,blank,str(e)))


def gesture(hwnd, kind, output, timing_only):
    x, y, r, b = bounds(hwnd)
    width, height = r-x, b-y
    start = (x+round(width*.68), y+17) if kind == "move" else (r-3, b-3)
    # Positive and negative excursions include both enlargement and shrinkage.
    point = w.POINT(*start)
    if u.GetAncestor(u.WindowFromPoint(point), 2) != hwnd:
        raise RuntimeError("Gesture start is outside the test window")
    u.SetCursorPos(*start)
    time.sleep(.08)
    hit = u.SendMessageW(hwnd, 0x84, 0, ((start[1] & 65535)<<16) | (start[0]&65535))
    ctx = mp.get_context("spawn")
    ready, done, results = ctx.Event(), ctx.Event(), ctx.Queue()
    changes, input_times = [], []
    def observe_geometry():
        prior = bounds(hwnd)
        while not done.is_set():
            rect = bounds(hwnd)
            if rect != prior:
                changes.append((time.perf_counter(), rect))
                prior = rect
            time.sleep(.001)
    observer = ctx.Process(target=observe_picture, args=(hwnd,kind,output,ready,done,results))
    geometry = threading.Thread(target=observe_geometry)
    if not timing_only:
        observer.start()
    geometry.start()
    try:
        if not timing_only and not ready.wait(10):
            raise RuntimeError("Desktop capture did not start")
        u.SetCursorPos(x + width // 2, y + height // 2)
        for _ in range(12):
            u.mouse_event(0x0800, 0, 0, -60, 0)
            time.sleep(.003)
        u.SetCursorPos(*start)
        u.mouse_event(2,0,0,0,0)
        begin = time.perf_counter()
        for i in range(1, 481):
            phase = 2*math.pi*i/240
            u.SetCursorPos(round(start[0]+110*math.sin(phase)),round(start[1]+75*math.sin(phase)))
            input_times.append(time.perf_counter())
            time.sleep(max(0, begin+i/120-time.perf_counter()))
    finally:
        u.mouse_event(4,0,0,0,0)
        done.set()
        geometry.join()
        if not timing_only:
            observer.join(10)
            if observer.is_alive():
                observer.terminate()
                observer.join()
    count, black, blank, error = (0, None, None, None) if timing_only else results.get(timeout=2)
    if error or (not timing_only and count < 20) or len(changes) < 20:
        ImageGrab.grab(bbox=bounds(hwnd),all_screens=True).save(output/(kind+"-window.png"))
        raise RuntimeError(f"{kind}: hit={hit} start={start} bounds={(x,y,r,b)} end={bounds(hwnd)}; {count} frames, {len(changes)} geometry changes, {error}")
    axis = 0 if kind=="move" else 2
    excursion = max(r[axis] for _,r in changes)-min(r[axis] for _,r in changes)
    if excursion < 160:
        raise RuntimeError(f"Native {kind} loop travelled only {excursion} pixels")
    gaps = sorted((t2-t1)*1000 for (t1,_),(t2,_) in zip(changes,changes[1:]))
    input_gaps = sorted(1000*(b-a) for a,b in zip(input_times,input_times[1:]))
    return dict(captures=count, black=black, blank=blank, p95_input_gap_ms=round(input_gaps[math.ceil(.95*len(input_gaps))-1],2),
                motion_updates=len(changes), span_pixels=excursion, p95_motion_gap_ms=round(gaps[math.ceil(.95*len(gaps))-1],2),
                longest_motion_gap_ms=round(gaps[-1],2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe",type=Path)
    parser.add_argument("output",type=Path)
    parser.add_argument("--live", action="store_true", help="Temporarily enable live window dragging for this run")
    parser.add_argument("--timing-only", action="store_true", help="Measure geometry without the desktop capture workload")
    args=parser.parse_args()
    args.output.mkdir(parents=True,exist_ok=True)
    env=dict(os.environ,BING_WALLPAPER_CONFIRM_WINDOW="1")
    app=subprocess.Popen([str(args.exe.resolve())],env=env)
    cursor=w.POINT()
    u.GetCursorPos(c.byref(cursor))
    timer.timeBeginPeriod(1)
    original = w.BOOL()
    changed = False
    try:
        if not u.SystemParametersInfoW(0x26,0,c.byref(original),0):
            raise c.WinError()
        if not original.value:
            if not args.live or not u.SystemParametersInfoW(0x25,1,None,0):
                raise RuntimeError("Live window dragging is disabled")
            changed=True
        for _ in range(240):
            hwnd=window_for(app.pid)
            if hwnd or app.poll() is not None:
                break
            time.sleep(.1)
        if not hwnd:
            raise RuntimeError("Could not open a separate instance of the designated executable")
        time.sleep(4)
        focus(hwnd)
        result = {kind:gesture(hwnd,kind,args.output,args.timing_only) for kind in ("move","resize")}
        (args.output/"window-motion.json").write_text(json.dumps(result,indent=2), encoding="utf8")
        print(json.dumps(result))
        if any(s["black"] or s["blank"] for s in result.values()):
            raise SystemExit(1)
    finally:
        u.SetCursorPos(cursor.x,cursor.y)
        timer.timeEndPeriod(1)
        if changed:
            if not u.SystemParametersInfoW(0x25,0,None,0):
                raise c.WinError()
            current=w.BOOL()
            if not u.SystemParametersInfoW(0x26,0,c.byref(current),0) or current.value:
                raise RuntimeError("Could not restore the original live drag setting")
        if app.poll() is None:
            app.terminate()
            app.wait(10)

if __name__=="__main__":
    main()
