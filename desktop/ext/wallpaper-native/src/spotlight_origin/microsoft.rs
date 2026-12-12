//! Only equivalent Microsoft creative assets can use these alternate hosts.
//! Never forward arbitrary feed URLs, query strings or redirects to another service.
use super::{Kind, PARALLEL, Reading, Route, cool_down, spotlight, spotlight_media};
use anyhow::{Context, Result, ensure};
use reqwest::{
    Client, Response, StatusCode, Url,
    header::{ACCEPT_ENCODING, CONTENT_RANGE, RANGE},
};
use std::{
    sync::{Arc, LazyLock, Mutex, atomic::Ordering},
    time::{Duration, Instant},
};
use tokio::{sync::SemaphorePermit, task::JoinSet};

const OFFICIAL: &str = "res.public.onecdn.static.microsoft";
const OFFICE: &str = "res.cdn.office.net";
const OFFICE_RANGES: &str = "res-2.cdn.office.net";
const STATIC_RANGES: &str = "res-2.public.onecdn.static.microsoft";
const SLICE: u64 = 512 * 1024;
static BEST: Mutex<Option<(String, Instant)>> = Mutex::new(None);

pub(super) fn routes(url: &Url, domestic: bool) -> Option<Vec<Route>> {
    if !spotlight::allowed(url)
        || url.host_str()? != OFFICIAL
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let name = url.path().strip_prefix("/creativeservice/")?;
    if !name.to_ascii_lowercase().ends_with(".jpg")
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    {
        return None;
    }
    let hosts = if domestic {
        [OFFICE, OFFICE_RANGES, STATIC_RANGES, OFFICIAL]
    } else {
        [OFFICIAL, OFFICE, OFFICE_RANGES, STATIC_RANGES]
    };
    hosts
        .into_iter()
        .map(|host| {
            let mut next = url.clone();
            next.set_host(Some(host)).ok()?;
            let kind = if matches!(host, OFFICE_RANGES | STATIC_RANGES) {
                Kind::MicrosoftRange
            } else {
                Kind::Microsoft
            };
            Some(Route { url: next, kind })
        })
        .collect()
}

// A winner is kept in memory only. Even a preferred node must compete
// again when it stalls, and a network change cannot pin it indefinitely.
pub(super) fn prefer_recent(routes: &mut [Route]) {
    let best = BEST.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((host, when)) = best.as_ref()
        && when.elapsed() < Duration::from_secs(300)
    {
        routes.sort_by_key(|r| r.host() != host);
    }
}

pub(crate) fn is_microsoft_host(host: &str) -> bool {
    matches!(host, OFFICE | OFFICE_RANGES | STATIC_RANGES | OFFICIAL)
}

pub(super) fn remember(route: &Route) {
    if is_microsoft_host(route.host()) {
        *BEST.lock().unwrap_or_else(|e| e.into_inner()) =
            Some((route.host().to_owned(), Instant::now()));
    }
}

pub(super) fn client() -> Result<&'static Client> {
    static CLIENT: LazyLock<reqwest::Result<Client>> = LazyLock::new(|| {
        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert(
            ACCEPT_ENCODING,
            reqwest::header::HeaderValue::from_static("identity"),
        );
        Client::builder()
            .default_headers(headers)
            .user_agent("BingWallpaperLib/0.3")
            .connect_timeout(Duration::from_secs(4))
            // Reset the idle timer on every read. A 4K file on a healthy
            // slow connection must not fail just because 16 seconds passed.
            .read_timeout(Duration::from_secs(7))
            .timeout(Duration::from_secs(180))
            .redirect(reqwest::redirect::Policy::none())
            .build()
    });
    CLIENT.as_ref().map_err(|e| anyhow::anyhow!("{e}"))
}

