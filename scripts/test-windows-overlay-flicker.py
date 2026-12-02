"""Sample the real Windows swap chain during gallery, diagnostic and quit overlays.

Run against a local test executable on the default 1160 x 780 client at 100% DPI.
The tested switch is changed through the UI and restored before the process exits.
"""
import argparse
import ctypes
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import time

import dxcam
import numpy as np
from PIL import Image, ImageGrab

spec = importlib.util.spec_from_file_location("window", Path(__file__).with_name("test-windows-window-motion.py"))
win = importlib.util.module_from_spec(spec)
spec.loader.exec_module(win)


def run(exe, out):
    out.mkdir(parents=True, exist_ok=True)
    prefs = Path(os.environ["LOCALAPPDATA"]) / "BingWallpaperLib/settings.json"
    def enabled():
        return json.loads(prefs.read_bytes()).get("show_fps", True)
    initial = enabled()
    pointer = win.w.POINT()
    win.u.GetCursorPos(ctypes.byref(pointer))
    process = subprocess.Popen([str(exe)], env={**os.environ, "BING_WALLPAPER_CONFIRM_WINDOW":"1"})
    camera = None
    results = []
    try:
        for _ in range(200):
            hwnd = win.window_for(process.pid)
            if hwnd or process.poll() is not None:
                break
            time.sleep(.1)
        if not hwnd:
            raise RuntimeError("The shipping executable did not own a visible window")
        win.focus(hwnd)
        l,t,r,b = win.bounds(hwnd)
        width,height = r-l,b-t
        if abs(width-1176)>3 or abs(height-789)>3:
            raise RuntimeError(f"Expected the default 100% DPI window; received {width} x {height}")
        def move(x,y):
            if win.u.GetForegroundWindow()!=hwnd:
                raise RuntimeError("Lost foreground focus")
            win.u.SetCursorPos(l+x,t+y)
        def click(x,y):
            move(x,y)
            win.u.mouse_event(2,0,0,0,0)
            win.u.mouse_event(4,0,0,0,0)
        def escape():
            win.u.keybd_event(27,0,0,0);win.u.keybd_event(27,0,2,0)
            time.sleep(.45)
        def sidebar_detail():
            img=np.asarray(ImageGrab.grab((l+19,t+45,l+135,t+165)).convert("L"),dtype=np.int16)
            return np.sqrt(np.mean(np.diff(img.astype(float),axis=1)**2))
        def snap(name):
            ImageGrab.grab((l,t,r,b)).save(out/(name+".png"))
        def section_settings():
            click(42,60);time.sleep(.2);click(40,height-29);time.sleep(.3)
            move(635,450)
            for _ in range(12):
                win.u.mouse_event(0x800,0,0,600,0);time.sleep(.035)
            time.sleep(.55)
        def show_fps(wanted):
            if enabled()!=wanted:
                section_settings()
                click(width-125,253)
                for _ in range(40):
                    if enabled()==wanted:break
                    time.sleep(.05)
                assert enabled()==wanted,"FPS toggle did not take effect"
            click(42,60);time.sleep(.45)
        camera=dxcam.create(output_color="BGRA")
        # 8 x 8 pixel blocks. Count an impulse only when a block changes by at
        # least five levels and then returns close to its starting value.
        regions={"fps":(324,2,404,42),"background":(20,3,316,43),
                 "actions":(width//2-80,height-103,width//2+80,height-55),
                 "left":(8,100,24,612),
                 "dialog":(width//2-264,height//2-120,width//2+264,height//2+120)}
        def record(label,duration,positions=()):
            previous=[]; impulses={k:0 for k in regions}; jumps=dict(impulses)
            peak=dict(impulses); frames=0; pos=-1
            start=time.perf_counter()
            while (elapsed:=time.perf_counter()-start)<duration:
                if positions:
                    nxt=min(len(positions)-1,int(elapsed*len(positions)/duration))
                    if nxt!=pos:
                        pos=nxt;move(*positions[pos])
                current=camera.grab(region=(l,t,r,b))
                if current is None:
                    time.sleep(.0008);continue
                frame={}
                for key,(x1,y1,x2,y2) in regions.items():
                    tile=current[y1:y2,x1:x2,:3].reshape((y2-y1)//8,8,(x2-x1)//8,8,3)
                    tile=tile.mean(axis=(1,3)).astype(np.float32)
                    frame[key]=tile
                    if previous:
                        delta=np.max(np.abs(tile-previous[-1][key]),axis=2)
                        jumps[key]+=int(delta.max()>=5)
                    if len(previous)==2:
                        a,b0=previous[0][key],previous[1][key]
                        excursion=np.max(np.abs(b0-a),axis=2)
                        returned=np.max(np.abs(tile-a),axis=2)<=2
                        n=int(np.count_nonzero((excursion>=5)&returned))
                        if n:
                            impulses[key]+=1
                            if n>peak[key]:
                                peak[key]=n
                                # Preserve the three readings including the anomalous middle frame.
                                np.savez_compressed(out/(label+"-"+key+".npz"), before=a, middle=b0, after=tile,
                                                    elapsed=elapsed, pointer_step=pos)
                previous=(previous+[frame])[-2:]
                frames+=1
            assert frames>=10, f"{label}: only {frames} composed frames"
            results.append(dict(scene=label,frames=frames,impulses=impulses,jumps=jumps,peakBlocks=peak))
        time.sleep(3)
        try:
            for fps in (True,False):
                show_fps(fps)
                tag="on" if fps else "off"
                clear=sidebar_detail()
                for iteration in range(2):
                    click(int(width*.42),int(height*.64))
                    record(f"{tag}-open-{iteration}",.8)
                    assert sidebar_detail()<clear*.6, "Preview did not cover the library"
                    snap(tag+"-preview")
                    positions=[(width//2+offset,height-77) for offset in (-56,-28,0,28,56,28,0,-28,-56)]
                    record(f"{tag}-hover-{iteration}",4.5,positions)
                    move(155,22);time.sleep(.45)
                    record(f"{tag}-preview-{iteration}",2.2)
                    escape()
                    assert sidebar_detail()>clear*.75, "Escape did not restore the gallery"
                section_settings()
                for _ in range(16):
                    win.u.mouse_event(0x800,0,0,-600,0);time.sleep(.04)
                time.sleep(.55);click(width-205,height-58)
                record(tag+"-diagnostics-open",.8)
                snap(tag+"-diagnostics")
                assert sidebar_detail()<clear*.6,"Diagnostics did not open"
                record(tag+"-diagnostics",3,[(width//2+dx,height//2+dy) for dx,dy in ((0,50),(150,65),(245,-50),(0,50))])
                escape()
                click(43,60);time.sleep(.4)
                win.u.PostMessageW(hwnd,0x10,0,0)
                record(tag+"-quit-open",.8)
                snap(tag+"-quit")
                assert sidebar_detail()<clear*.6,"Quit confirmation did not open"
                record(tag+"-quit",3,[(width//2+dx,height//2+25) for dx in (-67,65,-67,65)])
                escape()
                assert sidebar_detail()>clear*.75,"Quit cancellation did not return to the gallery"
        finally:
            if enabled()!=initial:
                escape();show_fps(initial)
    finally:
        if camera:camera.release()
        if process.poll() is None:process.terminate();process.wait(timeout=10)
        win.u.SetCursorPos(pointer.x,pointer.y)
        (out/"measurements.json").write_text(json.dumps(dict(executable=str(exe),
            sha256=hashlib.sha256(exe.read_bytes()).hexdigest(),samples=results),indent=2))
    for row in results:print(row["scene"],row["frames"],row["impulses"],row["jumps"])

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe",type=Path)
    parser.add_argument("output",type=Path)
    args=parser.parse_args()
    run(args.exe.resolve(),args.output.resolve())
