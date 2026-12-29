use super::{
    network::{self, Asset},
    site::{self, Card, Clip, Index, Page},
};
use crate::paths;
use anyhow::{Context, Result, ensure};
use serde::{Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, OnceLock},
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

static ROOT: OnceLock<PathBuf> = OnceLock::new();
static INDEX: Mutex<Option<(Instant, Arc<Index>)>> = Mutex::const_new(None);
const INDEX_TTL: Duration = Duration::from_secs(6 * 3600);
const BATCH: usize = 36;
const SLOT_COUNT: usize = 128;
static REQUESTS: LazyLock<[Mutex<()>; SLOT_COUNT]> =
    LazyLock::new(|| std::array::from_fn(|_| Mutex::new(())));

pub(super) fn configure() {
    if ROOT.get().is_none()
        && let Some(path) = nsh_core::cache_dir()
    {
        let _ = ROOT.set(path.join("motion-media"));
    }
}
pub(super) fn configured_root() -> Option<&'static Path> {
    ROOT.get().map(PathBuf::as_path)
}
pub(super) fn root() -> Result<PathBuf> {
    let dir = match ROOT.get() {
        Some(d) => d.clone(),
        None => paths::cache_file()?.with_file_name("motion-media"),
    };
    fs::create_dir_all(&dir)?;
    ensure!(dir.symlink_metadata()?.is_dir(), "motion.cache");
    Ok(dir)
}
pub(super) fn digest(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))
}
pub(super) async fn lock(resource: &str) -> tokio::sync::MutexGuard<'static, ()> {
    REQUESTS[usize::from(Sha256::digest(resource.as_bytes())[0]) % SLOT_COUNT]
        .lock()
        .await
}

pub(super) fn read(path: &Path, max: usize) -> Option<Vec<u8>> {
    use std::io::Read;
    let info = path.symlink_metadata().ok()?;
    if !info.is_file() || info.len() > max as u64 {
        return None;
    }
    let mut bytes = Vec::with_capacity(info.len() as usize);
    fs::File::open(path)
        .ok()?
        .take(max as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() <= max).then_some(bytes)
}
fn fresh(path: &Path, ttl: Duration) -> bool {
    path.metadata()
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok())
        .is_some_and(|a| a < ttl)
}

async fn parsed<T: Serialize + DeserializeOwned>(
    path: &str,
    ttl: Duration,
    refresh: bool,
    parse: impl FnOnce(&str) -> Result<T>,
) -> Result<(T, bool)> {
    let _guard = lock(path).await;
    let saved = root()?.join(format!("meta-{}.json", digest(path)));
    let prior =
        read(&saved, site::HTML_LIMIT).and_then(|bytes| serde_json::from_slice::<T>(&bytes).ok());
    if !refresh
        && fresh(&saved, ttl)
        && let Some(value) = prior
    {
        return Ok((value, false));
    }
    let fetch = async {
        let bytes = network::get(path, Asset::Page, site::HTML_LIMIT).await?;
        let html = std::str::from_utf8(&bytes)?;
        parse(html)
    };
    match fetch.await {
        Ok(value) => {
            let bytes = serde_json::to_vec(&value)?;
            let _ = paths::write_atomic(&saved, &bytes);
            Ok((value, false))
        }
        Err(e) if !e.to_string().starts_with("motion.missing") && prior.is_some() => {
            Ok((prior.unwrap(), true))
        }
        Err(e) => Err(e),
    }
}
pub(super) async fn detail(name: &str, refresh: bool) -> Result<Clip> {
    let path = site::item_path(name)?;
    let (clip, _) = parsed(&path, Duration::from_secs(12 * 3600), refresh, |s| {
        site::detail(name, s)
    })
    .await?;
    ensure!(
        clip.card.slug == name
            && clip.id > 0
            && !clip.tracks.is_empty()
            && clip
                .tracks
                .iter()
                .all(|t| site::format(&t.format) && site::landscape(t.width, t.height)),
        "motion.noMedia"
    );
    Ok(clip)
}
async fn index(refresh: bool) -> Result<Arc<Index>> {
    let mut state = INDEX.lock().await;
    if !refresh
        && let Some((when, cache)) = state.as_ref()
        && when.elapsed() < INDEX_TTL
    {
        return Ok(cache.clone());
    }
    let file = root()?.join("directory.xml");
    let parse = |bytes: Vec<u8>| {
        tokio::task::spawn_blocking(move || {
            let data = site::sitemap(std::str::from_utf8(&bytes)?)?;
            Ok::<_, anyhow::Error>((data, bytes))
        })
    };
    let mut result = None;
    let cached = read(&file, site::INDEX_LIMIT);
    let fresh_cache = !refresh && fresh(&file, INDEX_TTL);
    if fresh_cache && let Some(bytes) = cached.as_ref() {
        result = parse(bytes.clone()).await?.ok().map(|t| t.0);
    }
    if result.is_none() {
        let remote = async {
            let raw = network::get("/sitemap.xml", Asset::Page, site::INDEX_LIMIT).await?;
            let (data, raw) = parse(raw).await??;
            let _ = paths::write_atomic(&file, &raw);
            Ok::<_, anyhow::Error>(data)
        };
        result = Some(match remote.await {
            Ok(value) => value,
            Err(e) => match cached {
                Some(bytes) => parse(bytes).await??.0,
                None => return Err(e),
            },
        });
    }
    let index = Arc::new(result.context("motion.index")?);
    let _ = paths::write_atomic(
        &root()?.join("directory.count"),
        index.items.len().to_string().as_bytes(),
    );
    *state = Some((Instant::now(), index.clone()));
    Ok(index)
}

