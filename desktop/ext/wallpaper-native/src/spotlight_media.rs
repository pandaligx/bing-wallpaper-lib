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

const POSTER_INDEX: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/spotlight-posters.idx"));
const POSTER_BYTES: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/spotlight-posters.jpg"));

fn poster_record(id: &str) -> Option<&'static [u8; 44]> {
    if !spotlight::valid_id(id) {
        return None;
    }
    let mut key = [0; 32];
    let hex = id.strip_prefix("spotlight-")?;
    for (i, byte) in key.iter_mut().enumerate() {
        *byte = u8::from_str_radix(hex.get(2 * i..2 * i + 2)?, 16).ok()?;
    }
    let (entries, _) = POSTER_INDEX.as_chunks::<44>();
    let i = entries.binary_search_by(|row| row[..32].cmp(&key)).ok()?;
    entries.get(i)
}

/// Byte lengths are for progress only. A successful load still requires a
/// matching JPEG, digest and dimensions. Future dates can use HTTP headers.
pub(crate) fn original_length(id: &str) -> Option<u32> {
    let n = u32::from_le_bytes(poster_record(id)?[40..44].try_into().ok()?);
    (n != 0).then_some(n)
}

fn poster_bytes(id: &str) -> Option<&'static [u8]> {
    let record = poster_record(id)?;
    let start = u32::from_le_bytes(record[32..36].try_into().ok()?) as usize;
    let len = u32::from_le_bytes(record[36..40].try_into().ok()?) as usize;
    POSTER_BYTES.get(start..start.checked_add(len)?)
}

#[cfg(any(test, windows))]
const POSTER_PREFIX: &str = "asset:/spotlight-cards/";

/// Only resolve known, SHA-indexed cards. Never turn a URI into a disk path.
#[cfg(any(test, windows))]
pub fn embedded_image(uri: &str) -> Result<Vec<u8>, String> {
    uri.strip_prefix(POSTER_PREFIX)
        .and_then(|name| name.strip_suffix(".jpg"))
        .and_then(poster_bytes)
        .map(<[u8]>::to_vec)
        .ok_or_else(|| "Unknown embedded image".to_owned())
}

pub fn poster(id: &str) -> Option<String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let bytes = poster_bytes(id)?;
    // The portable host installs the NSH reader before mounting its bundle.
    // Development and other platform shells keep the same bytes inline.
    #[cfg(windows)]
    if crate::PORTABLE.load(std::sync::atomic::Ordering::Acquire) {
        return Some(format!("{POSTER_PREFIX}{id}.jpg"));
    }
    Some(format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)))
}

pub(crate) const MAX_IMAGE: u64 = 32 << 20;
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

// Native module calls can query the NSH engine's per-app cache root. Workers
// cannot. Only the two generated image directories have a read grant in nsh.json.
static HOST_CACHE: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

pub fn configure() {
    if HOST_CACHE.get().is_none()
        && let Some(root) = nsh_core::cache_dir()
    {
        let _ = HOST_CACHE.set(root);
    }
}

fn cache_dir(folder: &str) -> Result<PathBuf> {
    match HOST_CACHE.get() {
        Some(root) => Ok(root.join(folder)),
        None => Ok(paths::cache_file()?.with_file_name(folder)),
    }
}

fn location(folder: &str, id: &str) -> Result<PathBuf> {
    ensure!(spotlight::valid_id(id), "Invalid Spotlight id");
    Ok(cache_dir(folder)?.join(format!("{id}.jpg")))
}

fn image_uri(path: &Path) -> Result<String> {
    if HOST_CACHE.get().is_none() && !cfg!(test) {
        // A host with disk caching disabled has no granted file root.
        use base64::{Engine, engine::general_purpose::STANDARD};
        return Ok(format!(
            "data:image/jpeg;base64,{}",
            STANDARD.encode(fs::read(path)?)
        ));
    }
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

pub(crate) fn verified(bytes: &[u8], id: &str) -> bool {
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
    let path = crate::naming::local_original(&root, photo);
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
        let current = cache_dir(dir)?;
        prune(&current, None, 0)?;
        let legacy = paths::cache_file()?.with_file_name(dir);
        if current != legacy {
            prune(&legacy, None, 0)?;
        }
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
            size.width <= 480
                && size.height <= 270
                && size.height > 0
                && size.width >= size.height
                && (size.width >= 320 || size.height >= 180)
        })
}

async fn fetch(photo: &Photo) -> Result<Vec<u8>> {
    let _slot = NETWORK.acquire().await?;
    crate::spotlight_origin::fetch(photo).await
}

