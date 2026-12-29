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
    proxy: bool,
    observed: Instant,
    checked: Instant,
    // The egress address changes as the user switches adapters. Never persisted.
    paths: Vec<Path>,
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
    sustained: Option<(Instant, f64)>,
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
        if media || stats.media_cost.is_none() {
            stats.failed = None;
        }
    }
    // A range probe is only a hint. Give sustained bytes priority for the
    // next download without counting queue time, hashing or resumed bytes.
    pub fn transferred(&self, elapsed: Duration, bytes: u64) {
        if bytes < 512 * 1024 {
            return;
        }
        let estimate = elapsed.as_secs_f64() * (1_048_576.0 / bytes as f64);
        let mut stats = self.stats.lock().unwrap_or_else(|e| e.into_inner());
        stats.sustained = Some((Instant::now(), estimate));
        stats.failed = None;
    }
    pub fn failed(&self) {
        self.stats.lock().unwrap_or_else(|e| e.into_inner()).failed = Some(Instant::now());
    }
    pub fn warm(&self) -> bool {
        let s = self.stats.lock().unwrap_or_else(|e| e.into_inner());
        [s.media_cost, s.sustained]
            .into_iter()
            .flatten()
            .any(|(t, _)| t.elapsed() < SAMPLE_TTL)
            && !s.failed.is_some_and(|t| t.elapsed() < RETRY_DELAY)
    }
    pub fn rank(&self) -> (bool, u64) {
        let s = self.stats.lock().unwrap_or_else(|e| e.into_inner());
        let current = |(t, _): &(Instant, f64)| t.elapsed() < SAMPLE_TTL;
        let probe = s.media_cost.filter(current);
        let score = match (probe, s.sustained.filter(current)) {
            (Some((_, sample)), Some((_, rate))) => Some(0.3 * sample + 0.7 * rate),
            (Some((_, sample)), None) | (None, Some((_, sample))) => Some(sample),
            (None, None) => s.cost.filter(current).map(|(_, value)| value),
        };
        let cost = score.map_or(u64::MAX, |v| (v * 1e6) as u64);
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

fn egress(remote: SocketAddr) -> Option<IpAddr> {
    // UDP connect only asks the OS for a route, no packets or IP lookups.
    let addr = if remote.is_ipv4() {
        "0.0.0.0:0"
    } else {
        "[::]:0"
    };
    let socket = std::net::UdpSocket::bind(addr).ok()?;
    socket.connect(remote).ok()?;
    Some(socket.local_addr().ok()?.ip())
}

type Path = (SocketAddr, IpAddr);

fn order_paths(paths: &mut [Path]) {
    // Respect the system's first choice, but include the other address
    // family in a two-way race when the network supports both.
    if let Some((preferred, _)) = paths.first()
        && let Some(n) = paths
            .iter()
            .position(|(peer, _)| peer.is_ipv4() != preferred.is_ipv4())
    {
        paths[1..=n].rotate_right(1);
    }
}
async fn resolve() -> Vec<Path> {
    let Ok(Ok(addrs)) =
        tokio::time::timeout(Duration::from_secs(3), tokio::net::lookup_host((HOST, 443))).await
    else {
        return vec![];
    };
    let mut seen = HashSet::new();
    let mut paths: Vec<Path> = vec![];
    for remote in addrs {
        // Split DNS, transparent proxy and VPN records stay on system routing.
        if !public(remote.ip()) {
            return vec![];
        }
        if seen.insert(remote)
            && paths
                .iter()
                .filter(|(a, _)| a.is_ipv4() == remote.is_ipv4())
                .count()
                < 2
            && let Some(local) = egress(remote)
        {
            paths.push((remote, local));
        }
    }
    order_paths(&mut paths);
    paths
}

impl Network {
    fn matches(&self, paths: &[Path]) -> bool {
        !paths.is_empty()
            && paths.len() == self.paths.len()
            && paths.iter().all(|p| self.paths.contains(p))
    }

    fn needs_lookup(&self, proxy: bool) -> bool {
        self.proxy != proxy
            || self.checked.elapsed() >= DNS_TTL
            || self
                .paths
                .iter()
                .any(|(remote, local)| egress(*remote) != Some(*local))
            || self.clients.iter().all(|route| route.rank().0)
    }
}

pub(super) async fn routes() -> Result<Vec<Route>> {
    routes_for(true).await
}

async fn routes_for(media: bool) -> Result<Vec<Route>> {
    available()?;
    let mut net = ROUTES.lock().await;
    // Covers share checks. A new download/preview validates the outgoing
    // interface immediately, not after a DNS cache timeout.
    if media
        || net
            .as_ref()
            .is_none_or(|n| n.observed.elapsed() >= Duration::from_secs(2))
    {
        let proxy = proxy_configured();
        if net.as_ref().is_none_or(|n| n.needs_lookup(proxy)) {
            let paths = if proxy { vec![] } else { resolve().await };
            if let Some(old) = net.as_mut()
                && old.matches(&paths)
                && !old.clients.iter().all(|route| route.rank().0)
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
                    proxy,
                    checked: Instant::now(),
                    observed: Instant::now(),
                });
            }
        }
        if let Some(active) = net.as_mut() {
            active.observed = Instant::now();
        }
    }
    let mut result = net.as_ref().context("motion.network")?.clients.clone();
    // Rank a snapshot, not mutexes changing while another task is sorting.
    result.sort_by_cached_key(Route::rank);
    Ok(result)
}

