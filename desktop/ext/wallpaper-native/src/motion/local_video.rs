//! Desktop file operations are confined to a library receipt, not a JS path.
use anyhow::{Context, Result, ensure};
use std::path::Path;

#[cfg(windows)]
fn on_worker<T>(op: impl FnOnce() -> Result<T>) -> Result<T> {
    use windows::Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize};
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            // SAFETY: every guard follows a successful RoInitialize on this worker.
            unsafe { RoUninitialize() }
        }
    }
    // SAFETY: scoped to this blocking worker. No interface crosses a thread.
    unsafe { RoInitialize(RO_INIT_MULTITHREADED) }?;
    let _apartment = Apartment;
    op()
}

#[cfg(windows)]
pub(super) fn reveal(path: &Path) -> Result<()> {
    use windows::{
        Win32::UI::Shell::{ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems},
        core::HSTRING,
    };
    let path = std::path::absolute(path)?;
    on_worker(|| {
        let name = HSTRING::from(path.as_os_str());
        // SAFETY: this absolute PIDL is owned until ILFree; a zero selection
        // count tells Explorer to show its parent and select this item.
        unsafe {
            let pidl = ILCreateFromPathW(&name);
            ensure!(!pidl.is_null(), "motion.missingLocal");
            let result = SHOpenFolderAndSelectItems(pidl, None, 0);
            ILFree(Some(pidl));
            result.context("motion.folder")
        }
    })
}

#[cfg(not(windows))]
pub(super) fn reveal(path: &Path) -> Result<()> {
    let parent = path.parent().context("motion.folder")?.canonicalize()?;
    let output = std::process::Command::new("xdg-open")
        .arg(parent)
        .output()?;
    ensure!(output.status.success(), "motion.folder");
    Ok(())
}

#[cfg(windows)]
pub(super) fn poster(path: &Path) -> Result<Vec<u8>> {
    use windows::{
        Foundation::TimeSpan,
        Media::Editing::{MediaClip, MediaComposition, VideoFramePrecision},
        Storage::{
            FileProperties::{ThumbnailMode, ThumbnailOptions, ThumbnailType},
            StorageFile,
            Streams::DataReader,
        },
        core::HSTRING,
    };
    let path = std::path::absolute(path)?;
    let system = on_worker(|| {
        let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(path.as_os_str()))?.get()?;
        let cached = file
            .GetScaledImageAsThumbnailAsync(
                ThumbnailMode::SingleItem,
                512,
                ThumbnailOptions::ReturnOnlyIfCached,
            )
            .and_then(|a| a.get())
            .ok()
            .filter(|t| t.Type().is_ok_and(|kind| kind == ThumbnailType::Image));
        let (length, input) = if let Some(image) = cached {
            (image.Size()?, image.GetInputStreamAt(0)?)
        } else {
            // Explorer may be configured for icons only. Ask the media pipeline
            // for a scaled frame, avoiding a full-size 4K bitmap in our cache.
            let clip = MediaClip::CreateFromFileAsync(&file)?.get()?;
            let at = TimeSpan {
                Duration: (clip.OriginalDuration()?.Duration / 5).min(10_000_000),
            };
            let media = MediaComposition::new()?;
            media.Clips()?.Append(&clip)?;
            let frame = media
                .GetThumbnailAsync(at, 480, 0, VideoFramePrecision::NearestFrame)?
                .get()?;
            (frame.Size()?, frame.GetInputStreamAt(0)?)
        };
        let size = u32::try_from(length)?;
        ensure!((1..=3 * 1024 * 1024).contains(&size), "motion.cover");
        let reader = DataReader::CreateDataReader(&input)?;
        ensure!(reader.LoadAsync(size)?.get()? == size, "motion.cover");
        let mut buf = vec![0; size as usize];
        reader.ReadBytes(&mut buf)?;
        if buf.starts_with(&[0xff, 0xd8]) {
            return Ok(buf);
        }
        jpeg(&image::load_from_memory(&buf)?.into_rgb8())
    });
    if system.is_ok() || !super::component::installed() {
        return system;
    }
    // Offline fallback only if the optional, hash-pinned component is present.
    super::component::activate()?;
    let mut decoder = bwl_motion_runtime::Decoder::open(&path, (480, 270), false)?;
    let frame = decoder.picture()?;
    let mut rgb = image::RgbImage::new(frame.width, frame.height);
    for (y, row) in frame
        .pixels
        .chunks_exact(frame.stride as usize)
        .take(frame.height as usize)
        .enumerate()
    {
        for (x, pixel) in row
            .as_chunks::<4>()
            .0
            .iter()
            .take(frame.width as usize)
            .enumerate()
        {
            rgb.put_pixel(
                x as u32,
                y as u32,
                image::Rgb([pixel[2], pixel[1], pixel[0]]),
            );
        }
    }
    jpeg(&rgb)
}

#[cfg(windows)]
fn jpeg(rgb: &image::RgbImage) -> Result<Vec<u8>> {
    let mut jpg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpg, 86).encode_image(rgb)?;
    Ok(jpg)
}

#[cfg(target_os = "linux")]
pub(super) fn poster(path: &Path) -> Result<Vec<u8>> {
    use std::process::{Command, Stdio};
    let program = [
        "/usr/bin/ffmpeg",
        "/usr/local/bin/ffmpeg",
        "/run/current-system/sw/bin/ffmpeg",
    ]
    .into_iter()
    .find(|p| Path::new(p).is_file())
    .context("motion.cover")?;
    // Only local ISO media, no playlists or external network protocols.
    let mut child = Command::new(program)
        .args([
            "-nostdin",
            "-v",
            "error",
            "-threads",
            "1",
            "-protocol_whitelist",
            "file",
            "-f",
            "mov",
            "-i",
        ])
        .arg(std::path::absolute(path)?)
        .args([
            "-an",
            "-frames:v",
            "1",
            "-vf",
            "scale=480:-2",
            "-c:v",
            "mjpeg",
            "-f",
            "image2pipe",
            "pipe:1",
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut data = Vec::new();
    let mut out = child.stdout.take().context("motion.cover")?;
    let read = std::thread::spawn(move || {
        use std::io::Read;
        std::io::Read::by_ref(&mut out)
            .take(3 * 1024 * 1024 + 1)
            .read_to_end(&mut data)
            .map(|_| data)
    });
    let started = std::time::Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            ensure!(status.success(), "motion.cover");
            break;
        }
        if started.elapsed() > std::time::Duration::from_secs(7) {
            let _ = child.kill();
            let _ = child.wait();
            anyhow::bail!("motion.cover");
        }
        std::thread::sleep(std::time::Duration::from_millis(40));
    }
    let bytes = read.join().map_err(|_| anyhow::anyhow!("motion.cover"))??;
    ensure!(bytes.len() <= 3 * 1024 * 1024, "motion.cover");
    Ok(bytes)
}
