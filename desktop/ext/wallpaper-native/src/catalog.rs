use crate::{archive, model::WallpaperEntry, paths, region::Source};
use anyhow::{Context, Result, anyhow, ensure};
use sha2::{Digest, Sha256};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{LazyLock, RwLock};
use std::{fs, io::ErrorKind, path::Path};

static CATALOG: LazyLock<RwLock<Vec<WallpaperEntry>>> =
    LazyLock::new(|| RwLock::new(archive::local_entries()));
static REVISION: AtomicU32 = AtomicU32::new(0);

pub fn revision() -> u32 {
    REVISION.load(Ordering::Acquire)
}

pub fn changed() {
    REVISION.fetch_add(1, Ordering::Release);
}

pub fn entry(date: &str) -> Result<WallpaperEntry> {
    let date: chrono::NaiveDate = date.parse()?;
    let entries = CATALOG.read().map_err(|_| anyhow!("壁纸库不可用"))?;
    let index = entries
        .binary_search_by(|item| date.cmp(&item.date))
        .map_err(|_| anyhow!("该日期不存在"))?;
    Ok(entries[index].clone())
}

/// Encode the native-to-TSX payload once, borrowing titles from the index.
/// Avoid allocating a JSON object and a map of owned keys per photograph.
pub fn list() -> Result<String> {
    use serde::{Serialize, Serializer, ser::SerializeSeq};

    #[derive(Serialize)]
    struct Card<'a> {
        date: chrono::NaiveDate,
        headline: Option<&'a str>,
        description: &'a str,
        thumbnail: String,
        preview: String,
    }
    let entries = CATALOG.read().map_err(|_| anyhow!("壁纸库不可用"))?;
    let mut bytes = Vec::with_capacity(entries.len().saturating_mul(512));
    let mut writer = serde_json::Serializer::new(&mut bytes);
    let mut items = writer.serialize_seq(None)?;
    for entry in entries.iter() {
        items.serialize_element(&Card {
            date: entry.date,
            headline: entry.headline.as_deref(),
            description: &entry.title,
            thumbnail: entry.thumbnail_url(),
            preview: entry.preview_url(),
        })?;
    }
    drop(entries);
    crate::spotlight::append(&mut items)?;
    items.end()?;
    Ok(String::from_utf8(bytes)?)
}

// Raw and Contents serve the same file and branch. Only our three public
// archives can take this route. Bing and GitCode keep their own policies.
fn github_contents(url: &str) -> Option<String> {
    let (prefix, bing) = Source::GitHub.archive().rsplit_once('/')?;
    let filename = url.strip_prefix(prefix)?.strip_prefix('/')?;
    if filename != bing
        && !matches!(
            filename,
            "windows-spotlight.json" | "windows-spotlight-history.json"
        )
    {
        return None;
    }
    Some(format!(
        "https://api.github.com/repos/pandaligx/bing-wallpaper-lib/contents/assets/data/{filename}?ref=main"
    ))
}

async fn github_text(
    client: &reqwest::Client,
    url: &str,
    backup: &str,
    still_selected: impl FnOnce() -> bool,
) -> Result<String> {
    use reqwest::{StatusCode, header};

    let first = match client.get(url).send().await {
        Ok(response) => {
            if let Some(delay) = response.headers().get(header::RETRY_AFTER) {
                // A busy Raw edge may explicitly allow a short retry. Never
                // fall through a rate limit or sleep for a whole archive cycle.
                let seconds = delay
                    .to_str()
                    .ok()
                    .and_then(|s| s.trim().parse::<u64>().ok());
                if response.status() != StatusCode::SERVICE_UNAVAILABLE
                    || !matches!(seconds, Some(0..=3))
                {
                    return read_archive(
                        response.error_for_status().context("GitHub 要求稍后重试")?,
                    )
                    .await;
                }
                tokio::time::sleep(std::time::Duration::from_secs(seconds.unwrap_or_default()))
                    .await;
            }
            match response.error_for_status() {
                Ok(response) => read_archive(response).await,
                Err(error) => Err(error.into()),
            }
        }
        Err(error) => Err(error.into()),
    };
    let failure = match first {
        Ok(contents) => return Ok(contents),
        Err(error) => error,
    };
    let transient = failure.downcast_ref::<reqwest::Error>().is_some_and(|err| {
        err.is_connect()
            || err.is_timeout()
            || err.is_body()
            || err.is_decode()
            || matches!(
                err.status(),
                Some(
                    StatusCode::BAD_GATEWAY
                        | StatusCode::SERVICE_UNAVAILABLE
                        | StatusCode::GATEWAY_TIMEOUT
                )
            )
    });
    if !transient || !still_selected() {
        return Err(failure);
    }
    github_backup(client, backup)
        .await
        .with_context(|| format!("GitHub Raw {failure:#}，Contents 重试失败"))
}

