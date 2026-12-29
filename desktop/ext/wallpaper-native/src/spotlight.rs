use crate::{catalog, paths, region::Source};
use anyhow::{Context, Result, anyhow, ensure};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{LazyLock, RwLock};

const SEED: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/windows-spotlight.json.z"));
const HISTORY: &[u8] = include_bytes!(concat!(
    env!("OUT_DIR"),
    "/windows-spotlight-history.json.z"
));
/// Source eligibility is independent of the user's export size.
pub(crate) fn is_uhd(width: u32, height: u32) -> bool {
    width >= 3840
        && height >= 2160
        && width > height
        && u64::from(width) * u64::from(height) <= 64_000_000
}

fn embedded(bytes: &[u8]) -> Result<BTreeMap<String, Photo>> {
    parse(&paths::unpack(bytes)?)
}

fn bundled(bytes: &[u8]) -> BTreeMap<String, Photo> {
    embedded(bytes).unwrap_or_else(|error| {
        log::error!("Spotlight index: {error}");
        BTreeMap::new()
    })
}

#[cfg(test)]
pub(crate) fn test_archive() -> BTreeMap<String, Photo> {
    let mut rows = BTreeMap::new();
    for data in [SEED, HISTORY] {
        for (id, photo) in embedded(data).unwrap() {
            rows.entry(id).or_insert(photo);
        }
    }
    rows
}

const LIVE_NAME: &str = "windows-spotlight.json";
const HISTORY_NAME: &str = "windows-spotlight-history.json";
static INDEX: LazyLock<RwLock<BTreeMap<String, Photo>>> =
    LazyLock::new(|| RwLock::new(local_index()));

fn cached_rows(filename: &str) -> BTreeMap<String, Photo> {
    paths::cache_file()
        .ok()
        .and_then(|p| {
            use std::io::Read;
            let mut bytes = Vec::new();
            let file = std::fs::File::open(p.with_file_name(filename)).ok()?;
            file.take(32 * 1024 * 1024 + 1)
                .read_to_end(&mut bytes)
                .ok()?;
            if bytes.len() > 32 * 1024 * 1024 {
                return None;
            }
            String::from_utf8(bytes).ok()
        })
        .and_then(|text| parse(&text).ok())
        .unwrap_or_default()
}

