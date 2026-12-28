//! Desktop host for a local, verified MP4. The player owns all HWNDs it changes.
//! Nothing is injected into Explorer. No desktop, icon or wallpaper settings change.
use super::{Control, requested};
use crate::platform::windows::list_monitors;
use anyhow::{Context, Result, bail, ensure};
use std::{
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicI64, Ordering},
        mpsc::SyncSender,
    },
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{COLORREF, HWND, LPARAM, POINT, RECT, WPARAM},
        Graphics::Gdi::ScreenToClient,
        Media::MediaFoundation::*,
        System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
            CoUninitialize,
        },
        UI::{
            HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetThreadDpiAwarenessContext},
            Shell::{
                QUNS_NOT_PRESENT, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
                SHQueryUserNotificationState,
            },
            WindowsAndMessaging::*,
        },
    },
    core::{BSTR, HSTRING, Interface, implement, w},
};

pub(super) const PER_DISPLAY: bool = true;
pub(super) fn available() -> bool {
    bwl_motion_runtime::has_system_video()
}

struct Apartment;
impl Apartment {
    fn start() -> Result<Self> {
        ensure!(available(), "motion.media");
        // Player threads are dedicated to Media Foundation for their lifetime.
        unsafe {
            SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
            if let Err(e) = MFStartup(MF_VERSION, MFSTARTUP_FULL) {
                CoUninitialize();
                return Err(e.into());
            }
        }
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe {
            let _ = MFShutdown();
            CoUninitialize();
        }
    }
}

fn pump(ms: u32) -> Result<()> {
    unsafe {
        MsgWaitForMultipleObjectsEx(None, ms, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
        let mut msg = MSG::default();
        for _ in 0..256 {
            if !PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                break;
            }
            ensure!(msg.message != WM_QUIT, "motion.shell");
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Host {
    parent: HWND,
    below: HWND,
    raised: bool,
}
fn pid(hwnd: HWND) -> u32 {
    let mut id = 0;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut id)) };
    id
}
fn layout(shell: HWND) -> Option<Host> {
    let owner = pid(shell);
    if owner == 0 {
        return None;
    }
    unsafe {
        // New Explorer versions host a raised icon plane and a sibling worker
        // under Progman. Insert our own child just below the icon plane.
        if let Ok(view) = FindWindowExW(shell, None, w!("SHELLDLL_DefView"), None)
            && pid(view) == owner
            && FindWindowExW(shell, None, w!("WorkerW"), None)
                .is_ok_and(|child| pid(child) == owner)
        {
            return Some(Host {
                parent: shell,
                below: view,
                raised: true,
            });
        }
        // On the classic desktop the wallpaper WorkerW immediately follows
        // the top-level window containing SHELLDLL_DefView.
        let mut after = HWND::default();
        for _ in 0..1024 {
            let candidate = FindWindowExW(None, after, None, None).ok()?;
            after = candidate;
            if pid(candidate) != owner
                || FindWindowExW(candidate, None, w!("SHELLDLL_DefView"), None).is_err()
            {
                continue;
            }
            let parent = FindWindowExW(None, candidate, w!("WorkerW"), None).ok()?;
            if pid(parent) == owner
                && FindWindowExW(parent, None, w!("SHELLDLL_DefView"), None).is_err()
            {
                return Some(Host {
                    parent,
                    below: HWND_TOP,
                    raised: false,
                });
            }
        }
    }
    None
}
fn host() -> Result<Host> {
    unsafe {
        let shell = GetShellWindow();
        ensure!(
            !shell.0.is_null() && FindWindowW(w!("Progman"), None).ok() == Some(shell),
            "motion.shell"
        );
        if let Some(existing) = layout(shell) {
            return Ok(existing);
        }
        // Ask Explorer to create its wallpaper layer. This Explorer convention
        // has no public API contract, so validate the hierarchy and fail closed.
        let _ = SendMessageTimeoutW(
            shell,
            0x052C,
            WPARAM(0xD),
            LPARAM(1),
            SMTO_ABORTIFHUNG,
            1000,
            None,
        );
        for _ in 0..10 {
            if let Some(new) = layout(shell) {
                return Ok(new);
            }
            pump(50)?;
        }
    }
    bail!("motion.shell")
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Screen {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}
fn screens(target: &str) -> Result<Vec<Screen>> {
    let mut outputs: Vec<_> = list_monitors()?
        .into_iter()
        .filter(|m| target.is_empty() || m.id == target)
        .filter(|m| m.width > 0 && m.height > 0)
        .map(|m| Screen {
            x: m.left,
            y: m.top,
            w: m.width,
            h: m.height,
        })
        .collect();
    outputs.sort_by_key(|s| (s.x, s.y, s.w, s.h));
    outputs.dedup();
    ensure!(!outputs.is_empty(), "motion.display");
    Ok(outputs)
}
struct Surface(HWND);
impl Surface {
    fn new(host: Host, s: &Screen) -> Result<Self> {
        let mut origin = POINT { x: s.x, y: s.y };
        let mut ex = WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT;
        if host.raised {
            ex |= WS_EX_LAYERED;
        }
        unsafe {
            ensure!(
                ScreenToClient(host.parent, &mut origin).as_bool(),
                "motion.shell"
            );
            let me = Self(
                CreateWindowExW(
                    ex,
                    w!("STATIC"),
                    w!("BingWallpaperLib.Motion"),
                    WS_DISABLED | WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                    origin.x,
                    origin.y,
                    s.w,
                    s.h,
                    host.parent,
                    None,
                    None,
                    None,
                )
                .context("motion.surface")?,
            );
            if host.raised {
                SetLayeredWindowAttributes(me.0, COLORREF(0), 255, LWA_ALPHA)
                    .context("motion.alpha")?;
            }
            SetWindowPos(
                me.0,
                host.below,
                origin.x,
                origin.y,
                s.w,
                s.h,
                SWP_NOACTIVATE,
            )
            .context("motion.layer")?;
            Ok(me)
        }
    }
    fn show(&self, host: Host) -> Result<()> {
        unsafe {
            SetWindowPos(
                self.0,
                host.below,
                0,
                0,
                0,
                0,
                SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            )?;
        }
        Ok(())
    }
}
impl Drop for Surface {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.0);
        }
    }
}

