//! The graphics devices of the main thread and each window's swap chain.
//!
//! One Direct3D 11 device (hardware, else WARP) and the Direct2D device and
//! device context on it serve every surface of the thread ([`with`]); each
//! window has a flip-model swap chain ([`SwapChain`]) the context draws
//! into in turn. The swap chain is sequential: a back buffer keeps the
//! frame from its last turn in the rotation, so a frame draws only what changed
//! since then and presents its changed rectangles (`Present1`). A window
//! draws only when its swap chain has room for a frame
//! ([`SwapChain::ready`]): the latency waitable object prevents a present from blocking until
//! the vertical blank and several windows share a thread (docs/dev/windows.md
//! "Frame pacing"). When the device is lost (a driver update, a GPU reset),
//! [`lost`] drops it and bumps [`generation`]: caches of device resources
//! (bitmaps, brushes, command lists) compare the generation they were made
//! in and make them again.
//!
//! DirectWrite's shared factory is free-threaded and also used by the
//! engine thread ([`dwrite`]).

use std::{
    cell::{Cell, RefCell},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
};

use windows::{
    Win32::{
        Foundation::{CloseHandle, HANDLE, HWND, LPARAM, RECT, WAIT_OBJECT_0, WPARAM},
        Graphics::{
            Direct2D::{
                Common::{
                    D2D1_ALPHA_MODE_IGNORE, D2D1_ALPHA_MODE_PREMULTIPLIED, D2D1_PIXEL_FORMAT,
                },
                D2D1_BITMAP_OPTIONS_CANNOT_DRAW, D2D1_BITMAP_OPTIONS_TARGET,
                D2D1_BITMAP_PROPERTIES1, D2D1_DEBUG_LEVEL_NONE, D2D1_DEVICE_CONTEXT_OPTIONS_NONE,
                D2D1_FACTORY_OPTIONS, D2D1_FACTORY_TYPE_SINGLE_THREADED, D2D1CreateFactory,
                ID2D1Bitmap1, ID2D1Device, ID2D1DeviceContext, ID2D1Factory1,
            },
            Direct3D::{D3D_DRIVER_TYPE, D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP},
            Direct3D11::{
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                D3D11_CREATE_DEVICE_PREVENT_INTERNAL_THREADING_OPTIMIZATIONS,
                D3D11_CREATE_DEVICE_VIDEO_SUPPORT, D3D11_SDK_VERSION, D3D11CreateDevice,
                ID3D11Device, ID3D11DeviceContext, ID3D11RenderTargetView, ID3D11Texture2D,
                D3D11_VIEWPORT,
            },
            DirectWrite::{DWRITE_FACTORY_TYPE_SHARED, DWriteCreateFactory, IDWriteFactory2},
            Dxgi::{
                Common::{
                    DXGI_ALPHA_MODE_IGNORE, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_UNKNOWN,
                    DXGI_SAMPLE_DESC,
                },
                CreateDXGIFactory2, DXGI_ADAPTER_FLAG_SOFTWARE, DXGI_CREATE_FACTORY_FLAGS, DXGI_PRESENT,
                DXGI_ERROR_NOT_CURRENTLY_AVAILABLE, IDXGIAdapter1,
                DXGI_PRESENT_PARAMETERS, DXGI_SCALING_NONE, DXGI_SCALING_STRETCH, DXGI_SWAP_CHAIN_DESC1,
                DXGI_SWAP_CHAIN_FLAG, DXGI_SWAP_CHAIN_FLAG_FRAME_LATENCY_WAITABLE_OBJECT,
                DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL, DXGI_USAGE_RENDER_TARGET_OUTPUT, IDXGIDevice,
                IDXGIDevice1, IDXGIDevice3, IDXGIFactory2, IDXGISurface, IDXGISwapChain1,
                IDXGISwapChain2,
            },
            Gdi::InvalidateRect,
        },
        System::Threading::{
            RegisterWaitForSingleObject, UnregisterWait, UnregisterWaitEx, WT_EXECUTEINWAITTHREAD,
            WT_EXECUTEONLYONCE, WaitForSingleObject,
        },
        UI::WindowsAndMessaging::PostMessageW,
    },
    core::{Interface, Result},
};

/// The devices of the main thread.
pub(crate) struct Gfx {
    /// Basic Render Driver and explicit WARP both rasterize on the CPU.
    pub(crate) software: bool,
    #[cfg(feature = "window-adapter")]
    pub(crate) adapter_luid: (i32, u32),
    /// The Direct3D device (swap chains, video frames).
    pub(crate) d3d: ID3D11Device,
    /// The Direct2D factory (geometries, stroke styles).
    pub(crate) factory: ID2D1Factory1,
    /// The Direct2D device.
    pub(crate) device: ID2D1Device,
    /// The one device context every surface draws with.
    pub(crate) dc: ID2D1DeviceContext,
}

thread_local! {
    static GFX: RefCell<Option<std::rc::Rc<Gfx>>> = const { RefCell::new(None) };
    static GENERATION: Cell<u64> = const { Cell::new(1) };
    /// True once [`trim`] ran while no window on this thread is paintable;
    /// cleared on the next graphics use so repeated visibility notifications
    /// while hidden do not re-flush the device.
    static TRIMMED: Cell<bool> = const { Cell::new(false) };
    static PREFER_WARP: Cell<bool> = const { Cell::new(false) };
    static RETRY_AFTER: Cell<Option<std::time::Instant>> = const { Cell::new(None) };
}

pub(crate) const RETRY_MS: u32 = 400;

fn forced_warp() -> bool {
    std::env::var_os("NSH_WINDOWS_FORCE_WARP").is_some_and(|v| v == "1")
}

#[cfg(test)]
static BUDGET_CLEAR_GATE: std::sync::RwLock<()> = std::sync::RwLock::new(());

#[cfg(test)]
thread_local! {
    static FAIL_NEXT_SWAP_CREATE: Cell<Option<windows::core::HRESULT>> = const { Cell::new(None) };
    static FAIL_NEXT_RESIZE: Cell<Option<windows::core::HRESULT>> = const { Cell::new(None) };
    static FAIL_NEXT_TARGET: Cell<Option<windows::core::HRESULT>> = const { Cell::new(None) };
    static FAIL_EVERY_TARGET: Cell<Option<windows::core::HRESULT>> = const { Cell::new(None) };
    static FAIL_NEXT_PRESENT: Cell<Option<windows::core::HRESULT>> = const { Cell::new(None) };
    static FAIL_NEXT_REGISTER_WAIT: Cell<bool> = const { Cell::new(false) };
    static OWNS_BUDGET_CLEAR_GATE: Cell<bool> = const { Cell::new(false) };
}

#[cfg(test)]
pub(crate) fn fail_next_swap_create(hr: windows::core::HRESULT) {
    FAIL_NEXT_SWAP_CREATE.with(|f| f.set(Some(hr)));
}

#[cfg(test)]
pub(crate) fn fail_next_resize(hr: windows::core::HRESULT) {
    FAIL_NEXT_RESIZE.with(|f| f.set(Some(hr)));
}

/// Every `target()` fails with `hr` until called again with `None`.
#[cfg(test)]
pub(crate) fn fail_every_target(hr: Option<windows::core::HRESULT>) {
    FAIL_EVERY_TARGET.with(|f| f.set(hr));
}

#[cfg(test)]
pub(crate) fn fail_next_target(hr: windows::core::HRESULT) {
    FAIL_NEXT_TARGET.with(|f| f.set(Some(hr)));
}

#[cfg(test)]
pub(crate) fn fail_next_present(hr: windows::core::HRESULT) {
    FAIL_NEXT_PRESENT.with(|f| f.set(Some(hr)));
}

#[cfg(test)]
pub(crate) fn fail_next_register_wait() {
    FAIL_NEXT_REGISTER_WAIT.with(|f| f.set(true));
}

/// The thread's devices, made on first use.
pub(crate) fn get() -> Result<std::rc::Rc<Gfx>> {
    TRIMMED.with(|t| t.set(false));
    if let Some(g) = GFX.with(|g| g.borrow().clone()) {
        return Ok(g);
    }
    let now = std::time::Instant::now();
    if RETRY_AFTER.get().is_some_and(|deadline| now < deadline) {
        return Err(DXGI_ERROR_NOT_CURRENTLY_AVAILABLE.into());
    }
    let g = Gfx::new().inspect_err(|_| {
        RETRY_AFTER.set(Some(now + std::time::Duration::from_millis(RETRY_MS.into())));
    })?;
    RETRY_AFTER.set(None);
    log::info!(target: "nsh::graphics", "renderer={} generation={}",
        if g.software { "software" } else { "hardware" }, generation());
    let g = std::rc::Rc::new(g);
    GFX.with(|cell| *cell.borrow_mut() = Some(g.clone()));
    Ok(g)
}

