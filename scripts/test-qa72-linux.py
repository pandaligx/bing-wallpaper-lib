"""Temporary desktop checks for the draft. The AppImage stays unmodified."""
import hashlib, io, json, os, signal, subprocess as sp, sys, tempfile, time
from pathlib import Path
from PIL import Image, ImageChops, ImageStat, ImageGrab

assert os.getenv("RUNNER_ENVIRONMENT") == "github-hosted" and os.getenv("DISPLAY")
def measure_blur():
    """Only the native NSH test fixture is varied. No package is rebuilt."""
    entry = Path("desktop/src/ui/PhotoViewer.tsx")
    test = Path("scripts/test-nsh-appearance.mjs")
    original, scenario = entry.read_bytes(), test.read_bytes()
    before = b"useDialogBackdrop(8);"
    assert original.count(before) == 1
    samples = Path("target/gtk72")
    samples.mkdir(parents=True, exist_ok=True)
    steps = """
await app.setViewport(1100,740);
await app.waitFor("latest-photo", {timeout: 30000});
await app.setColorScheme("dark");
const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));
await pause(850);
for (let round = 0; round < 6; round++) {
  for (const area of round % 2 ? ["preview", "exit"] : ["exit", "preview"]) {
    const exit = area === "exit";
    const button = exit ? "cancel-exit" : "close-preview";
    const start = Date.now();
    if (exit) await app.window("main").pressClose();
    else await app.press("latest-photo");
    await app.waitFor(button, {timeout:15000});
    const shown = Date.now();
    await capture(area + "-sample.png");
    const painted = Date.now();
    await pause(270);
    await capture(area + "-steady.png");
    const leaving = Date.now();
    await app.press(button);
    await app.waitFor(button, {state: "gone", timeout:15000});
    const closed = Date.now();
    await capture(area + "-" + round + "-" + (shown-start) + "-" + (painted-start) + "-" + (closed-leaving) + ".png");
    await pause(360);
  }
}
"""
    try:
        test.write_text(steps)
        # Two warm/cold pairs in alternating order on the same native runner.
        for i, mode in enumerate(["normal", "baseline18", "baseline18", "normal"]):
            cur = samples / f"{i}-{mode}"
            cur.mkdir()
            entry.write_bytes(original if mode=="normal" else original.replace(before, b"useDialogBackdrop(18);"))
            env = dict(os.environ, NSH_EVIDENCE_DIR=str(cur.resolve()), XDG_CURRENT_DESKTOP="GNOME")
            env.pop("BING_WALLPAPER_TEST_PROFILE",None)
            begin = time.monotonic()
            sp.run(["node","scripts/run-nsh-native-check.mjs","appearance","linux"],env=env,timeout=380,check=True)
            elapsed = time.monotonic()-begin
            records = []
            for f in sorted(cur.glob("*-*-*-*-*.png")):
                area, rnd, opened, captured, closed = f.stem.split("-")
                records.append(dict(scene=area, index=int(rnd), presentation=int(opened),
                                    capture=int(captured), dismissal=int(closed)))
                f.unlink()
            assert len(records)==12, records
            (cur/"timings.json").write_text(json.dumps(dict(mode=mode, wallSeconds=elapsed, units="ms", samples=records)))
            print("GTK overlay measurement",i,mode,"native events",len(records),flush=True)
    finally:
        test.write_bytes(scenario)
        entry.write_bytes(original)

if sys.argv[1:] == ["--gtk"]:
    measure_blur()
    sys.exit(0)

image, out = (Path(s).resolve() for s in sys.argv[1:])
out.mkdir(parents=True, exist_ok=True)

# All runs use this same, disposable virtual X display. The official baseline
# is checked against the locally verified, published 0.3.6 manifest.
if "BWL_SAMPLE_ID" not in os.environ:
    assert image.is_file() and not (out / "gallery-memory.jsonl").exists()
    staging = Path(tempfile.mkdtemp(dir=os.environ["RUNNER_TEMP"], prefix="resident-"))
    old = staging / "BingWallpaperLib-v0.3.6-linux-x86_64.AppImage"
    url = "https://github.com/pandaligx/bing-wallpaper-lib/releases/download/v0.3.6/" + old.name
    sp.run(["curl", "--fail", "--location", "--silent", "--show-error", "--proto", "=https",
            "--proto-redir", "=https", "--max-time", "140", "--retry", "2", "--output", str(old), url],
           timeout=450, check=True)
    assert old.stat().st_size == 60340728
    assert hashlib.sha256(old.read_bytes()).hexdigest() == "2b2a212b2da03b37cd6e398ce71b6dbb2d42aad7a111e12b665de0f6abbec184"
    old.chmod(0o700)
    # Reversing the order puts both sides on a cold and a warm display.
    # An alternative GSK timeout is process-local and absent in the package.
    for index, mode in enumerate(["standard", "stable", "short", "short", "stable", "standard"]):
        selected = old if mode == "stable" else image
        target = out if index == 0 else staging / str(index)
        args = dict(os.environ, BWL_SAMPLE_ID=str(index), BWL_SAMPLE_MODE=mode)
        args.pop("GSK_CACHE_TIMEOUT", None)
        if mode == "short":
            args["GSK_CACHE_TIMEOUT"] = "3"
        print("Comparing", index, mode, flush=True)
        sp.run([sys.executable, __file__, str(selected), str(target)], env=args, check=True, timeout=269)
        if index:
            with (out / "gallery-memory.jsonl").open("a") as log:
                log.write((target / "gallery-memory.jsonl").read_text())
    print("PASS native Linux cold/warm runs and long reclaim", flush=True)
    sys.exit(0)

