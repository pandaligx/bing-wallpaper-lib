//! Desktop host for a local, verified MP4. The player owns all HWNDs it changes.
//! Nothing is injected into Explorer. No desktop, icon or wallpaper settings change.
use super::super::watch::{Action, Recovery, Sample, Watch};
use super::{Choice, Control};
#[path = "composition.rs"]
mod composition;
use crate::platform::windows::list_monitors;
use anyhow::{Context, Result, bail, ensure};
use std::{
    path::Path,
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicI64, Ordering},
        mpsc::SyncSender,
    },
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::Gdi::{BeginPaint, EndPaint, PAINTSTRUCT, ScreenToClient},
        Media::MediaFoundation::*,
        System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
            CoUninitialize,
        },
        System::LibraryLoader::GetModuleHandleW,
        System::Threading::GetCurrentThreadId,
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
    // SAFETY: handle only the current thread's messages, away from COM callbacks.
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
// A STATIC control erases its client area (and may draw its caption) when
// Explorer invalidates the desktop. Own the child and repaint the most
// recent media frame instead. Never draw black or erase before a new frame.
const SURFACE_CLASS: windows::core::PCWSTR = w!("BingWallpaperLib.Motion.Surface");
const NEEDS_PAINT: WINDOW_LONG_PTR_INDEX = WINDOW_LONG_PTR_INDEX(0);
unsafe extern "system" fn video_proc(hwnd: HWND, message: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    // SAFETY: only our class uses this procedure. Its extra bytes hold
    // a boolean, never a pointer, and no media or COM code is reentered.
    unsafe {
        match message {
            WM_ERASEBKGND => return LRESULT(1),
            WM_NCHITTEST => return LRESULT(HTTRANSPARENT as isize),
            WM_PAINT => {
                let mut paint = PAINTSTRUCT::default();
                let _ = BeginPaint(hwnd, &mut paint);
                let _ = EndPaint(hwnd, &paint);
                SetWindowLongPtrW(hwnd, NEEDS_PAINT, 1);
                return LRESULT(0);
            }
            WM_DWMCOMPOSITIONCHANGED | WM_DISPLAYCHANGE | WM_POWERBROADCAST | WM_SHOWWINDOW => {
                SetWindowLongPtrW(hwnd, NEEDS_PAINT, 1);
            }
            _ => {}
        }
        DefWindowProcW(hwnd, message, w, l)
    }
}

fn surface_instance() -> Result<HINSTANCE> {
    static REGISTERED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    // SAFETY: the process owns this stable, private class and procedure.
    let instance: HINSTANCE = unsafe { GetModuleHandleW(None)? }.into();
    let registered = REGISTERED.get_or_init(|| {
        let class = WNDCLASSW {
            hInstance: instance,
            lpszClassName: SURFACE_CLASS,
            lpfnWndProc: Some(video_proc),
            cbWndExtra: std::mem::size_of::<isize>() as i32,
            ..Default::default()
        };
        unsafe { RegisterClassW(&class) != 0 }
    });
    ensure!(*registered, "motion.surface");
    Ok(instance)
}

struct Surface(HWND);
impl Surface {
    // After Explorer destroys the desktop tree a recycled HWND might be
    // valid again. Never write to, show or destroy another thread's window.
    fn owned(&self) -> bool {
        // SAFETY: these calls only query metadata. A live thread ID is
        // system-wide unique, and each playback thread owns its children.
        unsafe { GetWindowThreadProcessId(self.0, None) == GetCurrentThreadId() }
    }

