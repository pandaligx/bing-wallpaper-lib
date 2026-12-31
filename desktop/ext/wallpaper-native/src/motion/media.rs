//! Private, rebuildable files only. Any file passed to NSH lives below
//! the narrowly scoped cache grant, never below a user-chosen media folder.
use super::{
    catalog, mp4,
    network::{self, Asset},
    site,
};
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

static POSTERS: LazyLock<Mutex<std::collections::HashMap<u32, CancellationToken>>> =
    LazyLock::new(|| Mutex::new(std::collections::HashMap::new()));

pub(super) fn request_tile(id: u32) -> CancellationToken {
    let token = CancellationToken::new();
    let mut all = POSTERS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(previous) = all.insert(id, token.clone()) {
        previous.cancel();
    }
    token
}

pub(super) fn cancel_tile(id: u32) {
    if let Some(stop) = POSTERS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id)
    {
        stop.cancel();
    }
}

pub(super) async fn poster(
    id: u32,
    name: String,
    cover: String,
    token: CancellationToken,
) -> Result<String> {
    let result = tokio::select! {
        biased;
        _=token.cancelled()=>return Err(anyhow::anyhow!("motion.closed")),
        result=thumbnail(name,cover)=>result,
    };
    let mut all = POSTERS.lock().unwrap_or_else(|e| e.into_inner());
    if !token.is_cancelled() {
        all.remove(&id);
    }
    result
}

struct Viewer {
    id: u32,
    stop: CancellationToken,
    received: u32,
    total: u32,
}
static VIEWER: Mutex<Option<Viewer>> = Mutex::new(None);

// The NSH overlay reads a single sample while the decoder is waiting. A
// retired network request or blocking file worker cannot update its successor.
fn report(id: u32, received: u64, total: u64) {
    if let Some(item) = VIEWER.lock().unwrap_or_else(|e| e.into_inner()).as_mut()
        && item.id == id
    {
        item.received = received.min(u32::MAX as u64) as u32;
        item.total = total.min(u32::MAX as u64) as u32;
    }
}
pub(super) fn progress(id: u32) -> Vec<u32> {
    VIEWER
        .try_lock()
        .ok()
        .and_then(|guard| {
            guard
                .as_ref()
                .filter(|item| item.id == id)
                .map(|item| vec![item.received, item.total])
        })
        .unwrap_or_default()
}
static TRIM: Mutex<Option<Instant>> = Mutex::new(None);
static TILE_LIMIT: LazyLock<tokio::sync::Semaphore> =
    LazyLock::new(|| tokio::sync::Semaphore::new(5));

pub(super) fn focus(id: u32) {
    let mut active = VIEWER.lock().unwrap_or_else(|e| e.into_inner());
    #[cfg(windows)]
    bwl_motion_runtime::clear_preview();
    if let Some(previous) = active.take() {
        previous.stop.cancel();
    }
    if id != 0 {
        *active = Some(Viewer {
            id,
            stop: CancellationToken::new(),
            received: 0,
            total: 0,
        });
    }
}
#[cfg(windows)]
pub(super) fn bind(id: u32, src: &str) -> Result<()> {
    let guard = VIEWER.lock().unwrap_or_else(|e| e.into_inner());
    ensure!(
        guard.as_ref().is_some_and(|item| item.id == id),
        "motion.closed"
    );
    let file = url::Url::parse(src)?
        .to_file_path()
        .map_err(|_| anyhow::anyhow!("motion.cache"))?;
    ensure!(
        file.parent() == Some(catalog::root()?.as_path()),
        "motion.cache"
    );
    bwl_motion_runtime::bind_preview(src.to_owned(), file)
}
fn cancel(id: u32) -> Result<CancellationToken> {
    let a = VIEWER.lock().unwrap_or_else(|e| e.into_inner());
    a.as_ref()
        .filter(|item| item.id == id)
        .map(|item| item.stop.clone())
        .context("motion.closed")
}
fn uri(path: &Path) -> Result<String> {
    url::Url::from_file_path(path)
        .map(String::from)
        .map_err(|_| anyhow::anyhow!("motion.cache"))
}

fn trim(dir: &Path) -> Result<()> {
    let mut entries = vec![];
    let mut total = 0;
    for entry in fs::read_dir(dir)?.flatten() {
        let Ok(meta) = entry.path().symlink_metadata() else {
            continue;
        };
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !meta.is_file()
            || !["thumb-", "clip-", "local-", "meta-"]
                .iter()
                .any(|p| name.starts_with(p))
        {
            continue;
        }
        let Ok(age) = meta
            .modified()
            .and_then(|t| t.elapsed().map_err(std::io::Error::other))
        else {
            continue;
        };
        entries.push((age, meta.len(), entry.path()));
        total += meta.len();
    }
    entries.sort_unstable_by_key(|x| std::cmp::Reverse(x.0));
    for (age, bytes, path) in entries {
        if total <= 256 * 1024 * 1024 || age < Duration::from_secs(120) {
            break;
        }
        if fs::remove_file(path).is_ok() {
            total -= bytes;
        }
    }
    Ok(())
}

