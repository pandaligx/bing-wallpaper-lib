use super::{
    catalog, checkpoint,
    files::{self, Destination, Key},
    mp4,
    network::{self, Route},
    probe::{self, Identity, Probe},
    site,
};
use crate::{
    preferences,
    queue::{self, State},
};
use anyhow::{Context, Result, ensure};
use gosh_dl::{EngineError, ProtocolErrorKind, RetryPolicy, SegmentedDownload};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};
use tokio::{
    io::AsyncWriteExt,
    sync::{Semaphore, watch},
    task::spawn_blocking,
};
use tokio_util::sync::CancellationToken;

const MAX_LANES: u32 = 16;
const SEGMENT: u64 = 1024 * 1024;
static LANES: Semaphore = Semaphore::const_new(MAX_LANES as usize);
static JOBS: LazyLock<Mutex<HashMap<String, serde_json::Value>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub(super) fn progress() -> Vec<serde_json::Value> {
    JOBS.lock()
        .unwrap_or_else(|e| e.into_inner())
        .values()
        .cloned()
        .collect()
}
struct Meter<'a> {
    key: &'a str,
    since: Instant,
    base: u64,
    last: u64,
    speed: u64,
}
impl<'a> Meter<'a> {
    fn new(key: &'a str, base: u64) -> Self {
        Self {
            key,
            since: Instant::now(),
            base,
            last: base,
            speed: 0,
        }
    }
    fn sample(&mut self, bytes: u64, total: Option<u64>, lanes: u32, route: &str) {
        let elapsed = self.since.elapsed();
        if elapsed >= Duration::from_millis(300) {
            self.speed = (bytes.saturating_sub(self.base) as f64 / elapsed.as_secs_f64()) as u64;
            self.since = Instant::now();
            self.base = bytes;
        }
        if self.last == bytes && self.speed > 0 {
            return;
        }
        self.last = bytes;
        let data = serde_json::json!({"id":self.key,"date":self.key,"state":"active","update":false,"received":bytes,
            "total":total,"speed":self.speed,"connections":lanes,"route":route});
        JOBS.lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(self.key.into(), data);
    }
}
impl Drop for Meter<'_> {
    fn drop(&mut self) {
        JOBS.lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(self.key);
    }
}

pub(super) struct Request {
    pub key: String,
    pub url: String,
    pub referer: String,
    pub work: PathBuf,
}
impl Request {
    pub fn new(key: &Key, work: &Path) -> Result<Self> {
        Ok(Self {
            key: key.text(),
            url: key.url(),
            referer: format!("{}{}", site::ORIGIN, site::item_path(&key.name)?),
            work: work.to_path_buf(),
        })
    }
}
// Only probes / single streams can be dropped directly. Once the segmented
// engine has spawned writers, always await their termination before returning.
async fn interrupt<T>(
    rx: &mut watch::Receiver<State>,
    work: impl Future<Output = Result<T>>,
) -> Result<T> {
    queue::check(*rx.borrow_and_update())?;
    tokio::select! {
        biased;
        _=rx.changed()=>{queue::check(*rx.borrow_and_update())?;anyhow::bail!("motion.closed")},
        result=work=>result
    }
}

async fn stream(req: &Request, route: &Route, mut r: reqwest::Response) -> Result<()> {
    network::status(&r)?;
    ensure!(r.status() == reqwest::StatusCode::OK, "motion.range");
    let total = r.content_length();
    ensure!(total.is_none_or(|v| v <= mp4::MAX_VIDEO), "motion.limit");
    files::clean(&req.work)?;
    let mut output = tokio::fs::File::create_new(&req.work).await?;
    let started = Instant::now();
    let mut meter = Meter::new(&req.key, 0);
    let mut count = 0;
    let mut last = Instant::now();
    while let Some(chunk) = r.chunk().await? {
        count += chunk.len() as u64;
        ensure!(
            count <= mp4::MAX_VIDEO && total.is_none_or(|n| count <= n),
            "motion.limit"
        );
        output.write_all(&chunk).await?;
        if last.elapsed() >= Duration::from_millis(150) {
            meter.sample(count, total, 1, route.label);
            last = Instant::now();
        }
    }
    ensure!(
        total.is_none_or(|n| n == count) && count > 0,
        "motion.truncated"
    );
    route.transferred(started.elapsed(), count);
    output.flush().await?;
    output.sync_all().await?;
    Ok(())
}