fn terms(input: &str) -> Vec<String> {
    input
        .trim()
        .trim_end_matches('/')
        .trim_start_matches(site::ORIGIN)
        .trim_start_matches('/')
        .split([' ', '-', '_'])
        .filter(|s| !s.is_empty())
        .take(12)
        .map(str::to_ascii_lowercase)
        .collect()
}
fn matching(card: &Card, query: &[String]) -> bool {
    if query.is_empty() {
        return true;
    }
    let text = format!("{} {} {}", card.slug, card.title, card.stamp).to_lowercase();
    query.iter().all(|term| text.contains(term))
}
fn slice<'a>(items: impl Iterator<Item = &'a Card>, q: &str, page: u32) -> Page {
    let terms = terms(q);
    let skip = (page as usize - 1) * BATCH;
    let mut list = Vec::new();
    let mut total = 0;
    for card in items.filter(|item| matching(item, &terms)) {
        if total >= skip && list.len() < BATCH {
            list.push(card.clone());
        }
        total += 1;
    }
    Page {
        items: list,
        more: total > skip + BATCH,
        total: Some(total),
        ..Default::default()
    }
}

pub(super) async fn directory_size() -> Result<u32> {
    Ok(index(false).await?.items.len() as u32)
}

pub(super) async fn tags() -> Result<Vec<String>> {
    Ok(index(false).await?.tags.clone())
}

pub(super) async fn page(key: &str, query: &str, number: u32, refresh: bool) -> Result<Page> {
    ensure!(
        (1..=2000).contains(&number) && query.len() <= 1024,
        "motion.page"
    );
    if matches!(key, "local" | "saved") {
        let (is_local, query) = (key == "local", query.to_owned());
        return tokio::task::spawn_blocking(move || {
            let rows = if is_local {
                super::files::local()?
            } else {
                saved_cards()?
            };
            Ok(slice(rows.iter(), &query, number))
        })
        .await?;
    }
    if key == "index" || !query.trim().is_empty() {
        let index = index(refresh).await?;
        let mut result = slice(index.items.iter(), query, number);
        result.directory_size = Some(index.items.len());
        return Ok(result);
    }
    let path = site::page_path(key, number)?;
    let (mut result, stale) = parsed(&path, Duration::from_secs(30 * 60), refresh, |s| {
        site::listing(key, number, s)
    })
    .await?;
    result.stale = stale;
    Ok(result)
}