#[implement(IMFMediaEngineNotify)]
struct Notification {
    error: Arc<AtomicI64>,
}
impl IMFMediaEngineNotify_Impl for Notification_Impl {
    fn EventNotify(&self, event: u32, param1: usize, param2: u32) -> windows_core::Result<()> {
        if matches!(
            MF_MEDIA_ENGINE_EVENT(event as i32),
            MF_MEDIA_ENGINE_EVENT_ERROR | MF_MEDIA_ENGINE_EVENT_STREAMRENDERINGERROR
        ) {
            self.error.store(
                ((param1 as i64) << 32 | i64::from(param2)).max(1),
                Ordering::Release,
            );
        }
        Ok(())
    }
}
struct Player {
    engine: IMFMediaEngine,
    error: Arc<AtomicI64>,
    surface: Surface,
}
impl Drop for Player {
    fn drop(&mut self) {
        unsafe {
            let _ = self.engine.Shutdown();
        }
    }
}
fn crop((w, h): (u32, u32), screen: &Screen) -> MFVideoNormalizedRect {
    let target = screen.w as f32 / screen.h as f32;
    let source = w as f32 / h as f32;
    let dx = 0.5 * (1. - (target / source).min(1.));
    let dy = 0.5 * (1. - (source / target).min(1.));
    MFVideoNormalizedRect {
        left: dx,
        right: 1. - dx,
        top: dy,
        bottom: 1. - dy,
    }
}
impl Player {
    fn new(path: &Path, surface: Surface) -> Result<Self> {
        let url = url::Url::from_file_path(path).map_err(|_| anyhow::anyhow!("motion.missing"))?;
        let error = Arc::new(AtomicI64::new(0));
        let callback: IMFMediaEngineNotify = Notification {
            error: error.clone(),
        }
        .into();
        unsafe {
            let mut attributes = None;
            MFCreateAttributes(&mut attributes, 2)?;
            let attributes = attributes.context("motion.media")?;
            attributes.SetUnknown(&MF_MEDIA_ENGINE_CALLBACK, &callback)?;
            attributes.SetUINT64(&MF_MEDIA_ENGINE_PLAYBACK_HWND, surface.0.0 as usize as u64)?;
            let factory: IMFMediaEngineClassFactory =
                CoCreateInstance(&CLSID_MFMediaEngineClassFactory, None, CLSCTX_INPROC_SERVER)?;
            let me = Self {
                engine: factory
                    .CreateInstance(0, &attributes)
                    .context("motion.engine")?,
                surface,
                error,
            };
            me.engine.SetMuted(true)?;
            me.engine.SetVolume(0.)?;
            me.engine.SetLoop(true)?;
            // Media Engine's URL loader can reopen a percent-encoded local
            // filename as literal text (0x80070002 for CJK paths). Open the
            // actual UTF-16 path read-only and pass an already bound source.
            let stream = MFCreateFile(
                MF_ACCESSMODE_READ,
                MF_OPENMODE_FAIL_IF_NOT_EXIST,
                MF_FILEFLAGS_NONE,
                &HSTRING::from(path.as_os_str()),
            )
            .context("motion.missing")?;
            me.engine
                .cast::<IMFMediaEngineEx>()?
                .SetSourceFromByteStream(&stream, &BSTR::from(url.as_str()))?;
            me.engine.Play()?;
            Ok(me)
        }
    }
    fn check(&self) -> Result<()> {
        let error = self.error.load(Ordering::Acquire);
        ensure!(error == 0, "motion.decode {error:012x}");
        ensure!(
            unsafe { IsWindow(self.surface.0).as_bool() },
            "motion.shell"
        );
        Ok(())
    }
    fn ready(&self) -> Result<bool> {
        self.check()?;
        Ok(unsafe { self.engine.HasVideo().as_bool() && self.engine.GetCurrentTime() > 0.01 })
    }
    fn fit(&self, screen: &Screen) -> Result<()> {
        let (mut w, mut h) = (0, 0);
        unsafe {
            self.engine.GetNativeVideoSize(Some(&mut w), Some(&mut h))?;
            ensure!(w > 0 && h > 0, "motion.decode");
            let src = crop((w, h), screen);
            let dst = RECT {
                left: 0,
                top: 0,
                right: screen.w,
                bottom: screen.h,
            };
            self.engine.cast::<IMFMediaEngineEx>()?.UpdateVideoStream(
                Some(&src),
                Some(&dst),
                None,
            )?;
        }
        Ok(())
    }
    fn pause(&self, paused: bool) -> Result<()> {
        unsafe {
            if paused {
                self.engine.Pause()?;
            } else {
                self.engine.Play()?;
            }
        }
        Ok(())
    }
}