/// Releases transient Direct2D/Direct3D caches, cached image GPU bitmaps, and
/// unleased decoded images from the core image budget, trims driver-managed GPU
/// memory. The last hidden surface schedules heap compaction after UI leases expire.
pub(crate) fn trim() {
    if TRIMMED.with(|t| t.replace(true)) {
        return;
    }
    crate::render::clear_motion_caches();
    crate::decor::clear_caches();
    crate::canvas::clear_spare_tiles();
    crate::image::clear_bitmaps();
    // Drop unleased decoded CPU images after releasing GPU bitmaps so both
    // driver pools and process heaps can reclaim the freed buffers below.
    #[cfg(test)]
    let _budget_guard = (!OWNS_BUDGET_CLEAR_GATE.with(Cell::get))
        .then(|| BUDGET_CLEAR_GATE.read().unwrap_or_else(|e| e.into_inner()));
    nsh_core::image::budget().clear();
    #[cfg(test)]
    drop(_budget_guard);
    if let Some(gfx) = GFX.with(|g| g.borrow().clone()) {
        // SAFETY: COM calls on the live single-threaded graphics devices; flushing
        // the immediate context drops deferred references to released swap chains
        // and bitmaps before Direct2D/DXGI trim their internal pools.
        unsafe {
            gfx.dc.SetTarget(None);
            if let Ok(ctx) = gfx.d3d.GetImmediateContext() {
                ctx.ClearState();
                ctx.Flush();
            }
            gfx.device.ClearResources(0);
            if let Ok(dxgi3) = gfx.d3d.cast::<IDXGIDevice3>() {
                dxgi3.Trim();
            }
        }
    }
}

fn clear_device_caches() {
    crate::canvas::clear_thread_cache();
    crate::decor::clear_thread_cache();
    crate::render::clear_geometry_cache();
    crate::render::clear_motion_caches();
    crate::text::clear_thread_cache();
    crate::image::clear_thread_cache();
    crate::shader::clear_thread_cache();
}

/// The device was lost: drops it (the next [`get`] makes a new one) and
/// invalidates device resources made so far.
pub(crate) fn lost() {
    log::warn!("the graphics device was lost; recreating it");
    clear_device_caches();
    if let Some(old) = GFX.try_with(|g| g.borrow_mut().take()).ok().flatten() {
        // DXGI allows only one flip chain per HWND. Flush D3D11's deferred
        // resource destruction before binding a replacement on another device.
        unsafe {
            old.dc.SetTarget(None);
            if let Ok(context) = old.d3d.GetImmediateContext() {
                context.ClearState();
                context.Flush();
            }
        }
    }
    let _ = GENERATION.try_with(|g| g.set(g.get() + 1));
    let _ = TRIMMED.try_with(|t| t.set(false));
}

/// Drops this UI thread's cached Direct2D / Direct3D resources and its
/// backdrops' compositor once its last surface closes, so main-thread callers
/// never release COM objects inside `ExitProcess` TLS destructors or after
/// `OleUninitialize`.
pub(crate) fn release_thread_resources() {
    clear_device_caches();
    crate::native::clear_thread_cache();
    crate::backdrop::clear_thread_cache();
    let _ = GFX.try_with(|g| g.borrow_mut().take());
    let _ = GENERATION.try_with(|g| g.set(g.get() + 1));
    let _ = TRIMMED.try_with(|t| t.set(false));
}

pub(crate) fn device_removed() -> bool {
    GFX.with_borrow(|g| g.as_ref().is_some_and(|g| {
        // SAFETY: the retained COM device stays alive even after removal.
        unsafe { g.d3d.GetDeviceRemovedReason() }.is_err()
    }))
}

pub(crate) fn recover_on_software() {
    PREFER_WARP.set(true);
    // Another failure on WARP can mean DWM is still restarting. Leave
    // the UI thread available for close, input and the retry timer.
    if GFX.with_borrow(|g| g.as_ref().is_some_and(|g| g.software)) {
        RETRY_AFTER.set(Some(std::time::Instant::now() + std::time::Duration::from_millis(RETRY_MS.into())));
    }
}

/// Display topology changed while drawing with WARP. Only switch back
/// after a complete hardware D3D/D2D stack is available.
pub(crate) fn restored_hardware() -> Option<Gfx> {
    if forced_warp() || !GFX.with_borrow(|g| g.as_ref().is_some_and(|g| g.software)) {
        return None;
    }
    Gfx::from_driver(D3D_DRIVER_TYPE_HARDWARE).ok().filter(|g| !g.software)
}

pub(crate) fn use_restored_hardware(gfx: Gfx) {
    PREFER_WARP.set(false);
    RETRY_AFTER.set(None);
    GFX.with_borrow_mut(|slot| *slot = Some(std::rc::Rc::new(gfx)));
    log::info!(target: "nsh::graphics", "renderer=hardware generation={}", generation());
}

/// Bumped whenever the device is replaced: device resources made in an
/// older generation must be made again.
pub(crate) fn generation() -> u64 {
    GENERATION.with(Cell::get)
}

pub(crate) fn is_trimmed() -> bool {
    TRIMMED.with(Cell::get)
}

#[cfg(test)]
pub(crate) fn is_cached() -> bool {
    GFX.with(|g| g.borrow().is_some())
}

impl Gfx {
    fn new() -> Result<Gfx> {
        if forced_warp() || PREFER_WARP.get() {
            return Self::from_driver(D3D_DRIVER_TYPE_WARP);
        }
        Self::from_driver(D3D_DRIVER_TYPE_HARDWARE).or_else(|err| {
            log::warn!("hardware rendering unavailable ({err}); drawing with WARP");
            Self::from_driver(D3D_DRIVER_TYPE_WARP)
        })
    }

    fn from_driver(driver: D3D_DRIVER_TYPE) -> Result<Gfx> {
        let d3d = create_d3d(driver)?;
        let options = D2D1_FACTORY_OPTIONS {
            debugLevel: D2D1_DEBUG_LEVEL_NONE,
        };
        // SAFETY: plain factory creation with valid options.
        let factory: ID2D1Factory1 =
            unsafe { D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, Some(&options))? };
        let dxgi: IDXGIDevice = d3d.cast()?;
        // The default adapter may itself be Microsoft's software rasterizer.
        let adapter: IDXGIAdapter1 = unsafe { dxgi.GetAdapter()? }.cast()?;
        let desc = unsafe { adapter.GetDesc1()? };
        let software = driver == D3D_DRIVER_TYPE_WARP
            || desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0;
        // The device queues three frames in all by default, whatever the
        // swap chains allow each: with several windows a present would wait
        // for the vertical blank of another window's frames. Every swap
        // chain is gated on its own latency waitable object (one frame in
        // flight, `SwapChain::ready`), so the frames queued at once are about
        // the number of windows: this is only a ceiling for that.
        if let Ok(dxgi1) = d3d.cast::<IDXGIDevice1>() {
            // SAFETY: a COM call on a live device.
            let _ = unsafe { dxgi1.SetMaximumFrameLatency(MAX_DEVICE_LATENCY) };
        }
        // SAFETY: COM calls on live objects.
        let device = unsafe { factory.CreateDevice(&dxgi)? };
        // SAFETY: as above.
        let dc = unsafe { device.CreateDeviceContext(D2D1_DEVICE_CONTEXT_OPTIONS_NONE)? };
        Ok(Gfx {
            software,
            #[cfg(feature = "window-adapter")]
            adapter_luid: (desc.AdapterLuid.HighPart, desc.AdapterLuid.LowPart),
            d3d,
            factory,
            device,
            dc,
        })
    }
}

fn create_d3d(driver: D3D_DRIVER_TYPE) -> Result<ID3D11Device> {
    let mut device = None;
    // NSH draws with a device from the thread that made it (video decoding,
    // which also uses it, takes Direct3D's multithread lock). The worker
    // threads drivers otherwise start for each device (about 28 on NVIDIA,
    // 15 on AMD) take that submission off the drawing thread, but here they
    // only contend with the UI threads, costing CPU and, with a device per
    // thread, frames (docs/dev/windows.md "Devices"). The flag changes no
    // thread safety: calls stay valid from any thread, the driver just does
    // its work on the calling one.
    let mut base = D3D11_CREATE_DEVICE_BGRA_SUPPORT;
    if driver != D3D_DRIVER_TYPE_WARP {
        base |= D3D11_CREATE_DEVICE_PREVENT_INTERNAL_THREADING_OPTIMIZATIONS;
    }
    let flags = base | D3D11_CREATE_DEVICE_VIDEO_SUPPORT;
    // SAFETY: out pointer to a local; default feature levels.
    let video = unsafe {
        D3D11CreateDevice(
            None,
            driver,
            Default::default(),
            flags,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            None,
        )
    };
    if video.is_err() {
        // Some drivers (and WARP on old systems) lack video support.
        // SAFETY: as above.
        unsafe {
            D3D11CreateDevice(
                None,
                driver,
                Default::default(),
                base,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                None,
            )?
        };
    }
    device.ok_or_else(|| windows::core::Error::from_hresult(windows::Win32::Foundation::E_FAIL))
}