fn local_index() -> BTreeMap<String, Photo> {
    let mut live = bundled(SEED);
    merge_rows(&mut live, cached_rows(LIVE_NAME));
    let mut history = bundled(HISTORY);
    merge_rows(&mut history, cached_rows(HISTORY_NAME));
    for (id, earlier) in history {
        match live.entry(id) {
            std::collections::btree_map::Entry::Vacant(slot) => {
                slot.insert(earlier);
            }
            std::collections::btree_map::Entry::Occupied(mut slot) => {
                let primary = slot.get_mut();
                if primary.card.is_none() {
                    primary.card = earlier.card;
                }
                if earlier.date < primary.date {
                    primary.date = earlier.date;
                    primary.date_kind = earlier.date_kind;
                    primary.capture = earlier.capture;
                }
                if primary.title.is_empty() {
                    primary.title = earlier.title;
                }
                if primary.copyright.is_empty() {
                    primary.copyright = earlier.copyright;
                }
            }
        }
    }
    live
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Photo {
    pub id: String,
    pub date: NaiveDate,
    pub(crate) title: String,
    description: String,
    copyright: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_blob: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card: Option<String>,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    date_kind: Option<String>,
    #[serde(default)]
    capture: Option<String>,
    #[serde(default)]
    markets: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct Index {
    version: u32,
    images: Vec<Photo>,
}

pub fn valid_id(id: &str) -> bool {
    id.strip_prefix("spotlight-").is_some_and(|hash| {
        hash.len() == 64
            && hash
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

pub fn allowed(url: &url::Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port_or_known_default() == Some(443)
        && (matches!(
            url.host_str(),
            Some(
                "res.public.onecdn.static.microsoft"
                    | "img-prod-cms-rt-microsoft-com.akamaized.net"
                    | "cdn-dynmedia-1.microsoft.com"
            )
        ) || allowed_github_file(url))
}

fn hex_id(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn allowed_github_file(url: &url::Url) -> bool {
    if url.host_str() != Some("raw.githubusercontent.com")
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return false;
    }
    let Some(rest) = url.path().strip_prefix("/GYGKHD/WinWall-Archiver/") else {
        return false;
    };
    let Some((rev, name)) = rest.split_once("/img/") else {
        return false;
    };
    if !hex_id(rev, 40) || name.len() > 64 || name.contains('/') {
        return false;
    }
    let Some(day) = name.strip_suffix(".jpg") else {
        return false;
    };
    let iso = day
        .replace("%E5%B9%B4", "-")
        .replace("%E6%9C%88", "-")
        .replace("%E6%97%A5", "");
    iso.bytes().all(|c| c.is_ascii_digit() || c == b'-')
        && NaiveDate::parse_from_str(&iso, "%Y-%m-%d").is_ok()
}

fn is_microsoft(url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|u| allowed(&u) && !allowed_github_file(&u))
}

// Preserve the earliest evidence, even when a stale mirror follows a fresh bundle.
// A re-observed Microsoft asset supersedes a third-party URL only for the same SHA.
fn merge_rows(target: &mut BTreeMap<String, Photo>, incoming: BTreeMap<String, Photo>) -> bool {
    let mut changed = false;
    for (id, mut row) in incoming {
        if let Some(old) = target.get(&id) {
            if is_microsoft(&old.url) && !is_microsoft(&row.url) {
                row.url.clone_from(&old.url);
            }
            if row.url == old.url && row.git_blob.is_none() {
                row.git_blob.clone_from(&old.git_blob);
            }
            // A lagging mirror can point at an obsolete page containing HD images.
            if old.card.is_some() {
                row.card.clone_from(&old.card);
            }
            if row.title.trim().is_empty() {
                row.title.clone_from(&old.title);
            }
            if old.date < row.date {
                row.date = old.date;
                row.date_kind.clone_from(&old.date_kind);
                row.capture.clone_from(&old.capture);
            }
        }
        if target.get(&id) != Some(&row) {
            target.insert(id, row);
            changed = true;
        }
    }
    changed
}

fn parse(text: &str) -> Result<BTreeMap<String, Photo>> {
    let data: Index = serde_json::from_str(text)?;
    ensure!(
        data.version == 1 && !data.images.is_empty() && data.images.len() <= 50_000,
        "无效的聚焦归档"
    );
    let mut rows = BTreeMap::new();
    for photo in data.images {
        // A pre-0.3.5 cache or a lagging mirror can contain mostly HD
        // entries. Discard those before resolving retired origins. Do not
        // invalidate the remaining 4K records or rewrite the user's files.
        if photo.width < 3840 || photo.height < 2160 {
            continue;
        }
        ensure!(
            valid_id(&photo.id)
                && photo.git_blob.as_deref().is_none_or(|s| hex_id(s, 40))
                && photo.card.as_deref().is_none_or(|s| hex_id(s, 64))
                && is_uhd(photo.width, photo.height)
                && photo.title.len() <= 16384
                && photo.description.len() <= 16384
                && photo.copyright.len() <= 16384
                && photo.url.len() <= 8192
                && allowed(&url::Url::parse(&photo.url)?),
            "无效的聚焦原图"
        );
        ensure!(
            rows.insert(photo.id.clone(), photo).is_none(),
            "聚焦归档含有重复标识"
        );
    }
    Ok(rows)
}

pub fn entry(id: &str) -> Result<Photo> {
    INDEX
        .read()
        .map_err(|_| anyhow!("聚焦图库不可用"))?
        .get(id)
        .cloned()
        .context("未收录该聚焦图片")
}

pub fn source_page(id: &str) -> Result<String> {
    let photo = entry(id)?;
    let link = photo.capture.context("没有历史来源链接")?;
    let url = url::Url::parse(&link)?;
    ensure!(
        url.scheme() == "https" && url.username().is_empty() && url.password().is_none()
            && url.port_or_known_default() == Some(443)
            && match url.host_str() {
                Some("web.archive.org") => url.path().starts_with("/web/"),
                Some("github.com") => [
                    "/GYGKHD/WinWall-Archiver/blob/",
                    "/brianmwhite/daily-wallpaper/blob/fbf6a924ab5ff786f71d440209a76e242b4b88ea/docs/spotlight-sample.json",
                    "/ORelio/Spotlight-Downloader/blob/40943d253fef905662c975e3454c2356e08f1b3f/SpotlightDownloader/Tests/v4.json",
                    "/yell0wsuit/pyspotlightarchiver/blob/c07a75c4052a5e849661dbe67149eafaefa00ab2/src/pyspotlightarchiver/tests/v4_api.json",
                ].iter().any(|prefix| url.path().starts_with(prefix)),
                _ => false,
            },
        "无效的历史来源链接"
    );
    Ok(link)
}

fn sorted(index: &BTreeMap<String, Photo>) -> Vec<&Photo> {
    let mut rows: Vec<_> = index.values().collect();
    rows.sort_unstable_by_key(|p| std::cmp::Reverse((p.date, &p.id)));
    rows
}

pub fn append(items: &mut impl serde::ser::SerializeSeq<Error = serde_json::Error>) -> Result<()> {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Card<'a> {
        id: &'a str,
        date: NaiveDate,
        headline: &'a str,
        description: &'a str,
        credit: &'a str,
        thumbnail: &'static str,
        preview: &'static str,
        date_kind: Option<&'a str>,
        capture: Option<&'a str>,
        width: u32,
        height: u32,
    }
    let index = INDEX.read().map_err(|_| anyhow!("聚焦图库不可用"))?;
    for photo in sorted(&index) {
        items.serialize_element(&Card {
            id: &photo.id,
            date: photo.date,
            headline: &photo.title,
            description: &photo.description,
            credit: &photo.copyright,
            thumbnail: "",
            preview: "",
            date_kind: photo.date_kind.as_deref(),
            capture: photo.capture.as_deref(),
            width: photo.width,
            height: photo.height,
        })?;
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn legacy_card(p: &Photo) -> serde_json::Value {
    serde_json::json!({
        "id":p.id, "date":p.date, "headline":p.title, "description":p.description,
        "credit":p.copyright, "thumbnail":"", "preview":"",
        "dateKind":p.date_kind, "capture":p.capture, "width":p.width, "height":p.height
    })
}

#[cfg(test)]
pub(crate) fn legacy_append(rows: &mut Vec<serde_json::Value>) {
    rows.extend(sorted(&INDEX.read().unwrap()).into_iter().map(legacy_card));
}

pub async fn refresh(client: &reqwest::Client, source: Source) -> Result<bool> {
    // The two feeds are independent. Publish only a fully validated snapshot, even
    // when the other feed is unavailable. No locks are held across a network wait.
    let (live, history) = tokio::join!(
        refresh_file(client, source, LIVE_NAME, "spotlight"),
        refresh_file(client, source, HISTORY_NAME, "spotlight-history"),
    );
    let mut changed = false;
    let mut problems = Vec::new();
    for (file, result) in [(LIVE_NAME, live), (HISTORY_NAME, history)] {
        match result {
            Ok(wrote) => changed |= wrote,
            Err(e) if e.is::<crate::regional_http::Limited>() => (),
            Err(e) => problems.push(format!("{} {file}：{e:#}", source.name())),
        }
    }
    if changed && crate::region::selected()? == Some(source) {
        let rows = tokio::task::spawn_blocking(local_index).await?;
        let mut index = INDEX.write().map_err(|_| anyhow!("聚焦图库不可用"))?;
        changed = !rows.is_empty() && *index != rows;
        if changed {
            *index = rows;
            catalog::changed();
        }
    }
    if problems.len() == 2 {
        anyhow::bail!("{}", problems.join(" / "));
    }
    for warning in problems {
        crate::diagnostics::record(&warning);
    }
    Ok(changed)
}

fn fresh(now: i64, last: i64) -> bool {
    last > 0 && last <= now && now.saturating_sub(last) < 4 * 3600
}

async fn refresh_file(
    client: &reqwest::Client,
    source: Source,
    filename: &'static str,
    key: &str,
) -> Result<bool> {
    if crate::region::selected()? != Some(source) {
        return Ok(false);
    }
    let cache = paths::cache_file()?.with_file_name(filename);
    let stamp = cache.with_file_name(format!("{key}-{}-fetched-at", source.name()));
    let now = chrono::Utc::now().timestamp();
    let last = crate::regional_http::timestamp(&stamp)?;
    if cache.is_file() && fresh(now, last) {
        return Ok(false);
    }
    let url = source
        .archive()
        .replace("zxyongyo-bing-wallpaper.json", filename);
    let response = catalog::text(client, &url).await?;
    tokio::task::spawn_blocking(move || {
        let incoming = parse(&response)?;
        if crate::region::selected()? != Some(source) {
            return Ok(false);
        }
        let mut merged = cached_rows(filename);
        let changed = merge_rows(&mut merged, incoming);
        if changed {
            let data = Index {
                version: 1,
                images: merged.into_values().collect(),
            };
            paths::write_atomic(&cache, &serde_json::to_vec(&data)?)?;
        }
        // Failure to record the throttle must not hide a committed index.
        if let Err(error) = paths::write_atomic(&stamp, now.to_string().as_bytes()) {
            crate::diagnostics::record(&format!("Spotlight {filename}: {error:#}"));
        }
        Ok(changed)
    })
    .await?
}

fn stored_favorites() -> Result<BTreeSet<String>> {
    let file = paths::favorites_file()?.with_file_name("spotlight-favorites.json");
    match std::fs::read(file) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeSet::new()),
        Err(e) => Err(e.into()),
    }
}

pub fn favorites() -> Result<BTreeSet<String>> {
    let mut saved = stored_favorites()?;
    let index = INDEX.read().map_err(|_| anyhow!("聚焦图库不可用"))?;
    saved.retain(|id| index.contains_key(id));
    Ok(saved)
}

pub fn toggle(id: String) -> Result<()> {
    entry(&id)?;
    let mut saved = stored_favorites()?;
    if !saved.insert(id.clone()) {
        saved.remove(&id);
    }
    paths::write_atomic(
        &paths::favorites_file()?.with_file_name("spotlight-favorites.json"),
        &serde_json::to_vec(&saved)?,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamps_and_compressed_corruption_cannot_panic() {
        assert!(!fresh(1, i64::MIN));
        assert!(!fresh(100, i64::MAX));
        assert!(!fresh(3601 * 4, 1));
        assert!(fresh(101, 100));
        assert!(embedded(b"truncated").is_err());
        assert!(bundled(b"truncated").is_empty());
    }

    #[test]
    fn stale_mirror_does_not_erase_microsoft_url_or_known_preview() {
        let seed = embedded(SEED).unwrap();
        let mut current = seed
            .values()
            .find(|p| is_microsoft(&p.url))
            .unwrap()
            .clone();
        current.card = Some("f".repeat(64));
        let mut other = current.clone();
        other.url = "https://archive.org/download/153-dcjoz-uw/a.jpg".into();
        other.card = None;
        let mut index = BTreeMap::from([(current.id.clone(), current.clone())]);
        assert!(!merge_rows(
            &mut index,
            BTreeMap::from([(other.id.clone(), other)])
        ));
        assert_eq!(index[&current.id], current);
    }

    #[test]
    fn old_caches_and_mixed_feeds_only_admit_uhd_landscapes() {
        let high = embedded(SEED).unwrap().into_values().next().unwrap();
        let mut hd = high.clone();
        hd.width = 1920;
        hd.height = 1080;
        hd.url = "https://archive.org/download/153-dcjoz-uw/a.jpg".into();
        let mixed = serde_json::json!({"version":1,"images":[hd,high]});
        assert_eq!(
            parse(&mixed.to_string())
                .unwrap()
                .into_values()
                .collect::<Vec<_>>(),
            [high]
        );
        let stale = serde_json::json!({"version":1,"images":[hd]});
        assert!(parse(&stale.to_string()).unwrap().is_empty());
        assert!(is_uhd(7680, 4320));
        for (w, h) in [
            (1920, 1080),
            (2560, 1440),
            (3840, 1600),
            (2160, 3840),
            (u32::MAX, u32::MAX - 1),
        ] {
            assert!(!is_uhd(w, h));
        }
        for p in test_archive().values() {
            assert!(is_uhd(p.width, p.height));
            assert!(p.card.is_some());
            if p.capture.is_some() {
                assert_eq!(source_page(&p.id).unwrap(), p.capture.clone().unwrap());
            }
        }
    }

    #[test]
    fn seed_has_independent_ids_and_verified_originals() {
        let rows = embedded(SEED).unwrap();
        assert!(rows.len() > 1);
        assert!(rows.values().all(|r| is_uhd(r.width, r.height)));
        assert!(!valid_id("../../2026-12-03"));
        assert!(!allowed(
            &url::Url::parse("https://example.com/img.jpg").unwrap()
        ));
        assert!(parse(r#"{"version":1,"images":[]}"#).is_err());
    }

    #[test]
    #[ignore = "downloads verified UHD originals from Microsoft and a pinned GitHub commit"]
    fn downloads_and_reuses_a_verified_original() {
        // The preview loader reads the download folder independently of the
        // transfer service. Bundled cards must not depend on either path.
        let profile =
            std::env::var_os("BING_WALLPAPER_TEST_PROFILE").expect("use an empty test profile");
        assert!(cfg!(debug_assertions) && !profile.is_empty());
        let items = embedded(SEED).unwrap();
        let settings = crate::settings::AppSettings::load();
        let dir = settings.effective_download_dir().unwrap();
        assert!(dir.starts_with(profile));
        assert!(dir.read_dir().unwrap().next().is_none());
        crate::runtime().unwrap().block_on(async {
            let history = embedded(HISTORY).unwrap();
            for source in [&items, &history] {
                let entry = source.values().find(|photo| photo.card.is_some()).unwrap();
                let id = &entry.id;
                let get = || {
                    crate::transfer::controlled_download(
                        crate::transfer::ImageSource::Spotlight(entry.clone()),
                        settings.clone(),
                        tokio::sync::watch::channel(crate::queue::State::Running).0,
                    )
                };
                let (path, reused) = get().await.unwrap();
                assert!(!reused && !path.file_name().unwrap().to_string_lossy().contains(id));
                assert_eq!(
                    crate::transfer::validate_image(&path).unwrap(),
                    (entry.width, entry.height)
                );
                assert_eq!(get().await.unwrap(), (path, true));
                let thumb = crate::spotlight_media::show(id.clone(), false)
                    .await
                    .unwrap();
                assert_eq!(thumb, crate::spotlight_media::poster(id).unwrap());
                let preview = crate::spotlight_media::show(id.clone(), true)
                    .await
                    .unwrap();
                let original = url::Url::parse(&preview).unwrap().to_file_path().unwrap();
                let bytes = std::fs::read(original).unwrap();
                assert!(crate::spotlight_media::verified(&bytes, id));
                assert_eq!(
                    crate::spotlight_media::show(id.clone(), false)
                        .await
                        .unwrap(),
                    thumb
                );
            }
        });
    }

    #[test]
    fn history_uses_immutable_originals_with_dated_evidence() {
        let history = embedded(HISTORY).unwrap();
        assert!(history.len() >= 6);
        for photo in history.values() {
            let url = url::Url::parse(&photo.url).unwrap();
            assert!(allowed_github_file(&url));
            let mut parts = url.path().trim_start_matches('/').splitn(3, '/');
            let (owner, repo, original) = (
                parts.next().unwrap(),
                parts.next().unwrap(),
                parts.next().unwrap(),
            );
            let proof = format!("https://github.com/{owner}/{repo}/blob/{original}");
            assert_eq!(photo.capture.as_deref(), Some(proof.as_str()));
            assert_eq!(photo.date_kind.as_deref(), Some("file"));
        }
        let example = history.values().next().unwrap();
        let url = url::Url::parse(&example.url).unwrap();
        let commit = url.path_segments().unwrap().nth(2).unwrap();
        assert!(!allowed(
            &url::Url::parse(&example.url.replace(commit, "main")).unwrap()
        ));
    }
}