    fn needs_paint(&self) -> bool {
        // SAFETY: only the creating playback thread reads its paint marker.
        self.owned() && unsafe { SetWindowLongPtrW(self.0, NEEDS_PAINT, 0) != 0 }
    }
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
                    SURFACE_CLASS,
                    w!("BingWallpaperLib.Motion"),
                    WS_DISABLED | WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN,
                    origin.x,
                    origin.y,
                    s.w,
                    s.h,
                    host.parent,
                    None,
                    surface_instance()?,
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
        ensure!(self.owned(), "motion.shell");
        // SAFETY: position only our child, without focus or activation.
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
        if self.owned() {
            // SAFETY: the window still belongs to this playback thread.
            unsafe {
                let _ = DestroyWindow(self.0);
            }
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
            MF_MEDIA_ENGINE_EVENT_ERROR
                | MF_MEDIA_ENGINE_EVENT_STREAMRENDERINGERROR
                | MF_MEDIA_ENGINE_EVENT_RESOURCELOST
        ) {
            // Only ERROR documents both parameters. Record the event number
            // for the others without logging arbitrary callback values.
            let code = if event == MF_MEDIA_ENGINE_EVENT_ERROR.0 as u32 {
                ((param1 as i64) << 32 | i64::from(param2)).max(1)
            } else {
                i64::from(event)
            };
            self.error.store(code, Ordering::Release);
        }
        Ok(())
    }
}
struct Player {
    engine: IMFMediaEngine,
    error: Arc<AtomicI64>,
    watch: Watch,
    output: Option<composition::Output>,
    device: Option<Rc<composition::Device>>,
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
    fn new(path: &Path, surface: Surface, device: Option<Rc<composition::Device>>) -> Result<Self> {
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
            if let Some(video) = &device {
                attributes.SetUnknown(&MF_MEDIA_ENGINE_DXGI_MANAGER, &video.manager)?;
            } else {
                attributes
                    .SetUINT64(&MF_MEDIA_ENGINE_PLAYBACK_HWND, surface.0.0 as usize as u64)?;
            }
            let factory: IMFMediaEngineClassFactory =
                CoCreateInstance(&CLSID_MFMediaEngineClassFactory, None, CLSCTX_INPROC_SERVER)?;
            // Limit buffered frames on the composited desktop. The regular
            // HWND path stays available if a driver cannot use low latency.
            // This only affects wallpaper playback, never the preview UI.
            let engine = if device.is_some() {
                factory
                    .CreateInstance(MF_MEDIA_ENGINE_REAL_TIME_MODE.0 as u32, &attributes)
                    .or_else(|_| factory.CreateInstance(0, &attributes))
            } else {
                factory.CreateInstance(0, &attributes)
            }
            .context("motion.engine")?;
            let me = Self {
                engine,
                surface,
                watch: Watch::default(),
                output: None,
                device,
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
            if me.device.is_none() {
                me.engine.Play()?;
            }
            Ok(me)
        }
    }
    fn attach(&mut self, screen: &Screen) -> Result<bool> {
        self.check()?;
        let Some(device) = &self.device else {
            return Ok(true);
        };
        if self.output.is_some() {
            return Ok(true);
        }
        // Only touch the video engine from this thread after metadata is
        // ready. Reentrant calls from EventNotify can deadlock MediaEngine.
        unsafe {
            if self.engine.GetReadyState() < MF_MEDIA_ENGINE_READY_HAVE_METADATA.0 as u16
                || !self.engine.HasVideo().as_bool()
            {
                return Ok(false);
            }
            let ex = self.engine.cast::<IMFMediaEngineEx>()?;
            ex.EnableWindowlessSwapchainMode(true)?;
            self.fit(screen)?;
            self.output = Some(device.attach(self.surface.0, &ex)?);
            self.engine.Play()?;
        }
        Ok(true)
    }
    fn repaint(&self) -> Result<()> {
        // SAFETY: a null source, destination and border request a repaint
        // of the last decoded picture, including when the player is paused.
        unsafe {
            self.engine
                .cast::<IMFMediaEngineEx>()?
                .UpdateVideoStream(None, None, None)?;
        }
        Ok(())
    }
    fn inspect(&mut self, now: Duration, paused: bool) -> Result<()> {
        self.check()?;
        if let Some(device) = &self.device {
            device.validate()?
        }
        if paused {
            self.watch.reset();
            return Ok(());
        }
        // No timers on the UI thread, no pixel copies. Some decoders omit
        // statistics. In that case use the media position for liveness.
        let sample = unsafe {
            let frames = self.rendered();
            Sample {
                position: self.engine.GetCurrentTime(),
                frames,
                ended: self.engine.IsEnded().as_bool(),
                stopped: self.engine.IsPaused().as_bool(),
            }
        };
        match self.watch.observe(now, sample, paused) {
            Action::Keep => Ok(()),
            Action::Rewind => {
                unsafe {
                    self.engine.SetCurrentTime(0.)?;
                }
                self.pause(false)
            }
            Action::Resume => self.pause(false),
            Action::Repaint => {
                self.repaint()?;
                self.pause(false)
            }
            Action::Replace => bail!(
                "motion.stalled · {} · time={:.2} · frames={:?}",
                if self.device.is_some() {
                    "dcomp"
                } else {
                    "hwnd"
                },
                sample.position,
                sample.frames
            ),
        }
    }
    fn check(&self) -> Result<()> {
        let error = self.error.load(Ordering::Acquire);
        ensure!(error == 0, "motion.decode {error:012x}");
        ensure!(self.surface.owned(), "motion.shell");
        Ok(())
    }
    fn rendered(&self) -> Option<u64> {
        // SAFETY: COM objects are accessed in this player's apartment.
        unsafe {
            self.engine
                .cast::<IMFMediaEngineEx>()
                .ok()?
                .GetStatistics(MF_MEDIA_ENGINE_STATISTIC_FRAMES_RENDERED)
                .ok()
                .and_then(|v| u64::try_from(&v).ok())
        }
    }
    fn ready(&self) -> Result<bool> {
        self.check()?;
        // Do not replace a working wallpaper just because a media clock
        // has started. Keep a bounded allowance for drivers without stats.
        Ok(unsafe {
            self.engine.HasVideo().as_bool()
                && self.engine.GetReadyState() >= MF_MEDIA_ENGINE_READY_HAVE_CURRENT_DATA.0 as u16
                && (self.rendered().is_some_and(|n| n > 0) || self.engine.GetCurrentTime() >= 0.15)
        })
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
fn prepare(
    path: &Path,
    h: Host,
    outputs: &[Screen],
    control: &Control,
    composed: bool,
) -> Result<Vec<Player>> {
    let device = if composed {
        Some(Rc::new(composition::Device::create()?))
    } else {
        None
    };
    let mut players = outputs
        .iter()
        .map(|s| Player::new(path, Surface::new(h, s)?, device.clone()))
        .collect::<Result<Vec<_>>>()?;
    let start = Instant::now();
    let timeout = if composed {
        Duration::from_secs(5)
    } else {
        Duration::from_secs(8)
    };
    loop {
        let mut ready = true;
        for (p, screen) in players.iter_mut().zip(outputs) {
            if !p.attach(screen)? || !p.ready()? {
                ready = false;
            }
        }
        if ready {
            break;
        }
        ensure!(
            !control.should_stop() && start.elapsed() < timeout,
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
        ensure!(self.owned(), "motion.shell");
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
        failures: u32,
    ) -> Result<Self> {
        let mut err = anyhow::anyhow!("motion.media");
        // Prefer the compositor. A driver that cannot produce a composition
        // surface may still support HWND rendering. On recurrent decode loss
        // use an already installed compatibility decoder. Never install here.
        let compatibility = failures >= 2 && super::super::component::installed();
        if compatibility && super::super::component::activate().is_ok() {
            match Compatible::open(path, layer, outputs) {
                Ok(player) => return Ok(Self::Compatible(player)),
                Err(e) if control.should_stop() || platform_error(&e) => return Err(e),
                Err(e) => err = e,
            }
        }
        if native {
            for composed in [true, false] {
                if composed && !failures.is_multiple_of(2) {
                    continue;
                }
                match prepare(path, layer, outputs, control, composed) {
                    Ok(players) => return Ok(Self::System(players)),
                    Err(e) if control.should_stop() || platform_error(&e) => return Err(e),
                    Err(e) => err = e,
                }
            }
        }
        if compatibility || super::super::component::activate().is_err() {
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
        match self {
            Self::System(players) => players.iter().all(|p| p.surface.owned()),
            Self::Compatible(player) => player.surfaces.iter().all(Surface::owned),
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
                        p.watch.reset();
                        p.pause(paused)?;
                    }
                    if p.surface.needs_paint() || changed {
                        p.repaint()?;
                    }
                }
                pump(130)
            }
            Self::Compatible(player) => player.step(outputs, control, paused),
        }
    }
}

fn platform_error(err: &anyhow::Error) -> bool {
    err.chain().any(|cause| {
        matches!(
            cause.to_string().as_str(),
            "motion.shell"
                | "motion.layer"
                | "motion.alpha"
                | "motion.surface"
                | "motion.display"
                | "motion.layout"
        )
    })
}

impl Host {
    /// Windows can recreate its icon view or reorder WorkerW without
    /// destroying Progman. Only our own surfaces may be repositioned.
    fn review(self, surface: &Surface) -> Result<()> {
        // SAFETY: all calls inspect window metadata. We change the z-order
        // only of a child still owned by this wallpaper process.
        unsafe {
            let shell = GetShellWindow();
            ensure!(
                !shell.0.is_null()
                    && pid(self.parent) == pid(shell)
                    && surface.owned()
                    && GetParent(surface.0).ok() == Some(self.parent)
                    && pid(surface.0) == std::process::id(),
                "motion.shell"
            );
            let mut needs_show = GetWindowLongW(surface.0, GWL_STYLE) as u32 & WS_VISIBLE.0 == 0;
            if !self.raised {
                ensure!(layout(shell) == Some(self), "motion.shell");
            } else {
                ensure!(
                    self.parent == shell
                        && FindWindowExW(shell, None, w!("SHELLDLL_DefView"), None).ok()
                            == Some(self.below),
                    "motion.shell"
                );
                let wallpaper =
                    FindWindowExW(shell, None, w!("WorkerW"), None).context("motion.shell")?;
                let mut sibling = surface.0;
                let mut found = false;
                for _ in 0..256 {
                    let Ok(prev) = GetWindow(sibling, GW_HWNDPREV) else {
                        break;
                    };
                    if prev == wallpaper {
                        break;
                    }
                    if prev == self.below {
                        found = true;
                        break;
                    }
                    sibling = prev;
                }
                needs_show |= !found;
            }
            if needs_show {
                surface.show(self)?;
            }
        }
        Ok(())
    }
}

#[cfg(all(test, debug_assertions))]
#[derive(Default)]
pub(super) struct Probe {
    fault: std::sync::atomic::AtomicU8,
    generation: std::sync::atomic::AtomicUsize,
    frames: std::sync::atomic::AtomicU64,
    visible: std::sync::atomic::AtomicBool,
}

#[cfg(all(test, debug_assertions))]
impl Probe {
    fn sample(&self, renderer: &Renderer) -> Result<()> {
        let Renderer::System(players) = renderer else {
            return Ok(());
        };
        let p = &players[0];
        self.frames
            .store(p.rendered().unwrap_or_default(), Ordering::Release);
        self.visible.store(
            unsafe { IsWindowVisible(p.surface.0).as_bool() },
            Ordering::Release,
        );
        match self.fault.swap(0, Ordering::AcqRel) {
            // SAFETY: this is an isolated test's own child on its owner
            // thread. Never touch its parent or any window in Explorer.
            1 => unsafe {
                DestroyWindow(p.surface.0)?;
            },
            2 => p.error.store(
                MF_MEDIA_ENGINE_EVENT_RESOURCELOST.0.into(),
                Ordering::Release,
            ),
            3 => p.pause(true)?,
            4 => unsafe {
                let _ = ShowWindow(p.surface.0, SW_HIDE);
            },
            _ => {}
        }
        Ok(())
    }
}

struct Playback {
    layer: Host,
    outputs: Vec<Screen>,
    renderer: Renderer,
}

impl Playback {
    fn create(
        path: &Path,
        display: &str,
        control: &Control,
        native: bool,
        failures: u32,
    ) -> Result<Self> {
        let layer = host()?;
        let outputs = screens(display)?;
        let renderer = Renderer::open(path, layer, &outputs, control, native, failures)?;
        Ok(Self {
            layer,
            outputs,
            renderer,
        })
    }