/// Active requests hold their own clients. Only drop idle pools on hide.
pub(super) fn trim() {
    if let Ok(mut cache) = ROUTES.try_lock() {
        *cache = None;
    }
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

mod assets;
pub(super) use assets::{Asset, get, preview};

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
    fn path(remote: &str, local: &str) -> Path {
        (
            SocketAddr::new(remote.parse().unwrap(), 443),
            local.parse().unwrap(),
        )
    }

    #[test]
    fn system_preference_and_alternate_family_share_first_pair() {
        let v4 = path("192.0.2.10", "10.0.0.1");
        let v4b = path("192.0.2.11", "10.0.0.1");
        let v6 = path("2001:db8::10", "2001:db8::1");
        let v6b = path("2001:db8::11", "2001:db8::1");
        for (a, b, c, d) in [(v4, v4b, v6, v6b), (v6, v6b, v4, v4b)] {
            let mut both = [a, b, c, d];
            order_paths(&mut both);
            order_paths(&mut both);
            assert_eq!(both, [a, c, b, d]);
            let mut single = [a, b];
            order_paths(&mut single);
            assert_eq!(single, [a, b]);
        }
        order_paths(&mut []);
    }

    #[test]
    fn rotating_resolver_order_keeps_samples_but_new_egress_drops_them() {
        let a = path("192.0.2.10", "10.10.0.1");
        let b = path("192.0.2.11", "10.10.0.1");
        let network = Network {
            proxy: false,
            observed: Instant::now(),
            checked: Instant::now(),
            paths: vec![a, b],
            clients: vec![Route::fixture(), Route::fixture()],
        };
        assert!(network.matches(&[b, a]));
        assert!(!network.matches(&[a]));
        assert!(!network.matches(&[b, path("192.0.2.10", "10.20.0.1")]));
        assert!(!network.matches(&[b, path("192.0.2.20", "10.10.0.1")]));
        assert!(!network.matches(&[]));
        assert!(network.needs_lookup(true));
    }

    #[test]
    fn measured_download_overrides_bursty_probe_until_samples_expire() {
        let burst = Route::fixture();
        let steady = Route::fixture();
        let ms = Duration::from_millis;
        burst.measured_video(ms(25), ms(30), 65_536);
        steady.measured_video(ms(60), ms(75), 65_536);
        assert!(burst.rank() < steady.rank());
        let before = burst.rank();
        burst.transferred(ms(550), 8192);
        assert_eq!(burst.rank(), before);
        burst.transferred(ms(6000), 2_097_152);
        steady.transferred(ms(400), 2_097_152);
        assert!(steady.rank() < burst.rank());
        steady.failed();
        assert!(!steady.warm());
        assert!(steady.rank() > burst.rank());
        steady.measured(ms(2), ms(5), 8192);
        assert!(steady.rank().0);
        steady.stats.lock().unwrap().failed = Some(Instant::now() - RETRY_DELAY);
        assert!(steady.warm());
        {
            let mut s = steady.stats.lock().unwrap();
            let old = Some((Instant::now() - SAMPLE_TTL, 0.01));
            s.media_cost = old;
            s.sustained = old;
            s.cost = old;
        }
        assert!(!steady.warm());
        assert_eq!(steady.rank(), (false, u64::MAX));
    }
}
