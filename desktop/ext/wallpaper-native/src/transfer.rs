use crate::{
    model::WallpaperEntry,
    naming::{self, Output},
    paths,
    settings::{AppSettings, DownloadResolution},
};
use anyhow::{Context, Result, anyhow, ensure};
use fs2::FileExt;
use gosh_dl::{DownloadEngine, DownloadOptions, DownloadState, EngineConfig};
use std::{
    fs::OpenOptions,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::sync::OnceCell;

static ENGINE: OnceCell<Arc<DownloadEngine>> = OnceCell::const_new();

pub enum ImageSource {
    Bing(WallpaperEntry),
    Spotlight(crate::spotlight::Photo),
}

impl ImageSource {
    pub fn lookup(key: &str) -> Result<Self> {
        if crate::spotlight::valid_id(key) {
            Ok(Self::Spotlight(crate::spotlight::entry(key)?))
        } else {
            Ok(Self::Bing(crate::catalog::entry(key)?))
        }
    }
}

pub(crate) fn bing_asset(url: &url::Url) -> bool {
    url.scheme() == "https"
        && url
            .host_str()
            .is_some_and(|h| h == "bing.com" || h.ends_with(".bing.com"))
}

pub(crate) fn image_client() -> Result<&'static reqwest::Client> {
    static CLIENT: std::sync::LazyLock<Result<reqwest::Client, reqwest::Error>> =
        std::sync::LazyLock::new(|| {
            reqwest::Client::builder()
                .timeout(Duration::from_secs(25))
                .redirect(reqwest::redirect::Policy::custom(|step| {
                    let url = step.url();
                    if step.previous().len() < 8
                        && step.previous().first().is_some_and(|first| {
                            (bing_asset(first) && bing_asset(url))
                                || (crate::spotlight::allowed(first)
                                    && crate::spotlight::allowed(url))
                        })
                    {
                        step.follow()
                    } else {
                        step.error("原图重定向无效")
                    }
                }))
                .build()
        });
    CLIENT.as_ref().map_err(|e| anyhow!(e.to_string()))
}

/// Read only the original JPEG header. Bing previews and URL size hints can differ from the original.
pub async fn bing_original_size(date: String) -> Result<String> {
    const PREFIX: usize = 128 * 1024;
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let _slot = SLOTS.acquire().await?;
    let entry = crate::catalog::entry(&date)?;
    let url = url::Url::parse(&entry.download_url(DownloadResolution::Original))?;
    ensure!(bing_asset(&url), "无效的必应原图地址");
    let mut response = image_client()?
        .get(url)
        .header(reqwest::header::RANGE, format!("bytes=0-{}", PREFIX - 1))
        .timeout(Duration::from_secs(7))
        .send()
        .await?
        .error_for_status()?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        bytes.extend_from_slice(&chunk[..chunk.len().min(PREFIX - bytes.len())]);
        if let Ok(size) = imagesize::blob_size(&bytes) {
            ensure!(size.width > 0 && size.height > 0, "无效的原图尺寸");
            return Ok(format!("[{},{}]", size.width, size.height));
        }
        if bytes.len() == PREFIX {
            break;
        }
    }
    anyhow::bail!("未读取到必应原图尺寸")
}

fn check_original(path: &Path, id: &str) -> Result<()> {
    use sha2::{Digest, Sha256};
    let mut file = std::fs::File::open(path)?;
    let mut digest = Sha256::new();
    std::io::copy(&mut file, &mut digest)?;
    ensure!(
        format!("spotlight-{:x}", digest.finalize()) == id,
        "聚焦原图 SHA-256 不匹配"
    );
    Ok(())
}

// Spotlight supplies one verified original per id. Make a smaller JPEG only
// when the requested dimensions are below that original's dimensions.
fn spotlight_variant(
    width: u32,
    height: u32,
    resolution: DownloadResolution,
) -> Option<(u32, u32)> {
    let short = match resolution {
        DownloadResolution::Original => return None,
        DownloadResolution::FourK => 2160,
        DownloadResolution::TwoK => 1440,
        DownloadResolution::OneK => 1080,
    };
    let shortest = width.min(height);
    if shortest <= short {
        return None;
    }
    let scaled = |n: u32| (u64::from(n) * u64::from(short) / u64::from(shortest)) as u32;
    Some((scaled(width), scaled(height)))
}

fn save_variant(
    source: &Path,
    target: &Output,
    size: (u32, u32),
    control: &tokio::sync::watch::Sender<crate::queue::State>,
) -> Result<PathBuf> {
    crate::queue::check(*control.borrow())?;
    let scaled = image::ImageReader::open(source)?
        .with_guessed_format()?
        .decode()?
        .resize_exact(size.0, size.1, image::imageops::FilterType::Lanczos3);
    let mut output =
        tempfile::NamedTempFile::new_in(target.path.parent().context("找不到壁纸目录")?)?;
    image::codecs::jpeg::JpegEncoder::new_with_quality(output.as_file_mut(), 94)
        .encode_image(&scaled)?;
    target.publish(output.into_temp_path(), control)
}