sample = int(os.environ["BWL_SAMPLE_ID"])
mode = os.environ["BWL_SAMPLE_MODE"]
digest = hashlib.sha256(image.read_bytes()).hexdigest()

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
def measure(phase, **timing):
    assert child.poll() is None
    status = (proc/"status").read_text().splitlines()
    fields = {k:int(v.strip().split()[0]) for k,v in (s.split(":",1) for s in status)
              if k in {"VmRSS","RssAnon","Threads","VmHWM"}}
    counters = (proc/"stat").read_text().rsplit(")", 1)[-1].split()
    ticks = int(counters[11]) + int(counters[12])
    fields.update(phase=phase, fds=len(list((proc/"fd").iterdir())), trial=sample, mode=mode, sha=digest,
                  processMs=round(1000*ticks/os.sysconf("SC_CLK_TCK")), **timing)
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
    start_height=Image.open(out/"08-bing-dark.png").height
    measure("home")
    mouse(75,118,"click","1")
    time.sleep(2)
    base=shot("09-spotlight")
    print("gallery difference",diff(start,base))
    assert diff(start,base)>3
    # Move past the 120-card cache and return, using the real GTK event path.
    for i in range(3):
        mouse(750,485,"click","--repeat","310","--delay","16","5")
        time.sleep(1)
        after=shot(f"10-scrolled-{i}")
        assert diff(base,after)>3, "scroll did not change the gallery"
        measure("down-"+str(i))
        mouse(750,485,"click","--repeat","320","--delay","16","4")
        time.sleep(1.4)
        measure("up-"+str(i))
    before=shot("11-before-minimize")
    # Observe a short absence, each idle tier and a pause longer than
    # GTK 4.14's normal 15 second cache collection period.
    pos = dict(line.split("=", 1) for line in run("xdotool", "getwindowgeometry", "--shell", hwnd).decode().splitlines() if "=" in line)
    rx, ry, width, height = (int(pos[k]) for k in ("X", "Y", "WIDTH", "HEIGHT"))
    field_rect = (rx+width//3, ry+height//5, rx+width-32, ry+height-110)
    try:
        test = ImageGrab.grab(bbox=field_rect, xdisplay=os.environ["DISPLAY"])
        direct = max(ImageStat.Stat(test).stddev)>8
    except (OSError,RuntimeError,ValueError,NotImplementedError):
        direct = False
    for index, dwell in enumerate((4.8, .22, 1.65, 4.8, 2.05, 4.8, 23.0)):
        run("xdotool","windowminimize",hwnd)
        started=time.monotonic()
        if dwell>4:
            time.sleep(2.05)
            measure("cache-"+str(index),hiddenMs=round(1000*(time.monotonic()-started)))
        if index == 6:
            for seconds in (5, 10, 16):
                time.sleep(max(.001,seconds-(time.monotonic()-started)))
                measure("long-"+str(seconds),hiddenMs=round(1000*(time.monotonic()-started)))
        time.sleep(max(.001,dwell-(time.monotonic()-started)))
        hidden=sp.run(["xdotool","search","--onlyvisible","--pid",str(pid),"--name","必应每日壁纸库"],stdout=sp.PIPE,timeout=5)
        assert hwnd not in hidden.stdout.decode().splitlines()
        measure("hidden-"+str(index),hiddenMs=round(1000*(time.monotonic()-started)))
        if direct:
            background = ImageGrab.grab(bbox=field_rect, xdisplay=os.environ["DISPLAY"])
            blank = background.convert("RGB").resize((72,48))
        mapped=time.monotonic()
        run("xdotool","windowmap",hwnd)
        run("xdotool","windowactivate",hwnd)
        visible=None
        for probe in range(24):
            try:
                if direct:
                    field = ImageGrab.grab(bbox=field_rect, xdisplay=os.environ["DISPLAY"]).convert("RGB")
                else:
                    raw=run("import","-silent","-window",hwnd,"png:-")
                    im=Image.open(io.BytesIO(raw)).convert("RGB")
                    w,h=im.size
                    field=im.crop((w//3,h//5,w-32,h-110))
            except (sp.CalledProcessError,OSError):
                time.sleep(.08)
                continue
            if max(ImageStat.Stat(field).stddev)>8 and (not direct or diff(blank,field.resize((72,48)))>4):
                visible=round(1000*(time.monotonic()-mapped))
                break
            time.sleep(.08)
        time.sleep(1.45)
        after=shot(f"12-restored-{index}")
        assert max(ImageStat.Stat(after).stddev)>8, "missing restored gallery"
        measure("restored-"+str(index),firstTextureMs=visible,reader="xcb" if direct else "import")
        assert visible is not None,"no textured content after restoring"
    mouse(76, start_height-22,"click","1")
    time.sleep(1.5)
    shot("13-settings")
    print("PASS Linux gallery switches, three reversals and native minimize/restore",flush=True)
finally:
    for p in (child, wm):
        if p.poll() is None:
            os.killpg(p.pid,signal.SIGTERM)
        p.wait(timeout=15)