fn schedule_trim() {
    let mut last = TRIM.lock().unwrap_or_else(|e| e.into_inner());
    if last.is_some_and(|t| t.elapsed() < Duration::from_secs(180)) {
        return;
    }
    *last = Some(Instant::now());
    tokio::task::spawn_blocking(|| {
        let _ = catalog::root().and_then(|p| trim(&p));
    });
}

fn tile_valid(data: &[u8]) -> bool {
    if !data.starts_with(&[0xff, 0xd8]) || !data.ends_with(&[0xff, 0xd9]) {
        return false;
    }
    let Ok(size) = imagesize::blob_size(data) else {
        return false;
    };
    size.width > 0 && size.height > 0 && size.width <= 4096 && size.height <= 4096
}

const POSTER_LIMIT: usize = 3 * 1024 * 1024;

// Lists, details and receipts use different crops of the same poster. Keep
// the exact numeric directory and filename, but share one cache and one lock.
fn poster_key(src: &str) -> Option<&str> {
    site::media_id(src, false)?;
    if !src.ends_with(".jpg") {
        return None;
    }
    src.rsplit_once("/media/").map(|(_, media)| media)
}

fn poster_path(dir: &Path, key: &str) -> PathBuf {
    dir.join(format!("thumb-{}.jpg", catalog::digest(key)))
}

fn cached_poster(dir: &Path, key: &str) -> Option<PathBuf> {
    // Read old URL-keyed files in place. Never synthesize a remote URL.
    let valid =
        |path: &PathBuf| catalog::read(path, POSTER_LIMIT).is_some_and(|data| tile_valid(&data));
    std::iter::once(poster_path(dir, key))
        .chain(
            ["/i/c/364x205", "/i/c/546x308", "/i/c/960x540", ""]
                .into_iter()
                .map(|crop| poster_path(dir, &format!("{crop}/media/{key}"))),
        )
        .find(valid)
}

pub(super) async fn thumbnail(name: String, cover: String) -> Result<String> {
    if name.starts_with("video:") || name.starts_with("motion:") {
        let _permit = TILE_LIMIT.acquire().await?;
        let key = super::files::Key::library(&name)?;
        let _guard = catalog::lock(&name).await;
        static DECODER: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
        let permit = DECODER.acquire().await?;
        let result = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            let entry = super::files::metadata(&key)?.context("motion.missingLocal")?;
            let dir = catalog::root()?;
            let original = &entry.clip.card.cover;
            if site::media_id(original, false) == Some(key.id)
                && let Some(key) = poster_key(original)
                && let Some(path) = cached_poster(&dir, key)
            {
                return uri(&path);
            }
            let path = dir.join(format!("thumb-{}.jpg", entry.sha256));
            if !catalog::read(&path, POSTER_LIMIT).is_some_and(|data| tile_valid(&data)) {
                let data = super::local_video::poster(&entry.path)?;
                ensure!(tile_valid(&data), "motion.cover");
                crate::paths::write_atomic(&path, &data)?;
            }
            uri(&path)
        })
        .await?;
        schedule_trim();
        return result;
    }
    ensure!(site::slug(&name), "motion.slug");
    let src = if cover.is_empty() {
        let _permit = TILE_LIMIT.acquire().await?;
        catalog::detail(&name, false).await?.card.cover
    } else {
        cover
    };
    remote_poster(catalog::root()?, &src, &TILE_LIMIT).await
}

async fn remote_poster(
    dir: PathBuf,
    src: &str,
    transfers: &tokio::sync::Semaphore,
) -> Result<String> {
    let key = poster_key(src).context("motion.cover")?;
    // A few cold covers on a slow connection must not hold up the rest
    // of a cached page. This read is bounded independently of transfers.
    // Published files are atomic. Misses recheck under the normal key lock.
    let _permit = match transfers.try_acquire() {
        Ok(permit) => permit,
        Err(_) => {
            static READERS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
            let reader = READERS.acquire().await?;
            let root = dir.clone();
            let id = key.to_owned();
            let cached = tokio::task::spawn_blocking(move || {
                let _reader = reader;
                cached_poster(&root, &id)
            })
            .await?;
            if let Some(path) = cached {
                return uri(&path);
            }
            transfers.acquire().await?
        }
    };
    let _guard = catalog::lock(key).await;
    if let Some(cached) = cached_poster(&dir, key) {
        return uri(&cached);
    }
    let data = network::get(src, Asset::Cover, POSTER_LIMIT).await?;
    ensure!(tile_valid(&data), "motion.cover");
    let path = poster_path(&dir, key);
    crate::paths::write_atomic(&path, &data)?;
    schedule_trim();
    uri(&path)
}

