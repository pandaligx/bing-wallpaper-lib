"""Exercise the real Win32 move/size loops immediately after scrolling a packaged app."""
import argparse
import bisect
import csv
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
            # A constant-speed triangle changes physical pixels at every input.
            # A sine wave can round to the same pixel for dozens of milliseconds.
            travel = 1 - abs(4 * ((i / 240 + .25) % 1) - 2)
            u.SetCursorPos(round(start[0] + 110 * travel), round(start[1] + 75 * travel))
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
    first_motion = next(t for t, _ in changes if t >= begin)
    return dict(captures=count, black=black, blank=blank, first_motion_ms=round(1000*(first_motion-begin), 2),
                p95_input_gap_ms=round(input_gaps[math.ceil(.95*len(input_gaps))-1],2),
                motion_updates=len(changes), span_pixels=excursion, p95_motion_gap_ms=round(gaps[math.ceil(.95*len(gaps))-1],2),
                longest_motion_gap_ms=round(gaps[-1],2))


def stress_resize(hwnd, observer_path, output, live, release_large, trajectory, presentmon):
    seconds = 24
    path = []
    if trajectory:
        with trajectory.open(newline="", encoding="utf8") as stream:
            path = [(float(r["seconds"]), int(r["width"]), int(r["height"])) for r in csv.DictReader(stream)]
        times = [r[0] for r in path]
        seconds = math.ceil(times[-1])
    x, y, r, b = bounds(hwnd)
    corner = (r - 3, b - 3)
    capture = None
    trace = output / "presents.csv"
    probe = subprocess.Popen([str(observer_path.resolve()), str(hwnd), str(seconds + 3), "--resize"],
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    sizes = []
    down = False
    try:
        if probe.stdout.readline().strip() != "ready":
            raise RuntimeError("Desktop duplication observer did not start: " + probe.stderr.read())
        u.SetCursorPos(*corner)
        time.sleep(.15)
        hit = u.SendMessageW(hwnd, 0x84, 0, ((corner[1] & 65535) << 16) | (corner[0] & 65535))
        if hit != 17:
            raise RuntimeError(f"Expected bottom-right sizing handle, got {hit}")
        if presentmon:
            pid = w.DWORD()
            u.GetWindowThreadProcessId(hwnd, c.byref(pid))
            capture = subprocess.Popen([str(presentmon.resolve()), "--process_id", str(pid.value), "--session_name", f"WallpaperResize-{pid.value}",
                "--v1_metrics", "--timed", str(seconds + 1), "--terminate_after_timed", "--output_file", str(trace.resolve())],
                creationflags=subprocess.CREATE_NO_WINDOW, stdout=subprocess.DEVNULL)
        u.mouse_event(2, 0, 0, 0, 0)
        down = True
        start = time.perf_counter()
        for index in range(seconds * 120):
            # Keep the same button press for eight large out-and-back excursions.
            amplitude = 1 if presentmon else 1.12
            travel = max(-1, min(1, amplitude * (1 - abs(4 * ((index / 360 + .25) % 1) - 2))))
            # Finish at a new size so outline-only desktops also test the release.
            if index >= (seconds - 1) * 120:
                travel = 1 if release_large else -1
            dx, dy = 545 * travel, 270 * travel
            if path:
                now = index / 120
                sample = min(len(path)-2, max(0, bisect.bisect_right(times, now)-1))
                a, b = path[sample], path[sample+1]
                fraction = min(1, (now-a[0])/(b[0]-a[0]))
                dx = a[1] + (b[1]-a[1])*fraction - path[0][1]
                dy = a[2] + (b[2]-a[2])*fraction - path[0][2]
            u.SetCursorPos(corner[0] + round(dx), corner[1] + round(dy))
            l, t, right, bottom = bounds(hwnd)
            sizes.append((right - l, bottom - t))
            time.sleep(max(0, start + (index + 1) / 120 - time.perf_counter()))
        u.mouse_event(4, 0, 0, 0, 0)
        down = False
        stdout, stderr = probe.communicate(timeout=12)
        if probe.returncode:
            raise RuntimeError(stderr or stdout)
        result = json.loads(stdout.strip())
        if capture:
            if capture.wait(10):
                raise RuntimeError("PresentMon did not record the resizing process")
            # Skip the lead-in and release. The interior marker was sampled at a
            # fixed client coordinate, independent of the moving bottom/right edge.
            bins = [0] * (seconds - 3)
            submitted = [0] * len(bins)
            discarded = [0] * len(bins)
            first_present = None
            last_present = None
            with trace.open(encoding="utf-8-sig", newline="") as stream:
                for row in csv.DictReader(stream):
                    last_present = float(row["TimeInSeconds"])
                    if first_present is None:
                        first_present = last_present
                    if 1 <= last_present < seconds-2:
                        second = math.floor(last_present)-1
                        submitted[second] += 1
                        discarded[second] += row["Dropped"] == "1"
                    if row["Dropped"] == "1":
                        continue
                    if row["msUntilDisplayed"] == "NA" or row["msBetweenDisplayChange"] == "NA":
                        continue
                    t = float(row["TimeInSeconds"]) + float(row["msUntilDisplayed"]) / 1000
                    if 1 <= t < seconds - 2 and float(row["msBetweenDisplayChange"]) > 0:
                        bins[math.floor(t) - 1] += 1
            # These counts belong to the application swap chain. DWM can
            # stretch its last latched picture while discarding newer presents.
            # Composed desktop pixel changes are recorded independently above.
            result["displayTraceCoversDrag"] = first_present is not None and first_present <= 1 and last_present >= seconds-2
            result["displayedPerSecond"] = bins if result["displayTraceCoversDrag"] else None
            result["submittedPerSecond"] = submitted
            result["discardedPerSecond"] = discarded
            result["geometryChanges"] = [sum(a != b for a,b in zip(sizes[s*120:(s+1)*120], sizes[s*120+1:(s+1)*120+1])) for s in range(1, seconds-2)]
        widths, heights = zip(*sizes)
        l, t, right, bottom = bounds(hwnd)
        result.update(minWidth=min(widths), maxWidth=max(widths), minHeight=min(heights), maxHeight=max(heights),
                      finalWidth=right-l, finalHeight=bottom-t,
                      durationSeconds=seconds, fullWindowDrag=bool(live))
        ImageGrab.grab(bbox=bounds(hwnd), all_screens=True).save(output / "released.png")
        (output / "resize-frames.json").write_text(json.dumps(result, indent=2), encoding="utf8")
        print(json.dumps(result), flush=True)
        if live and max(widths) - min(widths) < 600:
            raise RuntimeError("The window did not perform the requested live resize")
        size_change = result["finalWidth"] - (r - x)
        if path and abs(size_change - (path[-1][1]-path[0][1])) > 40:
            raise RuntimeError("Released window differs from the recorded trajectory")
        if not path and (size_change if release_large else -size_change) < 300:
            raise RuntimeError("The released window did not reach the requested size")
        if result["wholeBlack"] or result["edgeBlack"]:
            raise RuntimeError("A composed black frame or edge was observed")
    finally:
        if down:
            u.mouse_event(4, 0, 0, 0, 0)
        if probe.poll() is None:
            probe.terminate()
            probe.wait(5)
        if capture and capture.poll() is None:
            # A timed capture closes its ETW session on normal exit.
            capture.wait(timeout=seconds+15)


def measure_reflow(hwnd, output):
    """Time the visible sidebar breakpoint; stretching one old frame cannot change it."""
    import dxcam
    import numpy as np
    client = w.RECT()
    def width():
        if not u.GetClientRect(hwnd, c.byref(client)):
            raise c.WinError()
        return client.right
    x, y, r, b = bounds(hwnd)
    chrome = r - x - width()
    high, low = 910, 690
    if not u.SetWindowPos(hwnd, None, x, y, high + chrome, b-y, 0x14):
        raise c.WinError()
    time.sleep(1)
    origin = w.POINT()
    u.ClientToScreen(hwnd, c.byref(origin))
    region = (origin.x+55, origin.y+55, origin.x+138, origin.y+190)
    camera = dxcam.create(output_color="BGRA")
    def edges(image):
        # Edge correlation identifies the fixed navigation labels even when
        # the rotating hero on the narrow layout shows a monochrome photo.
        gray = image[..., :3].astype(np.float32).mean(axis=2)
        return np.diff(gray, axis=0)
    def reference(label):
        image = np.asarray(ImageGrab.grab(region, all_screens=True).convert("RGB"))
        from PIL import Image
        Image.fromarray(image).save(output / (label + ".png"))
        return edges(image)
    template = reference("wide-sidebar")
    def similarity(edge):
        a=template[2:-2,2:-2]
        norm=np.linalg.norm(a)
        return max(float(np.sum(a*b) / max(1, norm*np.linalg.norm(b)))
                   for dy in range(5) for dx in range(5)
                   for b in [edge[dy:dy+a.shape[0], dx:dx+a.shape[1]]])
    wide = similarity(template)
    _, _, right, bottom = bounds(hwnd)
    corner = (right-3, bottom-3)
    u.SetCursorPos(*corner)
    time.sleep(.1)
    samples = []
    try:
        if u.SendMessageW(hwnd, 0x84, 0, (corner[1] << 16) | corner[0]) != 17:
            raise RuntimeError("Missing resize grip")
        u.mouse_event(2,0,0,0,0)
        u.SetCursorPos(corner[0]+low-high, corner[1])
        time.sleep(1)
        narrow = similarity(reference("narrow-gallery"))
        if wide - narrow < .3 or abs(width()-low) > 3:
            raise RuntimeError(f"Cannot distinguish expanded sidebar from narrow gallery: {wide}, {narrow}, width {width()}")
        start = time.perf_counter()
        # Eight crossings, with the mouse held down throughout.
        for i in range(8 * 144):
            if u.GetForegroundWindow() != hwnd:
                raise RuntimeError("Resize window lost focus")
            leg, step = divmod(i, 144)
            distance = step/143 if leg % 2 == 0 else 1-step/143
            desired = low + round((high-low)*distance)
            u.SetCursorPos(corner[0]+desired-high, corner[1])
            image = camera.grab(region=region)
            samples.append((time.perf_counter()-start, width(), similarity(edges(image)) if image is not None else None))
            time.sleep(max(0, start+(i+1)/120-time.perf_counter()))
    finally:
        u.mouse_event(4,0,0,0,0)
        camera.release()
    midpoint = (wide+narrow)/2
    crossings = []
    for leg in range(8):
        growing = leg % 2 == 0
        group = samples[leg*144:(leg+1)*144]
        boundary = next((t for t,wid,_ in group if (wid >= 800) == growing), None)
        pixels = next((t for t,_,value in group if value is not None and (value >= midpoint) == growing), None)
        crossings.append({"growing":growing, "lagMs":round(1000*(pixels-boundary),2) if pixels is not None and boundary is not None else None})
    (output / "reflow.json").write_text(json.dumps({"wide":wide,"narrow":narrow,"crossings":crossings,"samples":samples}), encoding="utf8")
    print(crossings, flush=True)
    if any(sample["lagMs"] is None for sample in crossings):
        raise RuntimeError("A layout did not reach the screen during its resize leg")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe",type=Path)
    parser.add_argument("output",type=Path)
    parser.add_argument("--live", action="store_true", help="Temporarily enable live window dragging for this run")
    parser.add_argument("--timing-only", action="store_true", help="Measure geometry without the desktop capture workload")
    parser.add_argument("--stress-observer", type=Path, help="DXGI pixel sampler for a sustained bottom-right resize")
    parser.add_argument("--presentmon", type=Path, help="Measure displayed frames during the continuous resize")
    parser.add_argument("--reflow", action="store_true", help="Measure when the visible gallery replaces the sidebar at 800 client pixels (100% DPI)")
    parser.add_argument("--preview", action="store_true", help="Open the hero preview before the resize stress test")
    parser.add_argument("--release-large", action="store_true", help="Finish the stress test at the largest size")
    parser.add_argument("--trajectory", type=Path, help="Replay measured client widths and heights from a CSV")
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
        if not original.value and (args.live or not args.stress_observer):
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
        if args.reflow:
            measure_reflow(hwnd, args.output)
            return
        if args.stress_observer:
            if args.preview:
                l, t, r, b = bounds(hwnd)
                u.SetCursorPos(l + (r-l)*3//5, t + (b-t)//5)
                u.mouse_event(2,0,0,0,0)
                u.mouse_event(4,0,0,0,0)
                time.sleep(1)
            stress_resize(hwnd, args.stress_observer, args.output, original.value or changed, args.release_large, args.trajectory, args.presentmon)
            return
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
