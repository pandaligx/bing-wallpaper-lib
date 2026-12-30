"""Temporary desktop checks for the draft. The AppImage stays unmodified."""
import hashlib, io, json, os, signal, subprocess as sp, sys, tempfile, time
from pathlib import Path
from PIL import Image, ImageChops, ImageStat

assert os.getenv("RUNNER_ENVIRONMENT") == "github-hosted" and os.getenv("DISPLAY")
image, out = (Path(s).resolve() for s in sys.argv[1:])
out.mkdir(parents=True, exist_ok=True)
profile = Path(tempfile.mkdtemp(dir=os.environ["RUNNER_TEMP"], prefix="scroll72-"))
config = profile / "config/BingWallpaperLib"
config.mkdir(parents=True)
(config / "settings.json").write_text(json.dumps(dict(
    language="simplified_chinese", theme_preference="dark", smooth_wheel=True,
    auto_update_enabled=False, background_resident_enabled=False,
)))
(config / "update-region").write_text("international")
env = dict(os.environ, APPIMAGE_EXTRACT_AND_RUN="1", XDG_CURRENT_DESKTOP="GNOME",
           XDG_CONFIG_HOME=str(profile / "config"), XDG_DATA_HOME=str(profile / "data"),
           XDG_CACHE_HOME=str(profile / "cache"), BING_WALLPAPER_CONFIRM_WINDOW="1")
print("Isolated AppImage", hashlib.sha256(image.read_bytes()).hexdigest(), flush=True)
def run(*a):
    return sp.check_output(a, timeout=10)
def mouse(x, y, *args):
    run("xdotool", "mousemove", "--window", hwnd, str(x), str(y), *args)
def shot(name):
    raw = run("import", "-silent", "-window", hwnd, "png:-")
    snap = Image.open(io.BytesIO(raw)).convert("RGB")
    snap.save(out / f"{name}.png")
    w, h = snap.size
    return snap.crop((w//3, h//5, w-32, h-110)).resize((72,48))
def diff(a,b):
    return round(sum(ImageStat.Stat(ImageChops.difference(a,b)).mean)/3,1)
def measure(phase):
    assert child.poll() is None
    status = (proc/"status").read_text().splitlines()
    fields = {k:int(v.strip().split()[0]) for k,v in (s.split(":",1) for s in status)
              if k in {"VmRSS","RssAnon","Threads","VmHWM"}}
    fields.update(phase=phase, fds=len(list((proc/"fd").iterdir())))
    print(json.dumps(fields),flush=True)
    with (out/"gallery-memory.jsonl").open("a") as f:
        print(json.dumps(fields), file=f)
wm = sp.Popen(["openbox", "--sm-disable"], start_new_session=True)
time.sleep(1.5)
assert wm.poll() is None
child = sp.Popen([image],env=env,start_new_session=True)
try:
    for _ in range(120):
        assert child.poll() is None
        found=sp.run(["xdotool","search","--onlyvisible","--name","必应每日壁纸库"],stdout=sp.PIPE,timeout=5)
        if found.stdout.strip():
            hwnd=found.stdout.decode().strip().splitlines()[-1]
            break
        time.sleep(.5)
    else: raise RuntimeError("no X11 gallery")
    pid=int(run("xdotool","getwindowpid",hwnd))
    assert os.getpgid(pid)==child.pid or "BingWallpaper" in os.readlink(f"/proc/{pid}/exe")
    proc=Path("/proc")/str(pid)
    time.sleep(4)
    start=shot("08-bing-dark")
    measure("home")
    mouse(75,118,"click","1")
    time.sleep(2)
    base=shot("09-spotlight")
    print("gallery difference",diff(start,base))
    assert diff(start,base)>3
    # Move past the 120-card cache and return, using the real GTK event path.
    for i in range(3):
        mouse(750,485,"click","--repeat","110","--delay","24","5")
        time.sleep(1)
        after=shot(f"10-scrolled-{i}")
        assert diff(base,after)>3, "scroll did not change the gallery"
        measure("down-"+str(i))
        mouse(750,485,"click","--repeat","118","--delay","24","4")
        time.sleep(1.4)
        measure("up-"+str(i))
    before=shot("11-before-minimize")
    run("xdotool","windowminimize",hwnd)
    time.sleep(4)
    hidden=sp.run(["xdotool","search","--onlyvisible","--pid",str(pid),"--name","必应每日壁纸库"],stdout=sp.PIPE,timeout=5)
    assert hwnd not in hidden.stdout.decode().splitlines()
    measure("minimized")
    run("xdotool","windowmap",hwnd)
    run("xdotool","windowactivate",hwnd)
    time.sleep(2)
    after=shot("12-restored")
    assert max(ImageStat.Stat(after).stddev)>8, "missing restored gallery"
    measure("restored")
    mouse(76,758,"click","1")
    time.sleep(1.5)
    shot("13-settings")
    print("PASS Linux gallery switches, three reversals and native minimize/restore",flush=True)
finally:
    for p in (child, wm):
        if p.poll() is None:
            os.killpg(p.pid,signal.SIGTERM)
        p.wait(timeout=15)
