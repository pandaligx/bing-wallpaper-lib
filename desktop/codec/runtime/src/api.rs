//! The entirety of the optional decoder ABI. See ../../motion_decode.c.
use crate::asset::{DLL_BYTES, DLL_SHA256};
use anyhow::{Context, Result, bail, ensure};
use sha2::{Digest, Sha256};
use std::{
    ffi::{CStr, c_void},
    fs::File,
    io::{BufReader, Read},
    os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle},
    path::Path,
    ptr::NonNull,
    sync::{Mutex, OnceLock},
};
use windows::{
    Win32::{
        Foundation::{FreeLibrary, HMODULE},
        System::LibraryLoader::{GetProcAddress, LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW},
    },
    core::{PCSTR, PCWSTR},
};

#[derive(Default)]
#[repr(C)]
struct Picture {
    pixels: *const u8,
    width: u32,
    height: u32,
    stride: u32,
    hardware: u32,
    pts_ms: i64,
    step_ms: i64,
    duration_ms: i64,
}

type Open = unsafe extern "C" fn(*mut c_void, i32, i32, i32) -> *mut c_void;
type Next = unsafe extern "C" fn(*mut c_void, *mut Picture) -> i32;
type Rewind = unsafe extern "C" fn(*mut c_void) -> i32;
type Close = unsafe extern "C" fn(*mut c_void);
type Entry = unsafe extern "system" fn() -> isize;

struct Api {
    open: Open,
    next: Next,
    rewind: Rewind,
    close: Close,
    // For the lifetime of every decoder keep the verified file open without
    // FILE_SHARE_WRITE or FILE_SHARE_DELETE.
    _pin: File,
}

static API: OnceLock<Api> = OnceLock::new();
static OPENING: Mutex<()> = Mutex::new(());

fn symbols(module: HMODULE, file: File) -> Result<Api> {
    let proc = |name: &CStr| {
        // SAFETY: module is still held by activate and all names are static C strings.
        unsafe { GetProcAddress(module, PCSTR(name.as_ptr().cast())) }.context("motion.runtimeAbi")
    };
    // SAFETY: the only accepted DLL is identified byte-for-byte in asset.rs.
    // These four C declarations match its exported functions on Windows x64.
    unsafe {
        Ok(Api {
            open: std::mem::transmute::<Entry, Open>(proc(c"bwl_open")?),
            next: std::mem::transmute::<Entry, Next>(proc(c"bwl_next")?),
            rewind: std::mem::transmute::<Entry, Rewind>(proc(c"bwl_rewind")?),
            close: std::mem::transmute::<Entry, Close>(proc(c"bwl_close")?),
            _pin: file,
        })
    }
}

fn checked(path: &Path) -> Result<File> {
    ensure!(path.symlink_metadata()?.is_file(), "motion.runtimeFile");
    let file = File::options().read(true).share_mode(1).open(path)?;
    ensure!(file.metadata()?.len() == DLL_BYTES, "motion.runtimeSize");
    let mut digest = Sha256::new();
    let mut reader = BufReader::with_capacity(64 * 1024, &file);
    let mut bytes = [0; 16 * 1024];
    loop {
        let n = reader.read(&mut bytes)?;
        if n == 0 {
            break;
        }
        digest.update(&bytes[..n]);
    }
    ensure!(
        format!("{:x}", digest.finalize()) == DLL_SHA256,
        "motion.runtimeDigest"
    );
    Ok(file)
}

/// Validate a previously installed file without loading it.
pub fn verify(path: &Path) -> Result<()> {
    checked(path).map(drop)
}

/// Load a pinned, application-local image. The current directory and PATH are
/// never searched. The caller decides the per-user folder, never the web page.
pub fn activate(path: &Path) -> Result<()> {
    if active() {
        return Ok(());
    }
    let _guard = OPENING
        .lock()
        .map_err(|_| anyhow::anyhow!("motion.runtimeLock"))?;
    if active() {
        return Ok(());
    }
    ensure!(path.symlink_metadata()?.is_file(), "motion.runtimeFile");
    let real = path.canonicalize()?;
    let file = checked(&real)?;
    let name: Vec<_> = real.as_os_str().encode_wide().chain(Some(0)).collect();
    // SAFETY: absolute, NUL-terminated, checked binary. A successful load keeps
    // the module resident until process exit, including while workers finish.
    let module =
        unsafe { LoadLibraryExW(PCWSTR(name.as_ptr()), None, LOAD_LIBRARY_SEARCH_SYSTEM32) }
            .context("motion.runtimeLoad")?;
    match symbols(module, file) {
        Ok(api) => {
            let _ = API.set(api);
            Ok(())
        }
        Err(err) => {
            // SAFETY: no function pointer from this failed load escaped.
            unsafe {
                let _ = FreeLibrary(module);
            }
            Err(err)
        }
    }
}

/// True once the private video component was verified and initialized.
pub fn active() -> bool {
    API.get().is_some()
}

/// A BGRA image borrowed until the next decoder call. Rows are padded.
pub struct Image<'a> {
    pub pixels: &'a [u8],
    pub width: u32,
    pub height: u32,
    pub stride: u32,
    pub hardware: bool,
    pub pts_ms: i64,
    pub step_ms: i64,
    pub duration_ms: i64,
}