    fn present(&mut self, choice: &Choice, control: &Control) -> Result<()> {
        if control.should_stop() || !choice.selected()? {
            return Ok(());
        }
        let Self {
            renderer,
            layer,
            outputs,
        } = self;
        renderer.show(*layer)?;
        control.recovering.store(false, Ordering::Release);
        #[cfg(all(test, debug_assertions))]
        control.probe.generation.fetch_add(1, Ordering::AcqRel);
        let start = Instant::now();
        let mut paused = false;
        let mut last_check = None::<Instant>;
        let mut refreshed = start;
        loop {
            if control.should_stop() {
                return Ok(());
            }
            if last_check.is_none_or(|t| t.elapsed() >= Duration::from_millis(850)) {
                let slept = last_check.is_some_and(|t| t.elapsed() > Duration::from_secs(4));
                last_check = Some(Instant::now());
                // A transient read failure (e.g. while settings are replaced)
                // is not a decoder error. Keep the live video until confirmed.
                if matches!(choice.selected(), Ok(false)) {
                    return Ok(());
                }
                control.idle.store(idle(), Ordering::Release);
                ensure!(
                    unsafe { IsWindow(layer.parent).as_bool() } && renderer.alive(),
                    "motion.shell"
                );
                let scan = slept || refreshed.elapsed() >= Duration::from_secs(4);
                if scan {
                    refreshed = Instant::now();
                    ensure!(screens(&choice.display)? == *outputs, "motion.layout");
                }
                let hold = control.paused() || control.idle.load(Ordering::Acquire);
                if let Renderer::System(players) = renderer {
                    for player in players {
                        if scan {
                            layer.review(&player.surface)?;
                        }
                        if slept {
                            player.repaint()?;
                        }
                        player.inspect(start.elapsed(), hold || paused)?;
                    }
                } else if scan && let Renderer::Compatible(current) = renderer {
                    for s in &current.surfaces {
                        layer.review(s)?;
                    }
                }
            }
            let pause = control.paused() || control.idle.load(Ordering::Acquire);
            #[cfg(all(test, debug_assertions))]
            control.probe.sample(renderer)?;
            renderer.step(outputs, control, pause, paused != pause)?;
            paused = pause;
        }
    }
}

/// Keep ownership of the selected video while Explorer, the display or a
/// decoder recovers. Never hide a missing monitor by switching to "all".
pub(super) fn run(
    path: &Path,
    choice: &Choice,
    restoring: bool,
    control: &Control,
    tx: &SyncSender<Result<(), String>>,
) -> Result<()> {
    unsafe {
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    let apartment = Apartment::start().ok();
    let display = &choice.display;
    let initial = match Playback::create(path, display, control, apartment.is_some(), 0) {
        Ok(player) => Ok(player),
        // Explorer or the saved monitor may still be starting at sign-in.
        // Only a previously accepted choice can wait in the background.
        Err(e) if restoring && platform_error(&e) => {
            control.recovering.store(true, Ordering::Release);
            Err(e)
        }
        Err(e) => return Err(e),
    };
    tx.send(Ok(()))
        .map_err(|_| anyhow::anyhow!("motion.replaced"))?;
    while !control.active() {
        if control.should_stop() {
            return Ok(());
        }
        pump(15)?;
    }
    let mut retry = Recovery::default();
    let mut started = Instant::now();
    let mut result = initial.and_then(|mut initial| initial.present(choice, control));
    let mut failures = 0u32;
    while let Err(err) = result {
        if control.should_stop() || matches!(choice.selected(), Ok(false)) {
            return Ok(());
        }
        // Remove a defective video surface during the wait. Explorer's static
        // wallpaper stays intact. Prepare a new player out of sight first.
        control.recovering.store(true, Ordering::Release);
        let healthy = started.elapsed();
        if healthy >= Duration::from_secs(60) {
            failures = 0;
        }
        if !platform_error(&err) {
            failures = failures.saturating_add(1);
        }
        let delay = retry.wait(healthy);
        if retry.log_now() {
            crate::diagnostics::record(&format!(
                "motion.recover #{} · {}s · {}ms · {err:#}",
                retry.attempts(),
                healthy.as_secs(),
                delay.as_millis()
            ));
        }
        let start = Instant::now();
        while start.elapsed() < delay {
            if control.should_stop() {
                return Ok(());
            }
            // Explorer may retire an old host while a replacement is pending.
            // WM_QUIT from that layer must not permanently end the retry loop.
            if pump(75).is_err() {
                std::thread::sleep(Duration::from_millis(75));
            }
        }
        started = Instant::now();
        result = (|| {
            if control.should_stop() || !choice.selected()? {
                return Ok(());
            }
            let mut next = Playback::create(path, display, control, apartment.is_some(), failures)?;
            next.present(choice, control)
        })();
    }
    Ok(())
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
        let mut playback = prepare(
            Path::new(&path),
            host,
            &[output],
            &Control::default(),
            std::env::var_os("MOTION_TEST_LEGACY").is_none(),
        )?;
        let p = &mut playback[0];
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
                p.inspect(start.elapsed(), false)?;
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
                if sample.iter().any(|&color| color != 0 && color != u32::MAX) {
                    marked.insert(sample);
                }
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
                if colors.len() > 40 && colors.iter().any(|&color| color != 0 && color != u32::MAX)
                {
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
        println!(
            "dcomp={} frames_after_loop={:?}",
            p.output.is_some(),
            p.rendered()
        );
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
    let key = if available() && std::env::var_os("MOTION_TEST_4K").is_none() {
        "motion:7286:hd:starlit-landscape"
    } else {
        "motion:7286:4k:starlit-landscape"
    };
    apply(key.to_string(), String::new())?;
    std::thread::sleep(Duration::from_millis(1300));
    println!("{}", status());
    ensure!(status().contains(key));
    if available() {
        verify_repair()?;
    }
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
    // A saved display may be disconnected at sign-in. Preserve its target
    // and pause state, then interrupt recovery by changing back to static.
    let missing = Choice {
        key: key.into(),
        display: "nonexistent-display-for-test".into(),
        paused: true,
    };
    super::write(&missing)?;
    ensure!(restore()?);
    let recovering = super::player()
        .as_ref()
        .context("pending player")?
        .control
        .clone();
    std::thread::sleep(Duration::from_millis(550));
    ensure!(recovering.recovering.load(Ordering::Acquire) && recovering.paused());
    ensure!(super::requested()?.as_ref() == Some(&missing));
    ensure!(recovering.probe.generation.load(Ordering::Acquire) == 0);
    on_static(&WallpaperTarget::All);
    std::thread::sleep(Duration::from_millis(1300));
    ensure!(recovering.should_stop() && super::player().is_none());
    ensure!(!marker()?.exists() && !status().contains(key));
    println!("missing display: preserved target, interrupted retry, no unintended restart");
    ensure!(layout(unsafe { GetShellWindow() }) == Some(current));
    Ok(())
}

#[cfg(all(test, debug_assertions))]
fn verify_repair() -> Result<()> {
    let control = super::player()
        .as_ref()
        .context("player missing")?
        .control
        .clone();
    let probe = &control.probe;
    let wait = |condition: &dyn Fn() -> bool| -> Result<()> {
        let start = Instant::now();
        while !condition() {
            ensure!(
                start.elapsed() < Duration::from_secs(16),
                "recovery timeout"
            );
            std::thread::sleep(Duration::from_millis(50));
        }
        Ok(())
    };
    let generation = || probe.generation.load(Ordering::Acquire);
    let frames = || probe.frames.load(Ordering::Acquire);
    wait(&|| generation() == 1 && frames() > 0)?;
    for (fault, expected) in [(3, 1), (4, 1), (1, 2), (2, 3)] {
        let start = Instant::now();
        probe.fault.store(fault, Ordering::Release);
        wait(&|| probe.fault.load(Ordering::Acquire) == 0)?;
        if fault == 4 {
            std::thread::sleep(Duration::from_secs(6));
        } else if fault == 3 {
            std::thread::sleep(Duration::from_secs(2));
        }
        wait(&|| generation() == expected && !control.recovering.load(Ordering::Acquire))?;
        let initial = frames();
        wait(&|| frames() != initial && frames() != 0 && probe.visible.load(Ordering::Acquire))?;
        println!(
            "fault={fault} recovered in {:?}, generation={} rendered={}",
            start.elapsed(),
            generation(),
            frames()
        );
        ensure!(generation() == expected);
    }
    Ok(())
}
