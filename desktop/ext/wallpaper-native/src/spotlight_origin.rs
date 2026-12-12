//! Transport for immutable Spotlight originals. No mirrors come from a feed:
//! routes are derived from an approved URL, and the original SHA-256 is final.
mod microsoft;
pub(crate) use microsoft::is_microsoft_host;

use crate::{region, spotlight, spotlight_media, transfer};
use anyhow::{Context, Result, bail, ensure};
use reqwest::{Client, Url};
use std::{
    collections::{HashMap, VecDeque},
    sync::{
        Arc, LazyLock, Mutex, Weak,
        atomic::{AtomicU32, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::{sync::Semaphore, task::JoinSet};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Kind {
    Original,
    Static,
    Blob,
    ArchiveStorage,
    Microsoft,
    MicrosoftRange,
}

#[derive(Clone, Debug)]
pub(crate) struct Route {
    pub url: Url,
    kind: Kind,
}

static PARALLEL: Semaphore = Semaphore::const_new(7);
const ARCHIVE_IDLE: Duration = Duration::from_secs(25);
static CLIENT: LazyLock<reqwest::Result<Client>> =
    LazyLock::new(|| direct_client(4, Duration::from_secs(5)));
static ARCHIVE_CLIENT: LazyLock<reqwest::Result<Client>> =
    LazyLock::new(|| direct_client(12, ARCHIVE_IDLE));

fn direct_client(connect_secs: u64, idle: Duration) -> reqwest::Result<Client> {
    Client::builder()
        .user_agent("BingWallpaperLib/0.3")
        .connect_timeout(Duration::from_secs(connect_secs))
        .read_timeout(idle)
        .timeout(Duration::from_secs(180))
        .redirect(reqwest::redirect::Policy::none())
        .build()
}

pub(crate) fn archive_host(host: &str) -> bool {
    host == "archive.org" || host.ends_with(".archive.org")
}

impl Route {
    pub(crate) fn stream_only(&self) -> bool {
        self.kind == Kind::Microsoft
    }

    pub(crate) fn verified(&self) {
        if self.microsoft() {
            microsoft::remember(self);
        }
    }

    pub(crate) fn microsoft(&self) -> bool {
        matches!(self.kind, Kind::Microsoft | Kind::MicrosoftRange)
    }

    fn archive(&self) -> bool {
        self.kind == Kind::ArchiveStorage || archive_host(self.host())
    }

    pub fn client(&self) -> Result<&'static Client> {
        if self.microsoft() {
            return microsoft::client();
        }
        if self.kind == Kind::Original {
            return transfer::image_client();
        }
        let client = if self.kind == Kind::ArchiveStorage {
            &ARCHIVE_CLIENT
        } else {
            &CLIENT
        };
        client.as_ref().map_err(|e| anyhow::anyhow!("{e}"))
    }

    fn host(&self) -> &str {
        self.url.host_str().unwrap_or_default()
    }
}

// A reset must not cause the same connection storm on every arrow press.
// Only transport failures and throttling apply to an entire endpoint. A 404
// or a corrupt object affects one photo, not other objects on that host.
static COOLING: LazyLock<Mutex<HashMap<String, Instant>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn cool_down(host: &str, seconds: u64) {
    let mut hosts = COOLING.lock().unwrap_or_else(|poison| poison.into_inner());
    hosts.insert(
        host.to_owned(),
        Instant::now() + Duration::from_secs(seconds),
    );
}

fn archive_nodes(url: &Url) -> Vec<Url> {
    let Some(path) = url.path().strip_prefix("/download/") else {
        return vec![];
    };
    let Some((item, file)) = path.split_once('/') else {
        return vec![];
    };
    // The two storage nodes and directory are published by the archive's
    // metadata endpoint. Retain the canonical URL if the collection moves.
    let (nodes, shard) = match item {
        "win-10-spotlight-2016-to-6-1-2025" => (["ia903203", "ia803203"], 28),
        "1496e-9c-1-8f-1b-dcf-4-4f-34-c-39f-6b-843a-36" => (["ia801406", "ia601406"], 16),
        "153-dcjoz-uw" => (["ia903109", "ia803109"], 17),
        "z-save-windows-spotlight-images-as-wallpapers-windows-central" => {
            (["ia803207", "ia903207"], 28)
        }
        _ => return vec![],
    };
    let tail = if let Some((package, name)) = file.split_once('/') {
        format!("/view_archive.php?archive=/{shard}/items/{item}/{package}&file={name}")
    } else {
        format!("/{shard}/items/{path}")
    };
    nodes
        .into_iter()
        .filter_map(|node| Url::parse(&format!("https://{node}.us.archive.org{tail}")).ok())
        .filter(spotlight::allowed)
        .collect()
}

fn routes(photo: &spotlight::Photo, source: Option<region::Source>) -> Result<Vec<Route>> {
    let url = Url::parse(&photo.url)?;
    ensure!(
        spotlight::valid_id(&photo.id) && spotlight::allowed(&url),
        "无效的聚焦原图"
    );
    let mut routes = Vec::new();
    let domestic = source == Some(region::Source::GitCode);
    if let Some(nodes) = microsoft::routes(&url, domestic) {
        return Ok(nodes);
    }
    match url.host_str() {
        Some("raw.githubusercontent.com") => {
            // All accepted GitHub paths identify one repository and an exact
            // commit. Keep the original percent encoding (including CJK names).
            let mut parts = url.path().trim_start_matches('/').splitn(4, '/');
            let (Some(owner), Some(repo), Some(rev), Some(file)) =
                (parts.next(), parts.next(), parts.next(), parts.next())
            else {
                bail!("无效的聚焦归档路径")
            };
            ensure!(
                rev.len() == 40 && rev.bytes().all(|b| b.is_ascii_hexdigit()),
                "无效的聚焦归档版本"
            );
            if !domestic {
                routes.push(Route {
                    url: url.clone(),
                    kind: Kind::Original,
                });
            }
            for host in [
                "fastly.jsdelivr.net",
                "cdn.jsdelivr.net",
                "gcore.jsdelivr.net",
            ] {
                routes.push(Route {
                    url: Url::parse(&format!("https://{host}/gh/{owner}/{repo}@{rev}/{file}"))?,
                    kind: Kind::Static,
                });
            }
            if let Some(blob) = photo.git_blob.as_deref()
                && blob.len() == 40
                && blob.bytes().all(|b| b.is_ascii_hexdigit())
            {
                routes.push(Route {
                    url: Url::parse(&format!(
                        "https://api.github.com/repos/{owner}/{repo}/git/blobs/{blob}"
                    ))?,
                    kind: Kind::Blob,
                });
            }
        }
        Some("archive.org") => {
            let original = Route {
                url: url.clone(),
                kind: Kind::Original,
            };
            let mut nodes: Vec<_> = archive_nodes(&url)
                .into_iter()
                .map(|url| Route {
                    url,
                    kind: Kind::ArchiveStorage,
                })
                .collect();
            if domestic {
                nodes.push(original)
            } else {
                nodes.insert(0, original)
            }
            routes = nodes;
        }
        _ => routes.push(Route {
            url,
            kind: Kind::Original,
        }),
    }
    Ok(routes)
}

pub(crate) fn candidates(photo: &spotlight::Photo) -> Result<Vec<Route>> {
    let mut routes = routes(photo, region::selected()?)?;
    if routes.first().is_some_and(Route::microsoft) {
        microsoft::prefer_recent(&mut routes);
    }
    let mut hosts = COOLING.lock().unwrap_or_else(|poison| poison.into_inner());
    let now = Instant::now();
    hosts.retain(|_, until| *until > now);
    // A new network may have become available since the last attempt. Keep
    // previously failed nodes as a last resort, except rate-limited GitHub.
    routes.retain(|r| r.kind != Kind::Blob || !hosts.contains_key(r.host()));
    routes.sort_by_key(|r| hosts.contains_key(r.host()));
    Ok(routes)
}

pub(crate) fn for_engine(routes: &[Route]) -> Option<&Route> {
    routes.iter().find(|r| r.kind != Kind::Blob)
}

// The carousel may already own the request when the viewer opens. Track
// actual HTTP bodies by immutable id and follow only the leading live stream.
// Dropping a timed-out, failed or losing request retires its count immediately.
struct Reading {
    id: String,
    total: u32,
    received: AtomicU32,
    started: Instant,
}

static READINGS: Mutex<Vec<Weak<Reading>>> = Mutex::new(Vec::new());

impl Reading {
    fn start(id: &str, length: Option<u64>) -> Arc<Self> {
        let reading = Arc::new(Self {
            id: id.to_owned(),
            total: spotlight_media::original_length(id)
                .or_else(|| length.and_then(|v| u32::try_from(v).ok()))
                .unwrap_or_default(),
            received: AtomicU32::new(0),
            started: Instant::now(),
        });
        let mut all = READINGS.lock().unwrap_or_else(|e| e.into_inner());
        all.retain(|item| item.strong_count() > 0);
        all.push(Arc::downgrade(&reading));
        reading
    }
}

pub(crate) fn progress(id: &str) -> Vec<u32> {
    leading_transfer(id)
        .map(|(n, total, _)| vec![n, total])
        .unwrap_or_default()
}

// One original may have several live HTTPS readers. Report only the leader
// and its own average speed, never the sum of duplicated network traffic.
pub(crate) fn leading_transfer(id: &str) -> Option<(u32, u32, u64)> {
    READINGS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .filter_map(Weak::upgrade)
        .filter(|item| item.id == id)
        .map(|item| {
            let received = item.received.load(Ordering::Relaxed);
            let ms = item.started.elapsed().as_millis().max(1) as u64;
            (received, item.total, u64::from(received) * 1000 / ms)
        })
        .max_by_key(|&(n, _, _)| n)
}

pub(crate) async fn request(route: &Route, photo: &spotlight::Photo) -> Result<Vec<u8>> {
    let bytes = if route.microsoft() {
        microsoft::read(route, photo).await?
    } else {
        read_single(route, photo).await?
    };
    ensure!(
        spotlight_media::verified(&bytes, &photo.id),
        "聚焦原图 SHA-256 不匹配"
    );
    let dim = imagesize::blob_size(&bytes)?;
    ensure!(
        (dim.width, dim.height) == (photo.width as usize, photo.height as usize),
        "聚焦原图尺寸不匹配"
    );
    Ok(bytes)
}

async fn read_single(route: &Route, photo: &spotlight::Photo) -> Result<Vec<u8>> {
    let _slot = PARALLEL.acquire().await?;
    let mut request = route
        .client()?
        .get(route.url.clone())
        .timeout(Duration::from_secs(180));
    if route.kind == Kind::Blob {
        request = request.header(reqwest::header::ACCEPT, "application/vnd.github.raw+json");
    }
    let idle = if route.archive() {
        ARCHIVE_IDLE
    } else {
        Duration::from_secs(8)
    };
    let mut response = tokio::time::timeout(idle, request.send())
        .await
        .context("聚焦原图连接超时")?
        .map_err(reqwest::Error::without_url)?;
    let status = response.status();
    if status.as_u16() == 429 || (route.kind == Kind::Blob && status.as_u16() == 403) {
        let seconds = response
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|s| s.to_str().ok()?.parse::<u64>().ok())
            .unwrap_or(300);
        cool_down(route.host(), seconds.clamp(10, 3600));
    }
    ensure!(status == reqwest::StatusCode::OK, "HTTP {status}");
    let length = response.content_length();
    ensure!(
        length.is_none_or(|n| n <= spotlight_media::MAX_IMAGE),
        "聚焦原图超过大小上限"
    );
    let reading = Reading::start(&photo.id, length);
    let mut bytes = Vec::with_capacity(length.unwrap_or_default().min(4 << 20) as usize);
    while let Some(chunk) = tokio::time::timeout(idle, response.chunk())
        .await
        .context("聚焦原图传输停滞")?
        .map_err(reqwest::Error::without_url)?
    {
        ensure!(
            bytes.len() + chunk.len() <= spotlight_media::MAX_IMAGE as usize,
            "聚焦原图超过大小上限"
        );
        bytes.extend_from_slice(&chunk);
        reading
            .received
            .store(bytes.len() as u32, Ordering::Relaxed);
    }
    ensure!(
        length.is_none_or(|n| n == bytes.len() as u64),
        "聚焦原图长度不符"
    );
    Ok(bytes)
}

async fn race(photo: &spotlight::Photo, routes: Vec<Route>) -> Result<Vec<u8>> {
    let microsoft = routes.first().is_some_and(Route::microsoft);
    let archive = routes.first().is_some_and(Route::archive);
    let mut width = 2;
    let hedge = Duration::from_millis(if microsoft { 400 } else { 600 });
    let mut waiting: VecDeque<_> = routes.into();
    let mut active = JoinSet::new();
    let mut reasons = Vec::new();
    // Stagger the second connection on a slow first route. Drop (abort)
    // outstanding requests as soon as an entire verified JPEG wins.
    while !waiting.is_empty() || !active.is_empty() {
        if active.len() < width
            && let Some(route) = waiting.pop_front()
        {
            let photo = photo.clone();
            active.spawn(async move {
                let result = request(&route, &photo).await;
                (route, result)
            });
        }
        // Archive storage nodes sometimes take much longer than five
        // seconds to start a JPEG. Keep them alive. If neither progresses
        // for another two seconds, also try the archive's redirect service.
        let check_pair = archive && active.len() == 2;
        let completed = if !waiting.is_empty() && (active.len() == 1 || check_pair) {
            let leading = || progress(&photo.id).first().copied().unwrap_or_default();
            let before = if check_pair { leading() } else { 0 };
            let delay = if check_pair {
                Duration::from_secs(2)
            } else {
                hedge
            };
            match tokio::time::timeout(delay, active.join_next()).await {
                Ok(result) => result,
                Err(_) => {
                    if check_pair && leading() <= before {
                        width = 3;
                    }
                    continue;
                }
            }
        } else {
            active.join_next().await
        };
        let (route, result) = completed.context("聚焦原图任务已结束")??;
        match result {
            Ok(bytes) => {
                route.verified();
                return Ok(bytes);
            }
            Err(e) => {
                if e.downcast_ref::<reqwest::Error>().is_some_and(|err| {
                    err.is_connect() || err.is_timeout() || err.is_body() || err.is_decode()
                }) || e.is::<tokio::time::error::Elapsed>()
                {
                    cool_down(route.host(), 90);
                }
                reasons.push(format!("{} {e:#}", route.host()));
            }
        }
    }
    bail!(
        "聚焦原图加载失败 · {} · {}",
        photo.date,
        reasons.join(" / ")
    )
}

pub(crate) async fn fetch(photo: &spotlight::Photo) -> Result<Vec<u8>> {
    race(photo, candidates(photo)?).await
}

pub(crate) async fn fallback(photo: &spotlight::Photo, mut routes: Vec<Route>) -> Result<Vec<u8>> {
    // Do not resume a partially downloaded object on a different host.
    // Some CDNs allow GET but reject the range probe, so try the first
    // route again with an ordinary GET only as a last resort.
    if let Some(pos) = routes.iter().position(|r| r.kind != Kind::Blob) {
        let primary = routes.remove(pos);
        routes.push(primary);
    }
    race(photo, routes).await
}

#[cfg(test)]
mod tests;