async fn engine() -> Result<&'static Arc<DownloadEngine>> {
    ENGINE
        .get_or_try_init(|| async {
            let root = paths::app_data_dir()?;
            let mut config = EngineConfig::default()
                .max_concurrent_downloads(4)
                .database_path(root.join("nsh-downloads.sqlite"));
            config.http.max_redirects = 0;
            Ok(DownloadEngine::new(config).await?)
        })
        .await
}

fn verify_download_ending(path: &Path) -> Result<()> {
    let reader = image::ImageReader::open(path)?.with_guessed_format()?;
    if reader.format() == Some(image::ImageFormat::Jpeg) {
        use std::io::{Read, Seek, SeekFrom};
        let mut file = std::fs::File::open(path)?;
        let mut marker = [0u8; 2];
        file.seek(SeekFrom::End(-2))?;
        file.read_exact(&mut marker)?;
        ensure!(marker == [0xff, 0xd9], "JPEG 文件未完整结束");
    }
    Ok(())
}

pub fn validate_image(path: &Path) -> Result<(u32, u32)> {
    let reader = image::ImageReader::open(path)?.with_guessed_format()?;
    let (width, height) = reader.into_dimensions()?;
    ensure!(
        width > 0 && height > 0 && width <= 16384 && height <= 16384,
        "无效的图片尺寸"
    );
    ensure!(
        u64::from(width) * u64::from(height) <= 64 * 1024 * 1024,
        "图片超过解码限制"
    );
    image::ImageReader::open(path)?
        .with_guessed_format()?
        .decode()
        .context("图片未完整下载")?;
    Ok((width, height))
}

