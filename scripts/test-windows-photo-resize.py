"""Track two details inside one real wallpaper while the bottom-right grip is held."""
import argparse
import ctypes as c
from ctypes import wintypes as w
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import time

import dxcam
import numpy as np
from PIL import ImageGrab

spec = importlib.util.spec_from_file_location("motion", Path(__file__).with_name("test-windows-window-motion.py"))
motion = importlib.util.module_from_spec(spec)
spec.loader.exec_module(motion)
u = motion.u
LOW, HIGH = 920, 1110


def client(hwnd):
    size, origin = w.RECT(), w.POINT()
    if not u.GetClientRect(hwnd, c.byref(size)) or not u.ClientToScreen(hwnd, c.byref(origin)):
        raise c.WinError()
    return origin.x, origin.y, size.right, size.bottom


def capture(exe, output, duration, gallery=False):
    small,large=(1160,1310) if gallery else (LOW,HIGH)
    child = subprocess.Popen([str(exe.resolve())], env={**os.environ, "BING_WALLPAPER_CONFIRM_WINDOW":"1"})
    live = w.BOOL()
    pointer = w.POINT()
    u.GetCursorPos(c.byref(pointer))
    held = False
    camera = None
    if not u.SystemParametersInfoW(38,0,c.byref(live),0):
        raise c.WinError()
    motion.timer.timeBeginPeriod(1)
    try:
        if not live and not u.SystemParametersInfoW(37,1,None,0):
            raise c.WinError()
        end=time.monotonic()+35
        hwnd = None
        while time.monotonic()<end and child.poll() is None:
            hwnd=motion.window_for(child.pid)
            if hwnd:
                break
            time.sleep(.1)
        if not hwnd:
            raise RuntimeError("Packaged application has no visible window")
        motion.focus(hwnd)
        time.sleep(5)
        x,y,width,height=client(hwnd)
        if not gallery:
            u.SetCursorPos(x+int(.6*width),y+int(.20*height))
            u.mouse_event(2,0,0,0,0)
            u.mouse_event(4,0,0,0,0)
            time.sleep(2)
        x,y,right,bottom=motion.bounds(hwnd)
        _,_,client_width,client_height=client(hwnd)
        border_x,border_y=right-x-client_width,bottom-y-client_height
        def set_width(width):
            if not u.SetWindowPos(hwnd,None,x,y,width+border_x,800+border_y,0x14):
                raise c.WinError()
            time.sleep(.65)
        set_width(small)
        left,top,_,height=client(hwnd)
        # The preview is width-limited throughout the sweep. Its center
        # scanline always samples the same horizontal line in the photo.
        # The native preview centers the photo and the 44 px action area
        # as a group at 100% DPI. Match the photo's center at both widths.
        center=top+(height-44)//2
        strip=(left+25,center-2,left+HIGH-25,center+3)
        def profile(image):
            return np.asarray(image,dtype=np.float32)[...,:3].mean(axis=(0,2))
        def still(width):
            band=ImageGrab.grab((strip[0],strip[1],left+width-25,strip[3]),all_screens=True)
            return profile(band)
        low=still(small)
        ImageGrab.grab((left,top,left+small,top+height),all_screens=True).save(output/"narrow.png")
        set_width(large)
        high=still(large)
        if gallery:
            # At 100% on this fixture both widths show four gallery columns.
            # Save the endpoints so the sampled rectangle can be checked.
            ImageGrab.grab((left,top,left+large,top+height),all_screens=True).save(output/"wide.png")
            region=(left+220,top+497,left+340,top+530)
            last_patch=None
            gallery_changes=[]
            quiet_changes=0
        # Start at the left extremum and alternate growing and shrinking.
        set_width(small)
        _,_,r,b=motion.bounds(hwnd)
        corner=(r-3,b-3)
        u.SetCursorPos(*corner)
        time.sleep(.12)
        if u.SendMessageW(hwnd,0x84,0,(corner[1]<<16)|corner[0]) != 17:
            raise RuntimeError("Expected the actual bottom-right resize grip")
        camera=dxcam.create(output_color="BGRA")
        if gallery:
            stopped=time.perf_counter()+.45
            while time.perf_counter()<stopped:
                image=camera.grab(region=region)
                if image is not None:
                    patch=image[...,:3].astype(np.int16)
                    if last_patch is not None and np.abs(patch-last_patch).mean()>.35:
                        quiet_changes+=1
                    last_patch=patch
                time.sleep(.002)
            if last_patch is None or quiet_changes or last_patch.std()<10:
                raise RuntimeError("Gallery patch was blank or moved with the mouse at rest")
        u.mouse_event(2,0,0,0,0)
        held=True
        start=time.perf_counter()
        captures=[]
        line=None
        previous_step=-1
        while (elapsed:=time.perf_counter()-start)<8*duration:
            step=int(elapsed*240)
            if step!=previous_step:
                leg,part=divmod(elapsed,duration)
                pos=part/duration if int(leg)%2==0 else 1-part/duration
                u.SetCursorPos(corner[0]+round(pos*(large-small)),corner[1])
                previous_step=step
            if u.GetForegroundWindow()!=hwnd:
                raise RuntimeError("Photo lost foreground while resizing")
            width=client(hwnd)[2]
            # Capture only application pixels, including while shrunk.
            if gallery:
                image=camera.grab(region=region)
                if image is not None:
                    patch=image[...,:3].astype(np.int16)
                    if np.abs(patch-last_patch).mean()>.35:
                        gallery_changes.append(time.perf_counter()-start)
                        last_patch=patch
                time.sleep(.001)
                continue
            image=camera.grab(region=(strip[0],strip[1],left+width-25,strip[3]))
            if image is not None:
                line=profile(image)
            if line is not None:
                captures.append((time.perf_counter()-start,width,line))
            time.sleep(.001)
        if gallery:
            spans=[]
            for leg in range(8):
                a,b=leg*duration+.08,(leg+1)*duration-.08
                changes=[t for t in gallery_changes if a<t<b]
                if len(changes)<20:
                    raise RuntimeError("The gallery photo did not follow the drag")
                gaps=np.diff([a,*changes,b])*1000
                spans.append({"direction":"grow" if leg%2==0 else "shrink","changes":len(changes),
                              "p95PixelChangeMs":round(float(np.percentile(gaps,95)),2),"maxPixelChangeMs":round(float(gaps.max()),2)})
            (output/"gallery-motion.json").write_text(json.dumps({"clientRegion":[220,497,340,530],
                "legSeconds":duration,"legs":spans,"pixelChanges":gallery_changes}),encoding="utf8")
            print(spans,flush=True)
            return None
        return low,high,captures,duration
    finally:
        if held:
            u.mouse_event(4,0,0,0,0)
        if camera:
            camera.release()
        u.SetCursorPos(pointer.x,pointer.y)
        if not live:
            u.SystemParametersInfoW(37,0,None,0)
        motion.timer.timeEndPeriod(1)
        if child.poll() is None:
            child.terminate()
        child.wait()