async fn github_backup(client: &reqwest::Client, url: &str) -> Result<String> {
    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/vnd.github.raw+json")
        .send()
        .await?
        .error_for_status()?;
    read_archive(response).await
}

pub(crate) async fn text(client: &reqwest::Client, url: &str) -> Result<String> {
    if let Some(backup) = github_contents(url) {
        // Cold-start requests for Bing, Spotlight and history share one pool.
        // Serialize them to avoid opening three connections to a busy Raw edge.
        static RAW: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let _guard = RAW.lock().await;
        let selected = || matches!(crate::region::selected(), Ok(Some(Source::GitHub)));
        ensure!(selected(), "归档来源已切换");
        return github_text(client, url, &backup, selected).await;
    }
    let response = crate::regional_http::get(client, reqwest::Url::parse(url)?).await?;
    read_archive(response).await
}

async fn read_archive(mut response: reqwest::Response) -> Result<String> {
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            data.len() + chunk.len() <= 32 * 1024 * 1024,
            "归档超过大小限制"
        );
        data.extend_from_slice(&chunk);
    }
    String::from_utf8(data).context("归档不是 UTF-8")
}

// Only remember the small official window and the digest of the file we
// actually committed in this process. A task or a legacy client may replace
// the archive between checks, including with the same length and timestamp.
struct BingRefresh {
    source: Source,
    recent: Vec<WallpaperEntry>,
    cache_sha256: String,
}

impl BingRefresh {
    fn unchanged(&self, source: Source, recent: &[WallpaperEntry], cache: &Path) -> bool {
        self.source == source
            && !recent.is_empty()
            && self.recent == recent
            && crate::naming::digest(cache).is_ok_and(|hash| hash == self.cache_sha256)
    }
}