fn copy_for_player(
    id: u32,
    src: &Path,
    dir: &Path,
    hash: &str,
    length: u64,
    stop: &CancellationToken,
) -> Result<PathBuf> {
    use super::files::read_video;

    let cancelled = |done| {
        report(id, done, length);
        stop.is_cancelled()
    };
    ensure!(
        hash.len() == 64 && hash.bytes().all(|c| c.is_ascii_hexdigit()),
        "motion.cache"
    );
    let target = dir.join(format!("local-{hash}.mp4"));
    if target
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() == length)
        && read_video(&target, length, std::io::sink(), |done| {
            report(id, done, 2 * length);
            stop.is_cancelled()
        })
        .is_ok_and(|h| h == hash)
    {
        // A cache hit cannot hide an original replaced after import.
        let current = read_video(src, length, std::io::sink(), |done| {
            report(id, length + done, 2 * length);
            stop.is_cancelled()
        })?;
        ensure!(current == hash, "motion.changed");
        return Ok(target);
    }
    ensure!(!stop.is_cancelled(), "motion.closed");
    let mut tmp = tempfile::NamedTempFile::new_in(crate::paths::native_path(dir)?)?;
    let actual = read_video(src, length, &mut tmp, cancelled)?;
    ensure!(actual == hash, "motion.changed");
    ensure!(!stop.is_cancelled(), "motion.closed");
    tmp.persist(crate::paths::native_path(&target)?)?;
    Ok(target)
}

async fn clip(id: u32, name: String, local: String, stop: CancellationToken) -> Result<String> {
    if !local.is_empty() {
        let key = super::files::Key::library(&local)?;
        ensure!(key.name == name, "motion.mismatch");
        let guard = catalog::lock(&local).await;
        return tokio::task::spawn_blocking(move || {
            let _guard = guard;
            let entry = super::files::metadata(&key)?.context("motion.missingLocal")?;
            let path = copy_for_player(
                id,
                &entry.path,
                &catalog::root()?,
                &entry.sha256,
                entry.length,
                &stop,
            )?;
            uri(&path)
        })
        .await?;
    }
    let clip = catalog::detail(&name, false).await?;
    let src = clip.preview;
    ensure!(
        site::media_id(&src, true) == Some(clip.id),
        "motion.noPreview"
    );
    let _guard = catalog::lock(&src).await;
    let path = catalog::root()?.join(format!("clip-{}.mp4", catalog::digest(&src)));
    let cached = path.clone();
    let ready = tokio::task::spawn_blocking(move || {
        cached
            .symlink_metadata()
            .is_ok_and(|meta| meta.is_file() && meta.len() <= mp4::MAX_PREVIEW as u64)
            && mp4::file(&cached).is_ok()
    })
    .await?;
    if !ready {
        network::preview(&src, &path, |received, total| report(id, received, total)).await?;
    }
    uri(&path)
}