fn idle() -> bool {
    // Respect exclusive full-screen games, presentations and session locks.
    matches!(
        unsafe { SHQueryUserNotificationState() },
        Ok(QUNS_NOT_PRESENT | QUNS_RUNNING_D3D_FULL_SCREEN | QUNS_PRESENTATION_MODE)
    )
}
fn prepare(path: &Path, h: Host, outputs: &[Screen], control: &Control) -> Result<Vec<Player>> {
    let players = outputs
        .iter()
        .map(|s| Player::new(path, Surface::new(h, s)?))
        .collect::<Result<Vec<_>>>()?;
    let start = Instant::now();
    while !players
        .iter()
        .try_fold(true, |ok, p| p.ready().map(|v| v && ok))?
    {
        ensure!(
            !control.should_stop() && start.elapsed() < Duration::from_secs(10),
            "motion.decode"
        );
        pump(20)?;
    }
    for (p, screen) in players.iter().zip(outputs) {
        p.fit(screen)?;
    }
    Ok(players)
}
// The compatibility path shares one decoder across monitors. Video memory is
// borrowed from the isolated worker until each GDI transfer completes.
struct Compatible {
    player: bwl_motion_runtime::Decoder,
    surfaces: Vec<Surface>,
    clock: bwl_motion_runtime::Clock,
    start: Instant,
    drawn: bool,
}

#[cfg(test)]
static COMPAT_FRAMES: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

impl Compatible {
    fn open(path: &Path, layer: Host, outputs: &[Screen]) -> Result<Self> {
        let size = outputs.iter().fold((0, 0), |(w, h), screen| {
            (w.max(screen.w as u32), h.max(screen.h as u32))
        });
        let surfaces = outputs
            .iter()
            .map(|s| Surface::new(layer, s))
            .collect::<Result<_>>()?;
        let mut player = bwl_motion_runtime::Decoder::open(path, size, true)?;
        // Prove decoding succeeds before retiring another live wallpaper.
        player.picture()?;
        Ok(Self {
            player,
            surfaces,
            clock: Default::default(),
            start: Instant::now(),
            drawn: false,
        })
    }
    fn step(&mut self, outputs: &[Screen], control: &Control, paused: bool) -> Result<()> {
        if paused && self.drawn {
            self.clock.resume();
            return pump(110);
        }
        let image = self.player.picture()?;
        let now = || self.start.elapsed().as_secs_f64();
        let due = self.clock.deadline(now(), image.pts_ms);
        while now() < due && !control.should_stop() {
            pump(((due - now()) * 1000.).ceil().clamp(1., 45.) as u32)?;
        }
        if control.should_stop() {
            return Ok(());
        }
        for (surface, screen) in self.surfaces.iter().zip(outputs) {
            surface.present(&image, screen)?;
        }
        self.clock.presented(now(), image.pts_ms, image.step_ms);
        self.drawn = true;
        #[cfg(test)]
        COMPAT_FRAMES.fetch_add(1, Ordering::Relaxed);
        pump(0)
    }
}

