use crate::{catalog, paths, region::Source};
use anyhow::{Context, Result, anyhow, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{LazyLock, RwLock};

const SEED: &str = include_str!("../../../../assets/data/windows-spotlight.json");
const HISTORY: &str = include_str!("../../../../assets/data/windows-spotlight-history.json");
// Older clients also consume the remote index and allow only its original three repositories.
const HISTORY_2024: &str =
    include_str!("../../../../assets/data/windows-spotlight-history-2024.json");
const LIVE_NAME: &str = "windows-spotlight.json";
const HISTORY_NAME: &str = "windows-spotlight-history.json";
static INDEX: LazyLock<RwLock<BTreeMap<String, Photo>>> =
    LazyLock::new(|| RwLock::new(local_index()));

fn cached_rows(filename: &str) -> BTreeMap<String, Photo> {
    paths::cache_file()
        .ok()
        .and_then(|p| std::fs::read_to_string(p.with_file_name(filename)).ok())
        .and_then(|text| parse(&text).ok())
        .unwrap_or_default()
}

fn local_index() -> BTreeMap<String, Photo> {
    let mut live = parse(SEED).expect("validated bundled Spotlight index");
    live.extend(cached_rows(LIVE_NAME));
    let mut history = parse(HISTORY).expect("validated bundled Spotlight history");
    history.extend(cached_rows(HISTORY_NAME));
    let captures = parse(HISTORY_2024).expect("validated 2024 Spotlight captures");
    for (id, earlier) in history.into_iter().chain(captures) {
        match live.entry(id) {
            std::collections::btree_map::Entry::Vacant(slot) => {
                slot.insert(earlier);
            }
            std::collections::btree_map::Entry::Occupied(mut slot) => {
                let primary = slot.get_mut();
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
        _ => false,
    }
}

fn allowed_archive_file(url: &url::Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let collections = [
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

fn parse(text: &str) -> Result<BTreeMap<String, Photo>> {
    let data: Index = serde_json::from_str(text)?;
    ensure!(
        data.version == 1 && !data.images.is_empty(),
        "无效的聚焦归档"
    );
    let mut rows = BTreeMap::new();
    for photo in data.images {
        ensure!(
            valid_id(&photo.id)
                && photo.width >= 1920
                && photo.height >= 1080
                && photo.width > photo.height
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
                .any(|prefix| url.path().starts_with(prefix)),
                _ => false,
            },
        "无效的历史来源链接"
    );
    Ok(link)
}

fn thumb_dir() -> Result<std::path::PathBuf> {
    Ok(paths::cache_file()?.with_file_name("spotlight-thumbnails"))
}

pub fn clear_thumbnails() -> Result<()> {
    match std::fs::read_dir(thumb_dir()?) {
        Ok(files) => {
            for file in files {
                let file = file?;
                let path = file.path();
                if file.file_type()?.is_file()
                    && path.extension().is_some_and(|e| e == "jpg")
                    && path
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .is_some_and(valid_id)
                {
                    std::fs::remove_file(path)?;
                }
            }
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

pub async fn thumbnail(id: String) -> Result<String> {
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    static HTTP: LazyLock<Result<reqwest::Client, reqwest::Error>> = LazyLock::new(|| {
        reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(20))
            .redirect(reqwest::redirect::Policy::custom(|step| {
                if step.previous().len() < 5 && allowed(step.url()) {
                    step.follow()
                } else {
                    step.error("无效的聚焦图片重定向")
                }
            }))
            .build()
    });
    let _permit = SLOTS.acquire().await?;
    let photo = entry(&id)?;
    let directory = thumb_dir()?;
    let path = directory.join(format!("{id}.jpg"));
    let uri = |bytes: Vec<u8>| format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes));
    if let Ok(bytes) = std::fs::read(&path)
        && bytes.starts_with(&[0xff, 0xd8])
        && bytes.ends_with(&[0xff, 0xd9])
    {
        return Ok(uri(bytes));
    }
    let client = HTTP.as_ref().map_err(|e| anyhow!("{e}"))?;
    let mut response = client.get(&photo.url).send().await?.error_for_status()?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            bytes.len() + chunk.len() <= 32 * 1024 * 1024,
            "聚焦原图超过大小限制"
        );
        bytes.extend_from_slice(&chunk);
    }
    tokio::task::spawn_blocking(move || {
        ensure!(
            format!("spotlight-{:x}", Sha256::digest(&bytes)) == id,
            "聚焦原图已改变"
        );
        let image = image::load_from_memory_with_format(&bytes, image::ImageFormat::Jpeg)?;
        let mut output = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut output, 82)
            .encode_image(&image.thumbnail(480, 270))?;
        std::fs::create_dir_all(directory)?;
        paths::write_atomic(&path, &output)?;
        Ok(uri(output))
    })
    .await?
}

pub fn append(rows: &mut Vec<serde_json::Value>) -> Result<()> {
    let index = INDEX.read().map_err(|_| anyhow!("聚焦图库不可用"))?;
    let mut sorted: Vec<_> = index.values().collect();
    sorted.sort_by_key(|p| std::cmp::Reverse((p.date, &p.id)));
    rows.extend(sorted.into_iter().map(|p| {
        serde_json::json!({
            "id":p.id, "date":p.date, "headline":p.title, "description":p.description,
            "credit":p.copyright, "thumbnail":p.url, "preview":p.url,
            "dateKind":p.date_kind, "capture":p.capture, "width":p.width, "height":p.height
        })
    }));
    Ok(())
}

pub async fn refresh(client: &reqwest::Client, source: Source) -> Result<()> {
    let live = refresh_file(client, source, LIVE_NAME, "spotlight").await;
    let history = refresh_file(client, source, HISTORY_NAME, "spotlight-history").await;
    if matches!(&live, Ok(true)) || matches!(&history, Ok(true)) {
        let rows = local_index();
        *INDEX.write().map_err(|_| anyhow!("聚焦图库不可用"))? = rows;
        catalog::changed();
    }
    live.and(history).map(|_| ())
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
    if cache.is_file() && (0..4 * 3600).contains(&(now - last)) {
        return Ok(false);
    }
    let url = source
        .archive()
        .replace("zxyongyo-bing-wallpaper.json", filename);
    let incoming = parse(&catalog::text(client, &url).await?)?;
    if crate::region::selected()? != Some(source) {
        return Ok(false);
    }
    let mut merged = cached_rows(filename);
    let changed = incoming.iter().any(|(id, p)| merged.get(id) != Some(p));
    if changed {
        merged.extend(incoming);
        let data = Index {
            version: 1,
            images: merged.values().cloned().collect(),
        };
        paths::write_atomic(&cache, &serde_json::to_vec(&data)?)?;
    }
    paths::write_atomic(&stamp, now.to_string().as_bytes())?;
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
    fn july_2024_captures_survive_legacy_history_and_use_immutable_cache_files() {
        let rows = local_index();
        let uhd_count = rows
            .values()
            .filter(|photo| photo.width >= 3840 && photo.height >= 2160)
            .count();
        assert!(uhd_count >= 121);
        let captures = parse(HISTORY_2024).unwrap();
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
        let rows = parse(SEED).unwrap();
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
        let items = parse(SEED).unwrap();
        let settings = crate::settings::AppSettings {
            download_dir: Some(dir.path().to_owned()),
            ..Default::default()
        };
        crate::runtime().unwrap().block_on(async {
            let history = parse(HISTORY).unwrap();
            let july = parse(HISTORY_2024).unwrap();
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
                let thumb = thumbnail(id.clone()).await.unwrap();
                assert!(thumb.starts_with("data:image/jpeg;base64,"));
                assert_eq!(thumbnail(id.clone()).await.unwrap(), thumb);
            }
        });
    }

    #[test]
    fn history_uses_immutable_originals_with_dated_evidence() {
        let history = parse(HISTORY).unwrap();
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