pub async fn stored(id: &str) -> Result<Option<Vec<u8>>> {
    let id = id.to_owned();
    Ok(tokio::task::spawn_blocking(move || {
        cached(&id).or_else(|| crate::spotlight_pack::original(&id))
    })
    .await?)
}

// The modal viewer is the only high priority consumer. The carousel is
// allowed to finish the same image, but must not occupy the network when
// the user has already moved on to another image.
static FOCUS: LazyLock<tokio::sync::watch::Sender<String>> =
    LazyLock::new(|| tokio::sync::watch::channel(String::new()).0);

// A new centre slide retires a slower previous slide. Merely opening the
// viewer for that same photo promotes its in-flight transfer instead.
static SLIDE: LazyLock<tokio::sync::watch::Sender<String>> =
    LazyLock::new(|| tokio::sync::watch::channel(String::new()).0);

pub fn focus(id: String) {
    FOCUS.send_replace(id);
}

pub async fn preview(id: String) -> Result<String> {
    let mut focus = FOCUS.subscribe();
    let mut slide = SLIDE.subscribe();
    if focus.borrow().is_empty() {
        SLIDE.send_replace(id.clone());
    }
    let loading = show(id.clone(), true);
    tokio::pin!(loading);
    let mut foreground = false;
    loop {
        {
            let wanted = focus.borrow_and_update();
            if *wanted == id {
                foreground = true;
            } else if foreground || !wanted.is_empty() || *slide.borrow_and_update() != id {
                return Ok(String::new());
            }
        }
        tokio::select! {
            result = &mut loading => return result,
            changed = focus.changed() => changed?,
            changed = slide.changed(), if !foreground => changed?,
        }
    }
}

// Keep metadata, short reads, and migration of older caches off the runtime
// workers that deliver progress and finish HTTP requests.
async fn cached_card(path: &Path, migrate: bool) -> Result<Option<String>> {
    let card = path.to_owned();
    tokio::task::spawn_blocking(move || {
        if card_ready(&card) {
            return image_uri(&card).map(Some);
        }
        if migrate && HOST_CACHE.get().is_some() {
            let name = card.file_name().context("Missing card name")?;
            let legacy = paths::cache_file()?.with_file_name(CARD).join(name);
            if let Some(bytes) = read_limited(&legacy, 512 * 1024).filter(|b| is_card(b)) {
                save(&card, &bytes)?;
                return image_uri(&card).map(Some);
            }
        }
        Ok(None)
    })
    .await?
}

pub async fn show(id: String, preview: bool) -> Result<String> {
    // An embedded card is the complete verified gallery JPEG. A stale disk
    // thumbnail or an unreachable mirror must never replace it.
    if !preview && let Some(uri) = poster(&id) {
        return Ok(uri);
    }
    let photo = spotlight::entry(&id)?;
    let card = location(CARD, &id)?;
    if !preview {
        if let Some(uri) = cached_card(&card, true).await? {
            return Ok(uri);
        }
        match try_page(&photo, &card).await {
            Ok(true) => return image_uri(&card),
            Ok(false) => (),
            Err(e) => log::debug!("Spotlight card page unavailable: {e}"),
        }
    }
    let _guard = acquire(&id).await?;
    if !preview && let Some(uri) = cached_card(&card, false).await? {
        return Ok(uri);
    }
    let original = location(ORIGINAL, &id)?;
    let inspect = photo.clone();
    let local_copy = tokio::task::spawn_blocking(move || {
        if let Some(bytes) = cached(&inspect.id) {
            Some((bytes, false))
        } else {
            local(&inspect)
                .or_else(|| {
                    if preview {
                        crate::spotlight_pack::original(&inspect.id)
                    } else {
                        None
                    }
                })
                .map(|bytes| (bytes, true))
        }
    })
    .await?;
    let (bytes, write) = if let Some((bytes, write)) = local_copy {
        if preview && !write {
            return image_uri(&original);
        }
        (bytes, write)
    } else {
        (fetch(&photo).await?, true)
    };
    // A validated original only needs its header and an atomic disk write.
    // Give the foreground viewer priority over queued thumbnail decodes.
    let permit = if preview {
        None
    } else {
        Some(DECODE.acquire().await?)
    };
    tokio::task::spawn_blocking(move || {
        let _slot = permit;
        let dimensions = imagesize::blob_size(&bytes)?;
        ensure!(
            dimensions.width == photo.width as usize
                && dimensions.height == photo.height as usize
                && dimensions.width.saturating_mul(dimensions.height) <= 64_000_000,
            "Spotlight dimensions changed"
        );
        // The preview already has a verified original. Do not hold it up
        // decoding a multi-megapixel JPEG just to rebuild a missing tile.
        if !preview && !card_ready(&card) {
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
                    // The file is ready. Directory enumeration can take much longer
                    // than this write on systems scanning new images at open time.
                    let keep = original.clone();
                    tokio::task::spawn_blocking(move || {
                        if let Some(dir) = keep.parent()
                            && let Err(e) = prune(dir, Some(&keep), BUDGET)
                        {
                            log::debug!("Spotlight cache: {e}");
                        }
                    });
                }
                Err(e) if preview => return Err(e),
                Err(e) => log::debug!("Spotlight cache: {e}"),
            }
        }
        image_uri(if preview { &original } else { &card })
    })
    .await?
}