/// DirectWrite's shared factory (free-threaded: any thread may use it).
pub(crate) fn dwrite() -> IDWriteFactory2 {
    static DWRITE: std::sync::OnceLock<IDWriteFactory2> = std::sync::OnceLock::new();
    DWRITE
        .get_or_init(|| {
            // SAFETY: plain factory creation; the shared factory is free-threaded
            // and lives for the process, avoiding COM release inside thread-exit
            // TLS destructors or after `OleUninitialize`.
            unsafe { DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED) }
                .expect("DirectWrite is part of every supported Windows")
        })
        .clone()
}

/// Bitmap properties of a target of the device context at `scale`.
pub(crate) fn target_properties(scale: f32, premultiplied: bool) -> D2D1_BITMAP_PROPERTIES1 {
    D2D1_BITMAP_PROPERTIES1 {
        pixelFormat: D2D1_PIXEL_FORMAT {
            format: DXGI_FORMAT_B8G8R8A8_UNORM,
            alphaMode: if premultiplied {
                D2D1_ALPHA_MODE_PREMULTIPLIED
            } else {
                D2D1_ALPHA_MODE_IGNORE
            },
        },
        dpiX: 96.0 * scale,
        dpiY: 96.0 * scale,
        bitmapOptions: D2D1_BITMAP_OPTIONS_TARGET | D2D1_BITMAP_OPTIONS_CANNOT_DRAW,
        colorContext: std::mem::ManuallyDrop::new(None),
    }
}

/// The most frames the device queues (the maximum DXGI takes).
const MAX_DEVICE_LATENCY: u32 = 16;

/// The longest a resized window waits for its swap chain's frame in flight
/// ([`SwapChain::wait_ready`]): a few vertical blanks at the slowest rates.
const RESIZE_FRAME_WAIT: std::time::Duration = std::time::Duration::from_millis(50);

/// Whether DWM shows window `hwnd`: visible, its top-level window neither
/// minimized nor cloaked.
pub(crate) fn composed(hwnd: HWND) -> bool {
    use windows::Win32::{
        Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute},
        UI::WindowsAndMessaging::{GA_ROOT, GetAncestor, IsIconic, IsWindowVisible},
    };
    // SAFETY: plain calls on a window handle (an invalid one answers no);
    // the attribute is written into a local of its size.
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() {
            return false;
        }
        let root = GetAncestor(hwnd, GA_ROOT);
        if IsIconic(root).as_bool() {
            return false;
        }
        let mut cloaked = 0u32;
        let read = DwmGetWindowAttribute(
            root,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut _,
            std::mem::size_of::<u32>() as u32,
        );
        read.is_err() || cloaked == 0
    }
}

/// Handles a latency signal for unchanged content. A fresh or out-of-date
/// back buffer has to be drawn before the preserved flip buffers can repeat.
pub(crate) fn repeat_visible(surface: &std::rc::Rc<crate::surface::Surface>, swap: &RefCell<Option<SwapChain>>, hwnd: HWND) -> bool {
    if !composed(hwnd) {
        return true;
    }
    let mut slot = swap.borrow_mut();
    let Some(chain) = slot.as_mut() else {
        return false;
    };
    if chain.stale() {
        return false;
    }
    if chain.shown && !chain.repeat_idle {
        return true;
    }
    if !chain.buffers_match() {
        return false;
    }
    if chain.ready() {
        if let Err(error) = chain.present(Some(Vec::new()), true) {
            log::warn!("idle present failed: {error}");
            *slot = None;
            drop(slot);
            crate::render::recover_device(surface, hwnd);
            return true;
        }
        chain.await_next_present();
    }
    true
}

/// The flags every swap chain is made (and resized) with: frames are paced
/// on its latency waitable object ([`SwapChain::ready`]).
pub(crate) const SWAP_CHAIN_FLAGS: DXGI_SWAP_CHAIN_FLAG =
    DXGI_SWAP_CHAIN_FLAG_FRAME_LATENCY_WAITABLE_OBJECT;

/// A window's swap chain and the bitmap of its back buffer.
pub(crate) struct SwapChain {
    repeat_idle: bool,
    swap: IDXGISwapChain1,
    target: Option<ID2D1Bitmap1>,
    /// D3D render target exposed to graphics overlays after Direct2D's pass.
    overlay_target: Option<(ID3D11DeviceContext, ID3D11RenderTargetView)>,
    /// Size in pixels.
    pub(crate) size: (u32, u32),
    /// Actual DXGI back-buffer extent, also used by third-party overlays.
    capacity: (u32, u32),
    continuous_hwnd: Option<IDXGISwapChain2>,
    /// Only the continuous main surface follows its monitor on DirectComposition.
    adaptive_composition: bool,
    /// One of the chain's existing wait tokens, held only by the UI thread.
    idle_token: IdleToken,
    /// Clean application pixels. An overlay may change the flip buffer inside
    /// Present. Its previous FPS digits must never become part of the next frame.
    scene: Option<ID2D1Bitmap1>,
    scene_current: bool,
    notify_resize: bool,
    /// The generation of the device it was made on.
    generation: u64,
    history: FlipHistory,
    shown: bool,
    /// A composition swap chain uses premultiplied alpha even for opaque content.
    premultiplied: bool,
    /// Per-window pacing on the DXGI frame latency object.
    latency: Latency,
}

/// Damage since each preserved back buffer was last displayed. A missing entry
/// means that the entire buffer must be reconstructed (new device, resize, or full repaint).
struct FlipHistory {
    buffers: u32,
    previous: [Option<Vec<RECT>>; 3],
    copies_needed: u32,
}

impl FlipHistory {
    fn new(buffers: u32) -> Self {
        Self {
            buffers,
            previous: Default::default(),
            copies_needed: buffers,
        }
    }

    fn record(&mut self, changed: Option<Vec<RECT>>, same_scene: bool) {
        self.previous.rotate_right(1);
        self.previous[0] = changed;
        self.copies_needed = if same_scene {
            self.copies_needed.saturating_sub(1)
        } else {
            self.buffers - 1
        };
    }

    fn to_draw(&self, changed: Option<&[RECT]>) -> Option<Vec<RECT>> {
        let mut damage = changed?.to_vec();
        for previous in &self.previous[..(self.buffers - 1) as usize] {
            damage.extend_from_slice(previous.as_deref()?);
        }
        Some(damage)
    }
}

/// What a callback of the thread pool shares with the window's thread.
struct Wake {
    generation: u64,
    timeouts: AtomicUsize,
    /// A frame latency token is held: the next present has room in the
    /// queue and does not wait for the vertical blank.
    holding: AtomicBool,
    /// A wait is registered and has not fired.
    armed: AtomicBool,
    /// The window to post `WM_NSH_PAINT` to.
    hwnd: isize,
}

/// Allow one extra frame of overlap with DWM during scroll bursts.
/// The carousel changes even without user input. Waiting for a fully static
/// frame before taking the spare adds one refresh of latency to navigation.
/// Keep the DXGI latency limit fixed and hold one real token between gestures.
#[derive(Default)]
struct IdleToken {
    reserved: Cell<bool>,
}

impl IdleToken {
    fn allow_overlap(
        sizing: bool,
        wheel: crate::shell::WheelActivity,
        now: std::time::Instant,
    ) -> bool {
        // During a native resize, queuing another frame uses a stale client
        // rectangle. Keep one slot free even if a wheel gesture just ended.
        !sizing && wheel.overlaps(now)
    }

    fn reserve(&self, wake: &Wake) -> bool {
        if self.reserved.get() || wake.armed.load(Ordering::Acquire) {
            return false;
        }
        self.reserved.set(wake.holding.swap(false, Ordering::AcqRel));
        self.reserved.get()
    }

    /// On a successful flip the current token has been spent. Transfer the
    /// spare into its place only when no registered waiter owns that slot.
    fn presented(&self, wake: &Wake, keep_spare: bool) -> bool {
        if self.reserved.get()
            && !keep_spare
            && !wake.armed.load(Ordering::Acquire)
            && wake.holding.load(Ordering::Acquire)
        {
            self.reserved.set(false);
            return true;
        }
        wake.holding.store(false, Ordering::Release);
        false
    }
}

/// The frame latency waitable object of one swap chain. A window whose
/// queue is full does not draw (and does not block its thread in
/// `Present`): it is asked to paint again when the compositor frees a
/// frame, so every window of a thread gets its own vblank.
struct Latency {
    handle: HANDLE,
    wake: Arc<Wake>,
    /// The registered wait, if any (`armed`).
    wait: Cell<HANDLE>,
}

