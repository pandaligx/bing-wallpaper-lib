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

pub(super) async fn tags() -> Result<Vec<String>> {
    Ok(index(false).await?.tags.clone())
}

pub(super) async fn page(key: &str, query: &str, number: u32, refresh: bool) -> Result<Page> {
    ensure!(
        (1..=2000).contains(&number) && query.len() <= 1024,
        "motion.page"
    );
    if key == "local" {
        let rows = super::files::local()?;
        return Ok(slice(rows.iter(), query, number));
    }
    if key == "saved" {
        let rows = favorites()?;
        return Ok(slice(rows.iter().rev(), query, number));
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
pub(super) fn favorite(card: &Card) -> Result<bool> {
    static MUTATION: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = MUTATION.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = favorites()?;
    let value = if let Some(i) = all.iter().position(|a| a.slug == card.slug) {
        all.remove(i);
        false
    } else {
        let mut copy = card.clone();
        copy.local_key.clear();
        all.push(copy);
        true
    };
    let bytes = serde_json::to_vec(&all)?;
    ensure!(bytes.len() <= 8 * 1024 * 1024, "motion.limit");
    paths::write_atomic(&likes()?, &bytes)?;
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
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
