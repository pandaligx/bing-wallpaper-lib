//! Spotlight files are identified by the SHA-256 of the original, independent of date.
use crate::{
    paths,
    settings::AppSettings,
    spotlight::{self, Photo},
};
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::LazyLock,
    time::Duration,
};
use tokio::sync::{Mutex, MutexGuard, Semaphore};

const MAX_IMAGE: u64 = 32 << 20;
const BUDGET: u64 = 128 << 20;
const CARD: &str = "spotlight-thumbnails";
const ORIGINAL: &str = "spotlight-originals";
// Keep the network busy even when a 4K image is being decoded. Never let a rapid
// scroll queue dozens of full-resolution decoded buffers in the blocking pool.
static NETWORK: Semaphore = Semaphore::const_new(5);
static DECODE: Semaphore = Semaphore::const_new(2);
static PRUNE: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub(crate) async fn acquire(id: &str) -> Result<MutexGuard<'static, ()>> {
    // A fixed set of stripes avoids accumulating a lock or a task per photo.
    static LOCKS: LazyLock<[Mutex<()>; 256]> =
        LazyLock::new(|| std::array::from_fn(|_| Mutex::new(())));
    ensure!(spotlight::valid_id(id), "Invalid Spotlight id");
    let key = u8::from_str_radix(&id["spotlight-".len()..][..2], 16)?;
    Ok(LOCKS[usize::from(key)].lock().await)
}

fn location(folder: &str, id: &str) -> Result<PathBuf> {
    ensure!(spotlight::valid_id(id), "Invalid Spotlight id");
    Ok(paths::cache_file()?
        .with_file_name(folder)
        .join(format!("{id}.jpg")))
}

fn image_uri(path: &Path) -> Result<String> {
    url::Url::from_file_path(path)
        .map(String::from)
        .map_err(|_| anyhow::anyhow!("Invalid Spotlight cache path"))
}

fn read_limited(path: &Path, limit: u64) -> Option<Vec<u8>> {
    use std::io::Read;
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > limit {
        return None;
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    fs::File::open(path)
        .ok()?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() as u64 <= limit).then_some(bytes)
}

fn verified(bytes: &[u8], id: &str) -> bool {
    bytes.starts_with(&[0xff, 0xd8])
        && bytes.ends_with(&[0xff, 0xd9])
        && format!("spotlight-{:x}", Sha256::digest(bytes)) == id
}

// Recheck copied bytes, not just the name. Never promote a truncated file from the cache.
pub(crate) fn cached(id: &str) -> Option<Vec<u8>> {
    read_limited(&location(ORIGINAL, id).ok()?, MAX_IMAGE).filter(|b| verified(b, id))
}

fn local(photo: &Photo) -> Option<Vec<u8>> {
    let root = AppSettings::load().effective_download_dir().ok()?;
    let path = root.join(format!("{}_{}.jpg", photo.date, photo.id));
    if crate::local_thumbnails::is_downloading(&path) {
        return None;
    }
    read_limited(&path, MAX_IMAGE).filter(|b| verified(b, &photo.id))
}

fn owned_files(dir: &Path) -> std::io::Result<Vec<(std::time::SystemTime, u64, PathBuf)>> {
    let mut files = Vec::new();
    let items = match fs::read_dir(dir) {
        Ok(items) => items,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(files),
        Err(e) => return Err(e),
    };
    for item in items {
        let item = item?;
        let path = item.path();
        if path.extension().is_some_and(|s| s == "jpg")
            && path
                .file_stem()
                .and_then(|s| s.to_str())
                .is_some_and(spotlight::valid_id)
            && let Ok(meta) = item.metadata()
            && meta.file_type().is_file()
        {
            files.push((
                meta.modified().unwrap_or(std::time::UNIX_EPOCH),
                meta.len(),
                path,
            ));
        }
    }
    Ok(files)
}

fn prune(dir: &Path, keep: Option<&Path>, budget: u64) -> Result<()> {
    let _guard = PRUNE.lock().unwrap_or_else(|e| e.into_inner());
    let mut files = owned_files(dir)?;
    let mut total: u64 = files.iter().map(|x| x.1).sum();
    if total <= budget && budget != 0 {
        return Ok(());
    }
    files.sort_unstable_by_key(|entry| entry.0);
    for (_, size, path) in files {
        if total <= budget && budget != 0 {
            break;
        }
        if Some(path.as_path()) == keep {
            continue;
        }
        match fs::remove_file(path) {
            Ok(()) => total = total.saturating_sub(size),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) if budget != 0 => log::debug!("Spotlight cache eviction: {e}"),
            Err(e) => return Err(e.into()),
        }
    }
    Ok(())
}