/// The thread pool's callback once a swap chain has room for a frame.
unsafe extern "system" fn latency_signaled(context: *mut std::ffi::c_void, timeout: bool) {
    // SAFETY: `context` is an `Arc<Wake>` leaked by `Latency::defer`, taken
    // back here exactly once (the wait fires once).
    let wake = unsafe { Arc::from_raw(context as *const Wake) };
    let (message, count) = if timeout {
        (crate::window::WM_NSH_GPU_TIMEOUT, wake.timeouts.fetch_add(1, Ordering::Relaxed) + 1)
    } else {
        wake.timeouts.store(0, Ordering::Relaxed);
        wake.holding.store(true, Ordering::Release);
        (crate::window::WM_NSH_PAINT, 0)
    };
    wake.armed.store(false, Ordering::Release);
    post_ready(&wake, message, count);
}

fn post_ready(wake: &Wake, message: u32, count: usize) {
    let hwnd = HWND(wake.hwnd as *mut _);
    // SAFETY: posting to a window of another thread is allowed; a destroyed
    // window just fails. A posted message comes before `WM_PAINT`, which waits
    // for every other message of the thread (and, with several windows
    // drawing, for their paints in turn). If posting fails (e.g. queue
    // exhaustion), fall back to thread-safe `InvalidateRect` so the window
    // still wakes.
    if unsafe {
        PostMessageW(
            Some(hwnd),
            message,
            WPARAM(wake.generation as usize),
            LPARAM(count as isize),
        )
    }
    .is_err()
    {
        // SAFETY: `InvalidateRect` is safe from any thread; invalid HWND fails.
        let _ = unsafe { InvalidateRect(Some(hwnd), None, false) };
    }
}

impl Latency {
    /// The latency waitable object of `swap`, bounded to `max_latency` frames, waking `hwnd`.
    fn new(swap: &IDXGISwapChain1, hwnd: HWND, max_latency: u32) -> Result<Latency> {
        let swap: IDXGISwapChain2 = swap.cast()?;
        // SAFETY: COM calls on a live swap chain made with the waitable flag.
        let handle = unsafe {
            swap.SetMaximumFrameLatency(max_latency)?;
            swap.GetFrameLatencyWaitableObject()
        };
        if handle.is_invalid() {
            return Err(windows::Win32::Foundation::E_HANDLE.into());
        }
        Ok(Latency {
            handle,
            wake: Arc::new(Wake {
                generation: generation(),
                timeouts: AtomicUsize::new(0),
                holding: AtomicBool::new(false),
                armed: AtomicBool::new(false),
                hwnd: hwnd.0 as isize,
            }),
            wait: Cell::new(HANDLE::default()),
        })
    }

    /// Whether a frame may be drawn and presented now (takes a token).
    fn ready(&self) -> bool {
        // The registered callback owns the next token. With two available slots,
        // polling the same semaphore concurrently could consume an extra token.
        if self.wake.armed.load(Ordering::Acquire) {
            return self.wake.holding.load(Ordering::Acquire);
        }
        if self.wake.holding.load(Ordering::Acquire) {
            return true;
        }
        // SAFETY: a poll of a live semaphore.
        if unsafe { WaitForSingleObject(self.handle, 0) } == WAIT_OBJECT_0 {
            self.wake.timeouts.store(0, Ordering::Relaxed);
            self.wake.holding.store(true, Ordering::Release);
            return true;
        }
        false
    }

    /// Waits until a frame may be drawn (takes a token), at most `timeout`.
    /// A wait [`Latency::defer`] registered is cancelled first: it would take
    /// the token in this one's place and hand it over only through
    /// `holding`, which a blocking wait does not see until it times out.
    fn wait(&self, timeout: std::time::Duration) -> bool {
        self.cancel();
        if self.wake.holding.load(Ordering::Acquire) {
            return true;
        }
        let ms = timeout.as_millis().min(u32::MAX as u128) as u32;
        // SAFETY: a wait on a live semaphore.
        if unsafe { WaitForSingleObject(self.handle, ms) } == WAIT_OBJECT_0 {
            self.wake.timeouts.store(0, Ordering::Relaxed);
            self.wake.holding.store(true, Ordering::Release);
            return true;
        }
        false
    }

    /// Unregisters the wait [`Latency::defer`] registered, if any, once its
    /// callback (if it runs) has ended.
    fn cancel(&self) {
        let wait = self.wait.replace(HANDLE::default());
        if wait.is_invalid() {
            return;
        }
        // SAFETY: waits for a running callback to end.
        let _ = unsafe { UnregisterWaitEx(wait, Some(HANDLE(-1isize as *mut _))) };
        if self.wake.armed.swap(false, Ordering::AcqRel) {
            // The callback never ran: take its leaked clone back.
            // SAFETY: `defer` leaked exactly one clone, still unclaimed.
            drop(unsafe { Arc::from_raw(Arc::as_ptr(&self.wake)) });
        }
    }

    /// Asks for `WM_NSH_PAINT` when a token is free (once). Returns `false` if
    /// wait registration failed and the caller should fall back to drawing now.
    fn defer(&self) -> bool {
        if self.wake.armed.swap(true, Ordering::AcqRel) {
            return true;
        }
        // A callback can finish between ready() and this registration. Its
        // paint message is already on the way and owns the held token.
        if self.wake.holding.load(Ordering::Acquire) {
            self.wake.armed.store(false, Ordering::Release);
            return true;
        }
        let prev = self.wait.replace(HANDLE::default());
        if !prev.is_invalid() {
            // SAFETY: a wait that fired; non-blocking release.
            let _ = unsafe { UnregisterWait(prev) };
        }
        let context = Arc::into_raw(self.wake.clone());
        let mut wait = HANDLE::default();
        #[cfg(test)]
        let force_fail = FAIL_NEXT_REGISTER_WAIT.with(|f| f.replace(false));
        #[cfg(not(test))]
        let force_fail = false;
        let registered = if force_fail {
            Err(windows::core::Error::from_hresult(
                windows::Win32::Foundation::E_OUTOFMEMORY,
            ))
        } else {
            // SAFETY: the callback only touches the `Arc<Wake>` leaked here;
            // the handle lives until `Drop`, which unregisters first.
            unsafe {
                RegisterWaitForSingleObject(
                    &mut wait,
                    self.handle,
                    Some(latency_signaled),
                    Some(context as *const _),
                    1000,
                    WT_EXECUTEONLYONCE | WT_EXECUTEINWAITTHREAD,
                )
            }
        };
        if registered.is_ok() {
            self.wait.set(wait);
            true
        } else {
            // SAFETY: not registered: the leaked clone is ours again.
            drop(unsafe { Arc::from_raw(context) });
            self.wake.armed.store(false, Ordering::Release);
            // Fall back to drawing: the queue is then bounded by the device.
            self.wake.holding.store(true, Ordering::Release);
            false
        }
    }
}

impl Drop for Latency {
    fn drop(&mut self) {
        self.cancel();
        // SAFETY: the handle was obtained from the swap chain and is ours.
        let _ = unsafe { CloseHandle(self.handle) };
    }
}

impl SwapChain {
    fn high_refresh(hwnd: HWND) -> bool {
        crate::fps::is_main(hwnd.0 as isize)
            && crate::window_state::refresh_rate_of(hwnd).is_some_and(|hz| hz.round() >= 144.0)
    }

    fn hardware_buffers(hwnd: HWND) -> u32 {
        if Self::high_refresh(hwnd) { 4 } else { 3 }
    }

    fn composition_buffers(hwnd: HWND) -> u32 {
        // Only the main hardware surface at 144 Hz or higher gets a spare.
        if Self::high_refresh(hwnd) { 4 } else { 2 }
    }

    /// Retire the drag-sized presentation space on release. Overlay clients
    /// initialize the new chain with the new native dimensions on its first
    /// frame. The graphics device and the UI's resource caches stay live.
    pub(crate) fn prepare_window(slot: &mut Option<Self>, gfx: &Gfx, hwnd: HWND, size: (u32, u32)) {
        let Some(chain) = slot.as_ref() else { return };
        if chain.stale() {
            *slot = None;
            return;
        }
        if !chain.repeat_idle || (chain.continuous_hwnd.is_none() && !chain.adaptive_composition) {
            return;
        }
        let Some(shell) = crate::window::shell(hwnd) else { return };
        // Keep the waitable queue limit fixed for this chain's lifetime.
        // Cycling it on every grip gesture accumulated wheel-to-pixel latency
        // even when the window returned to its original size at full cadence.
        if shell.sizing.get() {
            return;
        }
        let changed = shell.display_timing_changed.replace(false);
        if chain.adaptive_composition {
            // The visual holds the old picture until set_base commits the
            // replacement. No HWND swap chain, viewport or device is retired.
            if changed && chain.history.buffers != Self::composition_buffers(hwnd) {
                *slot = None;
            }
            return;
        }
        let monitor_changed = changed && chain.history.buffers != Self::hardware_buffers(hwnd);
        if !monitor_changed && (chain.size == chain.capacity || size == chain.capacity || chain.scene.is_none()) {
            return;
        }
        // Flip HWNDs allow one chain at a time. Release the previous chain,
        // including its wait registration, before flushing deferred destruction.
        unsafe {
            if let Ok(context) = gfx.d3d.GetImmediateContext() {
                gfx.dc.SetTarget(None);
                context.OMSetRenderTargets(None, None);
                *slot = None;
                context.Flush();
            }
        }
    }