impl Surface {
    fn present(&self, image: &bwl_motion_runtime::Image<'_>, screen: &Screen) -> Result<()> {
        use windows::Win32::Graphics::Gdi::{
            BI_RGB, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, GetDC, ReleaseDC, SRCCOPY,
            StretchDIBits,
        };
        let (w, h) = (image.width as i32, image.height as i32);
        let rect = crop((image.width, image.height), screen);
        let x = (rect.left * w as f32).round() as i32;
        let y = (rect.top * h as f32).round() as i32;
        let bitmap = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: (image.stride / 4) as i32,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        // SAFETY: this thread owns the window and device context. The decoder
        // pins a complete top-down BGRA plane (stride * height) for the call.
        let rows = unsafe {
            let dc = GetDC(self.0);
            ensure!(!dc.0.is_null(), "motion.surface");
            let drawn = StretchDIBits(
                dc,
                0,
                0,
                screen.w,
                screen.h,
                x,
                y,
                (w - 2 * x).max(1),
                (h - 2 * y).max(1),
                Some(image.pixels.as_ptr().cast()),
                &bitmap,
                DIB_RGB_COLORS,
                SRCCOPY,
            );
            let _ = ReleaseDC(self.0, dc);
            drawn
        };
        ensure!(rows > 0, "motion.surface");
        Ok(())
    }
}

enum Renderer {
    System(Vec<Player>),
    Compatible(Compatible),
}
impl Renderer {
    fn open(
        path: &Path,
        layer: Host,
        outputs: &[Screen],
        control: &Control,
        native: bool,
    ) -> Result<Self> {
        let err = if native {
            match prepare(path, layer, outputs, control) {
                Ok(players) => return Ok(Self::System(players)),
                Err(err) => err,
            }
        } else {
            anyhow::anyhow!("motion.media")
        };
        // Keep shell/monitor errors distinct. A codec cannot repair Explorer.
        if control.should_stop()
            || err.chain().any(|cause| {
                matches!(
                    cause.to_string().as_str(),
                    "motion.shell" | "motion.layer" | "motion.alpha" | "motion.surface"
                )
            })
        {
            return Err(err);
        }
        if super::super::component::activate().is_err() {
            return Err(err.context("motion.media"));
        }
        let compatible =
            Compatible::open(path, layer, outputs).context("motion.runtimePlayback")?;
        Ok(Self::Compatible(compatible))
    }
    fn show(&self, layer: Host) -> Result<()> {
        match self {
            Self::System(players) => players.iter().try_for_each(|p| p.surface.show(layer)),
            Self::Compatible(player) => player.surfaces.iter().try_for_each(|s| s.show(layer)),
        }
    }
    fn alive(&self) -> bool {
        // SAFETY: IsWindow does not dereference the handle in this process.
        let exists = |s: &Surface| unsafe { IsWindow(s.0).as_bool() };
        match self {
            Self::System(players) => players.iter().all(|p| exists(&p.surface)),
            Self::Compatible(player) => player.surfaces.iter().all(exists),
        }
    }
    fn step(
        &mut self,
        outputs: &[Screen],
        control: &Control,
        paused: bool,
        changed: bool,
    ) -> Result<()> {
        match self {
            Self::System(players) => {
                for p in players {
                    p.check()?;
                    if changed {
                        p.pause(paused)?;
                    }
                }
                pump(130)
            }
            Self::Compatible(player) => player.step(outputs, control, paused),
        }
    }
}