pub async fn refresh(source: Source) -> Result<String> {
    static REFRESH: tokio::sync::Mutex<Option<BingRefresh>> = tokio::sync::Mutex::const_new(None);
    let mut last = REFRESH.lock().await;
    if crate::region::selected()? != Some(source) {
        return Ok(String::new());
    }
    let client = reqwest::Client::builder()
        .user_agent("BingWallpaperLib/0.3")
        .timeout(std::time::Duration::from_secs(18))
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            let bing = |url: &reqwest::Url| {
                url.scheme() == "https"
                    && url
                        .host_str()
                        .is_some_and(|h| h == "bing.com" || h.ends_with(".bing.com"))
            };
            let permitted = match attempt.previous().first() {
                Some(first) if bing(first) => bing(attempt.url()),
                _ => crate::release::allowed(source, attempt.url()),
            };
            if permitted && attempt.previous().len() < 8 {
                attempt.follow()
            } else {
                attempt.error("归档重定向不属于所选来源")
            }
        }))
        .build()?;
    let cache = paths::cache_file()?;
    let timestamp = cache.with_file_name(format!("archive-{}-fetched-at", source.name()));
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(cache.with_file_name("archive-refresh.lock"))?;
    match fs2::FileExt::try_lock_exclusive(&lock) {
        Ok(()) => {}
        Err(e) if e.raw_os_error() == fs2::lock_contended_error().raw_os_error() => {
            return Ok(String::new());
        }
        Err(e) => return Err(e.into()),
    }
    // The project archive updates every four hours. Bing's recent window
    // continues on its own half-hour cadence.
    let now = chrono::Utc::now().timestamp();
    let fetched_at = crate::regional_http::timestamp(&timestamp)?;
    let due = !cache.is_file() || fetched_at > now || now.saturating_sub(fetched_at) >= 4 * 3600;
    let (remote, spotlight) = tokio::join!(
        async {
            if due {
                Some(text(&client, source.archive()).await)
            } else {
                None
            }
        },
        crate::spotlight::refresh(&client, source),
    );
    let mut archive_rows = Vec::new();
    let mut errors = Vec::new();
    let spotlight_changed = spotlight.unwrap_or_else(|e| {
        crate::diagnostics::record(&format!("{} 聚焦归档：{e:#}", source.name()));
        false
    });
    match remote {
        Some(Ok(json)) => {
            let data = archive::parse_zxyongyo_archive(&json);
            if !data.is_empty() {
                archive_rows = data;
            } else {
                errors.push(format!("{} 归档为空", source.name()));
            }
        }
        Some(Err(e)) if e.is::<crate::regional_http::Limited>() => {}
        Some(Err(e)) => errors.push(format!("{} 归档：{e}", source.name())),
        None => {}
    }
    let mut recent = Vec::new();
    for host in ["cn.bing.com", "www.bing.com"] {
        for idx in [0, 8] {
            let url = format!(
                "https://{host}/HPImageArchive.aspx?format=js&idx={idx}&n=8&mkt=zh-CN&cc=cn"
            );
            match text(&client, &url)
                .await
                .and_then(|s| archive::parse_bing_window(&s))
            {
                Ok(rows) => recent.extend(rows),
                Err(e) => errors.push(format!("{host} 最近记录：{e}")),
            }
        }
        if !recent.is_empty() {
            break;
        }
    }
    let fetched_archive = !archive_rows.is_empty();
    if !fetched_archive && recent.is_empty() {
        ensure!(spotlight_changed, "{}", errors.join(" / "));
        return Ok(errors.join(" / "));
    }
    // Poll at the usual cadence. On an unchanged half-hour check we can
    // skip the multi-thousand-row parse, merge, backup check and rewrite.
    // The independent Spotlight refresh has already published any changes.
    if !due
        && last
            .as_ref()
            .is_some_and(|prior| prior.unchanged(source, &recent, &cache))
    {
        return Ok(errors.join(" / "));
    }
    let mut entries = archive::local_entries();
    if fetched_archive {
        entries = archive::merge_entries_prefer_primary(archive_rows, entries);
    }
    if !recent.is_empty() {
        entries = archive::merge_entries_prefer_primary(recent.clone(), entries);
    }
    let entries = archive::apply_bundled_corrections(entries);
    if crate::region::selected()? != Some(source) {
        return Ok(String::new());
    }
    let (backup, cache_sha256) = save_cache(&cache, &entries)?;
    if let Some(backup) = backup {
        errors.push(format!("已保留无法解析的原归档：{backup}"));
    }
    if fetched_archive {
        paths::write_atomic(&timestamp, now.to_string().as_bytes())?;
    }
    let mut current = CATALOG.write().map_err(|_| anyhow!("壁纸库不可用"))?;
    if *current != entries {
        *current = entries;
        REVISION.fetch_add(1, Ordering::Release);
    }
    *last = Some(BingRefresh {
        source,
        recent,
        cache_sha256,
    });
    Ok(errors.join(" / "))
}