    fn monitor_capacity(hwnd: HWND, size: (u32, u32)) -> (u32, u32) {
        crate::window_state::work_area_of(hwnd).map_or(size, |work| {
            (size.0.max((work.right - work.left).max(1) as u32),
             size.1.max((work.bottom - work.top).max(1) as u32))
        })
    }

    /// A swap chain for `hwnd` of `size` pixels; for a transparent window,
    /// a premultiplied one shown by its `composition` instead.
    pub(crate) fn new(
        gfx: &Gfx,
        hwnd: HWND,
        size: (u32, u32),
        composition: Option<&crate::compose::Composition>,
        continuous: bool,
    ) -> Result<SwapChain> {
        #[cfg(test)]
        if let Some(hr) = FAIL_NEXT_SWAP_CREATE.with(|f| f.take()) {
            return Err(windows::core::Error::from_hresult(hr));
        }
        if let Some(composition) = composition {
            let size = (size.0.max(1), size.1.max(1));
            let adaptive = continuous && !gfx.software && crate::fps::is_main(hwnd.0 as isize);
            let count = if adaptive {
                Self::composition_buffers(hwnd)
            } else {
                2
            };
            let create = |buffers| {
                let swap =
                    crate::compose::composition_swap_chain(gfx, size, SWAP_CHAIN_FLAGS, buffers)?;
                Self::made(swap, hwnd, size, true, buffers, !gfx.software)
            };
            let preferred = create(count).or_else(|err| {
                if count != 4 {
                    return Err(err);
                }
                log::warn!("DirectComposition: retrying with three buffers after {err}");
                create(3)
            });
            let mut chain = match preferred {
                // An older driver or a nearly full adapter may only accept
                // the previous two-buffer configuration. Keep it usable.
                Err(err) if count > 2 => {
                    log::warn!("DirectComposition: retrying with two buffers after {err}");
                    create(2)?
                }
                other => other?,
            };
            chain.adaptive_composition = adaptive;
            composition.set_base(&chain.swap)?;
            return Ok(chain);
        }
        // SAFETY: plain factory creation.
        let factory: IDXGIFactory2 = unsafe { CreateDXGIFactory2(DXGI_CREATE_FACTORY_FLAGS(0))? };
        // Continuous browsing can overlap CPU and GPU work across one slow refresh.
        let buffer_count = if continuous && !gfx.software { Self::hardware_buffers(hwnd) } else { 2 };
        let desc = DXGI_SWAP_CHAIN_DESC1 {
            Width: size.0.max(1),
            Height: size.1.max(1),
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            Stereo: false.into(),
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
            BufferCount: buffer_count,
            // Keep the last presented picture covering the continuous window until
            // its replacement is ready. Embedded hosts keep their pixel mapping.
            Scaling: if continuous {
                DXGI_SCALING_STRETCH
            } else {
                DXGI_SCALING_NONE
            },
            // Back buffers keep their pixels: frames draw only what changed.
            SwapEffect: DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL,
            AlphaMode: DXGI_ALPHA_MODE_IGNORE,
            Flags: SWAP_CHAIN_FLAGS.0 as u32,
        };
        // SAFETY: `hwnd` is a live window of this thread; `desc` is valid.
        let size = (size.0.max(1), size.1.max(1));
        // Overlays lay out in the physical back buffer. During ordinary browsing
        // it must match the client, even on a much wider monitor.
        let swap = unsafe { factory.CreateSwapChainForHwnd(&gfx.d3d, hwnd, &desc, None, None)? };
        let mut chain = SwapChain::made(swap, hwnd, size, false, buffer_count, !gfx.software)?;
        if continuous {
            chain.continuous_hwnd = Some(chain.swap.cast()?);
        }
        Ok(chain)
    }

    fn made(
        swap: IDXGISwapChain1,
        hwnd: HWND,
        size: (u32, u32),
        premultiplied: bool,
        buffer_count: u32,
        repeat_idle: bool,
    ) -> Result<SwapChain> {
        // Keep a fixed queue budget for the life of this chain. Changing it
        // around every isolated wheel notch can delay each successive input
        // by another refresh. A buffered hardware main window can overlap
        // preparation with the previous GPU frame.
        let queue = if crate::fps::is_main(hwnd.0 as isize) { buffer_count - 1 } else { 1 };
        let latency = Latency::new(&swap, hwnd, queue)?;
        Ok(SwapChain {
            repeat_idle,
            swap,
            target: None,
            overlay_target: None,
            size: (size.0.max(1), size.1.max(1)),
            capacity: (size.0.max(1), size.1.max(1)),
            continuous_hwnd: None,
            adaptive_composition: false,
            idle_token: IdleToken::default(),
            scene: None,
            scene_current: false,
            notify_resize: false,
            generation: generation(),
            history: FlipHistory::new(buffer_count),
            shown: false,
            premultiplied,
            latency,
        })
    }

    /// Whether this swap chain uses premultiplied alpha for composition.
    pub(crate) fn premultiplied(&self) -> bool {
        self.premultiplied
    }

    /// The window shows a frame of these buffers, which stays until the next.
    pub(crate) fn shows_a_frame(&self) -> bool {
        self.shown
    }

    pub(crate) fn buffers_match(&self) -> bool {
        self.shown && (self.scene_current || self.history.copies_needed == 0)
    }

    pub(crate) fn layout_to_present(&self, hwnd: HWND, mut size: (u32, u32), scale: f32) -> Option<(u32, u32)> {
        if self.shown && let Some(shell) = crate::window::shell(hwnd)
            && shell.pending_layout.get().is_some() {
            let applied = shell.applied_layout.get()?;
            size = ((applied.width.0 * scale).round().max(1.0) as u32,
                    (applied.height.0 * scale).round().max(1.0) as u32);
        }
        Some(size)
    }

    /// Underlying swap-chain COM pointer identity, for tests verifying that a
    /// pre-painted swap chain is preserved across first show. It tells only
    /// swap chains alive at the same time apart: a new one can get the address
    /// of one released before it.
    #[cfg(test)]
    pub(crate) fn raw_ptr(&self) -> usize {
        self.swap.as_raw() as usize
    }

    #[cfg(test)]
    pub(crate) fn alpha_mode(&self) -> windows::Win32::Graphics::Dxgi::Common::DXGI_ALPHA_MODE {
        // SAFETY: the swap chain is live for the duration of the query.
        unsafe { self.swap.GetDesc1() }.unwrap().AlphaMode
    }

    /// The generation of the device it was made on: tests tell a swap chain
    /// made again after a device loss by it.
    #[cfg(test)]
    pub(crate) fn generation(&self) -> u64 {
        self.generation
    }

    /// True when it was made on a device that is gone.
    pub(crate) fn stale(&self) -> bool {
        self.generation != generation()
    }

    /// Resizes the buffers to `size` pixels.
    pub(crate) fn resize(&mut self, gfx: &Gfx, hwnd: HWND, size: (u32, u32)) -> Result<()> {
        #[cfg(test)]
        if let Some(hr) = FAIL_NEXT_RESIZE.with(|f| f.take()) {
            return Err(windows::core::Error::from_hresult(hr));
        }
        let size = (size.0.max(1), size.1.max(1));
        let dragging = self.continuous_hwnd.is_some() && !gfx.software
            && crate::window::shell(hwnd).is_some_and(|s| s.sizing.get());
        if size == self.size && (dragging || size == self.capacity) {
            return Ok(());
        }
        if dragging && size != self.capacity {
            self.size = size;
            self.scene_current = false;
            self.history = FlipHistory::new(self.history.buffers);
            return Ok(());
        }
        let finished_drag = self.size != self.capacity && self.scene.is_some();
        self.scene = None;
        self.scene_current = false;
        self.size = size;
        self.history = FlipHistory::new(self.history.buffers);
        if size == self.capacity {
            return Ok(());
        }
        self.target = None;
        if let Some((context, _)) = self.overlay_target.take() {
            // SAFETY: release any context reference before replacing buffer zero.
            unsafe { context.OMSetRenderTargets(None, None) };
        }
        // SAFETY: the back buffer is not referenced anymore (the target
        // bitmap is dropped and unset).
        unsafe {
            gfx.dc.SetTarget(None);
            self.swap.ResizeBuffers(0, size.0, size.1, DXGI_FORMAT_UNKNOWN, SWAP_CHAIN_FLAGS)?;
        }
        self.capacity = size;
        self.notify_resize = finished_drag;
        self.shown = false;
        Ok(())
    }

