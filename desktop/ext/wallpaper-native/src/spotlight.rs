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
// Older clients allow only the first three repositories in the network history.
const HISTORY_2024: &[u8] = include_bytes!(concat!(
    env!("OUT_DIR"),
    "/windows-spotlight-history-2024.json.z"
));

// Keep the original three-repository feed readable by older clients.
const SUPPLEMENT: &[u8] = include_bytes!(concat!(
    env!("OUT_DIR"),
    "/windows-spotlight-supplement.json.z"
));
const DATED_COLLECTION: &str = "win-10-spotlight-2016-to-6-1-2025";
const DATED_ZIP: &str = "Win10_Spotlight 2016 to 6-1-2025.zip";

// Only additional links that were checked and pinned when building the
// supplemental archive may be used. A remote feed cannot expand this list.
fn pinned_url(url: &url::Url) -> bool {
    use sha2::{Digest, Sha256};
    let hashes = include_bytes!(concat!(env!("OUT_DIR"), "/spotlight-links.idx"));
    let digest: [u8; 32] = Sha256::digest(url.as_str().as_bytes()).into();
    hashes.as_chunks::<32>().0.binary_search(&digest).is_ok()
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
    for data in [SEED, HISTORY, HISTORY_2024, SUPPLEMENT] {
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
    let captures = bundled(HISTORY_2024);
    for (id, earlier) in history
        .into_iter()
        .chain(captures)
        .chain(bundled(SUPPLEMENT))
    {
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
    title: String,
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
    portrait: Option<String>,
    portrait_width: Option<u32>,
    portrait_height: Option<u32>,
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
        ) || allowed_archive_file(url)
            || allowed_github_file(url))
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
    let parts: Vec<_> = url.path().trim_start_matches('/').split('/').collect();
    match parts.as_slice() {
        [
            "leeskyler-top",
            "win-spotlight-wallpaper",
            "9262cf1e839d7f65bb38237923958e7b484d47b2",
            "imgs",
            file,
        ] => file
            .strip_suffix(".jpeg.jpeg")
            .is_some_and(|id| hex_id(id, 64)),
        ["liuyal", "SpotLightSaver", rev, y, m, d, file] => {
            hex_id(rev, 40)
                && NaiveDate::parse_from_str(&format!("{y}-{m}-{d}"), "%Y-%m-%d").is_ok()
                && file.strip_suffix(".png").is_some_and(|id| hex_id(id, 64))
        }
        [
            "OsaPL",
            "SpotlightWallpapers",
            rev,
            "Spotlight",
            "Landscape",
            file,
        ]
        | ["leijiancd", "spotlight", rev, "Assets", file] => {
            hex_id(rev, 40) && file.strip_suffix(".jpg").is_some_and(|id| hex_id(id, 64))
        }
        _ => pinned_url(url),
    }
}

fn allowed_archive_file(url: &url::Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    if url.fragment().is_some() {
        return false;
    }
    // The archive redirects direct JPEG links to its per-file extraction
    // service. Accept exactly the selected ZIP and a single hash-named JPEG.
    if host.ends_with(".archive.org") && url.path() == "/view_archive.php" {
        let mut archive = false;
        let mut image = false;
        for (key, value) in url.query_pairs() {
            match key.as_ref() {
                "archive" if !archive => {
                    let Some((prefix, rest)) = value.split_once("/items/") else {
                        return false;
                    };
                    if !prefix
                        .trim_start_matches('/')
                        .bytes()
                        .all(|c| c.is_ascii_digit())
                        || rest != format!("{DATED_COLLECTION}/{DATED_ZIP}")
                    {
                        return false;
                    }
                    archive = true;
                }
                "file" if !image && value.strip_suffix(".jpg").is_some_and(|s| hex_id(s, 32)) => {
                    image = true
                }
                _ => return false,
            }
        }
        return archive && image;
    }
    if host == "archive.org"
        && url
            .path()
            .starts_with("/download/win-10-spotlight-2016-to-6-1-2025/")
    {
        return pinned_url(url);
    }
    let collections = [
        "1496e-9c-1-8f-1b-dcf-4-4f-34-c-39f-6b-843a-36",
        "153-dcjoz-uw",
        "z-save-windows-spotlight-images-as-wallpapers-windows-central",
    ];
    let path = url.path();
    path.to_ascii_lowercase().ends_with(".jpg")
        && collections.iter().any(|item| {
            (host == "archive.org" && path.starts_with(&format!("/download/{item}/")))
                || (host.ends_with(".archive.org") && path.contains(&format!("/items/{item}/")))
        })
}