pub fn clear() -> Result<()> {
    for dir in [CARD, ORIGINAL] {
        prune(&paths::cache_file()?.with_file_name(dir), None, 0)?;
    }
    Ok(())
}

fn save(path: &Path, bytes: &[u8]) -> Result<()> {
    let dir = path.parent().context("Missing cache directory")?;
    fs::create_dir_all(dir)?;
    paths::write_atomic(path, bytes)
}

fn card_ready(path: &Path) -> bool {
    read_limited(path, 512 * 1024).is_some_and(|b| is_card(&b))
}

fn is_card(b: &[u8]) -> bool {
    b.starts_with(&[0xff, 0xd8])
        && b.ends_with(&[0xff, 0xd9])
        && imagesize::blob_size(b).is_ok_and(|size| {
            size.width > 0 && size.width <= 480 && size.height > 0 && size.height <= 270
        })
}

async fn fetch(photo: &Photo) -> Result<Vec<u8>> {
    let _slot = NETWORK.acquire().await?;
    let url = url::Url::parse(&photo.url)?;
    ensure!(spotlight::allowed(&url), "Invalid Spotlight origin");
    let client = crate::transfer::image_client()?;
    let mut response = client
        .get(url)
        .timeout(Duration::from_secs(16))
        .send()
        .await?
        .error_for_status()?;
    let size = response.content_length().unwrap_or_default();
    ensure!(size <= MAX_IMAGE, "Oversized Spotlight image");
    let mut bytes = Vec::with_capacity(size as usize);
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            bytes.len() + chunk.len() <= MAX_IMAGE as usize,
            "Oversized Spotlight image"
        );
        bytes.extend_from_slice(&chunk);
    }
    ensure!(
        verified(&bytes, &photo.id),
        "Spotlight original SHA-256 mismatch"
    );
    Ok(bytes)
}

pub async fn show(id: String, preview: bool) -> Result<String> {
    let card = location(CARD, &id)?;
    // Cache hits never wait for network or for another full-resolution decode.
    if !preview && card_ready(&card) {
        return image_uri(&card);
    }
    let photo = spotlight::entry(&id)?;
    if !preview {
        match try_page(&photo, &card).await {
            Ok(true) => return image_uri(&card),
            Ok(false) => (),
            Err(e) => log::debug!("Spotlight page unavailable, using original: {e}"),
        }
    }
    let _guard = acquire(&id).await?;
    if !preview && card_ready(&card) {
        return image_uri(&card);
    }
    let original = location(ORIGINAL, &id)?;
    let (bytes, write) = if let Some(bytes) = cached(&id) {
        if preview {
            return image_uri(&original);
        }
        (bytes, false)
    } else if let Some(bytes) = local(&photo) {
        (bytes, true)
    } else {
        (fetch(&photo).await?, true)
    };
    let permit = DECODE.acquire().await?;
    tokio::task::spawn_blocking(move || {
        let _slot = permit;
        let dimensions = imagesize::blob_size(&bytes)?;
        ensure!(
            dimensions.width == photo.width as usize
                && dimensions.height == photo.height as usize
                && dimensions.width.saturating_mul(dimensions.height) <= 64_000_000,
            "Spotlight dimensions changed"
        );
        if !card_ready(&card) {
            let image = image::load_from_memory_with_format(&bytes, image::ImageFormat::Jpeg)?;
            let mut output = Vec::new();
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut output, 82)
                .encode_image(&image.thumbnail(480, 270))?;
            save(&card, &output)?;
        }
        if write {
            // The card remains usable on a volume with too little space for the optional original.
            match save(&original, &bytes) {
                Ok(()) => {
                    if let Err(e) = prune(original.parent().unwrap(), Some(&original), BUDGET) {
                        log::debug!("Spotlight cache: {e}");
                    }
                }
                Err(e) if preview => return Err(e),
                Err(e) => log::debug!("Spotlight cache: {e}"),
            }
        }
        image_uri(if preview { &original } else { &card })
    })
    .await?
}

// Only the opening gallery page is embedded. Other pages travel through the
// region's existing anonymous archive route, never through a release endpoint.
const COVER: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/spotlight-cover.bin"));
const PAGE_LIMIT: usize = 4 << 20;