    /// The bitmap of the back buffer, for the device context to draw into.
    pub(crate) fn target(&mut self, gfx: &Gfx, scale: f32) -> Result<ID2D1Bitmap1> {
        #[cfg(test)]
        if let Some(hr) = FAIL_NEXT_TARGET
            .with(|f| f.take())
            .or_else(|| FAIL_EVERY_TARGET.with(|f| f.get()))
        {
            return Err(windows::core::Error::from_hresult(hr));
        }
        if self.continuous_hwnd.is_some() && self.repeat_idle {
            if let Some(image) = &self.scene {
                // SAFETY: this window owns the bitmap on the render thread.
                let allocated = unsafe { image.GetPixelSize() };
                if self.size.0 <= allocated.width && self.size.1 <= allocated.height {
                    return Ok(image.clone());
                }
            }
            let hwnd = HWND(self.latency.wake.hwnd as *mut _);
            let allocation = if self.size == self.capacity { self.size } else { Self::monitor_capacity(hwnd, self.size) };
            let image = crate::render::resize_bitmap(&gfx.dc, allocation, scale)
                .or_else(|err| if allocation != self.size {
                    crate::render::resize_bitmap(&gfx.dc, self.size, scale)
                } else { Err(err) })?;
            self.scene = Some(image.clone());
            self.scene_current = false;
            return Ok(image);
        }
        self.back_buffer(gfx, scale)
    }

    fn back_buffer(&mut self, gfx: &Gfx, scale: f32) -> Result<ID2D1Bitmap1> {
        if let Some(t) = &self.target {
            return Ok(t.clone());
        }
        // SAFETY: COM calls on live objects; buffer 0 exists.
        let bitmap = unsafe {
            let surface: IDXGISurface = self.swap.GetBuffer(0)?;
            gfx.dc.CreateBitmapFromDxgiSurface(
                &surface,
                Some(&target_properties(scale, self.premultiplied)),
            )?
        };
        self.target = Some(bitmap.clone());
        Ok(bitmap)
    }

    pub(crate) fn await_next_present(&self) {
        if !self.latency.defer() {
            crate::window::retry_graphics(HWND(self.latency.wake.hwnd as *mut _));
        }
    }

    /// Drops the target (a new scale: the bitmap carries its DPI).
    pub(crate) fn drop_target(&mut self) {
        self.target = None;
        self.scene = None;
        self.scene_current = false;
    }

    /// What a frame that changes `changed` (pixels; `None`: everything)
    /// draws: all damage since this particular back buffer was last shown. `None`: the whole buffer.
    pub(crate) fn to_draw(&self, changed: Option<&[RECT]>) -> Option<Vec<RECT>> {
        if self.scene.is_some() {
            if self.scene_current { changed.map(<[RECT]>::to_vec) } else { None }
        } else {
            self.history.to_draw(changed)
        }
    }

    /// Ordinary damage may share a continuous frame already in flight.
    /// Leave first paint, software rendering and recovery to window_frame.
    pub(crate) fn continuous_frame_ready(&self) -> Option<bool> {
        (self.repeat_idle && self.shown && !self.stale()).then(|| self.ready())
    }

    fn reserve_between_gestures(&self) -> bool {
        self.adaptive_composition
            && self.history.buffers == 4
            && self.shown
            && crate::window::shell(HWND(self.latency.wake.hwnd as *mut _))
                .is_some_and(|shell| {
                    !IdleToken::allow_overlap(
                        shell.sizing.get(),
                        shell.wheel.get(),
                        std::time::Instant::now(),
                    )
                })
    }

    /// Whether a frame can be presented without waiting for the vertical
    /// blank. When not, `WM_NSH_PAINT` comes as soon as it can.
    pub(crate) fn ready(&self) -> bool {
        if !self.latency.ready() {
            return !self.latency.defer();
        }
        if !self.idle_token.reserved.get()
            && self.reserve_between_gestures()
            && self.idle_token.reserve(&self.latency.wake)
        {
            // Take a different slot for this picture or re-arm the normal wait.
            return self.latency.ready() || !self.latency.defer();
        }
        true
    }

    /// Whether a resized window's frame can be presented: waits for the
    /// frame in flight to be shown, at most [`RESIZE_FRAME_WAIT`], since a
    /// frame queued past it would show every later one that much late. A
    /// window DWM does not compose (hidden, minimized, cloaked) may not get
    /// its token back for a while, so it only polls. When not,
    /// `WM_NSH_PAINT` comes as soon as it can, as from [`SwapChain::ready`].
    pub(crate) fn wait_ready(&self) -> bool {
        let hwnd = HWND(self.latency.wake.hwnd as *mut _);
        if composed(hwnd) {
            if self.latency.wait(RESIZE_FRAME_WAIT) {
                return true;
            }
            log::debug!("a resized window's frame in flight was not shown in time");
        }
        self.ready()
    }

    fn copy_scene_to_back_buffer(&mut self) -> Result<()> {
        if let Some(image) = self.scene.clone() {
            let gfx = get()?;
            let (mut dpi, mut dpi_y) = (0.0, 0.0);
            // SAFETY: draw_into finished its draw pass before this copy.
            unsafe { image.GetDpi(&mut dpi, &mut dpi_y) };
            let scale = dpi / 96.0;
            let back = self.back_buffer(&gfx, scale)?;
            if self.size == self.capacity {
                // GPU copy before every flip, including idle. Only application
                // damage was redrawn into the clean scene.
                let area = windows::Win32::Graphics::Direct2D::Common::D2D_RECT_U {
                    left: 0, top: 0, right: self.size.0, bottom: self.size.1,
                };
                unsafe { back.CopyFromBitmap(None, &image, Some(&area))? };
            } else {
                crate::render::fit_resize_frame(&gfx.dc, &image, self.size, &back, scale)?;
            }
        }
        Ok(())
    }

    /// Queues the frame drawn for the next vertical blank; `changed`:
    /// the rectangles that differ from the last frame (`None`: all).
    pub(crate) fn present(&mut self, changed: Option<Vec<RECT>>, same_scene: bool) -> Result<()> {
        #[cfg(test)]
        if let Some(hr) = FAIL_NEXT_PRESENT.with(|f| f.take()) {
            self.shown = false;
            self.history = FlipHistory::new(self.history.buffers);
            return Err(windows::core::Error::from_hresult(hr));
        }
        self.copy_scene_to_back_buffer()?;
        if self.continuous_hwnd.is_some() && self.repeat_idle {
            // Follow the ordinary D3D11 window contract at Present. External
            // overlays see the HWND's actual render target and viewport even
            // on an idle flip, after a private Direct2D pass or a buffer resize.
            if self.overlay_target.is_none() {
                let gfx = get()?;
                // SAFETY: buffer zero lives until the next ResizeBuffers.
                unsafe {
                    let buffer: ID3D11Texture2D = self.swap.GetBuffer(0)?;
                    let mut view = None;
                    gfx.d3d.CreateRenderTargetView(&buffer, None, Some(&mut view))?;
                    self.overlay_target = Some((gfx.d3d.GetImmediateContext()?, view.unwrap()));
                }
            }
            let (width, height) = self.capacity;
            let viewport = D3D11_VIEWPORT {
                Width: width as f32, Height: height as f32, MaxDepth: 1.0, ..Default::default()
            };
            let (context, view) = self.overlay_target.as_ref().unwrap();
            // SAFETY: the context is used on its device thread after EndDraw.
            unsafe {
                context.OMSetRenderTargets(Some(&[Some(view.clone())]), None);
                context.RSSetViewports(Some(&[viewport]));
            }
        }
        let result = match &changed {
            // An external HUD can draw outside NSH's damage. Submit every
            // continuous HWND frame through the same entry point, including idle.
            Some(rects) if self.continuous_hwnd.is_none() && !rects.is_empty() => {
                let mut rects = rects.clone();
                let params = DXGI_PRESENT_PARAMETERS {
                    DirtyRectsCount: rects.len() as u32,
                    pDirtyRects: rects.as_mut_ptr(),
                    pScrollRect: std::ptr::null_mut(),
                    pScrollOffset: std::ptr::null_mut(),
                };
                // SAFETY: a COM call on a live swap chain; the rectangles
                // outlive it and lie in the buffer.
                unsafe { self.swap.Present1(1, DXGI_PRESENT(0), &params).ok() }
            }
            // SAFETY: a COM call on a live swap chain.
            _ => unsafe { self.swap.Present(1, DXGI_PRESENT(0)).ok() },
        };
        if result.is_ok() {
            let keep_spare = same_scene
                || (self.idle_token.reserved.get() && self.reserve_between_gestures());
            let wake = &self.latency.wake;
            if self.idle_token.presented(wake, keep_spare) {
                // Match the regular latency callback. Defer sees the held
                // token, so there must be exactly one paint on the way.
                post_ready(wake, crate::window::WM_NSH_PAINT, 0);
            }
        }
        self.shown = result.is_ok();
        if self.shown {
            self.scene_current = self.scene.is_some();
            if std::mem::take(&mut self.notify_resize) {
                // WM_SIZE was delivered during the drag, when the public
                // buffer still had its old dimensions. Notify window clients
                // once the matching native-resolution frame is visible.
                use windows::Win32::UI::WindowsAndMessaging::{GetClientRect, IsZoomed, SIZE_MAXIMIZED, SIZE_RESTORED, WM_SIZE};
                let hwnd = HWND(self.latency.wake.hwnd as *mut _);
                let mut client = RECT::default();
                // SAFETY: this is the HWND that owns the presented swap chain.
                unsafe {
                    if GetClientRect(hwnd, &mut client).is_ok()
                        && (client.right as u32, client.bottom as u32) == self.capacity {
                        let kind = if IsZoomed(hwnd).as_bool() { SIZE_MAXIMIZED } else { SIZE_RESTORED };
                        let size = ((client.bottom as usize & 0xffff) << 16) | (client.right as usize & 0xffff);
                        let _ = PostMessageW(Some(hwnd), WM_SIZE, WPARAM(kind as usize), LPARAM(size as isize));
                    }
                }
            }
            crate::fps::presented(self.latency.wake.hwnd);
            self.history.record(changed, same_scene);
        } else {
            self.history = FlipHistory::new(self.history.buffers);
        }
        result
    }
}

