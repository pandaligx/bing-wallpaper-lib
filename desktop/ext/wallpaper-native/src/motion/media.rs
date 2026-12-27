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

static VIEWER: Mutex<Option<(u32, CancellationToken)>> = Mutex::new(None);
static TRIM: Mutex<Option<Instant>> = Mutex::new(None);
static TILE_LIMIT: LazyLock<tokio::sync::Semaphore> =
    LazyLock::new(|| tokio::sync::Semaphore::new(5));

pub(super) fn focus(id: u32) {
    let mut active = VIEWER.lock().unwrap_or_else(|e| e.into_inner());
    #[cfg(windows)]
    bwl_motion_runtime::clear_preview();
    if let Some((_, previous)) = active.take() {
        previous.cancel();
    }
    if id != 0 {
        *active = Some((id, CancellationToken::new()));
    }
}
#[cfg(windows)]
pub(super) fn bind(id: u32, src: &str) -> Result<()> {
    let guard = VIEWER.lock().unwrap_or_else(|e| e.into_inner());
    ensure!(
        guard.as_ref().is_some_and(|(n, _)| *n == id),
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
        .filter(|(n, _)| *n == id)
        .map(|(_, token)| token.clone())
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

pub(super) async fn thumbnail(name: String, cover: String) -> Result<String> {
    const LIMIT: usize = 3 * 1024 * 1024;
    ensure!(site::slug(&name), "motion.slug");
    let _permit = TILE_LIMIT.acquire().await?;
    let src = if cover.is_empty() {
        catalog::detail(&name, false).await?.card.cover
    } else {
        cover
    };
    ensure!(
        site::media_id(&src, false).is_some() && src.ends_with(".jpg"),
        "motion.cover"
    );
    let _guard = catalog::lock(&src).await;
    let path = catalog::root()?.join(format!("thumb-{}.jpg", catalog::digest(&src)));
    if !catalog::read(&path, LIMIT).is_some_and(|data| tile_valid(&data)) {
        let data = network::get(&src, Asset::Cover, LIMIT).await?;
        ensure!(tile_valid(&data), "motion.cover");
        crate::paths::write_atomic(&path, &data)?;
    }
    schedule_trim();
    uri(&path)
}

fn copy_for_player(src: &Path, dir: &Path, hash: &str) -> Result<PathBuf> {
    ensure!(
        hash.len() == 64 && hash.bytes().all(|c| c.is_ascii_hexdigit()),
        "motion.cache"
    );
    let target = dir.join(format!("local-{hash}.mp4"));
    if target.symlink_metadata().is_ok_and(|m| m.is_file())
        && crate::naming::digest(&target).is_ok_and(|h| h == hash)
    {
        return Ok(target);
    }
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    std::io::copy(&mut fs::File::open(src)?, &mut tmp)?;
    ensure!(crate::naming::digest(tmp.path())? == hash, "motion.changed");
    tmp.persist(&target)?;
    Ok(target)
}

async fn clip(name: String, local: String) -> Result<String> {
    if !local.is_empty() {
        let key = super::files::Key::parse(&local)?;
        ensure!(key.name == name, "motion.mismatch");
        return tokio::task::spawn_blocking(move || {
            let entry = super::files::find(&key)?.context("motion.missingLocal")?;
            let path = copy_for_player(&entry.path, &catalog::root()?, &entry.sha256)?;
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
    if mp4::file(&path).is_err() {
        let data = network::get(&src, Asset::Preview, mp4::MAX_PREVIEW).await?;
        mp4::preview(&data)?;
        crate::paths::write_atomic(&path, &data)?;
    }
    uri(&path)
}

pub(super) async fn preview(id: u32, name: String, local: String) -> Result<String> {
    schedule_trim();
    let stop = cancel(id)?;
    tokio::select! {
        biased;
        _=stop.cancelled()=>anyhow::bail!("motion.closed"),
        result=clip(name,local)=>result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancelling_an_old_viewer_does_not_own_the_download() {
        focus(7);
        let first = cancel(7).unwrap();
        focus(8);
        assert!(first.is_cancelled());
        assert!(!cancel(8).unwrap().is_cancelled());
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
