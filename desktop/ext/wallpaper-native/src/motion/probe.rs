//! A real bounded GET, not HEAD or ICMP. Some Cloudflare edges do not
//! return validators, so retain samples of both ends for restart checks.
use super::{
    mp4,
    network::{self, Route},
};
use anyhow::{Context, Result, ensure};
use reqwest::{Response, StatusCode, header};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Seek, SeekFrom},
    path::Path,
    time::{Duration, Instant},
};

const SAMPLE: u64 = 64 * 1024;
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Identity {
    pub length: u64,
    pub etag: Option<String>,
    pub modified: Option<String>,
    head: String,
    tail: String,
}
impl Identity {
    pub fn matches(&self, file: &Path) -> Result<bool> {
        let meta = file.symlink_metadata()?;
        if !meta.is_file() || meta.len() != self.length || self.length > mp4::MAX_VIDEO {
            return Ok(false);
        }
        let mut input = std::fs::File::open(file)?;
        let mut part = vec![0; SAMPLE.min(self.length) as usize];
        input.read_exact(&mut part)?;
        if hash(&part) != self.head {
            return Ok(false);
        }
        input.seek(SeekFrom::End(-(part.len() as i64)))?;
        input.read_exact(&mut part)?;
        Ok(hash(&part) == self.tail)
    }
}
fn hash(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

pub(super) enum Probe {
    Range(Identity),
    Stream(Response),
}

fn header_value(r: &Response, key: header::HeaderName) -> Option<String> {
    r.headers()
        .get(key)?
        .to_str()
        .ok()
        .filter(|s| s.len() <= 512 && !s.is_empty())
        .map(str::to_owned)
}
async fn request(
    route: &Route,
    url: &str,
    referer: &str,
    start: u64,
    end: u64,
) -> Result<Response> {
    let result = route
        .client
        .get(url)
        .header(header::ACCEPT_ENCODING, "identity")
        .header(header::REFERER, referer)
        .header(header::RANGE, format!("bytes={start}-{end}"))
        .send()
        .await?;
    network::status(&result)?;
    Ok(result)
}

fn range(resp: &Response, from: u64, to: u64) -> Result<u64> {
    let value = header_value(resp, header::CONTENT_RANGE).context("motion.range")?;
    let (span, size) = value
        .strip_prefix("bytes ")
        .and_then(|v| v.split_once('/'))
        .context("motion.range")?;
    let len = size.parse::<u64>()?;
    ensure!((32..=mp4::MAX_VIDEO).contains(&len), "motion.limit");
    ensure!(
        from < len && span == format!("{from}-{}", to.min(len - 1)),
        "motion.range"
    );
    Ok(len)
}

async fn check(route: &Route, url: &str, referer: &str) -> Result<Probe> {
    let start = Instant::now();
    let first = request(route, url, referer, 0, SAMPLE - 1).await?;
    let ttfb = start.elapsed();
    if first.status() == StatusCode::OK {
        ensure!(
            first.content_length().is_none_or(|n| n <= mp4::MAX_VIDEO),
            "motion.limit"
        );
        return Ok(Probe::Stream(first));
    }
    ensure!(
        first.status() == StatusCode::PARTIAL_CONTENT,
        "motion.range"
    );
    let len = range(&first, 0, SAMPLE - 1)?;
    let etag = header_value(&first, header::ETAG).filter(|s| !s.starts_with("W/"));
    let modified = header_value(&first, header::LAST_MODIFIED);
    let head = network::body(first, SAMPLE as usize).await?;
    ensure!(
        head.len() as u64 == len.min(SAMPLE) && head.get(4..8) == Some(b"ftyp"),
        "motion.invalidVideo"
    );
    let first_range_time = start.elapsed();
    let tail = if len > SAMPLE {
        network::available()?;
        let last = request(route, url, referer, len - SAMPLE, len - 1).await?;
        if last.status() == StatusCode::OK {
            return Ok(Probe::Stream(last));
        }
        ensure!(
            last.status() == StatusCode::PARTIAL_CONTENT
                && range(&last, len - SAMPLE, len - 1)? == len,
            "motion.changed"
        );
        ensure!(
            etag == header_value(&last, header::ETAG).filter(|s| !s.starts_with("W/"))
                && modified == header_value(&last, header::LAST_MODIFIED),
            "motion.changed"
        );
        let data = network::body(last, SAMPLE as usize).await?;
        ensure!(data.len() as u64 == SAMPLE, "motion.truncated");
        hash(&data)
    } else {
        hash(&head)
    };
    route.measured_video(ttfb, first_range_time, head.len() as u64);
    Ok(Probe::Range(Identity {
        length: len,
        etag,
        modified,
        head: hash(&head),
        tail,
    }))
}

// Sample in parallel only when the current network has not yet been
// measured. Subsequent jobs reuse warmed connections until latency shifts.
pub(super) async fn fastest(
    routes: Vec<Route>,
    url: &str,
    referer: &str,
) -> Result<(Route, Probe)> {
    let mut tests = tokio::task::JoinSet::new();
    let warm = routes.first().is_some_and(Route::warm);
    let expedite = std::sync::Arc::new(tokio::sync::Notify::new());
    for (i, client) in routes.into_iter().enumerate() {
        let url = url.to_string();
        let referer = referer.to_string();
        let wake = expedite.clone();
        tests.spawn(async move {
            if i > 0 {
                let delay = if warm { 320 } else { 15 };
                tokio::select! {
                    _=wake.notified()=>{},
                    _=tokio::time::sleep(Duration::from_millis(i as u64 * delay))=>{}
                }
            }
            // Keep parallel probes bounded even for a full queue.
            static PROBES: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
            let _permit = PROBES.acquire().await?;
            network::available()?;
            let r = tokio::time::timeout(Duration::from_secs(15), check(&client, &url, &referer))
                .await
                .context("motion.timeout")
                .and_then(|v| v);
            if r.as_ref().is_err_and(network::can_retry) {
                client.failed();
            }
            r.map(|p| (client, p))
        });
    }
    let mut last = anyhow::anyhow!("motion.network");
    let mut winner: Option<(Route, Probe)> = None;
    let mut deadline = None;
    // A low RTT can hide very low sustained throughput. Leave a short,
    // bounded window for the other verified samples on a cold network.
    // A server ignoring Range is already streaming: do not start it twice.
    loop {
        let result = if let Some(until) = deadline {
            tokio::time::timeout_at(until, tests.join_next())
                .await
                .unwrap_or_default()
        } else {
            tests.join_next().await
        };
        let Some(result) = result else {
            break;
        };
        match result? {
            Ok(value) if warm || matches!(value.1, Probe::Stream(_)) => return Ok(value),
            Ok(value) => {
                if winner
                    .as_ref()
                    .is_none_or(|(best, _)| value.0.rank() < best.rank())
                {
                    winner = Some(value);
                }
                deadline
                    .get_or_insert_with(|| tokio::time::Instant::now() + Duration::from_millis(85));
            }
            Err(err) if network::can_retry(&err) => {
                expedite.notify_one();
                last = err;
            }
            Err(err) => return Err(err),
        }
    }
    winner.ok_or(last)
}