type Body = (Response, SemaphorePermit<'static>);

async fn open(route: &Route, range: Option<(u64, u64)>) -> Result<Body> {
    let slot = PARALLEL.acquire().await?;
    let mut req = client()?.get(route.url.clone());
    if let Some((start, end)) = range {
        req = req.header(RANGE, format!("bytes={start}-{end}"));
    }
    let response = req.send().await.map_err(reqwest::Error::without_url)?;
    if response.status() == StatusCode::TOO_MANY_REQUESTS {
        cool_down(route.host(), 120);
    }
    Ok((response, slot))
}

fn bounds(response: &Response, start: u64, end: u64, total: Option<u64>) -> Result<u64> {
    ensure!(
        response.status() == StatusCode::PARTIAL_CONTENT,
        "HTTP {} · 无效分段",
        response.status()
    );
    let h = response
        .headers()
        .get(CONTENT_RANGE)
        .and_then(|h| h.to_str().ok())
        .context("缺少分段范围")?;
    let (_, len) = h.split_once('/').context("分段长度无效")?;
    let len = len.parse::<u64>()?;
    ensure!(
        (1..=spotlight_media::MAX_IMAGE).contains(&len)
            && total.is_none_or(|expected| expected == len),
        "聚焦原图分段总长不符"
    );
    let end = end.min(len - 1);
    ensure!(
        start <= end
            && h == format!("bytes {start}-{end}/{len}")
            && response
                .content_length()
                .is_none_or(|n| n == end - start + 1),
        "聚焦原图分段范围不符"
    );
    Ok(len)
}

async fn receive(
    response: &mut Response,
    data: &mut Vec<u8>,
    limit: u64,
    meter: &Reading,
) -> Result<()> {
    while let Some(bytes) = response
        .chunk()
        .await
        .map_err(reqwest::Error::without_url)?
    {
        ensure!(
            data.len() + bytes.len() <= limit as usize,
            "聚焦原图超出响应范围"
        );
        data.extend_from_slice(&bytes);
        meter
            .received
            .fetch_add(bytes.len() as u32, Ordering::Relaxed);
    }
    Ok(())
}

// Resume a broken range on the same host once. Counts represent disjoint
// bytes, including an already received prefix, never duplicated traffic.
async fn part(
    route: Route,
    mut first: Option<Body>,
    start: u64,
    end: u64,
    total: u64,
    meter: Arc<Reading>,
) -> Result<(u64, Vec<u8>)> {
    let target = end - start + 1;
    let mut data = Vec::with_capacity(target as usize);
    for attempt in 0..2 {
        let at = start + data.len() as u64;
        let (mut response, _permit) = match first.take() {
            Some(v) => v,
            None => open(&route, Some((at, end))).await?,
        };
        bounds(&response, at, end, Some(total))?;
        let result = receive(&mut response, &mut data, target, &meter).await;
        if data.len() as u64 == target {
            result?;
            return Ok((start, data));
        }
        if attempt > 0 || data.len() as u64 == at - start {
            result?;
        }
    }
    anyhow::bail!("聚焦原图分段不完整")
}

pub(super) async fn read(route: &Route, photo: &spotlight::Photo) -> Result<Vec<u8>> {
    let known = spotlight_media::original_length(&photo.id).map(u64::from);
    let range = (route.kind == Kind::MicrosoftRange && known.is_none_or(|n| n > SLICE))
        .then_some((0, SLICE - 1));
    let mut first = open(route, range).await?;
    if range.is_some() && first.0.status() == StatusCode::RANGE_NOT_SATISFIABLE {
        drop(first);
        first = open(route, None).await?;
    }
    // CDNs that ignore Range send a single complete body with HTTP 200.
    if first.0.status() == StatusCode::OK {
        let length = first.0.content_length();
        ensure!(
            length.is_none_or(|n| n <= spotlight_media::MAX_IMAGE),
            "聚焦原图超过大小上限"
        );
        let meter = Reading::start(&photo.id, length);
        let mut data =
            Vec::with_capacity(known.or(length).unwrap_or_default().min(4 << 20) as usize);
        receive(
            &mut first.0,
            &mut data,
            length.unwrap_or(spotlight_media::MAX_IMAGE),
            &meter,
        )
        .await?;
        ensure!(
            length.is_none_or(|n| n == data.len() as u64),
            "聚焦原图长度不符"
        );
        return Ok(data);
    }
    ensure!(range.is_some(), "HTTP {}", first.0.status());
    let total = bounds(&first.0, 0, SLICE - 1, None)?;
    let meter = Reading::start(&photo.id, Some(total));
    let mut parts = JoinSet::new();
    parts.spawn(part(
        route.clone(),
        Some(first),
        0,
        SLICE.min(total) - 1,
        total,
        meter.clone(),
    ));
    let mut start = SLICE;
    let block = total.saturating_sub(SLICE).div_ceil(3).max(SLICE);
    while start < total {
        let end = (start + block).min(total) - 1;
        parts.spawn(part(route.clone(), None, start, end, total, meter.clone()));
        start = end + 1;
    }
    let mut result = vec![0; total as usize];
    while let Some(completed) = parts.join_next().await {
        let (offset, bytes) = completed??;
        let offset = offset as usize;
        result[offset..offset + bytes.len()].copy_from_slice(&bytes);
    }
    Ok(result)
}
