//! Explicit, per-user install of the optional playback library. Only the pinned
//! asset can be installed. No external installers, commands or URL input.
use crate::{
    paths,
    region::{self, Source},
    release,
};
use anyhow::{Context, Result, bail, ensure};
use bwl_motion_runtime::{self as runtime, asset::*};
use reqwest::{Client, StatusCode, Url, header, redirect::Policy};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Cursor, Read},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU32, Ordering},
    time::Duration,
};
use zip::{CompressionMethod, ZipArchive};

static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static PROGRESS: AtomicU32 = AtomicU32::new(0);

fn directory() -> Result<PathBuf> {
    Ok(paths::app_data_dir()?
        .join("components")
        .join(&DLL_SHA256[..16]))
}

fn plain_dir(dir: &Path) -> Result<()> {
    let info = dir.symlink_metadata()?;
    // No junction, symlink or other redirection inside the component folder.
    ensure!(
        info.is_dir() && info.file_attributes() & 0x400 == 0,
        "motion.runtimeFolder"
    );
    Ok(())
}

fn location() -> Result<PathBuf> {
    let dir = directory()?;
    plain_dir(dir.parent().context("motion.runtimeFolder")?)?;
    plain_dir(&dir)?;
    Ok(dir.join(DLL))
}

/// Called only for failed or unavailable system playback.
pub(super) fn activate() -> Result<()> {
    if runtime::active() {
        return Ok(());
    }
    runtime::activate(&location()?).context("motion.media")
}

pub(super) fn installed() -> bool {
    static ON_DISK: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    runtime::active()
        || *ON_DISK.get_or_init(|| location().is_ok_and(|path| runtime::verify(&path).is_ok()))
}

pub(super) fn progress() -> u32 {
    PROGRESS.load(Ordering::Acquire)
}

fn url(source: Source) -> Result<Url> {
    let repo = match source {
        Source::GitCode => "https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib",
        Source::GitHub => "https://github.com/pandaligx/bing-wallpaper-lib",
    };
    let target = Url::parse(&format!("{repo}/releases/download/v0.3.5/{ASSET}"))?;
    ensure!(release::allowed(source, &target), "motion.runtimeSource");
    Ok(target)
}

fn client(source: Source) -> Result<Client> {
    Ok(Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(22))
        .timeout(Duration::from_secs(150))
        .user_agent("BingWallpaperLib/MotionCodec-1")
        .redirect(Policy::custom(move |next| {
            if next.previous().len() < 8 && release::allowed(source, next.url()) {
                next.follow()
            } else {
                next.error("motion.runtimeSource")
            }
        }))
        .build()?)
}

/// Short connections can be resumed. Whole-file SHA-256 still gates everything.
async fn receive(client: &Client, target: &Url, body: &mut Vec<u8>) -> Result<()> {
    let offset = body.len() as u64;
    let mut request = client
        .get(target.clone())
        .header(header::ACCEPT_ENCODING, "identity");
    if offset > 0 {
        request = request.header(header::RANGE, format!("bytes={offset}-"));
    }
    let mut response = request.send().await?.error_for_status()?;
    match response.status() {
        StatusCode::OK => body.clear(),
        StatusCode::PARTIAL_CONTENT => {
            let expected = format!("bytes {offset}-{}/{}", ZIP_BYTES - 1, ZIP_BYTES);
            ensure!(
                response
                    .headers()
                    .get(header::CONTENT_RANGE)
                    .is_some_and(|v| v == expected.as_str()),
                "motion.runtimeRange"
            );
        }
        _ => bail!("motion.runtimeResponse"),
    }
    if let Some(len) = response.content_length() {
        ensure!(len == ZIP_BYTES - body.len() as u64, "motion.runtimeSize");
    }
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            chunk.len() <= ZIP_BYTES as usize - body.len(),
            "motion.runtimeSize"
        );
        body.extend_from_slice(&chunk);
        PROGRESS.store(
            (body.len() as u64 * 96 / ZIP_BYTES) as u32,
            Ordering::Release,
        );
    }
    ensure!(body.len() as u64 == ZIP_BYTES, "motion.runtimeSize");
    Ok(())
}

async fn download(source: Source) -> Result<Vec<u8>> {
    let target = url(source)?;
    let client = client(source)?;
    let mut data = Vec::with_capacity(ZIP_BYTES as usize);
    for attempt in 0..3 {
        match receive(&client, &target, &mut data).await {
            Ok(()) => return Ok(data),
            Err(e) => {
                let transient = e.downcast_ref::<reqwest::Error>().is_some_and(|err| {
                    err.is_connect()
                        || err.is_timeout()
                        || err.is_body()
                        || err.is_decode()
                        || err.status().is_some_and(|s| s.is_server_error())
                });
                if attempt == 2 || !transient || data.len() >= ZIP_BYTES as usize {
                    // Redirects can contain short-lived signed CDN query strings.
                    return Err(match e.downcast::<reqwest::Error>() {
                        Ok(err) => {
                            anyhow::Error::new(err.without_url()).context("motion.runtimeDownload")
                        }
                        Err(err) => err,
                    });
                }
                tokio::time::sleep(Duration::from_millis(400 << attempt)).await;
            }
        }
    }
    bail!("motion.runtimeDownload")
}