#[cfg(test)]
mod flip_history_tests {
    use super::*;

    #[test]
    fn live_resize_keeps_the_spare_even_during_a_scroll_burst() {
        let start = std::time::Instant::now();
        let now = start + std::time::Duration::from_millis(7);
        let idle = crate::shell::WheelActivity::default();
        let fine = idle.packet(true, start);
        let burst = fine.packet(true, now);
        let notch = idle.packet(false, start);
        for wheel in [idle, fine, burst, notch] {
            assert!(!IdleToken::allow_overlap(true, wheel, now));
        }
        assert!(!IdleToken::allow_overlap(false, idle, now));
        assert!(!IdleToken::allow_overlap(false, fine, now));
        assert!(IdleToken::allow_overlap(false, burst, now));
        assert!(IdleToken::allow_overlap(false, notch, now));
    }

    #[test]
    fn a_spare_is_held_once_and_spent_only_on_a_changed_frame() {
        let wake = Wake {
            generation: 1,
            timeouts: AtomicUsize::new(0),
            holding: AtomicBool::new(false),
            armed: AtomicBool::new(false),
            hwnd: 0,
        };
        let spare = IdleToken::default();
        for _ in 0..128 {
            assert!(!spare.reserve(&wake));
            wake.holding.store(true, Ordering::Release);
            wake.armed.store(true, Ordering::Release);
            assert!(!spare.reserve(&wake));
            wake.armed.store(false, Ordering::Release);
            assert!(spare.reserve(&wake));
            assert!(!wake.holding.load(Ordering::Acquire));
            for _ in 0..4 {
                wake.holding.store(true, Ordering::Release);
                assert!(!spare.reserve(&wake));
                assert!(!spare.presented(&wake, true));
                assert!(!wake.holding.load(Ordering::Acquire));
            }
            wake.holding.store(true, Ordering::Release);
            assert!(spare.presented(&wake, false));
            assert!(wake.holding.load(Ordering::Acquire));
            assert!(!spare.presented(&wake, false));
            assert!(!wake.holding.load(Ordering::Acquire));
        }
    }

    #[test]
    fn idle_flip_replaces_external_overlay_pixels_with_the_clean_scene() {
        use crate::app::{AppOptions, AppView};
        use windows::Win32::{Graphics::Direct2D::Common::{D2D1_COLOR_F, D2D_RECT_U}, UI::WindowsAndMessaging::DestroyWindow};
        let view = AppView::new(None, AppOptions { continuous_present: true, ..Default::default() }).unwrap();
        let surface = view.surface();
        crate::render::frame(surface, false);
        let gfx = get().unwrap();
        if !gfx.software {
            let mut slot = surface.swap.borrow_mut();
            let chain = slot.as_mut().unwrap();
            let scene = chain.target(&gfx, 1.0).unwrap();
            let back = chain.back_buffer(&gfx, 1.0).unwrap();
            let clear = |bitmap: &ID2D1Bitmap1, red, blue| unsafe {
                gfx.dc.SetTarget(bitmap);
                gfx.dc.BeginDraw();
                gfx.dc.Clear(Some(&D2D1_COLOR_F { r: red, g: 0.0, b: blue, a: 1.0 }));
                gfx.dc.EndDraw(None, None).unwrap();
                gfx.dc.SetTarget(None);
            };
            clear(&scene, 0.0, 1.0);
            for _ in 0..chain.history.buffers {
                clear(&back, 1.0, 0.0);
                chain.copy_scene_to_back_buffer().unwrap();
                let area = D2D_RECT_U { left: 1, top: 1, right: 2, bottom: 2 };
                assert_eq!(&crate::render::read_back(&gfx.dc, &back, area).unwrap().data[..3], &[255, 0, 0]);
                chain.present(Some(Vec::new()), true).unwrap();
            }
        }
        let _ = unsafe { DestroyWindow(view.hwnd()) };
    }

    #[test]
    fn resize_gestures_preserve_the_swap_chains_latency_limit() {
        use crate::app::{AppOptions, AppView};
        use windows::Win32::UI::WindowsAndMessaging::DestroyWindow;

        let view = AppView::new(None, AppOptions { continuous_present: true, ..Default::default() }).unwrap();
        let surface = view.surface();
        crate::render::frame(surface, false);
        {
            let mut swap = surface.swap.borrow_mut();
            let chain = swap.as_mut().unwrap();
            let dxgi: IDXGISwapChain2 = chain.swap.cast().unwrap();
            // SAFETY: the view holds this swap chain on its window thread.
            let slots = || unsafe { dxgi.GetMaximumFrameLatency().unwrap() };
            let buffers = if get().unwrap().software { 2 } else { SwapChain::hardware_buffers(view.hwnd()) };
            assert_eq!(chain.history.buffers, buffers);
            let normal = if crate::fps::is_main(view.hwnd().0 as isize) { buffers - 1 } else { 1 };
            assert_eq!(slots(), normal);
            let gfx = get().unwrap();
            let shell = crate::window::shell(view.hwnd()).unwrap();
            for sizing in [true, false].into_iter().cycle().take(20) {
                shell.sizing.set(sizing);
                SwapChain::prepare_window(&mut swap, &gfx, view.hwnd(), surface.pixel_size());
                assert!(swap.is_some());
                assert_eq!(slots(), normal);
            }
        }
        let _ = unsafe { DestroyWindow(view.hwnd()) };
    }

    #[test]
    fn expired_latency_wait_posts_health_check_without_granting_a_frame() {
        use crate::app::{AppOptions, AppView};
        use windows::Win32::UI::WindowsAndMessaging::{DestroyWindow, MSG, PM_REMOVE, PeekMessageW};
        let view = AppView::new(None, AppOptions::default()).unwrap();
        let wake = Arc::new(Wake {
            generation: generation(),
            hwnd: view.hwnd().0 as isize,
            timeouts: AtomicUsize::new(0),
            armed: AtomicBool::new(true),
            holding: AtomicBool::new(false),
        });
        let message = crate::window::WM_NSH_GPU_TIMEOUT;
        for count in 1..=3 {
            let context = Arc::into_raw(wake.clone());
            // SAFETY: the callback owns the extra strong reference, exactly as in defer().
            unsafe { latency_signaled(context as *mut _, true) };
            let mut received = MSG::default();
            assert!(unsafe { PeekMessageW(&mut received, Some(view.hwnd()), message, message, PM_REMOVE) }.as_bool());
            assert_eq!(received.wParam.0, generation() as usize);
            assert_eq!(received.lParam.0, count);
            assert!(!wake.holding.load(Ordering::Acquire));
            assert!(!wake.armed.load(Ordering::Acquire));
        }
        let _ = unsafe { DestroyWindow(view.hwnd()) };
    }