// Reference page for round-trip tests only. Production carries each JPEG
// once, as an indexed slice. Only new arrivals need regional mirror pages.
#[cfg(test)]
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
    static SLOTS: Semaphore = Semaphore::const_new(3);
    static CN: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    static INTL: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    let _slot = SLOTS.acquire().await?;
    let pool = match source {
        crate::region::Source::GitCode => &CN,
        crate::region::Source::GitHub => &INTL,
    };
    let client = if let Some(existing) = pool.get() {
        existing.clone()
    } else {
        let fresh = reqwest::Client::builder()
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
        pool.get_or_init(|| fresh).clone()
    };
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
    static LOCKS: LazyLock<[Mutex<Misses>; 256]> =
        LazyLock::new(|| std::array::from_fn(|_| Mutex::new(HashMap::new())));
    let Some(hash) = &photo.card else {
        return Ok(false);
    };
    // Coalesce visible cards from the same page. On failure back off per region
    // instead of issuing another page request from every visible row.
    let stripe = u8::from_str_radix(hash.get(..2).context("Invalid page key")?, 16)?;
    let mut misses = LOCKS[usize::from(stripe)].lock().await;
    if card_ready(path) {
        return Ok(true);
    }
    let bytes = {
        let Some(source) = crate::region::selected()? else {
            return Ok(false);
        };
        misses.retain(|_, at| at.elapsed() < Duration::from_secs(30));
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
    misses.retain(|(key, _), _| key != hash);
    Ok(card_ready(path))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(value: u8) -> String {
        format!("spotlight-{}", format!("{value:02x}").repeat(32))
    }

    #[test]
    fn a_legacy_placeholder_is_not_a_gallery_card() {
        for (width, height, expected) in [
            (128, 72, false),
            (256, 144, false),
            (320, 180, true),
            (288, 216, true),
            (384, 216, true),
            (480, 270, true),
            (192, 270, false),
            (481, 271, false),
        ] {
            let mut jpg = Vec::new();
            image::codecs::jpeg::JpegEncoder::new(&mut jpg)
                .encode_image(&image::RgbImage::new(width, height))
                .unwrap();
            assert_eq!(is_card(&jpg), expected, "{width}x{height}");
            assert!(!is_card(&jpg[..jpg.len() - 2]));
        }
    }

    #[test]
    fn every_embedded_card_decodes_without_network_or_profile() {
        let mut ids = std::collections::BTreeSet::new();
        for data in [
            include_str!("../../../../assets/data/windows-spotlight.json"),
            include_str!("../../../../assets/data/windows-spotlight-history.json"),
        ] {
            let doc: serde_json::Value = serde_json::from_str(data).unwrap();
            for row in doc["images"].as_array().unwrap() {
                if row["card"].is_string() {
                    ids.insert(row["id"].as_str().unwrap().to_owned());
                }
            }
        }
        assert!(ids.len() >= 447);
        assert_eq!(
            ids.len() * 44,
            POSTER_INDEX.len(),
            "retired HD posters were bundled"
        );
        let start = std::time::Instant::now();
        let runtime = crate::runtime().unwrap();
        for id in &ids {
            use base64::{Engine, engine::general_purpose::STANDARD};
            let tile = poster_bytes(id).unwrap_or_else(|| panic!("no poster for {id}"));
            // The development, Linux and macOS hosts request an inline card,
            // even after the original has been saved in the user's library.
            let inline = runtime.block_on(show(id.clone(), false)).unwrap();
            let data = inline.strip_prefix("data:image/jpeg;base64,").unwrap();
            assert_eq!(STANDARD.decode(data).unwrap(), tile);
            let uri = format!("{POSTER_PREFIX}{id}.jpg");
            assert_eq!(embedded_image(&uri).unwrap(), tile);
            let img = image::load_from_memory_with_format(tile, image::ImageFormat::Jpeg).unwrap();
            assert!(is_card(tile) && img.width() <= 384 && img.height() <= 216);
        }
        println!(
            "Verified {} local posters in {:?}",
            ids.len(),
            start.elapsed()
        );
        let known = ids.first().unwrap();
        for bad in [
            format!("{POSTER_PREFIX}../secret.jpg"),
            format!("{POSTER_PREFIX}{known}.jpg?path=secret"),
            format!("asset:/other/{known}.jpg"),
            format!("{POSTER_PREFIX}{}.jpg", id(0)),
            format!("{POSTER_PREFIX}{known}.png"),
        ] {
            assert!(embedded_image(&bad).is_err(), "{bad}");
        }
        assert!(poster("../dummy").is_none());
        assert!(poster(&id(0)).is_none());
    }

    #[test]
    fn bad_pages_and_changed_images_never_pass_verification() {
        let mut page = b"SPC1".to_vec();
        page.extend([1; 32]);
        page.extend(u32::MAX.to_le_bytes());
        let hash = format!("{:x}", Sha256::digest(&page));
        assert!(parse_page(&page, &hash, &id(1)).is_err());
        assert!(parse_page(&page[..10], &hash, &id(1)).is_err());
        assert!(!verified(&[0xff, 0xd8, 0xff, 0xd9], &id(1)));
        assert!(location(CARD, "../a").is_err());
    }

    #[test]
    fn eviction_and_clear_respect_non_cache_files() {
        let dir = tempfile::tempdir().unwrap();
        let file = |n| dir.path().join(format!("{}.jpg", id(n)));
        let keep = file(2);
        let other = dir.path().join("do-not-delete.jpg");
        for path in [file(1), keep.clone(), other.clone()] {
            fs::write(path, [42; 40]).unwrap();
        }
        prune(dir.path(), Some(&keep), 40).unwrap();
        assert!(!file(1).exists() && keep.exists() && other.exists());
        prune(dir.path(), None, 0).unwrap();
        assert!(!keep.exists() && other.exists());
    }

    #[test]
    fn bundled_gallery_cards_have_verified_payloads() {
        if COVER.is_empty() {
            return;
        } // A new archive can predate its first thumbnail job.
        let key = format!("{:x}", Sha256::digest(COVER));
        assert!(COVER.len() >= 40);
        let wanted = format!(
            "spotlight-{}",
            COVER[4..36]
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        );
        let batch = parse_page(COVER, &key, &wanted).unwrap();
        for (id, bytes) in &batch {
            assert!(spotlight::valid_id(id));
            let image =
                image::load_from_memory_with_format(bytes, image::ImageFormat::Jpeg).unwrap();
            assert!(image.width() <= 384 && image.height() <= 216);
            assert_eq!(poster_bytes(id), Some(*bytes));
        }
        println!(
            "decoded {} offline cards from {} bytes",
            batch.len(),
            COVER.len()
        );
    }

    #[test]
    #[ignore = "fetches one verified Microsoft original using a disposable profile"]
    fn measure_cold_and_hot_gallery() {
        use crate::transfer::ImageSource;
        use std::time::Instant;
        let profile = PathBuf::from(
            std::env::var_os("BING_WALLPAPER_TEST_PROFILE").expect("isolated test profile"),
        );
        assert!(paths::cache_file().unwrap().starts_with(&profile));
        let key = format!("{:x}", Sha256::digest(COVER));
        let start = Instant::now();
        let first = format!(
            "spotlight-{}",
            COVER[4..36]
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        );
        let page = parse_page(COVER, &key, &first).unwrap();
        crate::runtime().unwrap().block_on(async {
            for phase in ["cold", "hot"] {
                let timer = Instant::now();
                for (id, _) in &page {
                    let path = show(id.clone(), false).await.unwrap();
                    assert!(path.starts_with("data:image/jpeg;base64,"));
                    assert!(is_card(poster_bytes(id).unwrap()));
                    assert!(cached(id).is_none());
                }
                println!(
                    "{phase} {} cards {:?}, zero full images",
                    page.len(),
                    timer.elapsed()
                );
            }
            let original = spotlight::entry(&first).unwrap();
            let request = Instant::now();
            let (a, b) = tokio::join!(show(first.clone(), true), show(first.clone(), true));
            assert_eq!(a.unwrap(), b.unwrap());
            println!(
                "first preview {:?}, {} bytes",
                request.elapsed(),
                cached(&first).unwrap().len()
            );
            let settings = AppSettings {
                download_dir: Some(profile.join("save")),
                ..Default::default()
            };
            let timer = Instant::now();
            let (path, reused) = crate::transfer::controlled_download(
                ImageSource::Spotlight(original),
                settings,
                tokio::sync::watch::channel(crate::queue::State::Running).0,
            )
            .await
            .unwrap();
            assert!(!reused);
            assert!(verified(&fs::read(path).unwrap(), &first));
            println!(
                "verified save {:?}, total {:?}",
                timer.elapsed(),
                start.elapsed()
            );
        });
    }
}
