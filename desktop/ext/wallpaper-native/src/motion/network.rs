//! Pick a route to the *same* HTTPS origin. Cloudflare anycast addresses
//! are not interchangeable hostnames. Do not send addresses, ISP or location
//! to a geo-IP service. Respect the system resolver (including VPNs).
use super::site::{HOST, ORIGIN};
use anyhow::{Context, Result, bail, ensure};
use reqwest::{Client, Response, StatusCode, header};
use std::{
    collections::HashSet,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::Mutex as AsyncMutex;

pub(super) const UA: &str = concat!(
    "BingWallpaperLib/",
    env!("CARGO_PKG_VERSION"),
    " (+https://github.com/pandaligx/bing-wallpaper-lib)"
);
const DNS_TTL: Duration = Duration::from_secs(45);
const SAMPLE_TTL: Duration = Duration::from_secs(300);
const RETRY_DELAY: Duration = Duration::from_secs(30);
static COOLDOWN: Mutex<Option<Instant>> = Mutex::new(None);
static ROUTES: AsyncMutex<Option<Network>> = AsyncMutex::const_new(None);
static PAGES: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
static COVERS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(6);

struct Network {
    checked: Instant,
    // The egress address changes as the user switches adapters. Never persisted.
    paths: Vec<(SocketAddr, IpAddr)>,
    clients: Vec<Route>,
}

#[derive(Clone)]
pub(super) struct Route {
    pub client: Client,
    pub label: &'static str,
    stats: Arc<Mutex<Stats>>,
}

#[derive(Default)]
struct Stats {
    // Estimated seconds to receive a 1 MiB segment, including first byte.
    cost: Option<(Instant, f64)>,
    media_cost: Option<(Instant, f64)>,
    failed: Option<Instant>,
}

impl Route {
    fn build(address: Option<SocketAddr>) -> Result<Self> {
        let mut builder = Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(UA)
            .tcp_nodelay(true)
            .connect_timeout(Duration::from_secs(6))
            .read_timeout(Duration::from_secs(15))
            .pool_idle_timeout(Duration::from_secs(30))
            .pool_max_idle_per_host(16);
        let label = if let Some(remote) = address {
            builder = builder.resolve(HOST, remote);
            if remote.is_ipv4() { "IPv4" } else { "IPv6" }
        } else {
            "System"
        };
        Ok(Self {
            client: builder.build()?,
            label,
            stats: Arc::default(),
        })
    }

    fn measured(&self, ttfb: Duration, elapsed: Duration, bytes: u64) {
        self.record(ttfb, elapsed, bytes, false);
    }
    pub fn measured_video(&self, ttfb: Duration, elapsed: Duration, bytes: u64) {
        self.record(ttfb, elapsed, bytes, true);
    }
    fn record(&self, ttfb: Duration, elapsed: Duration, bytes: u64, media: bool) {
        if bytes < 4096 {
            return;
        }
        let cost = ttfb.as_secs_f64()
            + elapsed.saturating_sub(ttfb).as_secs_f64().max(0.0005) * (1_048_576.0 / bytes as f64);
        let mut stats = self.stats.lock().unwrap_or_else(|e| e.into_inner());
        let slot = if media {
            &mut stats.media_cost
        } else {
            &mut stats.cost
        };
        let smooth = slot
            .filter(|(t, _)| t.elapsed() < SAMPLE_TTL)
            .map_or(cost, |(_, old)| 0.65 * cost + 0.35 * old);
        *slot = Some((Instant::now(), smooth));
        stats.failed = None;
    }
    pub fn failed(&self) {
        self.stats.lock().unwrap_or_else(|e| e.into_inner()).failed = Some(Instant::now());
    }
    pub fn warm(&self) -> bool {
        let s = self.stats.lock().unwrap_or_else(|e| e.into_inner());
        s.media_cost.is_some_and(|(t, _)| t.elapsed() < SAMPLE_TTL)
            && !s.failed.is_some_and(|t| t.elapsed() < RETRY_DELAY)
    }
    pub fn rank(&self) -> (bool, u64) {
        let s = self.stats.lock().unwrap_or_else(|e| e.into_inner());
        let cost = s
            .media_cost
            .filter(|(t, _)| t.elapsed() < SAMPLE_TTL)
            .or_else(|| s.cost.filter(|(t, _)| t.elapsed() < SAMPLE_TTL))
            .map_or(u64::MAX, |(_, v)| (v * 1e6) as u64);
        (s.failed.is_some_and(|t| t.elapsed() < RETRY_DELAY), cost)
    }
    #[cfg(test)]
    pub fn fixture() -> Self {
        Self {
            client: Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap(),
            label: "test",
            stats: Arc::default(),
        }
    }
}

fn public(ip: IpAddr) -> bool {
    if ip.is_multicast() || ip.is_unspecified() || ip.is_loopback() {
        return false;
    }
    match ip {
        IpAddr::V4(v) => {
            !v.is_private()
                && !v.is_link_local()
                && !v.is_broadcast()
                && !v.is_documentation()
                && !matches!(
                    v.octets(),
                    [0 | 224..=255, _, _, _] | [198, 18 | 19, _, _] | [100, 64..=127, _, _]
                )
        }
        IpAddr::V6(v) => {
            (v.segments()[0] & 0xe000) == 0x2000
                && !matches!(v.segments(), [0x2001, 0x2 | 0xdb8, ..])
        }
    }
}
fn proxy_configured() -> bool {
    // Use reqwest's own destination matcher, including Windows Internet
    // Settings and the user's exclusions. No direct name lookup for proxies.
    let rules = hyper_util::client::proxy::matcher::Matcher::from_system();
    ORIGIN
        .parse()
        .is_ok_and(|url| rules.intercept(&url).is_some())
}

async fn resolve() -> Vec<(SocketAddr, IpAddr)> {
    if proxy_configured() {
        return vec![];
    }
    let Ok(Ok(addrs)) =
        tokio::time::timeout(Duration::from_secs(3), tokio::net::lookup_host((HOST, 443))).await
    else {
        return vec![];
    };
    let mut seen = HashSet::new();
    let mut paths = vec![];
    for remote in addrs {
        if !public(remote.ip()) {
            return vec![];
        }
        if !seen.insert(remote)
            || paths
                .iter()
                .filter(|(a, _): &&(SocketAddr, IpAddr)| a.is_ipv4() == remote.is_ipv4())
                .count()
                >= 2
        {
            continue;
        }
        // UDP connect performs a local route lookup, never a send.
        if let Ok(sock) = std::net::UdpSocket::bind(if remote.is_ipv4() {
            "0.0.0.0:0"
        } else {
            "[::]:0"
        }) && sock.connect(remote).is_ok()
            && let Ok(local) = sock.local_addr()
        {
            paths.push((remote, local.ip()));
        }
    }
    paths.sort_unstable();
    paths
}

pub(super) async fn routes() -> Result<Vec<Route>> {
    available()?;
    let mut net = ROUTES.lock().await;
    if net.as_ref().is_none_or(|n| n.checked.elapsed() > DNS_TTL) {
        let paths = resolve().await;
        if let Some(old) = net.as_mut()
            && old.paths == paths
            && !paths.is_empty()
        {
            old.checked = Instant::now();
        } else {
            let mut clients = Vec::new();
            if paths.len() > 1 {
                for (remote, _) in &paths {
                    clients.push(Route::build(Some(*remote))?);
                }
            } else {
                clients.push(Route::build(None)?);
            }
            *net = Some(Network {
                paths,
                clients,
                checked: Instant::now(),
            });
        }
    }
    let mut result = net.as_ref().context("motion.network")?.clients.clone();
    result.sort_by_key(Route::rank);
    Ok(result)
}

pub(super) fn available() -> Result<()> {
    if let Some(until) = *COOLDOWN.lock().unwrap_or_else(|e| e.into_inner())
        && until > Instant::now()
    {
        bail!("motion.rateLimit");
    }
    Ok(())
}
pub(super) fn cooldown(delay: Duration) {
    let mut pending = COOLDOWN.lock().unwrap_or_else(|e| e.into_inner());
    let until = Instant::now() + delay.clamp(Duration::from_secs(1), Duration::from_secs(3600));
    *pending = Some(pending.map_or(until, |old| old.max(until)));
}
pub(super) fn status(r: &Response) -> Result<()> {
    let code = r.status();
    if code == StatusCode::TOO_MANY_REQUESTS
        || (code == StatusCode::SERVICE_UNAVAILABLE
            && r.headers().contains_key(header::RETRY_AFTER))
    {
        let delay = r
            .headers()
            .get(header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| {
                s.trim().parse::<u64>().ok().or_else(|| {
                    chrono::DateTime::parse_from_rfc2822(s)
                        .ok()
                        .map(|t| (t.timestamp() - chrono::Utc::now().timestamp()).max(1) as u64)
                })
            })
            .unwrap_or(60);
        cooldown(Duration::from_secs(delay));
        bail!("motion.rateLimit");
    }
    if code == StatusCode::NOT_FOUND || code == StatusCode::GONE {
        bail!("motion.missing")
    }
    if code == StatusCode::FORBIDDEN || code == StatusCode::UNAUTHORIZED {
        bail!("motion.denied")
    }
    ensure!(code.is_success(), "motion.http {}", code.as_u16());
    Ok(())
}
pub(super) fn can_retry(e: &anyhow::Error) -> bool {
    ![
        "motion.rateLimit",
        "motion.missing",
        "motion.denied",
        "motion.limit",
    ]
    .iter()
    .any(|s| e.to_string().starts_with(s))
}

pub(super) async fn body(mut response: Response, limit: usize) -> Result<Vec<u8>> {
    let length = response.content_length().unwrap_or_default();
    ensure!(length <= limit as u64, "motion.limit");
    let mut data = Vec::with_capacity((length as usize).min(1024 * 1024));
    while let Some(chunk) = response.chunk().await? {
        ensure!(data.len() + chunk.len() <= limit, "motion.limit");
        data.extend_from_slice(&chunk);
    }
    ensure!(
        length == 0 || length == data.len() as u64,
        "motion.truncated"
    );
    ensure!(!data.is_empty(), "motion.empty");
    Ok(data)
}

#[derive(Clone, Copy)]
pub(super) enum Asset {
    Page,
    Cover,
    Preview,
}

/// Covers and metadata have independent limits. Opening a video never waits
/// behind dozens of recycled thumbnail cells.
pub(super) async fn get(path: &str, kind: Asset, limit: usize) -> Result<Vec<u8>> {
    ensure!(
        path.starts_with('/') && !path.starts_with("//") && !path.contains(".."),
        "motion.url"
    );
    let _permit = match kind {
        Asset::Page => Some(PAGES.acquire().await?),
        Asset::Cover => Some(COVERS.acquire().await?),
        Asset::Preview => None,
    };
    let mut last = anyhow::anyhow!("motion.network");
    let list = routes().await?;
    for (attempt, route) in list.iter().cycle().take(list.len().max(2)).enumerate() {
        available()?;
        if attempt > 0 && list.len() == 1 {
            tokio::time::sleep(Duration::from_millis(350)).await;
        }
        let fetch = async {
            let now = Instant::now();
            let response = route
                .client
                .get(format!("{ORIGIN}{path}"))
                .header(header::REFERER, format!("{ORIGIN}/"))
                .timeout(Duration::from_secs(if matches!(kind, Asset::Preview) {
                    65
                } else {
                    18
                }))
                .send()
                .await?;
            let first = now.elapsed();
            status(&response)?;
            ensure!(response.status() == StatusCode::OK, "motion.truncated");
            let data = body(response, limit).await?;
            route.measured(first, now.elapsed(), data.len() as u64);
            Ok::<_, anyhow::Error>(data)
        };
        match fetch.await {
            Ok(value) => return Ok(value),
            Err(err) if can_retry(&err) => {
                route.failed();
                last = err;
            }
            Err(err) => return Err(err),
        }
    }
    if let Ok(mut n) = ROUTES.try_lock() {
        *n = None;
    }
    Err(last)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn vpn_and_local_addresses_stay_with_system_routing() {
        for a in [
            "127.0.0.1",
            "192.168.0.5",
            "100.64.1.3",
            "198.18.1.116",
            "2001:2::15f",
            "::1",
            "fe80::3",
            "::ffff:127.0.0.1",
        ] {
            assert!(!public(a.parse().unwrap()), "{a}");
        }
        assert!(public("104.18.37.128".parse().unwrap()));
    }
    #[test]
    fn a_small_poster_cannot_mask_a_slow_video_route() {
        let route = Route::fixture();
        route.measured(Duration::from_millis(12), Duration::from_millis(13), 8192);
        assert!(!route.warm());
        route.measured_video(Duration::from_millis(90), Duration::from_millis(240), 65536);
        let media = route.rank();
        assert!(route.warm());
        route.measured(Duration::from_millis(5), Duration::from_millis(6), 16384);
        assert_eq!(media, route.rank());
        route.failed();
        assert!(!route.warm());
    }
    #[test]
    fn fastest_successful_path_wins_in_each_network() {
        let a = Route::fixture();
        let b = Route::fixture();
        a.measured(
            Duration::from_millis(110),
            Duration::from_millis(130),
            65536,
        );
        b.measured(Duration::from_millis(60), Duration::from_millis(240), 65536);
        assert!(a.rank() < b.rank());
        a.failed();
        assert!(a.rank() > b.rank());
        a.measured(Duration::from_millis(40), Duration::from_millis(44), 65536);
        assert!(a.rank() < b.rank());
    }
}