/// Pick a destination without replacing an existing original or an aria2 partial.
fn destination(
    root: &Path,
    entry: &WallpaperEntry,
    resolution: DownloadResolution,
) -> Result<(PathBuf, bool)> {
    let original = root.join(entry.file_name());
    let suffix = naming::label(resolution).to_ascii_lowercase();
    let alternate = original.with_extension(format!("{suffix}.jpg"));
    let mut available = None;
    for (path, known_resolution) in [(&original, false), (&alternate, true)] {
        let mut marker = path.as_os_str().to_owned();
        marker.push(".aria2");
        if Path::new(&marker).try_exists()? {
            continue;
        }
        let metadata = match std::fs::symlink_metadata(path) {
            Ok(metadata) => Some(metadata),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        if let Some(metadata) = metadata {
            if !metadata.file_type().is_file() {
                continue;
            }
        } else {
            if resolution == DownloadResolution::Original && !known_resolution {
                continue;
            }
            available.get_or_insert_with(|| path.clone());
            continue;
        }
        if let Ok(dimensions) = validate_image(path) {
            let matches = match resolution {
                DownloadResolution::FourK => dimensions == (3840, 2160),
                DownloadResolution::TwoK => dimensions == (2560, 1440),
                DownloadResolution::OneK => dimensions == (1920, 1080),
                DownloadResolution::Original => false,
            };
            if known_resolution || matches {
                return Ok((path.clone(), true));
            }
        }
    }
    available
        .map(|path| (path, false))
        .context("现有文件与下载目标冲突，已保留原文件")
}

pub async fn download(entry: WallpaperEntry, settings: AppSettings) -> Result<PathBuf> {
    Ok(download_with_status(entry, settings).await?.0)
}

pub async fn download_with_status(
    entry: WallpaperEntry,
    settings: AppSettings,
) -> Result<(PathBuf, bool)> {
    controlled_download(
        ImageSource::Bing(entry),
        settings,
        tokio::sync::watch::channel(crate::queue::State::Running).0,
    )
    .await
}

struct Prepared {
    staging: PathBuf,
    output: Output,
    reuse: Option<PathBuf>,
    original: Option<PathBuf>,
    _lock: std::fs::File,
}

fn prepare(
    entry: &ImageSource,
    settings: &AppSettings,
    variant: Option<(u32, u32)>,
) -> Result<Prepared> {
    let root = settings.effective_download_dir()?;
    let staging = root.join(".bing-downloads");
    std::fs::create_dir_all(&staging)?;
    ensure!(staging.symlink_metadata()?.is_dir(), "下载临时目录无效");
    let id = match entry {
        ImageSource::Bing(p) => p.date.to_string(),
        ImageSource::Spotlight(p) => {
            ensure!(crate::spotlight::valid_id(&p.id), "无效的聚焦标识");
            p.id.clone()
        }
    };
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(staging.join(format!("{id}.lock")))?;
    lock.try_lock_exclusive().context("该图片已有下载任务")?;
    let resolution = settings.download_resolution;
    let mut output = Output::plan(
        &root,
        entry,
        &settings.download_filename,
        resolution,
        variant,
    )?;
    let mut reuse = output.existing();
    let mut original = None;
    if reuse.is_none() {
        match entry {
            ImageSource::Bing(p) if !output.has_receipt() => {
                // Only infer the identity of legacy Bing files at their exact
                // old names. Never trust a user-defined filename by pixel size.
                if let Ok((legacy, ready)) = destination(&root, p, resolution) {
                    if ready {
                        reuse = Some(legacy);
                    } else if settings.download_filename.is_empty()
                        && naming::safe_legacy_name(&legacy)
                    {
                        output.path = legacy;
                    }
                }
            }
            ImageSource::Spotlight(p) => {
                let old = root.join(format!("{}_{}.jpg", p.date, p.id));
                if let Some((w, h)) = variant {
                    let resized = old.with_extension(format!("{w}x{h}.jpg"));
                    if naming::regular(&resized) && validate_image(&resized).ok() == Some((w, h)) {
                        reuse = Some(resized);
                    }
                }
                if reuse.is_none() {
                    let current = naming::local_original(&root, p);
                    let known = [current, old]
                        .into_iter()
                        .find(|path| naming::regular(path) && check_original(path, &p.id).is_ok());
                    if variant.is_some() {
                        original = known;
                    } else {
                        reuse = known;
                    }
                }
            }
            _ => {}
        }
    }
    Ok(Prepared {
        staging,
        output,
        reuse,
        original,
        _lock: lock,
    })
}

pub async fn controlled_download(
    entry: ImageSource,
    settings: AppSettings,
    control: tokio::sync::watch::Sender<crate::queue::State>,
) -> Result<(PathBuf, bool)> {
    use crate::queue;
    let mut receiver = control.subscribe();
    queue::check(*receiver.borrow_and_update())?;
    let resolution = settings.download_resolution;
    let variant = match &entry {
        ImageSource::Spotlight(p) => spotlight_variant(p.width, p.height, resolution),
        ImageSource::Bing(_) => None,
    };
    let (prepared, entry) = tokio::task::spawn_blocking(move || {
        prepare(&entry, &settings, variant).map(|plan| (plan, entry))
    })
    .await??;
    let Prepared {
        staging,
        output,
        reuse,
        original,
        _lock: lock,
    } = prepared;
    queue::check(*receiver.borrow_and_update())?;
    if let Some(path) = reuse {
        queue::commit(&control)?;
        return Ok((path, true));
    }
    if let (Some(original), Some(size)) = (original, variant) {
        return tokio::task::spawn_blocking(move || {
            let path = save_variant(&original, &output, size, &control)?;
            drop(lock);
            Ok((path, false))
        })
        .await?;
    }
    // A card, carousel and explicit save of the same original share one request.
    // Pause/cancel also interrupts waiting for the card, before any target is created.
    let (temp, length, _media) = match &entry {
        ImageSource::Spotlight(photo) => {
            let media = tokio::select! {
                result = crate::spotlight_media::acquire(&photo.id) => result?,
                _ = receiver.changed() => { queue::check(*receiver.borrow())?; anyhow::bail!("任务已结束"); }
            };
            let temp = if let Some(bytes) = crate::spotlight_media::stored(&photo.id).await? {
                tokio::task::spawn_blocking(move || stage_bytes(&staging, &bytes)).await??
            } else {
                queue::check(*receiver.borrow_and_update())?;
                spotlight_download(photo, &staging, &mut receiver).await?
            };
            (temp, None, Some(media))
        }
        ImageSource::Bing(photo) => {
            let temporary = format!("{}-{resolution:?}.part", photo.date);
            let url = photo.download_url(resolution);
            ensure!(bing_asset(&url::Url::parse(&url)?), "无效的壁纸原图地址");
            let origin = tokio::select! {
                result = probe(image_client()?, &url, None) => result?,
                _ = receiver.changed() => { queue::check(*receiver.borrow())?; anyhow::bail!("任务已结束"); }
            };
            let partial = fetch_controlled(&origin, &staging, &temporary, &mut receiver).await?;
            (
                tempfile::TempPath::try_from_path(partial)?,
                origin.length,
                None,
            )
        }
    };
    tokio::task::spawn_blocking(move || {
        if let Some(bytes) = length {
            ensure!(std::fs::metadata(&temp)?.len() == bytes, "图片下载长度错误");
        }
        verify_download_ending(&temp)?;
        let dimensions = validate_image(&temp)?;
        if let ImageSource::Spotlight(photo) = entry {
            ensure!(
                dimensions == (photo.width, photo.height),
                "聚焦原图尺寸不符"
            );
        }
        let final_path = if let Some(size) = variant {
            save_variant(&temp, &output, size, &control)?
        } else {
            output.publish(temp, &control)?
        };
        drop(lock);
        Ok((final_path, false))
    })
    .await?
}

/// Probe the same immutable source used by the viewer. Keep normal transfers
/// on gosh-dl (including resume). A server which rejects HEAD/range requests
/// or serves incorrect bytes gets a second chance through the other routes,
/// always starting from byte zero in a new temporary file.
async fn spotlight_download(
    photo: &crate::spotlight::Photo,
    staging: &Path,
    receiver: &mut tokio::sync::watch::Receiver<crate::queue::State>,
) -> Result<tempfile::TempPath> {
    use crate::{queue, spotlight_origin};
    let routes = spotlight_origin::candidates(photo)?;
    let primary = spotlight_origin::for_engine(&routes).context("找不到聚焦原图")?;
    let alternate = routes.iter().find(|r| r.url != primary.url);
    let probe_limit = if alternate.is_some() {
        2
    } else if routes.len() > 1 {
        4
    } else {
        25
    };
    let attempt = async {
        // A streaming Microsoft edge may report the compressed HEAD length,
        // ignore bytes=0-0 and still deliver a byte-perfect JPEG. Avoid both
        // extra requests and compare the actual file to the pinned digest.
        let origin = if primary.stream_only() {
            Origin::stream(primary.url.clone())
        } else {
            tokio::select! {
                result = tokio::time::timeout(Duration::from_secs(probe_limit), probe(primary.client()?, primary.url.as_str(), None)) =>
                    result.context("聚焦原图连接超时")??,
                _ = receiver.changed() => { queue::check(*receiver.borrow())?; anyhow::bail!("任务已结束"); }
            }
        };
        ensure!(origin.length.is_none_or(|n| n <= crate::spotlight_media::MAX_IMAGE), "聚焦原图超过大小上限");
        // Resume only on the same service. The filename also carries the
        // unmodified photo ID used by the progress and cancellation handlers.
        let host = primary.url.host_str().context("无效的聚焦原图主机")?;
        let suffix = if routes.len() == 1 { "original" } else { host };
        let destination = format!("{}-{suffix}.part", photo.id);
        if let Some(bytes) = run_engine(
            engine().await?, &origin, staging, &destination, receiver,
            alternate.map(|route| (route, photo)),
        ).await? {
            let staging = staging.to_owned();
            return tokio::task::spawn_blocking(move || stage_bytes(&staging, &bytes)).await?;
        }
        let partial = staging.join(&destination);
        let hash = photo.id.clone();
        let temp = tokio::task::spawn_blocking(move || {
            let temp = tempfile::TempPath::try_from_path(partial)?;
            let len = std::fs::metadata(&temp)?.len();
            ensure!(len <= crate::spotlight_media::MAX_IMAGE && origin.length.is_none_or(|n|len==n), "图片下载长度错误");
            check_original(&temp, &hash)?;
            Ok::<_,anyhow::Error>(temp)
        }).await??;
        primary.verified();
        Ok(temp)
    }.await;
    let failure = match attempt {
        Ok(temp) => return Ok(temp),
        Err(error) => error,
    };
    queue::check(*receiver.borrow_and_update())?;
    if routes.len() == 1 {
        return Err(failure);
    }
    let bytes = tokio::select! {
        data = spotlight_origin::fallback(photo, routes) => data.with_context(||format!("聚焦原图下载失败 · {failure:#}"))?,
        _ = receiver.changed() => { queue::check(*receiver.borrow())?; anyhow::bail!("任务已结束"); }
    };
    let staging = staging.to_owned();
    tokio::task::spawn_blocking(move || stage_bytes(&staging, &bytes)).await?
}

fn stage_bytes(staging: &Path, bytes: &[u8]) -> Result<tempfile::TempPath> {
    use std::io::Write;
    let mut temp = tempfile::NamedTempFile::new_in(staging)?;
    temp.write_all(bytes)?;
    Ok(temp.into_temp_path())
}

pub(crate) async fn fetch(origin: &Origin, staging: &Path, temporary: &str) -> Result<PathBuf> {
    let (_control, mut receiver) = tokio::sync::watch::channel(crate::queue::State::Running);
    fetch_controlled(origin, staging, temporary, &mut receiver).await
}

async fn fetch_controlled(
    origin: &Origin,
    staging: &Path,
    temporary: &str,
    control: &mut tokio::sync::watch::Receiver<crate::queue::State>,
) -> Result<PathBuf> {
    fetch_with_engine(engine().await?, origin, staging, temporary, control).await
}

async fn fetch_with_engine(
    engine: &DownloadEngine,
    origin: &Origin,
    staging: &Path,
    temporary: &str,
    control: &mut tokio::sync::watch::Receiver<crate::queue::State>,
) -> Result<PathBuf> {
    run_engine(engine, origin, staging, temporary, control, None).await?;
    Ok(staging.join(temporary))
}

// The engine owns its resumable .part file until it completes or drains.
// A second Microsoft reader can only win with a complete, verified original
// in memory. Never replace or append to an engine file from another source.
pub(crate) async fn run_engine(
    engine: &DownloadEngine,
    origin: &Origin,
    staging: &Path,
    temporary: &str,
    control: &mut tokio::sync::watch::Receiver<crate::queue::State>,
    alternate: Option<(&crate::spotlight_origin::Route, &crate::spotlight::Photo)>,
) -> Result<Option<Vec<u8>>> {
    use crate::queue::{self, State};
    use std::{
        collections::BTreeMap,
        sync::{LazyLock, Mutex},
    };
    use tokio::sync::Semaphore;
    static HOSTS: LazyLock<Mutex<BTreeMap<String, Arc<Semaphore>>>> =
        LazyLock::new(|| Mutex::new(BTreeMap::new()));
    let host = origin.url.host_str().context("无效的下载主机")?;
    let slots = HOSTS
        .lock()
        .map_err(|_| anyhow!("连接池不可用"))?
        .entry(host.to_owned())
        .or_insert_with(|| Arc::new(Semaphore::new(16)))
        .clone();
    queue::check(*control.borrow_and_update())?;
    let _permit = tokio::select! {
        permit = slots.acquire_many(origin.connections as u32) => permit?,
        _ = control.changed() => { queue::check(*control.borrow())?; anyhow::bail!("任务已结束"); }
    };
    let url = origin.url.as_str();
    let previous = engine.list().into_iter().find(|s| {
        s.metadata.url.as_deref() == Some(url)
            && s.metadata.save_dir == staging
            && s.metadata.filename.as_deref() == Some(temporary)
            && !matches!(s.state, DownloadState::Completed)
    });
    let id = match previous {
        Some(task) => {
            if matches!(
                task.state,
                DownloadState::Error { .. } | DownloadState::Paused
            ) {
                engine.resume(task.id).await?;
            }
            task.id
        }
        None => {
            engine
                .add_http(
                    url,
                    DownloadOptions::new()
                        .save_dir(staging)
                        .filename(temporary)
                        .max_connections(origin.connections),
                )
                .await?
        }
    };
    // A successful probe can still be followed by a stalled body. Limit
    // this failover to Spotlight originals with verified alternate hosts.
    let mut idle = (alternate.is_some()
        || (temporary.starts_with("spotlight-")
            && crate::spotlight_origin::is_microsoft_host(host)))
    .then(|| (0, std::time::Instant::now()));
    let mut may_start = alternate.is_some();
    let mut competing = false;
    let mut last_backup_bytes = 0;
    let rescue = async {
        let (route, photo) = alternate?;
        let bytes = crate::spotlight_origin::request(route, photo).await.ok()?;
        Some((route, bytes))
    };
    tokio::pin!(rescue);
    loop {
        let requested = *control.borrow_and_update();
        if requested == State::Cancelled {
            engine.cancel(id, true).await?;
            queue::check(requested)?;
        } else if requested == State::Paused {
            if !engine
                .status(id)
                .is_some_and(|s| s.state == DownloadState::Completed)
            {
                engine.pause(id).await?;
            }
            queue::check(requested)?;
        }
        let status = engine.status(id).ok_or_else(|| anyhow!("下载已取消"))?;
        if let Some((received, since)) = &mut idle {
            // A healthy backup may take more than the original idle timeout.
            // Keep it running as long as either reader is making progress.
            let backup_bytes = alternate
                .filter(|_| competing)
                .and_then(|(_, photo)| crate::spotlight_origin::leading_transfer(&photo.id))
                .map_or(0, |(n, _, _)| n);
            if !status.state.is_active()
                || *received != status.progress.completed_size
                || last_backup_bytes != backup_bytes
            {
                *received = status.progress.completed_size;
                last_backup_bytes = backup_bytes;
                *since = std::time::Instant::now();
            } else if since.elapsed() >= Duration::from_secs(9) {
                // Stop the stalled task before the full set of routes is tried.
                engine.cancel(id, true).await?;
                anyhow::bail!("聚焦原图传输停滞");
            } else if may_start {
                // Give a cold connection three progress ticks. On a partial
                // transfer tolerate longer gaps. Do not cancel a live stream.
                let wait_ms = if *received == 0 { 750 } else { 2_000 };
                if since.elapsed() >= Duration::from_millis(wait_ms) {
                    competing = true;
                    may_start = false;
                }
            }
        }
        match status.state {
            DownloadState::Completed => break,
            DownloadState::Error { message, .. } if !competing => return Err(anyhow!(message)),
            DownloadState::Paused => return Err(anyhow!("下载已暂停")),
            _ => {
                tokio::select! {
                    biased;
                    _ = control.changed() => (),
                    result = &mut rescue, if competing => {
                        competing = false;
                        if let Some((route, bytes)) = result {
                            engine.cancel(id, true).await?;
                            queue::check(*control.borrow())?;
                            route.verified();
                            return Ok(Some(bytes));
                        }
                    }
                    _ = tokio::time::sleep(Duration::from_millis(250)) => (),
                }
            }
        }
    }
    Ok(None)
}

pub(crate) struct Origin {
    url: url::Url,
    length: Option<u64>,
    connections: usize,
}

impl Origin {
    pub(crate) fn stream(url: url::Url) -> Self {
        Self {
            url,
            length: None,
            connections: 1,
        }
    }
}

/// Resolve redirects with the selected provider's policy, then test a real byte range.
pub(crate) async fn probe(
    client: &reqwest::Client,
    url: &str,
    expected: Option<u64>,
) -> Result<Origin> {
    use reqwest::header::{CONTENT_LENGTH, CONTENT_RANGE, RANGE};
    let head = client.head(url).send().await?;
    let mut length = expected.or_else(|| {
        head.status()
            .is_success()
            .then(|| {
                head.headers()
                    .get(CONTENT_LENGTH)?
                    .to_str()
                    .ok()?
                    .parse()
                    .ok()
            })
            .flatten()
    });
    let mut final_url = head.url().clone();
    let mut connections = 1;
    if matches!(head.status().as_u16(), 403 | 405 | 501)
        || length.is_none_or(|size| size >= 2 * 1024 * 1024)
    {
        let reply = client
            .get(final_url)
            .header(RANGE, "bytes=0-0")
            .send()
            .await?
            .error_for_status()?;
        final_url = reply.url().clone();
        if reply.status() == reqwest::StatusCode::PARTIAL_CONTENT {
            let size: u64 = reply
                .headers()
                .get(CONTENT_RANGE)
                .and_then(|raw| raw.to_str().ok())
                .and_then(|s| s.strip_prefix("bytes 0-0/"))
                .context("服务器返回了错误的 Range")?
                .parse()?;
            ensure!(
                size > 0 && length.is_none_or(|n| n == size),
                "下载对象已改变"
            );
            length = Some(size);
            connections = (size / (1024 * 1024)).clamp(1, 16) as usize;
        } else if length.is_none() {
            length = reply
                .headers()
                .get(CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok()?.parse().ok());
        }
    } else {
        head.error_for_status()?;
    }
    Ok(Origin {
        url: final_url,
        length,
        connections,
    })
}

pub fn progress() -> Result<String> {
    let mut rows = crate::motion::progress();
    let mut direct: std::collections::HashMap<_, _> = crate::queue::running_originals()
        .into_iter()
        .filter_map(|key| crate::spotlight_origin::leading_transfer(&key).map(|p| (key, p)))
        .collect();
    if let Some(engine) = ENGINE.get() {
        for job in engine
            .list()
            .into_iter()
            .filter(|job| job.state.is_active())
        {
            let key = job.metadata.filename.as_deref().and_then(transfer_key);
            let mut total = key
                .and_then(crate::spotlight_media::original_length)
                .map(u64::from)
                .or(job.progress.total_size);
            let mut received = job.progress.completed_size;
            let mut speed = job.progress.download_speed;
            if let Some((n, len, rate)) = key.and_then(|key| direct.remove(key))
                && u64::from(n) > received
            {
                received = u64::from(n);
                total = (len > 0).then_some(u64::from(len)).or(total);
                speed = rate;
            }
            rows.push(
                serde_json::json!({"id":job.id.to_string(), "date":key, "update":job.metadata.filename.as_deref() == Some("update.partial"), "name":job.metadata.name,
                "received":received, "total":total,
                "speed":speed,"state":job.state.to_aria2_status()}),
            );
        }
    }
    // A failed probe can leave only the verified HTTPS path in flight.
    for (key, (received, total, speed)) in direct {
        rows.push(serde_json::json!({
            "id": key, "date": key, "update": false, "received": received,
            "total": (total > 0).then_some(total), "speed": speed, "state": "active"
        }));
    }
    Ok(serde_json::to_string(&rows)?)
}

pub async fn discard_paused(date: &str) -> Result<()> {
    crate::queue::validate_key(date)?;
    let prefix = format!("{date}-");
    let engine = engine().await?;
    for task in engine.list() {
        if matches!(
            task.state,
            DownloadState::Paused | DownloadState::Error { .. }
        ) && task.metadata.save_dir.ends_with(".bing-downloads")
            && task
                .metadata
                .filename
                .as_deref()
                .is_some_and(|n| n.starts_with(&prefix) && n.ends_with(".part"))
        {
            engine.cancel(task.id, true).await?;
        }
    }
    Ok(())
}

fn transfer_key(filename: &str) -> Option<&str> {
    // Hostnames such as res-2.cdn.office.net contain their own dashes.
    let split = if filename.starts_with("spotlight-") {
        "spotlight-".len() + 64
    } else {
        10
    };
    let (key, suffix) = filename.split_at_checked(split)?;
    suffix.strip_prefix('-')?;
    crate::queue::validate_key(key).ok().map(|()| key)
}

pub async fn pause(id: &str) -> Result<()> {
    if crate::spotlight::valid_id(id) {
        ensure!(crate::queue::stop(id, false)?, "找不到下载任务");
        return Ok(());
    }
    let engine = engine().await?;
    let job = engine
        .list()
        .into_iter()
        .find(|job| job.id.to_string() == id)
        .context("找不到下载任务")?;
    engine.pause(job.id).await?;
    Ok(())
}

#[cfg(test)]
pub(crate) async fn init_live_test_engine() {
    // Live photo tests share the application's runtime and OnceCell. Keep
    // SQLite alive for both tests, independent of their temporary galleries.
    ENGINE
        .get_or_init(|| async {
            let mut config = EngineConfig::default().max_concurrent_downloads(4);
            config.http.max_redirects = 0;
            let storage = gosh_dl::SqliteStorage::in_memory().await.unwrap();
            DownloadEngine::with_storage(config, Arc::new(storage))
                .await
                .unwrap()
        })
        .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transfer_keys_support_hyphenated_spotlight_cdn_names() {
        let id = format!("spotlight-{}", "c".repeat(64));
        for host in ["res-2.cdn.office.net", "res.cdn.office.net", "original"] {
            assert_eq!(
                transfer_key(&format!("{id}-{host}.part")),
                Some(id.as_str())
            );
        }
        assert_eq!(transfer_key("2026-12-12-FourK.part"), Some("2026-12-12"));
        assert_eq!(transfer_key("spotlight-invalid-cdn.part"), None);
        assert_eq!(transfer_key("update.partial"), None);
    }

    #[test]
    fn spotlight_sizes_reuse_originals_and_save_smaller_separate_files() {
        use DownloadResolution::*;
        use sha2::{Digest, Sha256};
        assert_eq!(spotlight_variant(3840, 2160, Original), None);
        assert_eq!(spotlight_variant(3840, 2160, FourK), None);
        assert_eq!(spotlight_variant(1920, 1080, FourK), None);
        assert_eq!(spotlight_variant(3840, 2160, TwoK), Some((2560, 1440)));
        let dir = tempfile::tempdir().unwrap();
        let seed = dir.path().join("fixture.jpg");
        image::RgbImage::new(2048, 1152).save(&seed).unwrap();
        let id = format!(
            "spotlight-{:x}",
            Sha256::digest(std::fs::read(&seed).unwrap())
        );
        let photo: crate::spotlight::Photo = serde_json::from_value(serde_json::json!({
            "id":id, "date":"2024-07-30", "url":"", "width":2048, "height":1152,
            "title":"", "description":"", "copyright":""
        }))
        .unwrap();
        let original = dir.path().join(format!("{}_{}.jpg", photo.date, id));
        std::fs::rename(seed, &original).unwrap();
        crate::runtime().unwrap().block_on(async {
            let get = |download_resolution| {
                controlled_download(
                    ImageSource::Spotlight(photo.clone()),
                    AppSettings {
                        download_dir: Some(dir.path().to_owned()),
                        download_resolution,
                        ..Default::default()
                    },
                    tokio::sync::watch::channel(crate::queue::State::Running).0,
                )
            };
            let (small, reused) = get(OneK).await.unwrap();
            assert!(!reused && small != original);
            assert_eq!(validate_image(&small).unwrap(), (1920, 1080));
            assert_eq!(get(OneK).await.unwrap(), (small, true));
            assert_eq!(get(FourK).await.unwrap(), (original.clone(), true));
            check_original(&original, &id).unwrap();
        });
    }
    #[test]
    fn pauses_resumes_and_cancels_a_running_http_transfer() {
        use crate::queue::State;
        use tokio::{
            io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
            net::TcpListener,
            sync::watch,
        };
        const SIZE: usize = 1024 * 1024;
        crate::runtime().unwrap().block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let origin = Origin { url: format!("http://{}/photo",listener.local_addr().unwrap()).parse().unwrap(),
                length: Some(SIZE as u64), connections: 1 };
            let server = tokio::spawn(async move {
                while let Ok((socket,_)) = listener.accept().await {
                    tokio::spawn(async move {
                        let (input,mut output) = socket.into_split();
                        let mut lines = BufReader::new(input).lines();
                        let head = lines.next_line().await?.unwrap_or_default().starts_with("HEAD");
                        let mut range = None;
                        while let Some(line) = lines.next_line().await? {
                            if line.is_empty() { break; }
                            if let Some(spec) = line.to_ascii_lowercase().strip_prefix("range: bytes=")
                                && let Some((a,b)) = spec.split_once('-') {
                                range = Some((a.parse::<usize>().unwrap_or(0),b.parse::<usize>().unwrap_or(SIZE-1)));
                            }
                        }
                        let (start,end) = range.unwrap_or((0,SIZE-1));
                        let length = end-start+1;
                        let status = if range.is_some() { format!("206 Partial Content\r\nContent-Range: bytes {start}-{end}/{SIZE}") } else { "200 OK".into() };
                        output.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: {length}\r\nAccept-Ranges: bytes\r\nETag: \"fixture\"\r\nConnection: close\r\n\r\n").as_bytes()).await?;
                        if !head {
                            for offset in (0..length).step_by(4096) {
                                output.write_all(&[0x5a;4096][..4096.min(length-offset)]).await?;
                                tokio::time::sleep(Duration::from_millis(5)).await;
                            }
                        }
                        Ok::<(),std::io::Error>(())
                    });
                }
            });
            let root = tempfile::tempdir().unwrap();
            let engine = DownloadEngine::new(EngineConfig::default().database_path(root.path().join("db"))).await.unwrap();
            let fetch = |name: &'static str, mut rx: watch::Receiver<State>| {
                let engine = engine.clone(); let dir = root.path().to_owned(); let url = origin.url.clone();
                tokio::spawn(async move {
                    fetch_with_engine(&engine,&Origin { url, length:Some(SIZE as u64), connections:1 },&dir,name,&mut rx).await
                })
            };
            tokio::time::timeout(Duration::from_secs(30),async {
                for (name,stop) in [("resume.part",State::Paused),("cancel.part",State::Cancelled)] {
                    let (control,rx) = watch::channel(State::Running);
                    let task = fetch(name,rx);
                    loop {
                        if engine.list().iter().any(|s| s.metadata.filename.as_deref()==Some(name) && s.progress.completed_size>0) { break }
                        tokio::time::sleep(Duration::from_millis(15)).await;
                    }
                    control.send_replace(stop);
                    let error = task.await.unwrap().unwrap_err().to_string();
                    if stop == State::Paused {
                        assert_eq!(error,"queue:paused");
                        assert!(engine.list().iter().any(|s| s.state==DownloadState::Paused));
                        control.send_replace(State::Running);
                        let file = fetch(name,control.subscribe()).await.unwrap().unwrap();
                        assert_eq!(std::fs::read(file).unwrap(),vec![0x5a;SIZE]);
                    } else {
                        assert_eq!(error,"queue:cancelled");
                        assert!(!root.path().join(name).exists());
                    }
                }
            }).await.expect("transfer controls timed out");
            engine.shutdown().await.unwrap();
            server.abort();
        });
    }
    #[test]
    fn detects_real_range_support_and_changed_content() {
        use std::io::{BufRead, BufReader, Write};
        fn probe_fixture(range: &str) -> Result<Origin> {
            let listener = std::net::TcpListener::bind("127.0.0.1:0")?;
            let url = format!("http://{}/wallpaper", listener.local_addr()?);
            let range = range.to_owned();
            let server = std::thread::spawn(move || {
                for response in ["200 OK\r\nContent-Length: 4194304".to_owned(), range] {
                    let (mut stream, _) = listener.accept().unwrap();
                    let mut reader = BufReader::new(&stream);
                    let mut line = String::new();
                    while reader.read_line(&mut line).unwrap() > 0 && line != "\r\n" {
                        line.clear();
                    }
                    write!(stream, "HTTP/1.1 {response}\r\nConnection: close\r\n\r\n").unwrap();
                }
            });
            let result = crate::runtime()?.block_on(probe(&reqwest::Client::new(), &url, None));
            server.join().unwrap();
            result
        }
        assert_eq!(
            probe_fixture(
                "206 Partial Content\r\nContent-Range: bytes 0-0/4194304\r\nContent-Length: 1"
            )
            .unwrap()
            .connections,
            4
        );
        assert_eq!(
            probe_fixture("200 OK\r\nContent-Length: 4194304")
                .unwrap()
                .connections,
            1
        );
        assert!(
            probe_fixture(
                "206 Partial Content\r\nContent-Range: bytes 0-0/4194303\r\nContent-Length: 1"
            )
            .is_err()
        );
    }

    #[test]
    #[ignore = "downloads one real Bing wallpaper into an isolated temporary user directory"]
    fn fetches_validates_and_reuses_a_real_bing_wallpaper() {
        let root = tempfile::tempdir().unwrap();
        let entry = crate::archive::bundled_entries()
            .into_iter()
            .find(|e| e.date.to_string() == "2026-11-26")
            .unwrap();
        let settings = AppSettings {
            download_dir: Some(root.path().join("images")),
            download_resolution: DownloadResolution::OneK,
            ..Default::default()
        };
        crate::runtime().unwrap().block_on(async {
            init_live_test_engine().await;
            let output = download(entry.clone(), settings.clone()).await.unwrap();
            assert_eq!(validate_image(&output).unwrap(), (1920, 1080));
            let stamp = output.metadata().unwrap().modified().unwrap();
            assert_eq!(download(entry, settings).await.unwrap(), output);
            assert_eq!(output.metadata().unwrap().modified().unwrap(), stamp);
        });
    }

    #[test]
    fn aria2_partial_and_existing_original_survive_repeated_selection() {
        let temp = tempfile::tempdir().unwrap();
        let entry = crate::archive::bundled_entries().pop().unwrap();
        let original = temp.path().join(entry.file_name());
        std::fs::write(&original, b"previous download").unwrap();
        std::fs::write(original.with_extension("jpg.aria2"), b"resume").unwrap();
        let (path, ready) = destination(temp.path(), &entry, DownloadResolution::OneK).unwrap();
        assert!(!ready);
        assert_eq!(path, original.with_extension("1k.jpg"));
        image::RgbImage::new(8, 8).save(&path).unwrap();
        assert_eq!(
            destination(temp.path(), &entry, DownloadResolution::OneK).unwrap(),
            (path, true)
        );
        assert_eq!(std::fs::read(&original).unwrap(), b"previous download");
        assert!(original.with_extension("jpg.aria2").is_file());
        // A completed alternate remains usable if the old transfer was cleared elsewhere.
        std::fs::remove_file(original.with_extension("jpg.aria2")).unwrap();
        std::fs::remove_file(&original).unwrap();
        assert_eq!(
            destination(temp.path(), &entry, DownloadResolution::OneK).unwrap(),
            (original.with_extension("1k.jpg"), true)
        );
    }

    #[test]
    fn download_reuse_requires_a_regular_file_at_the_destination() {
        let temp = tempfile::tempdir().unwrap();
        let entry = crate::archive::bundled_entries().pop().unwrap();
        let target = temp
            .path()
            .join(entry.file_name())
            .with_extension("uhd.jpg");
        std::fs::create_dir(&target).unwrap();
        assert!(destination(temp.path(), &entry, DownloadResolution::Original).is_err());
        std::fs::remove_dir(&target).unwrap();
        let image = temp.path().join("existing.jpg");
        image::RgbImage::new(32, 18).save(&image).unwrap();
        #[cfg(windows)]
        let link = std::os::windows::fs::symlink_file(&image, &target);
        #[cfg(unix)]
        let link = std::os::unix::fs::symlink(&image, &target);
        // Non-developer Windows accounts can lack the symbolic-link privilege.
        if cfg!(windows) && link.as_ref().is_err_and(|e| e.raw_os_error() == Some(1314)) {
            return;
        }
        link.unwrap();
        assert!(destination(temp.path(), &entry, DownloadResolution::Original).is_err());
        assert!(target.is_symlink() && image.is_file());
    }
}