fn save_cache(path: &Path, entries: &[WallpaperEntry]) -> Result<(Option<String>, String)> {
    let mut backup = None;
    match fs::read(path) {
        Ok(bytes) if serde_json::from_slice::<Vec<WallpaperEntry>>(&bytes).is_err() => {
            let hash = Sha256::digest(&bytes);
            let name = format!("wallpapers_cache.invalid-{hash:x}.json");
            let recovery = path.with_file_name(&name);
            paths::write_atomic(&recovery, &bytes).context("保留损坏的旧归档失败")?;
            backup = Some(name);
        }
        Err(e) if e.kind() != ErrorKind::NotFound => return Err(e).context("读取原归档失败"),
        _ => {}
    }
    let bytes = serde_json::to_vec(entries)?;
    paths::write_atomic(path, &bytes)?;
    Ok((backup, format!("{:x}", Sha256::digest(&bytes))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_project_archives_can_use_the_github_api() {
        let primary = Source::GitHub.archive();
        for name in [
            "zxyongyo-bing-wallpaper.json",
            "windows-spotlight.json",
            "windows-spotlight-history.json",
        ] {
            let url = primary.replace("zxyongyo-bing-wallpaper.json", name);
            let backup = github_contents(&url).unwrap();
            assert_eq!(
                backup,
                format!(
                    "https://api.github.com/repos/pandaligx/bing-wallpaper-lib/contents/assets/data/{name}?ref=main"
                )
            );
            let url = reqwest::Url::parse(&backup).unwrap();
            assert!(crate::release::allowed(Source::GitHub, &url));
            assert!(!crate::release::allowed(Source::GitCode, &url));
        }
        for url in [
            Source::GitCode.archive().to_owned(),
            format!("{primary}?file=foo"),
            primary.replace("/main/", "/dev/"),
            primary.replace("zxyongyo-bing-wallpaper", "other"),
        ] {
            assert!(github_contents(&url).is_none());
        }
    }

    #[test]
    fn github_503_uses_raw_contents_once_and_honors_throttles_and_region_changes() {
        use std::io::{BufRead, BufReader, Write};
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let site = format!("http://{}", server.local_addr().unwrap());
        let serve = std::thread::spawn(move || {
            for status in [
                "503 Backend.max_conn reached",
                "200 OK",
                "503 Busy\r\nRetry-After: 0",
                "200 OK",
                "429 Too Many Requests",
                "503 Busy\r\nRetry-After: 60",
                "503 Unavailable",
                "404 Not Found",
            ] {
                let mut socket = server.accept().unwrap().0;
                let mut headers = String::new();
                for line in BufReader::new(&socket).lines() {
                    let line = line.unwrap();
                    if line.is_empty() {
                        break;
                    }
                    headers.push_str(&line.to_ascii_lowercase());
                }
                if status == "200 OK" {
                    assert!(headers.starts_with("get /contents "));
                    assert!(headers.contains("accept: application/vnd.github.raw+json"));
                } else {
                    assert!(headers.starts_with("get /raw "));
                }
                write!(
                    socket,
                    "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: 2\r\n\r\n[]"
                )
                .unwrap();
            }
        });
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let client = reqwest::Client::builder()
                .no_proxy()
                .timeout(std::time::Duration::from_secs(2))
                .build()
                .unwrap();
            let raw = format!("{site}/raw");
            let api = format!("{site}/contents");
            for _ in 0..2 {
                assert_eq!(
                    github_text(&client, &raw, &api, || true).await.unwrap(),
                    "[]"
                );
            }
            for selected in [true, true, false, true] {
                assert!(github_text(&client, &raw, &api, || selected).await.is_err());
            }
        });
        serve.join().unwrap();
    }

    #[test]
    #[ignore = "Live GitHub Contents API"]
    fn github_public_archive_backup() {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let client = reqwest::Client::builder()
                .user_agent("BingWallpaperLib/0.3")
                .timeout(std::time::Duration::from_secs(18))
                .build()
                .unwrap();
            for name in [
                "zxyongyo-bing-wallpaper.json",
                "windows-spotlight.json",
                "windows-spotlight-history.json",
            ] {
                let raw = Source::GitHub
                    .archive()
                    .replace("zxyongyo-bing-wallpaper.json", name);
                let api = github_contents(&raw).unwrap();
                let text = github_backup(&client, &api).await.unwrap();
                let json: serde_json::Value = serde_json::from_str(&text).unwrap();
                if name.starts_with("windows-") {
                    assert!(!json["images"].as_array().unwrap().is_empty());
                } else {
                    assert!(!archive::parse_zxyongyo_archive(&text).is_empty());
                }
                println!("{name} · {} bytes · parsed", text.len());
            }
        });
    }

    #[test]
    fn direct_catalog_encoding_preserves_bing_and_independent_same_day_photos() {
        let list: Vec<serde_json::Value> = serde_json::from_str(&list().unwrap()).unwrap();
        let bing = CATALOG.read().unwrap();
        for (card, p) in list.iter().zip(bing.iter()) {
            assert_eq!(
                card,
                &serde_json::json!({
                    "date":p.date,"headline":p.headline,"description":p.title,
                    "thumbnail":p.thumbnail_url(),"preview":p.preview_url()
                })
            );
        }
        let photos = &list[bing.len()..];
        assert!(photos.len() >= 447);
        let ids: std::collections::BTreeSet<_> =
            photos.iter().map(|p| p["id"].as_str().unwrap()).collect();
        assert_eq!(ids.len(), photos.len());
        assert!(photos.iter().any(|p| p["date"] == "2026-12-11"));
        assert!(
            photos
                .windows(2)
                .any(|pair| pair[0]["date"] == pair[1]["date"])
        );
        assert!(
            photos
                .windows(2)
                .all(|pair| pair[0]["date"].as_str() >= pair[1]["date"].as_str())
        );
        for card in photos {
            let p = crate::spotlight::entry(card["id"].as_str().unwrap()).unwrap();
            assert!(crate::spotlight::is_uhd(p.width, p.height));
            assert_eq!(card, &crate::spotlight::legacy_card(&p));
        }
    }

    #[test]
    #[ignore = "wall clock timings with a fixed local catalogue in a disposable profile"]
    fn catalog_encode_comparison() {
        use std::{hint::black_box, time::Instant};
        fn old() -> String {
            let table = CATALOG.read().unwrap();
            let mut rows: Vec<_> = table
                .iter()
                .map(|p| {
                    serde_json::json!({
                        "date":p.date,"headline":p.headline,"description":p.title,
                        "thumbnail":p.thumbnail_url(),"preview":p.preview_url()
                    })
                })
                .collect();
            drop(table);
            crate::spotlight::legacy_append(&mut rows);
            serde_json::to_string(&rows).unwrap()
        }
        let new = || list().unwrap();
        let parse = |s: String| serde_json::from_str::<Vec<serde_json::Value>>(&s).unwrap();
        assert_eq!(parse(old()), parse(new()));
        let mut samples = [Vec::new(), Vec::new()];
        for round in 0..25 {
            for step in [round % 2, 1 - round % 2] {
                let start = Instant::now();
                black_box(if step == 0 { old() } else { new() });
                samples[step].push(start.elapsed().as_micros());
            }
        }
        for (label, mut times) in ["previous", "direct"].into_iter().zip(samples) {
            times.sort_unstable();
            println!(
                "{label} us: median={} p95={} n={}",
                times[12],
                times[23],
                times.len()
            );
        }
    }

    #[test]
    fn a_quiet_refresh_requires_the_same_source_full_recent_window_and_unchanged_file() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("wallpapers_cache.json");
        let recent = archive::bundled_entries()
            .into_iter()
            .take(16)
            .collect::<Vec<_>>();
        assert_eq!(recent.len(), 16);
        let (_, cache_sha256) = save_cache(&cache, &recent).unwrap();
        let prior = BingRefresh {
            source: Source::GitHub,
            recent: recent.clone(),
            cache_sha256,
        };
        assert!(prior.unchanged(Source::GitHub, &recent, &cache));
        assert!(!prior.unchanged(Source::GitCode, &recent, &cache));
        assert!(!prior.unchanged(Source::GitHub, &[], &cache));
        assert!(!prior.unchanged(Source::GitHub, &recent[..8], &cache));
        let mut changed = recent.clone();
        changed[15].title.push('!');
        assert!(!prior.unchanged(Source::GitHub, &changed, &cache));
        let mut bytes = fs::read(&cache).unwrap();
        bytes[0] ^= 1;
        fs::write(&cache, &bytes).unwrap();
        assert!(!prior.unchanged(Source::GitHub, &recent, &cache));
        fs::remove_file(&cache).unwrap();
        assert!(!prior.unchanged(Source::GitHub, &recent, &cache));
    }

    #[test]
    fn repaired_archive_retains_exact_damaged_bytes_across_refreshes() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("wallpapers_cache.json");
        let torn = b"[{\"date\":\"2018-";
        fs::write(&cache, torn).unwrap();
        let backup = save_cache(&cache, &[]).unwrap().0.unwrap();
        assert_eq!(fs::read(dir.path().join(backup)).unwrap(), torn);
        assert_eq!(fs::read(&cache).unwrap(), b"[]");
        assert!(save_cache(&cache, &[]).unwrap().0.is_none());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }
}