fn parse_page<'a>(bytes: &'a [u8], hash: &str, wanted: &str) -> Result<Vec<(String, &'a [u8])>> {
    ensure!(
        bytes.len() <= PAGE_LIMIT && bytes.starts_with(b"SPC1"),
        "Invalid Spotlight page"
    );
    ensure!(
        format!("{:x}", Sha256::digest(bytes)) == hash,
        "Spotlight page SHA-256 mismatch"
    );
    let mut cards = Vec::new();
    let mut tail = &bytes[4..];
    while !tail.is_empty() {
        ensure!(
            cards.len() < 32 && tail.len() >= 36,
            "Invalid Spotlight card header"
        );
        let mut id = String::from("spotlight-");
        use std::fmt::Write;
        for b in &tail[..32] {
            write!(id, "{b:02x}")?;
        }
        let len = u32::from_le_bytes(tail[32..36].try_into()?) as usize;
        ensure!(
            (1..=96 * 1024).contains(&len) && len <= tail.len() - 36,
            "Invalid Spotlight card size"
        );
        let card = &tail[36..36 + len];
        ensure!(
            is_card(card) && !cards.iter().any(|(key, _)| key == &id),
            "Invalid Spotlight card"
        );
        cards.push((id, card));
        tail = &tail[36 + len..];
    }
    ensure!(
        cards.iter().any(|(id, _)| id == wanted),
        "Spotlight card not in its page"
    );
    Ok(cards)
}

async fn download_page(source: crate::region::Source, hash: &str) -> Result<Vec<u8>> {
    ensure!(
        hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()),
        "Invalid Spotlight page name"
    );
    let url = source.archive().replace(
        "zxyongyo-bing-wallpaper.json",
        &format!("spotlight-cards/{hash}.bin"),
    );
    let client = reqwest::Client::builder()
        .user_agent("BingWallpaperLib/0.3")
        .timeout(Duration::from_secs(7))
        .redirect(reqwest::redirect::Policy::custom(move |step| {
            if step.previous().len() < 5 && crate::release::allowed(source, step.url()) {
                step.follow()
            } else {
                step.error("Untrusted regional page redirect")
            }
        }))
        .build()?;
    let mut response = crate::regional_http::get(&client, url.parse()?).await?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            bytes.len() + chunk.len() <= PAGE_LIMIT,
            "Oversized Spotlight page"
        );
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn try_page(photo: &Photo, path: &Path) -> Result<bool> {
    use std::collections::HashMap;
    use std::time::Instant;
    type Misses = HashMap<(String, &'static str), Instant>;
    static LOCK: Mutex<Option<Misses>> = Mutex::const_new(None);
    static FIRST: LazyLock<String> = LazyLock::new(|| format!("{:x}", Sha256::digest(COVER)));
    let Some(hash) = &photo.card else {
        return Ok(false);
    };
    // Coalesce visible cards from the same page. On failure back off per region
    // instead of issuing another page request from every visible row.
    let mut state = LOCK.lock().await;
    if card_ready(path) {
        return Ok(true);
    }
    let bytes = if *hash == *FIRST && !COVER.is_empty() {
        COVER.to_vec()
    } else {
        let Some(source) = crate::region::selected()? else {
            return Ok(false);
        };
        let misses = state.get_or_insert_with(HashMap::new);
        misses.retain(|_, at| at.elapsed() < Duration::from_secs(900));
        let key = (hash.clone(), source.name());
        if misses.contains_key(&key) {
            return Ok(false);
        }
        misses.insert(key, Instant::now());
        let bytes = download_page(source, hash).await?;
        if crate::region::selected()? != Some(source) {
            return Ok(false);
        }
        bytes
    };
    let key = hash.clone();
    let wanted = photo.id.clone();
    tokio::task::spawn_blocking(move || {
        let cards = parse_page(&bytes, &key, &wanted)?;
        for (id, data) in cards {
            // A page cannot replace an unrelated or locally generated thumbnail.
            if spotlight::entry(&id).is_ok_and(|p| p.card.as_ref() == Some(&key)) {
                let file = location(CARD, &id)?;
                if !card_ready(&file) {
                    save(&file, data)?;
                }
            }
        }
        Ok::<_, anyhow::Error>(())
    })
    .await??;
    if let Some(misses) = state.as_mut() {
        misses.retain(|(key, _), _| key != hash);
    }
    Ok(card_ready(path))
}