pub(super) fn run(
    path: &Path,
    display: &str,
    control: &Control,
    tx: &SyncSender<Result<(), String>>,
) -> Result<()> {
    // SAFETY: this worker is dedicated to its own windows for its lifetime.
    unsafe {
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    let apartment = Apartment::start().ok();
    let mut initial = true;
    let mut reconnects = 0;
    'connect: loop {
        if control.should_stop() {
            return Ok(());
        }
        let layer = match host() {
            Ok(host) => host,
            Err(_) if !initial && reconnects < 10 => {
                reconnects += 1;
                pump(500)?;
                continue;
            }
            Err(e) => return Err(e),
        };
        let outputs = screens(display)?;
        let mut renderer = Renderer::open(path, layer, &outputs, control, apartment.is_some())?;
        if initial {
            tx.send(Ok(()))
                .map_err(|_| anyhow::anyhow!("motion.replaced"))?;
            while !control.active() {
                if control.should_stop() {
                    return Ok(());
                }
                pump(15)?;
            }
            initial = false;
        }
        renderer.show(layer)?;
        let mut paused = false;
        let mut last_check = Instant::now() - Duration::from_secs(1);
        let mut refreshed = Instant::now();
        loop {
            if control.should_stop() {
                return Ok(());
            }
            if last_check.elapsed() >= Duration::from_millis(850) {
                last_check = Instant::now();
                if requested()?.is_none() {
                    return Ok(());
                }
                control.idle.store(idle(), Ordering::Release);
                if !unsafe { IsWindow(layer.parent).as_bool() } || !renderer.alive() {
                    continue 'connect;
                }
                if refreshed.elapsed() >= Duration::from_secs(5) {
                    reconnects = 0;
                    refreshed = Instant::now();
                    if screens(display)? != outputs {
                        continue 'connect;
                    }
                }
            }
            let pause = control.paused() || control.idle.load(Ordering::Acquire);
            renderer.step(&outputs, control, pause, paused != pause)?;
            paused = pause;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn crop_is_centered_on_ultrawide_and_portrait() {
        for (w, h) in [(3440, 1440), (1920, 1080), (1080, 1920)] {
            let r = crop(
                (1920, 1080),
                &Screen {
                    x: -1920,
                    y: 0,
                    w,
                    h,
                },
            );
            assert!((r.left + r.right - 1.).abs() < 0.00001);
            assert!((r.top + r.bottom - 1.).abs() < 0.00001);
            assert!(
                ((r.right - r.left) * 1920. / ((r.bottom - r.top) * 1080.) - w as f32 / h as f32)
                    .abs()
                    < 0.00001
            )
        }
    }
    #[test]
    #[ignore = "Requires an interactive Windows desktop and a local silent landscape sample"]
    fn visible_player() -> Result<()> {
        let _apartment = Apartment::start()?;
        let surface = Surface(unsafe {
            CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                w!("BUTTON"),
                w!("BWL Native decoder test"),
                WS_POPUP | WS_CLIPCHILDREN,
                100,
                100,
                480,
                270,
                None,
                None,
                None,
                None,
            )?
        });
        let host = Host {
            parent: surface.0,
            below: HWND_TOP,
            raised: std::env::var_os("MOTION_TEST_RAISED").is_some(),
        };
        let path = std::env::var_os("MOTION_TEST_VIDEO").context("sample")?;
        let output = Screen {
            x: 100,
            y: 100,
            w: 480,
            h: 270,
        };
        let playback = prepare(Path::new(&path), host, &[output], &Control::default())?;
        let p = &playback[0];
        p.surface.show(host)?;
        surface.show(Host {
            below: HWND_TOPMOST,
            ..host
        })?;
        let mut window = RECT::default();
        unsafe {
            GetWindowRect(p.surface.0, &mut window)?;
        }
        println!("player rectangle {window:?}");
        let duration = unsafe { p.engine.GetDuration() };
        ensure!(duration > 0.5 && duration < 40., "short sample");
        let mut prev = 0.;
        let mut changed = 0;
        let mut looped = false;
        let mut marked = std::collections::HashSet::new();
        let mut seen = std::collections::HashSet::new();
        let mut last = Instant::now();

        let start = Instant::now();
        while start.elapsed().as_secs_f64() < duration + 2.0 {
            pump(35)?;
            p.check()?;
            let t = unsafe { p.engine.GetCurrentTime() };
            if t > prev {
                changed += 1;
            }
            if last.elapsed() > Duration::from_millis(450) {
                use windows::Win32::Graphics::Gdi::{GetDC, GetPixel, ReleaseDC};
                let mut sample = Vec::new();
                unsafe {
                    let dc = GetDC(p.surface.0);
                    for y in 1..7 {
                        for x in 1..11 {
                            sample.push(GetPixel(dc, x * 42, y * 35).0);
                        }
                    }
                    ReleaseDC(p.surface.0, dc);
                }
                if marked.is_empty() {
                    println!("window colors {:?} visible={:?}", &sample[..6], unsafe {
                        IsWindowVisible(p.surface.0)
                    });
                }
                marked.insert(sample);
                // Direct flip video overlays may not be exposed in the child DC.
                let mut colors = Vec::new();
                unsafe {
                    let dc = GetDC(None);
                    for y in 1..7 {
                        for x in 1..11 {
                            let pt = POINT {
                                x: window.left + x * 42,
                                y: window.top + y * 35,
                            };
                            let own = WindowFromPoint(pt);
                            if pid(own) == std::process::id() {
                                colors.push(GetPixel(dc, pt.x, pt.y).0);
                            }
                        }
                    }
                    ReleaseDC(None, dc);
                }
                if seen.is_empty() && !colors.is_empty() {
                    println!(
                        "sampled app region {} {:?}",
                        colors.len(),
                        &colors[..colors.len().min(6)]
                    );
                }
                if colors.len() > 40 {
                    seen.insert(colors);
                }

                last = Instant::now();
            }
            if prev - t > duration * 0.5 {
                looped = true;
                break;
            }
            prev = t;
        }
        p.pause(true)?;
        for _ in 0..5 {
            pump(20)?;
        }
        let stopped = unsafe { p.engine.GetCurrentTime() };
        let test = Instant::now();
        while test.elapsed() < Duration::from_millis(375) {
            pump(25)?;
        }
        let drift = unsafe { (p.engine.GetCurrentTime() - stopped).abs() };
        p.pause(false)?;
        let test = Instant::now();
        while test.elapsed() < Duration::from_millis(400) {
            pump(25)?;
        }
        let resumed = unsafe { p.engine.GetCurrentTime() - stopped };
        println!(
            "screen_visible={} distinct_frame_samples={} duration={duration} loop={looped} progress_samples={changed} paused_delta={drift} played_delta={resumed} muted={:?}",
            seen.len(),
            marked.len(),
            unsafe { p.engine.GetMuted() }
        );
        ensure!(
            (marked.len() > 1 || seen.len() > 1)
                && looped
                && changed >= 3
                && drift < 0.08
                && resumed > 0.05
                && unsafe { p.engine.GetMuted().as_bool() },
            "invalid playback"
        );
        Ok(())
    }
}

#[cfg(all(test, debug_assertions))]
#[test]
#[ignore = "Interactive desktop; temporary wallpaper layer, isolated preferences required"]
fn real_desktop_layer() -> Result<()> {
    use super::{apply, marker, on_static, pause, restore, status, stop};
    use crate::settings::WallpaperTarget;
    let isolated = std::env::var_os("BING_WALLPAPER_TEST_PROFILE").context("profile")?;
    ensure!(
        marker()?.starts_with(&isolated) && !marker()?.exists(),
        "must be a clean test profile"
    );
    let _ctx = Apartment::start().ok();
    let outputs = screens("")?;
    let current = host()?;
    println!(
        "desktop layout raised={} outputs={outputs:?}",
        current.raised
    );
    struct Cleanup;
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = stop();
        }
    }
    let _cleanup = Cleanup;
    let key = if available() {
        "motion:7286:hd:starlit-landscape"
    } else {
        "motion:7286:4k:starlit-landscape"
    };
    apply(key.to_string(), String::new())?;
    std::thread::sleep(Duration::from_millis(1300));
    println!("{}", status());
    ensure!(status().contains(key));
    pause(true)?;
    ensure!(status().contains("\"paused\":true"));
    std::thread::sleep(Duration::from_millis(250));
    let freeze = COMPAT_FRAMES.load(Ordering::Relaxed);
    std::thread::sleep(Duration::from_millis(300));
    if !available() {
        println!("Decoded and presented {freeze} frames in first 1.3 s");
        ensure!(freeze > 10 && COMPAT_FRAMES.load(Ordering::Relaxed) == freeze);
    }
    pause(false)?;
    if !available() {
        std::thread::sleep(Duration::from_millis(500));
        ensure!(COMPAT_FRAMES.load(Ordering::Relaxed) > freeze + 4);
    }
    ensure!(status().contains("\"paused\":false"));
    ensure!(apply(key.to_string(), "nonexistent-display-for-test".into()).is_err());
    ensure!(status().contains(key));
    drop(super::player().take());
    restore()?;
    std::thread::sleep(Duration::from_millis(1000));
    ensure!(status().contains(key));
    on_static(&WallpaperTarget::All);
    ensure!(!marker()?.exists() && !status().contains(key));
    ensure!(layout(unsafe { GetShellWindow() }) == Some(current));
    Ok(())
}