async fn save(req: &Request, identity: &Identity, engine: &SegmentedDownload) -> Result<()> {
    let path = req.work.clone();
    let source = identity.clone();
    let segments = engine.segments_with_progress();
    spawn_blocking(move || checkpoint::save(&path, source, segments)).await?
}

#[derive(Debug)]
pub(super) struct Report {
    pub lanes: u32,
    pub resumed: u64,
    pub route: &'static str,
}
async fn segmented(
    req: &Request,
    route: &Route,
    id: &Identity,
    rx: &mut watch::Receiver<State>,
) -> Result<Report> {
    let path = req.work.clone();
    let source = id.clone();
    let url = req.url.clone();
    let (engine, resumed) = spawn_blocking(move || {
        let mut engine = SegmentedDownload::new(
            url,
            source.length,
            path.clone(),
            true,
            source.etag.clone(),
            source.modified.clone(),
        );
        engine.init_segments(MAX_LANES as usize, SEGMENT);
        let count = checkpoint::restore(&path, &source, &mut engine)?;
        Ok::<_, anyhow::Error>((engine, count))
    })
    .await??;
    let lanes = engine.segments().len() as u32;
    let _permits = interrupt(rx, async { Ok(LANES.acquire_many(lanes).await?) }).await?;
    let mut meter = Meter::new(&req.key, resumed);
    meter.sample(resumed, Some(id.length), lanes, route.label);
    let cancel = CancellationToken::new();
    let retry = RetryPolicy::new(2, 400, 2500);
    let headers = [("Referer".to_owned(), req.referer.clone())];
    network::available()?;
    let started = Instant::now();
    let run = engine.start(
        &route.client,
        network::UA,
        &headers,
        lanes as usize,
        &retry,
        cancel.clone(),
        |_| {},
    );
    tokio::pin!(run);
    let mut tick = tokio::time::interval(Duration::from_millis(180));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut checkpoint_at = Instant::now();
    let result = loop {
        tokio::select! {
            outcome=&mut run=>break outcome,
            _=rx.changed()=>{
                cancel.cancel();
                break run.await
            }
            _=tick.tick()=>{
                let p=engine.progress();
                meter.sample(p.completed_size,Some(id.length),p.connections,route.label);
                if checkpoint_at.elapsed()>Duration::from_secs(5) && p.completed_size>resumed {
                    // An in-flight checkpoint is a best effort. Pause always
                    // checkpoints after every writer has stopped.
                    let _=save(req,id,&engine).await;
                    checkpoint_at=Instant::now();
                }
            }
        }
    };
    if result.is_err() && *rx.borrow() != State::Cancelled {
        save(req, id, &engine).await?;
    }
    queue::check(*rx.borrow_and_update())?;
    if let Err(err) = result {
        if matches!(
            err,
            EngineError::Protocol {
                kind: ProtocolErrorKind::RangeNotSupported,
                ..
            }
        ) {
            // Re-open the entire file; never append a 200 response to a part.
            interrupt(rx, async {
                let r = route
                    .client
                    .get(&req.url)
                    .header(reqwest::header::REFERER, &req.referer)
                    .header(reqwest::header::ACCEPT_ENCODING, "identity")
                    .send()
                    .await?;
                stream(req, route, r).await
            })
            .await?;
            return Ok(Report {
                lanes: 1,
                resumed: 0,
                route: route.label,
            });
        }
        if err.to_string().contains("429") {
            network::cooldown(Duration::from_secs(60));
            anyhow::bail!("motion.rateLimit");
        }
        return Err(err.into());
    }
    let elapsed = started.elapsed();
    ensure!(
        engine.is_complete() && id.matches(&req.work)?,
        "motion.changed"
    );
    route.transferred(elapsed, id.length.saturating_sub(resumed));
    let _ = fs::remove_file(req.work.with_extension("resume"));
    Ok(Report {
        lanes,
        resumed,
        route: route.label,
    })
}