fn extract(zip: &mut ZipArchive<Cursor<&[u8]>>, name: &str, limit: u64) -> Result<Vec<u8>> {
    let mut entry = zip.by_name_raw(name.as_bytes())?;
    ensure!(
        entry.is_file()
            && entry.size() <= limit
            && entry.compressed_size() <= limit
            && entry.compression() == CompressionMethod::DEFLATE,
        "motion.runtimeEntry"
    );
    let mut encoded = Vec::with_capacity(entry.compressed_size() as usize);
    entry.read_to_end(&mut encoded)?;
    let raw = miniz_oxide::inflate::decompress_to_vec_with_limit(&encoded, limit as usize)
        .map_err(|_| anyhow::anyhow!("motion.runtimeEntry"))?;
    ensure!(raw.len() as u64 == entry.size(), "motion.runtimeSize");
    Ok(raw)
}

fn stage(bytes: &[u8], dir: &Path) -> Result<()> {
    ensure!(bytes.len() as u64 == ZIP_BYTES, "motion.runtimeSize");
    ensure!(
        format!("{:x}", Sha256::digest(bytes)) == ZIP_SHA256,
        "motion.runtimeDigest"
    );
    PROGRESS.store(97, Ordering::Release);
    let mut zip = ZipArchive::new(Cursor::new(bytes))?;
    let library = extract(&mut zip, DLL, DLL_BYTES)?;
    ensure!(
        library.len() as u64 == DLL_BYTES
            && format!("{:x}", Sha256::digest(&library)) == DLL_SHA256,
        "motion.runtimeDigest"
    );
    let parent = dir.parent().context("motion.runtimeFolder")?;
    fs::create_dir_all(parent)?;
    plain_dir(parent)?;
    fs::create_dir_all(dir)?;
    plain_dir(dir)?;
    // Only these literal names can be written. The executable is committed last.
    for notice in ["BUILD.txt", "COPYING.LGPLv2.1", "LICENSE.md"] {
        paths::write_atomic(&dir.join(notice), &extract(&mut zip, notice, 128 * 1024)?)?;
    }
    PROGRESS.store(99, Ordering::Release);
    paths::write_atomic(&dir.join(DLL), &library)?;
    Ok(())
}

pub(super) async fn install() -> Result<()> {
    let _serial = INSTALL.lock().await;
    PROGRESS.store(0, Ordering::Release);
    if !tokio::task::spawn_blocking(|| activate().is_ok()).await? {
        let source = region::selected()?.context("motion.runtimeRegion")?;
        let bytes = download(source).await?;
        tokio::task::spawn_blocking(move || {
            stage(&bytes, &directory()?)?;
            activate()
        })
        .await??;
    }
    PROGRESS.store(100, Ordering::Release);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn missing_or_wrong_bytes_never_create_an_install() {
        let root = tempfile::tempdir().unwrap();
        let dst = root.path().join("components/a");
        assert!(stage(b"", &dst).is_err());
        assert!(stage(&vec![0; ZIP_BYTES as usize], &dst).is_err());
        assert!(!dst.exists());
    }
    #[test]
    fn provider_urls_are_disjoint_and_do_not_point_to_app_updates() {
        for source in [Source::GitCode, Source::GitHub] {
            let wanted = url(source).unwrap();
            assert!(wanted.path().ends_with(ASSET));
            assert!(wanted.path().ends_with(".zip"));
            assert!(release::allowed(source, &wanted));
            let other = if source == Source::GitCode {
                Source::GitHub
            } else {
                Source::GitCode
            };
            assert!(!release::allowed(other, &wanted));
        }
    }
    #[test]
    #[ignore = "requires the exact locally built ZIP and public landscape fixture"]
    fn install_and_decode() -> Result<()> {
        let mut zip = fs::read(std::env::var_os("MOTION_COMPONENT").context("package")?)?;
        let src = PathBuf::from(std::env::var_os("MOTION_FILM").context("test video")?);
        let temp = tempfile::tempdir()?;
        let dir = temp.path().join("components/isolated");
        stage(&zip, &dir)?;
        let library = dir.join(DLL);
        runtime::verify(&library)?;
        let mut broken = fs::read(&library)?;
        broken[43] ^= 1;
        fs::write(&library, &broken)?;
        ensure!(runtime::activate(&library).is_err() && !runtime::active());
        stage(&zip, &dir)?;
        zip[58] ^= 1;
        ensure!(stage(&zip, &dir).is_err());
        runtime::activate(&library)?;
        let mut decoder = runtime::Decoder::open(&src, (1920, 1080), true)?;
        for n in 0..8 {
            let image = decoder.picture()?;
            ensure!(image.width == 1920 && image.height == 1080);
            if n == 0 {
                println!(
                    "Installed, decoded {}x{}, D3D11={}, license and tamper checks OK",
                    image.width, image.height, image.hardware
                );
            }
        }
        drop(decoder);
        Ok(())
    }
    #[test]
    #[ignore = "public release component, both distribution sites must be ready"]
    fn public_install() -> Result<()> {
        ensure!(std::env::var_os("BING_WALLPAPER_TEST_PROFILE").is_some());
        crate::runtime()?.block_on(async {
            for source in [Source::GitCode, Source::GitHub] {
                let start = std::time::Instant::now();
                let data = download(source).await?;
                let dir = tempfile::tempdir()?;
                let dst = dir.path().join("components/isolated");
                stage(&data, &dst)?;
                runtime::verify(&dst.join(DLL))?;
                println!(
                    "{} {} bytes, SHA-256 OK, decoder OK, {}ms",
                    source.name(),
                    data.len(),
                    start.elapsed().as_millis()
                );
            }
            Ok(())
        })
    }
}