fn is_microsoft(url: &str) -> bool {
    url::Url::parse(url)
        .is_ok_and(|u| allowed(&u) && !allowed_github_file(&u) && !allowed_archive_file(&u))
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
            if row.card.is_none() {
                row.card.clone_from(&old.card);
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
        ensure!(
            valid_id(&photo.id)
                && photo.git_blob.as_deref().is_none_or(|s| hex_id(s, 40))
                && photo.card.as_deref().is_none_or(|s| hex_id(s, 64))
                && photo.width >= 1920
                && photo.height >= 1080
                && photo.width > photo.height
                && u64::from(photo.width) * u64::from(photo.height) <= 64_000_000
                && photo.title.len() <= 16384
                && photo.description.len() <= 16384
                && photo.copyright.len() <= 16384
                && photo.url.len() <= 8192
                && allowed(&url::Url::parse(&photo.url)?),
            "无效的聚焦原图"
        );
        if let Some(url) = &photo.portrait {
            ensure!(allowed(&url::Url::parse(url)?), "无效的聚焦竖图");
        }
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
        url.scheme() == "https"
            && match url.host_str() {
                Some("archive.org") => url.path().starts_with("/details/"),
                Some("web.archive.org") => url.path().starts_with("/web/"),
                Some("github.com") => [
                    "/leeskyler-top/win-spotlight-wallpaper/blob/9262cf1e839d7f65bb38237923958e7b484d47b2/imgs/",
                    "/liuyal/SpotLightSaver/blob/",
                    "/OsaPL/SpotlightWallpapers/blob/",
                    "/leijiancd/spotlight/blob/",
                    "/tugudush/windows-spotlight/blob/",
                    "/ttom921/WindowsSpotlight/blob/",
                    "/ORelio/Spotlight-Downloader/blob/40943d253fef905662c975e3454c2356e08f1b3f/SpotlightDownloader/Tests/v4.json",
                    "/yell0wsuit/pyspotlightarchiver/blob/c07a75c4052a5e849661dbe67149eafaefa00ab2/src/pyspotlightarchiver/tests/v4_api.json",
                ]
                .iter()
                .any(|prefix| url.path().starts_with(prefix)) || pinned_url(&url),
                Some("windows10spotlight.com") => pinned_url(&url),
                _ => false,
            },
        "无效的历史来源链接"
    );
    Ok(link)
}

pub fn append(rows: &mut Vec<serde_json::Value>) -> Result<()> {
    let index = INDEX.read().map_err(|_| anyhow!("聚焦图库不可用"))?;
    let mut sorted: Vec<_> = index.values().collect();
    sorted.sort_by_key(|p| std::cmp::Reverse((p.date, &p.id)));
    rows.extend(sorted.into_iter().map(|p| {
        serde_json::json!({
            "id":p.id, "date":p.date, "headline":p.title, "description":p.description,
            "credit":p.copyright, "thumbnail":"", "preview":"",
            "dateKind":p.date_kind, "capture":p.capture, "width":p.width, "height":p.height
        })
    }));
    Ok(())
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
    filename: &str,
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
    let incoming = tokio::task::spawn_blocking(move || parse(&response)).await??;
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
    // Failure to record the throttle must not hide a successfully committed index.
    if let Err(error) = paths::write_atomic(&stamp, now.to_string().as_bytes()) {
        crate::diagnostics::record(&format!("Spotlight {key}: {error:#}"));
    }
    Ok(changed)
}

pub fn favorites() -> Result<BTreeSet<String>> {
    let file = paths::favorites_file()?.with_file_name("spotlight-favorites.json");
    match std::fs::read(file) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeSet::new()),
        Err(e) => Err(e.into()),
    }
}