    #[test]
    fn running_window_recovers_to_warp_and_redraws_after_a_temporary_outage() {
        use crate::app::{AppOptions, AppView};
        use windows::Win32::UI::WindowsAndMessaging::DestroyWindow;
        let view = AppView::new(None, AppOptions { continuous_present: true, ..Default::default() }).unwrap();
        let surface = view.surface();
        crate::render::frame(surface, false);
        assert!(surface.swap.borrow().as_ref().unwrap().shown);
        let old = generation();
        crate::render::recover_device(surface, view.hwnd());
        assert_ne!(generation(), old);
        assert!(surface.swap.borrow().is_none());
        RETRY_AFTER.set(Some(std::time::Instant::now() + std::time::Duration::from_secs(1)));
        assert_eq!(crate::render::frame(surface, false), crate::render::FrameResult::Retry);
        assert!(surface.swap.borrow().is_none());
        RETRY_AFTER.set(None);
        crate::render::frame(surface, false);
        assert!(get().unwrap().software);
        assert!(surface.shader_renderer().is_none());
        assert!(!surface.environment.get().shaders);
        let swap = surface.swap.borrow();
        let chain = swap.as_ref().unwrap();
        assert!(chain.shown && !chain.stale() && !chain.repeat_idle);
        assert!(!chain.latency.wake.armed.load(Ordering::Acquire));
        drop(swap);
        let _ = unsafe { DestroyWindow(view.hwnd()) };
    }

    #[test]
    fn live_resize_reuses_the_displayed_allocation_until_the_new_source_is_presented() {
        use crate::app::{AppOptions, AppView};
        use windows::Win32::UI::WindowsAndMessaging::DestroyWindow;
        let view = AppView::new(None, AppOptions {
            size: (330, 240), continuous_present: true, ..Default::default()
        }).unwrap();
        let surface = view.surface();
        crate::render::frame(surface, false);
        let gfx = get().unwrap();
        {
            let mut swap = surface.swap.borrow_mut();
            let chain = swap.as_mut().unwrap();
            let dxgi = chain.continuous_hwnd.clone().unwrap();
            let descriptor = || unsafe { dxgi.GetDesc1().unwrap() };
            assert_eq!((descriptor().Width, descriptor().Height), chain.size);
            let original = chain.size;
            let shell = crate::window::shell(view.hwnd()).unwrap();
            shell.sizing.set(true);
            // DXGI refuses ResizeBuffers while any client holds buffer zero.
            // Keeping this reference tests the actual DXGI allocation.
            let buffer: IDXGISurface = unsafe { chain.swap.GetBuffer(0).unwrap() };
            let source = || {
                let (mut width, mut height) = (0, 0);
                unsafe { dxgi.GetSourceSize(&mut width, &mut height).unwrap() };
                (width, height)
            };
            for size in [(440,300), (260,190), (420,290), (240,160), (400,280)] {
                chain.resize(&gfx, view.hwnd(), size).unwrap();
                let image = chain.target(&gfx, 1.0).unwrap();
                let pixels = unsafe { image.GetPixelSize() };
                assert!(pixels.width >= size.0 && pixels.height >= size.1);
                assert!(chain.shows_a_frame());
                assert_eq!(unsafe { chain.swap.GetBuffer::<IDXGISurface>(0).unwrap() }, buffer);
                chain.present(None, false).unwrap();
                assert_eq!(source(), original);
                assert_eq!((descriptor().Width, descriptor().Height), original);
            }
            let proposed = nsh_core::Size::new(nsh_core::Points(500.0), nsh_core::Points(350.0));
            shell.pending_layout.set(Some(proposed));
            assert!(chain.layout_to_present(view.hwnd(), (500, 350), 1.0).is_none());
            shell.applied_layout.set(Some(nsh_core::Size::new(nsh_core::Points(480.0), nsh_core::Points(340.0))));
            assert_eq!(chain.layout_to_present(view.hwnd(), (500, 350), 1.0), Some((480, 340)));
            shell.pending_layout.set(None);
            drop(buffer);
            shell.sizing.set(false);
            let size = chain.size;
            chain.resize(&gfx, view.hwnd(), size).unwrap();
            assert_eq!((descriptor().Width, descriptor().Height), size);
            assert_eq!(source(), size);
            assert!(chain.scene.is_none());
        }
        let _ = unsafe { DestroyWindow(view.hwnd()) };
    }

    #[test]
    fn repairs_every_buffer_before_repeating_a_scene() {
        for count in [2, 3, 4] {
            let mut history = FlipHistory::new(count);
            for i in 0..count {
                assert!(history.copies_needed > 0);
                history.record(None, i != 0);
            }
            assert_eq!(history.copies_needed, 0);
            let a = RECT {
                left: 1,
                ..Default::default()
            };
            let b = RECT {
                left: 2,
                ..Default::default()
            };
            let c = RECT {
                left: 3,
                ..Default::default()
            };
            let oldest = RECT { left: 4, ..Default::default() };
            history.record(Some(vec![oldest]), false);
            history.record(Some(vec![a]), false);
            assert_eq!(history.copies_needed, count - 1);
            history.record(Some(vec![b]), false);
            let actual = history.to_draw(Some(&[c])).unwrap();
            assert_eq!(actual, [c, b, a, oldest][..count as usize]);
            history.record(None, false);
            assert!(history.to_draw(Some(&[c])).is_none());
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::RwLockWriteGuard;

    use nsh_core::image::{MemoryCache, budget};

    use super::*;

    struct BudgetClearGuard(Option<RwLockWriteGuard<'static, ()>>);

    impl Drop for BudgetClearGuard {
        fn drop(&mut self) {
            OWNS_BUDGET_CLEAR_GATE.with(|owns| owns.set(false));
            drop(self.0.take());
        }
    }

    fn lock_budget_clear() -> BudgetClearGuard {
        let guard = BUDGET_CLEAR_GATE.write().unwrap_or_else(|e| e.into_inner());
        OWNS_BUDGET_CLEAR_GATE.with(|owns| owns.set(true));
        BudgetClearGuard(Some(guard))
    }

    #[test]
    fn trim_clears_unleased_image_budget_entries_and_preserves_leased_ones() {
        std::thread::spawn(|| {
            let _guard = lock_budget_clear();
            let cache = MemoryCache::new(budget());

            // 1. Before `GFX` is initialized (`GFX` is `None`).
            assert!(!is_cached());
            assert!(!is_trimmed());

            let leased = cache.insert("win-gfx-trim-leased", 1_u8, 4096);
            drop(cache.insert("win-gfx-trim-unleased-no-gfx", 2_u8, 4096));
            assert!(cache.contains(&"win-gfx-trim-leased"));
            assert!(cache.contains(&"win-gfx-trim-unleased-no-gfx"));

            trim();
            assert!(is_trimmed());
            assert!(
                cache.contains(&"win-gfx-trim-leased"),
                "gfx::trim() without initialized Gfx must keep leased decoded images"
            );
            assert!(
                !cache.contains(&"win-gfx-trim-unleased-no-gfx"),
                "gfx::trim() without initialized Gfx must evict unleased decoded images"
            );

            // 2. After `GFX` is initialized (`get()` also clears `TRIMMED`).
            let gfx = get().expect("initialize thread gfx");
            assert!(is_cached());
            assert!(!is_trimmed());
            drop(gfx);

            drop(cache.insert("win-gfx-trim-unleased-with-gfx", 3_u8, 4096));
            assert!(cache.contains(&"win-gfx-trim-unleased-with-gfx"));

            trim();
            assert!(is_trimmed());
            assert!(
                cache.contains(&"win-gfx-trim-leased"),
                "gfx::trim() with initialized Gfx must keep leased decoded images"
            );
            assert!(
                !cache.contains(&"win-gfx-trim-unleased-with-gfx"),
                "gfx::trim() with initialized Gfx must evict unleased decoded images"
            );

            drop(leased);
            cache.clear();
            release_thread_resources();
        })
        .join()
        .expect("isolated gfx trim budget test thread panicked");
    }

    #[test]
    fn consecutive_trim_is_noop_until_get_resets_trimmed() {
        std::thread::spawn(|| {
            let _guard = lock_budget_clear();
            let cache = MemoryCache::new(budget());

            drop(cache.insert("win-gfx-trim-first", 1_u8, 4096));
            trim();
            assert!(is_trimmed());
            assert!(!cache.contains(&"win-gfx-trim-first"));

            // A second consecutive trim while already trimmed must be a no-op
            // and leave entries inserted while trimmed untouched.
            drop(cache.insert("win-gfx-trim-while-trimmed", 2_u8, 4096));
            assert!(cache.contains(&"win-gfx-trim-while-trimmed"));
            trim();
            assert!(is_trimmed());
            assert!(
                cache.contains(&"win-gfx-trim-while-trimmed"),
                "consecutive gfx::trim() while already trimmed must not re-clear the image budget"
            );

            // Re-acquiring Gfx resets `TRIMMED`, so the next trim evicts it.
            let gfx = get().expect("initialize thread gfx");
            assert!(!is_trimmed());
            drop(gfx);

            trim();
            assert!(is_trimmed());
            assert!(
                !cache.contains(&"win-gfx-trim-while-trimmed"),
                "gfx::trim() after gfx::get() must clear the image budget again"
            );

            cache.clear();
            release_thread_resources();
        })
        .join()
        .expect("isolated consecutive gfx trim test thread panicked");
    }
}