/// Use the last verified directory without contacting the catalogue on app launch.
/// First-run seed measured with site::sitemap on the 2026-12-28 desktop snapshot.
pub(super) fn directory_count() -> usize {
    root()
        .ok()
        .and_then(|dir| read(&dir.join("directory.count"), 12))
        .and_then(|data| std::str::from_utf8(&data).ok()?.parse::<usize>().ok())
        .filter(|n| (1..=500_000).contains(n))
        .unwrap_or(10_224)
}
pub(super) fn trim_index() {
    if let Ok(mut state) = INDEX.try_lock() {
        *state = None;
    }
}

fn saved_cards() -> Result<Vec<Card>> {
    let mut rows = favorites()?;
    let mut available = std::collections::HashMap::new();
    for row in super::files::local().unwrap_or_default() {
        available.entry(row.slug).or_insert(row.local_key);
    }
    for row in &mut rows {
        if let Some(key) = available.get(&row.slug) {
            row.local_key.clone_from(key);
        } else if !row.slug.starts_with("video:") {
            row.local_key.clear();
        }
    }
    rows.reverse();
    Ok(rows)
}
pub(super) fn saved_count() -> Result<usize> {
    Ok(favorites()?.len())
}

fn likes() -> Result<PathBuf> {
    Ok(paths::app_data_dir()?.join("motion-favorites.json"))
}
fn favorites() -> Result<Vec<Card>> {
    let file = likes()?;
    if !file.try_exists()? {
        return Ok(Vec::new());
    }
    let bytes = read(&file, 8 * 1024 * 1024).context("motion.saved")?;
    Ok(serde_json::from_slice(&bytes)?)
}
pub(super) fn saved(name: &str) -> Result<bool> {
    Ok(favorites()?.iter().any(|a| a.slug == name))
}
fn set_saved(all: &mut Vec<Card>, name: &str, card: Option<Card>) -> Result<bool> {
    if let Some(mut card) = card {
        ensure!(name == card.slug, "motion.mismatch");
        if !name.starts_with("video:") {
            // The exact local encoding may disappear or change later.
            card.local_key.clear();
        }
        if !all.iter().any(|a| a.slug == name) {
            all.push(card);
        }
        Ok(true)
    } else {
        // Removing an offline favorite must work after the file is gone.
        all.retain(|a| a.slug != name);
        Ok(false)
    }
}

pub(super) fn favorite(name: &str, card: Option<Card>) -> Result<bool> {
    static MUTATION: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = MUTATION.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = favorites()?;
    let value = set_saved(&mut all, name, card)?;
    let bytes = serde_json::to_vec(&all)?;
    ensure!(bytes.len() <= 8 * 1024 * 1024, "motion.limit");
    paths::write_atomic(&likes()?, &bytes)?;
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn offline_favorites_are_idempotent_and_keep_imported_identity() {
        let local = format!("video:{}", "c".repeat(64));
        let card = |slug: &str| Card {
            slug: slug.into(),
            local_key: local.clone(),
            ..Default::default()
        };
        let mut all = vec![];
        for _ in 0..2 {
            assert!(set_saved(&mut all, &local, Some(card(&local))).unwrap());
            assert!(set_saved(&mut all, "sky", Some(card("sky"))).unwrap());
        }
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].local_key, local);
        assert!(all[1].local_key.is_empty());
        assert!(set_saved(&mut all, "wrong", Some(card("sky"))).is_err());
        for _ in 0..2 {
            assert!(!set_saved(&mut all, &local, None).unwrap());
        }
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].slug, "sky");
    }

    #[test]
    fn query_by_title_or_url_matches_across_case_without_changing_source() {
        let list = [
            Card {
                slug: "Lake-star".into(),
                ..Default::default()
            },
            Card {
                slug: "cloud".into(),
                ..Default::default()
            },
        ];
        for input in ["star Lake", "https://motionbgs.com/Lake-star", "lake star"] {
            let p = slice(list.iter(), input, 1);
            assert_eq!(p.total, Some(1));
            assert_eq!(p.items[0].slug, "Lake-star");
        }
        assert_eq!(
            slice(list.iter(), "https://motionbgs.com/mobile/lake-star", 1).total,
            Some(0)
        );
    }
}