pub fn toggle(id: String) -> Result<()> {
    entry(&id)?;
    let mut saved = favorites()?;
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
    fn july_2024_captures_survive_legacy_history_and_use_immutable_cache_files() {
        let rows = local_index();
        let uhd_count = rows
            .values()
            .filter(|photo| photo.width >= 3840 && photo.height >= 2160)
            .count();
        assert!(uhd_count >= 121);
        let captures = embedded(HISTORY_2024).unwrap();
        assert_eq!(captures.len(), 6);
        for (id, photo) in captures {
            assert_eq!(
                rows[&id].date,
                NaiveDate::from_ymd_opt(2024, 7, 30).unwrap()
            );
            assert_eq!((photo.width, photo.height), (1920, 1080));
            let url = url::Url::parse(&photo.url).unwrap();
            assert!(allowed_github_file(&url));
            let mutable = photo
                .url
                .replace("9262cf1e839d7f65bb38237923958e7b484d47b2", "main");
            assert!(!allowed_github_file(&url::Url::parse(&mutable).unwrap()));
            assert_eq!(source_page(&id).unwrap(), photo.capture.unwrap());
        }
    }
    #[test]
    fn seed_has_independent_ids_and_verified_originals() {
        let rows = embedded(SEED).unwrap();
        assert!(rows.len() > 1);
        assert!(rows.values().all(|r| r.width >= 1920 && r.height >= 1080));
        assert!(!valid_id("../../2026-12-03"));
        assert!(!allowed(
            &url::Url::parse("https://example.com/img.jpg").unwrap()
        ));
        assert!(parse(r#"{"version":1,"images":[]}"#).is_err());
    }

    #[test]
    #[ignore = "downloads originals from Microsoft, Internet Archive and a pinned GitHub file"]
    fn downloads_and_reuses_a_verified_original() {
        let dir = tempfile::tempdir().unwrap();
        let items = embedded(SEED).unwrap();
        let settings = crate::settings::AppSettings {
            download_dir: Some(dir.path().to_owned()),
            ..Default::default()
        };
        crate::runtime().unwrap().block_on(async {
            let history = embedded(HISTORY).unwrap();
            let july = embedded(HISTORY_2024).unwrap();
            for entry in [
                items
                    .values()
                    .find(|p| p.url.contains("microsoft"))
                    .unwrap(),
                items
                    .values()
                    .find(|p| p.url.starts_with("https://archive.org/"))
                    .unwrap(),
                history
                    .values()
                    .find(|p| p.url.contains("/liuyal/") && !items.contains_key(&p.id))
                    .unwrap(),
                july.values().next().unwrap(),
            ] {
                let id = &entry.id;
                let get = || {
                    crate::transfer::controlled_download(
                        crate::transfer::ImageSource::Spotlight(entry.clone()),
                        settings.clone(),
                        tokio::sync::watch::channel(crate::queue::State::Running).0,
                    )
                };
                let (path, reused) = get().await.unwrap();
                assert!(!reused && path.file_name().unwrap().to_string_lossy().contains(id));
                assert_eq!(
                    crate::transfer::validate_image(&path).unwrap(),
                    (entry.width, entry.height)
                );
                assert_eq!(get().await.unwrap(), (path, true));
                let thumb = crate::spotlight_media::show(id.clone(), false)
                    .await
                    .unwrap();
                let path = url::Url::parse(&thumb).unwrap().to_file_path().unwrap();
                assert!(image::image_dimensions(path).unwrap().0 <= 480);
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
    #[ignore = "checks public JPEG redirects and a pinned 4K download with a disposable profile"]
    fn downloads_archived_and_uhd_supplement() {
        let output = tempfile::tempdir().unwrap();
        let settings = crate::settings::AppSettings {
            download_dir: Some(output.path().to_owned()),
            ..Default::default()
        };
        let index = embedded(SUPPLEMENT).unwrap();
        crate::runtime().unwrap().block_on(async {
            for pattern in [
                DATED_COLLECTION,
                "1496e-9c-1-8f",
                "GYGKHD",
                "enderson1941",
                "microsoft",
            ] {
                let photo = index.values().find(|p| p.url.contains(pattern)).unwrap();
                println!(
                    "checking {pattern} {} {}x{}",
                    photo.date, photo.width, photo.height
                );
                let (path, reused) = crate::transfer::controlled_download(
                    crate::transfer::ImageSource::Spotlight(photo.clone()),
                    settings.clone(),
                    tokio::sync::watch::channel(crate::queue::State::Running).0,
                )
                .await
                .unwrap();
                assert!(!reused);
                assert_eq!(
                    crate::transfer::validate_image(&path).unwrap(),
                    (photo.width, photo.height)
                );
                assert_eq!(
                    format!(
                        "spotlight-{:x}",
                        <sha2::Sha256 as sha2::Digest>::digest(std::fs::read(&path).unwrap())
                    ),
                    photo.id
                );
            }
        });
    }

    #[test]
    fn collection_redirects_are_limited_to_verified_jpegs() {
        let file = format!("{}.jpg", "2".repeat(32));
        let uri = format!(
            "https://ia803203.us.archive.org/view_archive.php?archive=/28/items/{DATED_COLLECTION}/Win10_Spotlight%202016%20to%206-1-2025.zip&file={file}"
        );
        assert!(allowed(&url::Url::parse(&uri).unwrap()));
        for other in [
            uri.replace(DATED_COLLECTION, "other"),
            uri.replace(&file, "../image.jpg"),
            uri.replace("ia803203.us.archive.org", "untrusted.example"),
            format!("{uri}&file={file}"),
        ] {
            assert!(!allowed(&url::Url::parse(&other).unwrap()), "{other}");
        }
    }

    #[test]
    fn supplemental_archive_has_visible_cards_and_matching_source_pages() {
        let rows = embedded(SUPPLEMENT).unwrap();
        assert!(rows.len() >= 500);
        for photo in rows.values() {
            assert!(photo.card.is_some());
            assert!(photo.capture.is_some());
            assert!(source_page(&photo.id).is_ok(), "{}", photo.url);
        }
    }

    #[test]
    fn history_uses_immutable_originals_with_dated_evidence() {
        let history = embedded(HISTORY).unwrap();
        assert!(history.len() >= 1425);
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
            assert_eq!(photo.date_kind.as_deref(), Some("observed"));
        }
        let example = history.values().next().unwrap();
        let url = url::Url::parse(&example.url).unwrap();
        let commit = url.path_segments().unwrap().nth(2).unwrap();
        assert!(!allowed(
            &url::Url::parse(&example.url.replace(commit, "main")).unwrap()
        ));
    }
}