pub(super) async fn fetch(
    req: &Request,
    rx: &mut watch::Receiver<State>,
    mut routes: Vec<Route>,
) -> Result<Report> {
    let mut attempt = 0;
    loop {
        network::available()?;
        if attempt > 0 {
            interrupt(rx, async {
                tokio::time::sleep(Duration::from_millis(450 * attempt)).await;
                Ok(())
            })
            .await?;
            routes.sort_by_cached_key(Route::rank);
        }
        let (route, probe) =
            match interrupt(rx, probe::fastest(routes.clone(), &req.url, &req.referer)).await {
                Ok(pair) => pair,
                Err(e) => {
                    queue::check(*rx.borrow_and_update())?;
                    if attempt >= 2 || !network::can_retry(&e) {
                        return Err(e);
                    }
                    attempt += 1;
                    continue;
                }
            };
        let outcome = match probe {
            Probe::Range(id) => segmented(req, &route, &id, rx).await,
            Probe::Stream(r) => {
                interrupt(rx, async {
                    let _permit = LANES.acquire().await?;
                    stream(req, &route, r).await?;
                    Ok(Report {
                        lanes: 1,
                        resumed: 0,
                        route: route.label,
                    })
                })
                .await
            }
        };
        match outcome {
            Ok(info) => return Ok(info),
            Err(err) => {
                queue::check(*rx.borrow_and_update())?;
                if !network::can_retry(&err) || attempt > 0 || err.is::<std::io::Error>() {
                    return Err(err);
                }
                route.failed();
                attempt += 1;
            }
        }
    }
}

async fn run(
    key: &Key,
    dest: &Arc<Destination>,
    tx: &watch::Sender<State>,
) -> Result<(PathBuf, bool)> {
    let mut rx = tx.subscribe();
    queue::check(*rx.borrow_and_update())?;
    if let Some(found) = &dest.previous {
        queue::commit(tx)?;
        return Ok((found.path.clone(), true));
    }
    let clip = interrupt(&mut rx, catalog::detail(&key.name, false)).await?;
    key.track(&clip)?;
    let request = Request::new(key, &dest.work)?;
    let routes = interrupt(&mut rx, network::routes()).await?;
    let report = fetch(&request, &mut rx, routes).await?;
    log::debug!(
        "MotionBGS {} · {} segments · {} bytes resumed",
        report.route,
        report.lanes,
        report.resumed
    );
    // Keep the file lock through checksum, metadata validation and commit.
    // Hashing a UHD original must not block the UI's network executor.
    let (dest, key, tx) = (Arc::clone(dest), key.clone(), tx.clone());
    let path = spawn_blocking(move || dest.publish(&key, clip, &tx)).await??;
    Ok((path, false))
}

pub(super) async fn download(text: String) -> Result<(PathBuf, bool)> {
    let key = Key::parse(&text)?;
    let tx = queue::control(&text);
    let resolve = key.clone();
    let dest = spawn_blocking(move || Destination::open(&resolve, &preferences::load()?)).await??;
    let dest = Arc::new(dest);
    let result = run(&key, &dest, &tx).await;
    if *tx.borrow() == State::Cancelled {
        files::clean(&dest.work)?;
        anyhow::bail!("queue:cancelled");
    }
    if result.is_err() && !dest.work.with_extension("part").exists() {
        let _ = fs::remove_file(&dest.work);
    }
    result.context("MotionBGS")
}
