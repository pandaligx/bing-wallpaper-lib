"""Compare the installed GamePP overlay to this window's displayed DXGI frames."""
import argparse
import bisect
import csv
import ctypes as c
from ctypes import wintypes as w
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import time

import numpy as np
from PIL import Image, ImageDraw, ImageGrab
from tesserocr import PSM, PyTessBaseAPI

spec = importlib.util.spec_from_file_location("motion", Path(__file__).with_name("test-windows-window-motion.py"))
motion = importlib.util.module_from_spec(spec)
spec.loader.exec_module(motion)
u = motion.u


def client(hwnd):
    bounds, origin = w.RECT(), w.POINT()
    if not u.GetClientRect(hwnd, c.byref(bounds)) or not u.ClientToScreen(hwnd, c.byref(origin)):
        raise c.WinError()
    return origin.x, origin.y, bounds.right, bounds.bottom


def read_overlay(image, ocr):
    rgb = np.asarray(image, dtype=np.int16)
    # GamePP's compact top bar has a black background and green FPS digits.
    # Check both to avoid interpreting the application's own FPS counter.
    best = None
    for row in rgb[:4]:
        edges = np.diff(np.r_[False, row.max(axis=1) < 18, False].astype(int))
        for start, end in zip(np.flatnonzero(edges == 1), np.flatnonzero(edges == -1)):
            if end-start > 200 and (best is None or end-start > best[1]-best[0]):
                best = int(start), int(end)
    if not best:
        return None
    start, end = best
    field = rgb[:27, start:start+min(160,(end-start)//5)]
    red, green, blue = field.transpose(2, 0, 1)
    glyphs = (green > 76) & (green - red > 38) & (green - blue > 38)
    on = np.flatnonzero(glyphs.any(axis=0))
    if not len(on):
        return {"left": start, "right": end, "fps": None}
    gaps = np.flatnonzero(np.diff(on) > 7)
    right = on[gaps[0]] if len(gaps) else on[-1]
    mask = glyphs[:, on[0]:right+1]
    lines = np.flatnonzero(mask.any(axis=1))
    digit = Image.fromarray(np.where(mask[lines[0]:lines[-1]+1], 0, 255).astype(np.uint8))
    digit = digit.resize((digit.width*5,digit.height*5), Image.Resampling.NEAREST)
    padded = Image.new("L", (digit.width+30,digit.height+28), 255)
    padded.paste(digit, (15,14))
    ocr.SetImage(padded)
    digits = ocr.GetUTF8Text().strip()
    return {"left": start, "right": end, "fps": int(digits) if digits.isdecimal() else None}


def label_mask(image):
    rgb=np.asarray(image, dtype=np.int16)
    return (rgb[:18].max(axis=2)-rgb[:18].min(axis=2)<9) & (rgb[:18].mean(axis=2)>88)


def fps_labels(image, template):
    # Count repeated copies of the actual FPS label. Old digits or lettering
    # can survive in preserved flip buffers after the overlay changes position.
    mask=label_mask(image)
    candidates=np.lib.stride_tricks.sliding_window_view(mask, template.shape)[0]
    common=np.count_nonzero(candidates & template,axis=(1,2))
    total=np.count_nonzero(candidates,axis=(1,2))+template.sum()
    matches=np.flatnonzero(2*common/np.maximum(1,total)>.86)
    return [int(group[0]) for group in np.split(matches,np.flatnonzero(np.diff(matches)>3)+1) if len(group)]


def compare(args):
    args.output.mkdir(parents=True, exist_ok=True)
    rows = []
    app = subprocess.Popen([str(args.exe.resolve())], env={**os.environ, "BING_WALLPAPER_CONFIRM_WINDOW":"1"})
    trace = None
    held = False
    cursor = w.POINT()
    u.GetCursorPos(c.byref(cursor))
    live = w.BOOL()
    if not u.SystemParametersInfoW(38, 0, c.byref(live), 0):
        raise c.WinError()
    try:
        if not live and not u.SystemParametersInfoW(37, 1, None, 2):
            raise c.WinError()
        deadline = time.monotonic()+40
        hwnd = None
        while time.monotonic()<deadline and app.poll() is None:
            hwnd = motion.window_for(app.pid)
            if hwnd:
                break
            time.sleep(.1)
        if not hwnd:
            raise RuntimeError("The packaged application did not open its own window")
        motion.focus(hwnd)
        time.sleep(10)
        path = args.output / "presents.csv"
        trace = subprocess.Popen([str(args.presentmon.resolve()), "--process_id", str(app.pid),
                                  "--session_name", f"WallpaperHud-{app.pid}",
                                  "--v1_metrics", "--qpc_time_ms", "--timed", "54",
                                  "--terminate_after_timed", "--output_file", str(path)],
                                 stdout=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW)
        def sample(phase):
            if u.GetForegroundWindow()!=hwnd:
                front=u.GetForegroundWindow()
                pid=w.DWORD()
                u.GetWindowThreadProcessId(front,c.byref(pid))
                name=c.create_unicode_buffer(160)
                u.GetClassNameW(front,name,len(name))
                raise RuntimeError(f"Test window lost foreground to PID {pid.value}, class {name.value}")
            x,y,width,_ = client(hwnd)
            ts = time.perf_counter()
            band = ImageGrab.grab((x,y,x+width,y+36), all_screens=True).convert("RGB")
            rows.append((phase,width,ts,band))

        def series(phase, seconds, scroll=False):
            x,y,width,height = client(hwnd)
            pos = ((y+height//2)<<16) | ((x+width*4//5)&65535)
            start = time.perf_counter()
            for i in range(seconds*15):
                if scroll:
                    delta = -480 if (i//30)%2 == 0 else 480
                    if not u.PostMessageW(hwnd, 0x20a, (delta & 65535)<<16, pos):
                        raise c.WinError()
                if i%15==10:
                    sample(phase)
                time.sleep(max(0, start+(i+1)/15-time.perf_counter()))
        series("idle", 4)
        series("scroll", 14, True)
        l,t,r,b = motion.bounds(hwnd)
        corner = (r-3,b-3)
        u.SetCursorPos(*corner)
        time.sleep(.15)
        if u.SendMessageW(hwnd, 0x84, 0, (corner[1]<<16)|corner[0]) != 17:
            raise RuntimeError("Bottom-right resize grip missing")
        u.mouse_event(2,0,0,0,0)
        held = True
        for phase,dx,dy in [("held-wide",220,65),("held-narrow",-260,-65)]:
            u.SetCursorPos(corner[0]+dx,corner[1]+dy)
            series(phase,4)
        u.mouse_event(4,0,0,0,0)
        held = False
        series("released",4)
        # Keep the client width, move away from the monitor center.
        l,t,r,b = motion.bounds(hwnd)
        if not u.SetWindowPos(hwnd,None,max(8,l-230),t,0,0,0x15):
            raise c.WinError()
        series("moved",5,True)
        # Release at a larger final size as well. Test live resizing on
        # the moved window so a monitor-centered overlay cannot pass.
        _,_,r,b = motion.bounds(hwnd)
        u.SetCursorPos(r-3,b-3)
        time.sleep(.15)
        if u.SendMessageW(hwnd, 0x84, 0, ((b-3)<<16)|(r-3)) != 17:
            raise RuntimeError("Moved window has no resize grip")
        u.mouse_event(2,0,0,0,0)
        held = True
        u.SetCursorPos(r+220,b+45)
        series("growing",4)
        u.mouse_event(4,0,0,0,0)
        held = False
        series("released-wide",4)
        if trace.wait(timeout=50) != 0:
            raise RuntimeError("PresentMon failed")
    finally:
        if held:
            u.mouse_event(4,0,0,0,0)
        u.SetCursorPos(cursor.x,cursor.y)
        if not live:
            u.SystemParametersInfoW(37,0,None,2)
        if app.poll() is None:
            app.terminate()
        app.wait()
        if trace is not None and trace.poll() is None:
            # Let PresentMon tear down its private ETW session even on failure.
            trace.wait(timeout=60)
        for i,(phase,_,_,band) in enumerate(rows):
            band.save(args.output / f"{i:02}-{phase}.png")

    with path.open(encoding="utf-8-sig") as file:
        frames=[{k.lower():v for k,v in f.items()} for f in csv.DictReader(file)]
    # PresentMon 2.6 writes seconds in the legacy QPCTime column with
    # --v1_metrics --qpc_time_ms. Check the units against the capture clock.
    first=float(frames[0]["qpctime"])
    factor=min((1,.001),key=lambda unit:abs(first*unit-rows[0][2]))
    if abs(first*factor-rows[0][2])>50:
        raise RuntimeError("PresentMon and the overlay samples do not share a clock")
    presented=sorted(float(f["qpctime"])*factor for f in frames)
    chain_starts=sorted((float(f["qpctime"])*factor,f["swapchainaddress"]) for f in frames)
    visible=sorted(float(f["qpctime"])*factor+float(f["msuntildisplayed"])/1000 for f in frames
                   if f["dropped"]=="0" and f["msuntildisplayed"] not in ("NA",""))
    results=[]
    sheet=Image.new("RGB",(390,24*((len(rows)+1)//2)),"white")
    draw=ImageDraw.Draw(sheet)
    with PyTessBaseAPI(path=str(args.tessdata),lang="eng",psm=PSM.SINGLE_WORD) as ocr:
        ocr.SetVariable("tessedit_char_whitelist","0123456789")
        template=None
        for phase,_,_,band in rows:
            reading=read_overlay(band,ocr)
            if phase=="scroll" and reading and reading["fps"]:
                left=reading["left"]
                candidate=label_mask(band)[:,left+7:left+34]
                if 25<candidate.sum()<200:
                    template=candidate
                    break
        for i,(phase,width,ts,band) in enumerate(rows):
            reading=read_overlay(band,ocr)
            # Save every original displayed strip so any OCR value can be audited.
            row={"phase":phase,"width":width,"qpcSeconds":ts,"overlay":reading}
            last=bisect.bisect_right(presented,ts)-1
            row["swapChain"]=chain_starts[last][1] if last>=0 else None
            if template is not None and phase not in ("held-wide","held-narrow","growing"):
                row["fpsLabelsAt"]=fps_labels(band,template)
            if reading:
                row["centerOffset"]=(reading["right"]+reading["left"]-width)/2
                x,y=(i%2)*195,(i//2)*24
                draw.text((x+2,y+2),f"{i} {phase}",fill="black")
                sheet.paste(band.crop((reading["left"],0,reading["left"]+94,21)),(x+97,y))
            for key,stamps in [("displayed",visible),("submitted",presented)]:
                row[key]=bisect.bisect_right(stamps,ts)-bisect.bisect_right(stamps,ts-1) if stamps and stamps[0]<=ts-1<=ts<=stamps[-1] else None
            results.append(row)
    sheet.save(args.output/"readings.png")
    (args.output/"gamepp.json").write_text(json.dumps(results,indent=2),encoding="utf8")
    for phase in dict.fromkeys(t[0] for t in rows):
        selected=[r for r in results if r["phase"]==phase]
        print(phase, [(r["overlay"]["fps"] if r["overlay"] else None,r.get("centerOffset"),r["displayed"]) for r in selected],flush=True)
    if not any(r["displayed"] and r["overlay"] and r["overlay"]["fps"] for r in results):
        raise RuntimeError("No simultaneous GamePP and displayed-frame samples")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ("exe","output","presentmon","tessdata"):
        parser.add_argument(name,type=Path)
    compare(parser.parse_args())