def locate(line,template,x,ratio):
    # Correlation uses brightness changes, so a uniform change in exposure
    # cannot move the measured feature. Search near its predicted location.
    half=round((len(template)-1)*ratio/2)
    sampled=np.interp(np.linspace(0,len(template)-1,2*half+1),np.arange(len(template)),template)
    sampled-=sampled.mean()
    lo=max(0,round(x)-half-37)
    strip=line[lo:min(len(line),round(x)+half+38)].astype(np.float64)
    if len(strip)<len(sampled):
        return float("nan"),0
    n=len(sampled)
    sums=np.r_[0.,strip.cumsum()]
    squared=np.r_[0.,(strip**2).cumsum()]
    norm=np.sqrt(np.maximum(1e-8,squared[n:]-squared[:-n]-(sums[n:]-sums[:-n])**2/n))
    scores=np.correlate(strip,sampled,"valid")/(norm*max(1,np.linalg.norm(sampled)))
    i=int(scores.argmax())
    fine=0
    if 0<i<len(scores)-1:
        a,b,d=scores[i-1:i+2]
        if 2*b-a-d>1e-7:
            fine=float(np.clip((d-a)/(2*(2*b-a-d)),-.5,.5))
    return lo+i+half+fine,float(scores[i])


def measure(low,high,captures,duration,output):
    ratio=(HIGH-32)/(LOW-32)
    anchors=[]
    for start,end in ((.18,.41),(.59,.81)):
        options=[]
        for x in range(int(start*len(low)),int(end*len(low)),4):
            template=low[x-14:x+15].astype(np.float64)
            if template.std()<8:
                continue
            at,score=locate(high,template,(x+9)*ratio-9,ratio)
            if score>.91 and abs(at-((x+9)*ratio-9))<8:
                options.append((template.std()*score,x,at,template))
        if not options:
            raise RuntimeError("Could not identify the same photographic detail at both reference sizes")
        _,x,at,template=max(options,key=lambda option:option[0])
        anchors.append((x,at,template))
    low_span=anchors[1][0]-anchors[0][0]
    high_span=anchors[1][1]-anchors[0][1]
    if high_span-low_span<35:
        raise RuntimeError("The two features did not magnify with the client")
    rows=[]
    pixel_changes=[]
    last_pixels=None
    for ts,width,line in captures:
        # Use a fixed rectangle inside the photo. The changing right edge of
        # the client and the desktop outside it cannot count as image motion.
        pixels=line[LOW//3:2*LOW//3]
        if last_pixels is None or np.mean(np.abs(pixels-last_pixels))>.12:
            pixel_changes.append(ts)
            last_pixels=pixels
        fraction=(width-LOW)/(HIGH-LOW)
        found=[locate(line,t,x+fraction*(y-x),1+fraction*(ratio-1)) for x,y,t in anchors]
        confidence=min(f[1] for f in found)
        effective=LOW+(HIGH-LOW)*(found[1][0]-found[0][0]-low_span)/(high_span-low_span)
        rows.append((round(ts,5),width,round(effective,3),round(confidence,3)))
    spans=[]
    for leg in range(8):
        group=[r for r in rows if leg*duration+.08<r[0]<(leg+1)*duration-.08]
        valid=[r for r in group if r[3]>=.85]
        if len(valid)<.85*len(group) or len(valid)<40:
            raise RuntimeError(f"Photo tracking was unreliable during leg {leg+1}")
        anchor=valid[0]
        gaps=[]
        for row in valid[1:]:
            if abs(row[2]-anchor[2])>=.8:
                if abs(row[1]-anchor[1])>=2:
                    gaps.append((row[0]-anchor[0])*1000)
                anchor=row
        steps=np.diff([r[2] for r in valid])*(1 if leg%2==0 else -1)
        bounds=(leg*duration+.08,(leg+1)*duration-.08)
        changes=[t for t in pixel_changes if bounds[0]<t<bounds[1]]
        intervals=np.diff([bounds[0],*changes,bounds[1]])*1000
        spans.append({"direction":"grow" if leg%2==0 else "shrink","samples":len(valid),
                      "pixelChanges":len(changes),
                      "p95PixelChangeMs":round(float(np.percentile(intervals,95)),2),
                      "maxPixelChangeMs":round(float(intervals.max()),2),
                      "p95ChangeMs":round(float(np.percentile(gaps,95)),2) if gaps else None,
                      "maxChangeMs":round(max(gaps),2) if gaps else None,
                      "oppositeStepsOver1_5px":int(np.sum(steps < -1.5)),
                      "maxOppositePx":round(max(0.,-float(steps.min())),2),
                      "p95GeometryErrorPx":round(float(np.percentile([abs(r[1]-r[2]) for r in valid],95)),2)})
    result={"features":[[x,round(y,2)] for x,y,_ in anchors],"legSeconds":duration,
            "legs":spans,"samples":rows,"pixelChanges":pixel_changes}
    (output/"photo-motion.json").write_text(json.dumps(result),encoding="utf8")
    print(spans,flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ("exe","output"):
        parser.add_argument(name,type=Path)
    parser.add_argument("--leg-seconds",type=float,choices=(.8,1.4),default=1.4)
    parser.add_argument("--gallery",action="store_true",help="Track visible pixels inside the first gallery thumbnail at 100% DPI")
    args=parser.parse_args()
    args.output.mkdir(parents=True,exist_ok=True)
    data=capture(args.exe,args.output,args.leg_seconds,args.gallery)
    if data is not None:
        measure(*data,args.output)