/// One looped, silent MP4 on one worker thread. NonNull keeps this thread-bound.
pub struct Decoder {
    api: &'static Api,
    context: NonNull<c_void>,
    file: File,
    requested: (i32, i32),
    allow_device: bool,
}

impl Decoder {
    fn create(api: &Api, file: &File, size: (i32, i32), device: bool) -> Result<NonNull<c_void>> {
        // SAFETY: decoder only borrows this read-only handle and can't close it.
        let handle = unsafe { (api.open)(file.as_raw_handle(), device.into(), size.0, size.1) };
        NonNull::new(handle).context("motion.runtimeOpen")
    }
    /// Open a private file. The caller supplies the maximum useful display area.
    pub fn open(path: &Path, size: (u32, u32), use_device: bool) -> Result<Self> {
        let api = API.get().context("motion.media")?;
        let requested = (size.0.min(8192) as i32, size.1.min(8192) as i32);
        let file = File::options().read(true).share_mode(1).open(path)?;
        let (context, allow_device) = match Self::create(api, &file, requested, use_device) {
            Ok(context) => (context, use_device),
            Err(_) if use_device => (Self::create(api, &file, requested, false)?, false),
            Err(err) => return Err(err),
        };
        Ok(Self {
            api,
            context,
            file,
            requested,
            allow_device,
        })
    }

    fn receive(&mut self) -> Result<Picture> {
        let mut frame = Picture::default();
        // SAFETY: context is uniquely owned. The output is ABI-compatible and
        // remains valid until receive or close is called again.
        let code = unsafe {
            let mut code = (self.api.next)(self.context.as_ptr(), &mut frame);
            if code == 0 {
                ensure!(
                    (self.api.rewind)(self.context.as_ptr()) == 0,
                    "motion.runtimeSeek"
                );
                code = (self.api.next)(self.context.as_ptr(), &mut frame);
            }
            code
        };
        ensure!(code == 1, "motion.runtimeFrame {code}");
        Ok(frame)
    }

    /// Decode the next frame, rewinding on EOF. Retry a failed GPU once using
    /// CPU decoding. No network, process launch, file writes or audio output.
    pub fn picture(&mut self) -> Result<Image<'_>> {
        let frame = match self.receive() {
            Err(_) if self.allow_device => {
                self.allow_device = false;
                let next = Self::create(self.api, &self.file, self.requested, false)?;
                let old = std::mem::replace(&mut self.context, next);
                // SAFETY: old is uniquely owned and was not previously closed.
                unsafe {
                    (self.api.close)(old.as_ptr());
                }
                self.receive()?
            }
            result => result?,
        };
        if frame.pixels.is_null()
            || !(1..=8192).contains(&frame.width)
            || !(1..=8192).contains(&frame.height)
            || !(4 * frame.width..=4 * frame.width + 256).contains(&frame.stride)
            || !frame.stride.is_multiple_of(4)
        {
            bail!("motion.runtimeShape");
        }
        let len = (frame.stride * frame.height) as usize;
        // SAFETY: the C wrapper owns this BGRA plane including row padding,
        // valid until the next call requiring exclusive access to self.
        let pixels = unsafe { std::slice::from_raw_parts(frame.pixels, len) };
        Ok(Image {
            pixels,
            width: frame.width,
            height: frame.height,
            stride: frame.stride,
            hardware: frame.hardware != 0,
            pts_ms: frame.pts_ms.max(0),
            step_ms: frame.step_ms.clamp(4, 1000),
            duration_ms: frame.duration_ms.max(0),
        })
    }
}
impl Drop for Decoder {
    fn drop(&mut self) {
        // SAFETY: the only owner is being destroyed; file is dropped afterwards.
        unsafe {
            (self.api.close)(self.context.as_ptr());
        }
    }
}

/// The host delay-loads Media Foundation to keep the rest of the gallery
/// usable on Windows N. Never dispatch a delay thunk against an absent DLL.
pub fn has_system_video() -> bool {
    #[cfg(debug_assertions)]
    if std::env::var_os("BING_WALLPAPER_TEST_PROFILE").is_some()
        && std::env::var_os("BWL_TEST_DISABLE_MEDIA").is_some()
    {
        return false;
    }
    static SYSTEM: OnceLock<bool> = OnceLock::new();
    *SYSTEM.get_or_init(|| {
        // SAFETY: a static Windows system filename. The handle is deliberately
        // pinned while Media Foundation's delay-loaded APIs can be called.
        unsafe {
            LoadLibraryExW(
                windows::core::w!("mfplat.dll"),
                None,
                LOAD_LIBRARY_SEARCH_SYSTEM32,
            )
            .is_ok_and(|module| {
                [
                    c"MFStartup",
                    c"MFShutdown",
                    c"MFCreateAttributes",
                    c"MFCreateDXGIDeviceManager",
                ]
                .into_iter()
                .all(|name| GetProcAddress(module, PCSTR(name.as_ptr().cast())).is_some())
            })
        }
    })
}