pub(super) async fn preview(id: u32, name: String, local: String) -> Result<String> {
    schedule_trim();
    let stop = cancel(id)?;
    tokio::select! {
        biased;
        _=stop.cancelled()=>anyhow::bail!("motion.closed"),
        result=clip(id,name,local,stop.clone())=>result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn cached_posters_can_pass_a_full_transfer_queue_without_starting_another_download()
    -> Result<()> {
        let temp = tempfile::tempdir()?;
        let dir = temp.path();
        let src = "/i/c/364x205/media/10635/winter.3840x2160.jpg";
        let path = poster_path(dir, poster_key(src).unwrap());
        let slots = tokio::sync::Semaphore::new(0);
        let lookup = || remote_poster(dir.to_owned(), src, &slots);
        fs::write(&path, b"partial")?;
        assert!(
            tokio::time::timeout(Duration::from_millis(50), lookup())
                .await
                .is_err()
        );
        image::RgbImage::new(64, 36).save(&path)?;
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(3), lookup()).await??,
            uri(&path)?
        );
        assert_eq!(slots.available_permits(), 0);
        Ok(())
    }

    #[test]
    fn favorites_reuse_only_matching_verified_poster_crops_offline() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let dir = temp.path();
        let listed = "/i/c/364x205/media/10635/winter.3840x2160.jpg";
        let saved = "/i/c/960x540/media/10635/winter.3840x2160.jpg";
        let key = poster_key(saved).unwrap();
        assert_eq!(poster_key(listed), Some(key));
        assert_eq!(poster_key("/media/10635/winter.3840x2160.jpg"), Some(key));
        assert_ne!(poster_key("/media/10636/winter.3840x2160.jpg"), Some(key));
        assert_ne!(poster_key("/media/10635/summer.3840x2160.jpg"), Some(key));
        assert!(poster_key("/i/c/205x364/media/10635/winter.jpg").is_none());
        assert!(poster_key("/media/10635/../winter.jpg").is_none());
        assert!(poster_key("/media/10635/winter.webp").is_none());
        assert!(poster_key("https://example.org/media/10635/winter.jpg").is_none());
        let legacy = poster_path(dir, listed);
        let shared = poster_path(dir, key);
        fs::write(&shared, b"truncated JPEG")?;
        assert!(cached_poster(dir, key).is_none());
        image::RgbImage::new(64, 36).save(&legacy)?;
        assert_eq!(cached_poster(dir, key), Some(legacy.clone()));
        fs::copy(&legacy, &shared)?;
        assert_eq!(cached_poster(dir, key), Some(shared));
        Ok(())
    }

    #[test]
    fn player_cache_rechecks_both_files_and_cancellation() -> Result<()> {
        let root = tempfile::tempdir()?;
        let src = root.path().join("original.mp4");
        let cache = root.path().join("cache");
        fs::create_dir(&cache)?;
        let bytes = vec![0x51; 600_001];
        let changed = vec![0x52; bytes.len()];
        fs::write(&src, &bytes)?;
        let hash = crate::naming::digest(&src)?;
        let stop = CancellationToken::new();
        let play = || copy_for_player(0, &src, &cache, &hash, bytes.len() as u64, &stop);
        let stored = play()?;
        assert_eq!(fs::read(&stored)?, bytes);
        fs::write(&stored, &changed)?;
        assert_eq!(fs::read(play()?)?, bytes);
        fs::write(&src, &changed)?;
        assert!(play().is_err(), "changed source on a cache hit");
        fs::remove_file(&stored)?;
        assert!(play().is_err(), "changed source on a cache miss");
        assert_eq!(fs::read_dir(&cache)?.count(), 0);
        fs::write(&src, &bytes)?;
        // Interrupt an in-flight read between chunks, not just before launch.
        let mut part = Vec::new();
        let calls = std::cell::Cell::new(0);
        let interrupted =
            super::super::files::read_video(&src, bytes.len() as u64, &mut part, |_| {
                calls.set(calls.get() + 1);
                calls.get() > 1
            });
        assert_eq!(interrupted.unwrap_err().to_string(), "motion.closed");
        assert!(!part.is_empty() && part.len() < bytes.len());
        stop.cancel();
        assert!(play().is_err());
        assert_eq!(fs::read_dir(&cache)?.count(), 0);
        assert_eq!(fs::read(&src)?, bytes);
        Ok(())
    }

    #[test]
    fn cancelling_an_old_viewer_does_not_own_the_download() {
        focus(7);
        let first = cancel(7).unwrap();
        report(7, 64, 1024);
        assert_eq!(progress(7), [64, 1024]);
        focus(8);
        assert!(first.is_cancelled());
        assert!(!cancel(8).unwrap().is_cancelled());
        report(7, 1024, 1024);
        assert!(progress(7).is_empty());
        assert_eq!(progress(8), [0, 0]);
        focus(0);
        assert!(cancel(8).is_err());
    }
}

#[cfg(test)]
#[test]
#[ignore = "opt-in live test, isolated profile and public silent landscape only"]
fn official_preview() -> Result<()> {
    ensure!(
        std::env::var_os("BING_WALLPAPER_TEST_PROFILE").is_some(),
        "test profile required"
    );
    crate::runtime()?.block_on(async {
        let now = Instant::now();
        let page = catalog::page("tag:nature", "", 1, true).await?;
        println!(
            "Live Nature page: {} items, {}ms, stale={}",
            page.items.len(),
            now.elapsed().as_millis(),
            page.stale
        );
        ensure!(!page.stale);
        let name = "starlit-landscape";
        let clip = catalog::detail(name, true).await?;
        ensure!(clip.id == 7286 && clip.tracks.len() == 2);
        let cover = thumbnail(name.into(), clip.card.cover).await?;
        println!("Poster saved: {}", cover.starts_with("file:"));
        focus(812);
        let first = Instant::now();
        let src = preview(812, name.into(), String::new()).await?;
        let path = url::Url::parse(&src)?
            .to_file_path()
            .map_err(|_| anyhow::anyhow!("missing file"))?;
        let info = mp4::file(&path)?;
        println!(
            "Preview {} x {} {:?}, {} bytes, {}ms",
            info.width,
            info.height,
            info.codec,
            path.metadata()?.len(),
            first.elapsed().as_millis()
        );
        ensure!(info.width == 960 && info.height == 540);
        let warm = Instant::now();
        ensure!(preview(812, name.into(), String::new()).await? == src);
        println!("Warm {}ms", warm.elapsed().as_millis());
        focus(0);
        Ok(())
    })
}
