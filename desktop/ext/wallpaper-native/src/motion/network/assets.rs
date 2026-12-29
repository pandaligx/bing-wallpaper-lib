//! Race only the first useful bytes on a slow path. The winning response is
//! consumed once. Dropping this future cancels the other connection and any
//! partial preview, including a page abandoned while switching videos.
use super::{COVERS, ORIGIN, PAGES, Route, available, can_retry, routes_for, status};
use crate::motion::mp4;
use anyhow::{Context, Result, ensure};
use reqwest::{Response, StatusCode, header};
use std::{
    collections::VecDeque,
    path::Path,
    time::{Duration, Instant},
};
use tokio::io::{AsyncWriteExt, BufWriter};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(in crate::motion) enum Asset {
    Page,
    Cover,
    Preview,
}

struct Flight {
    route: Route,
    response: Response,
    prefix: Vec<u8>,
    length: Option<u64>,
    started: Instant,
    first: Duration,
}

impl Flight {
    async fn receive(
        &mut self,
        limit: usize,
        mut out: impl tokio::io::AsyncWrite + Unpin,
        sample: impl Fn(u64, u64),
    ) -> Result<u64> {
        let mut received = self.prefix.len();
        out.write_all(&self.prefix).await?;
        sample(received as u64, self.length.unwrap_or_default());
        while let Some(data) = self.response.chunk().await? {
            received = received.checked_add(data.len()).context("motion.limit")?;
            ensure!(received <= limit, "motion.limit");
            out.write_all(&data).await?;
            sample(received as u64, self.length.unwrap_or_default());
        }
        ensure!(
            self.length.is_none_or(|n| n == received as u64),
            "motion.truncated"
        );
        Ok(received as u64)
    }
}

async fn open(route: Route, url: &str, kind: Asset, limit: usize) -> Result<Flight> {
    available()?;
    let start = Instant::now();
    let fetch = async {
        let mut response = route
            .client
            .get(url)
            .header(header::REFERER, format!("{ORIGIN}/"))
            .timeout(Duration::from_secs(if kind == Asset::Preview {
                65
            } else {
                18
            }))
            .send()
            .await?;
        status(&response)?;
        ensure!(response.status() == StatusCode::OK, "motion.truncated");
        let length = response.content_length();
        ensure!(length.is_none_or(|n| n <= limit as u64), "motion.limit");
        let mut prefix = Vec::new();
        let mut first = None;
        let threshold = if kind == Asset::Preview {
            32 * 1024
        } else {
            4096
        };
        while let Some(bytes) = response.chunk().await? {
            first.get_or_insert_with(|| start.elapsed());
            ensure!(
                prefix.len().saturating_add(bytes.len()) <= limit,
                "motion.limit"
            );
            prefix.extend_from_slice(&bytes);
            if prefix.len() >= threshold {
                break;
            }
        }
        ensure!(!prefix.is_empty(), "motion.empty");
        Ok(Flight {
            route: route.clone(),
            response,
            prefix,
            length,
            started: start,
            first: first.context("motion.empty")?,
        })
    }
    .await;
    if fetch.as_ref().is_err_and(can_retry) {
        route.failed();
    }
    fetch
}

// A successful fast request creates zero duplicate traffic. Covers already
// run concurrently in a six-slot queue. Never double their fan-out.
async fn first_bytes(
    routes: &mut VecDeque<Route>,
    url: &str,
    kind: Asset,
    limit: usize,
) -> Result<Flight> {
    let first = routes.pop_front().context("motion.network")?;
    let delay = if first.warm() { 420 } else { 190 };
    let primary = open(first.clone(), url, kind, limit);
    tokio::pin!(primary);
    if routes.is_empty() || kind == Asset::Cover {
        return primary.await;
    }
    tokio::select! {
        biased;
        result = &mut primary => return result,
        _ = tokio::time::sleep(Duration::from_millis(delay)) => {}
    }
    let next = routes.pop_front().context("motion.network")?;
    let secondary = open(next.clone(), url, kind, limit);
    tokio::pin!(secondary);
    tokio::select! {
        result = &mut primary => match result {
            Err(err) if can_retry(&err) => secondary.await,
            winner => { routes.push_back(next); winner }
        },
        result = &mut secondary => match result {
            Err(err) if can_retry(&err) => primary.await,
            winner => { routes.push_back(first); winner }
        }
    }
}

fn source(path: &str) -> Result<String> {
    ensure!(
        path.starts_with('/')
            && !path.starts_with("//")
            && !path.contains("..")
            && !path.contains('\\'),
        "motion.url"
    );
    Ok(format!("{ORIGIN}{path}"))
}

async fn transfer<T, F: Future<Output = Result<T>> + Send>(
    candidates: Vec<Route>,
    url: &str,
    kind: Asset,
    limit: usize,
    mut finish: impl FnMut(Flight) -> F,
) -> Result<T> {
    let mut candidates = VecDeque::from(candidates);
    let mut retry = (candidates.len() == 1).then(|| candidates[0].clone());
    let mut last = anyhow::anyhow!("motion.network");
    while !candidates.is_empty() {
        let attempt = match first_bytes(&mut candidates, url, kind, limit).await {
            Ok(flight) => {
                let route = flight.route.clone();
                let result = finish(flight).await;
                if result
                    .as_ref()
                    .is_err_and(|e| can_retry(e) && !e.is::<std::io::Error>())
                {
                    route.failed();
                }
                result
            }
            Err(e) => Err(e),
        };
        match attempt {
            Ok(done) => return Ok(done),
            Err(e) if can_retry(&e) && !e.is::<std::io::Error>() => last = e,
            Err(e) => return Err(e),
        }
        if let Some(single) = retry.take() {
            tokio::time::sleep(Duration::from_millis(350)).await;
            candidates.push_back(single);
        }
    }
    Err(last)
}

pub(in crate::motion) async fn get(path: &str, kind: Asset, limit: usize) -> Result<Vec<u8>> {
    let url = source(path)?;
    let _permit = match kind {
        Asset::Page => PAGES.acquire().await?,
        Asset::Cover => COVERS.acquire().await?,
        Asset::Preview => anyhow::bail!("motion.url"),
    };
    let candidates = routes_for(false).await?;
    transfer(candidates, &url, kind, limit, |mut flight| async move {
        let mut bytes =
            Vec::with_capacity((flight.length.unwrap_or_default() as usize).min(1 << 20));
        let count = flight.receive(limit, &mut bytes, |_, _| {}).await?;
        flight
            .route
            .measured(flight.first, flight.started.elapsed(), count);
        Ok(bytes)
    })
    .await
}

pub(in crate::motion) async fn preview(
    path: &str,
    output: &Path,
    progress: impl Fn(u64, u64) + Send + Copy,
) -> Result<()> {
    let url = source(path)?;
    let candidates = routes_for(true).await?;
    stream(candidates, &url, output, progress).await
}

async fn stream(
    candidates: Vec<Route>,
    url: &str,
    output: &Path,
    progress: impl Fn(u64, u64) + Send + Copy,
) -> Result<()> {
    transfer(
        candidates,
        url,
        Asset::Preview,
        mp4::MAX_PREVIEW,
        |mut flight| async move {
            let parent = output.parent().context("motion.cache")?.to_path_buf();
            let temp = tokio::task::spawn_blocking(move || tempfile::NamedTempFile::new_in(parent))
                .await??;
            let (file, path) = temp.into_parts();
            let mut out = BufWriter::with_capacity(128 * 1024, tokio::fs::File::from_std(file));
            let count = flight.receive(mp4::MAX_PREVIEW, &mut out, progress).await?;
            let elapsed = flight.started.elapsed();
            out.flush().await?;
            drop(out);
            let target = output.to_path_buf();
            tokio::task::spawn_blocking(move || {
                mp4::file(&path)?;
                crate::paths::native_temp(path)?
                    .persist(crate::paths::native_path(&target)?)
                    .map_err(|e| e.error)?;
                Ok::<_, anyhow::Error>(())
            })
            .await??;
            flight.route.measured_video(flight.first, elapsed, count);
            Ok(())
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    use tokio::{io::AsyncReadExt, net::TcpListener};

    const URL: &str = "http://route.test/clip.mp4";
    // Different loopback ports simulate network paths for exactly one name.
    // No external resolver or public CDN is involved.
    async fn server(
        status: u16,
        delay: u64,
        advertised: usize,
        body: Vec<u8>,
    ) -> Result<(Route, Arc<AtomicUsize>)> {
        serve(status, delay, advertised, body, false).await
    }
    async fn serve(
        status: u16,
        delay: u64,
        advertised: usize,
        body: Vec<u8>,
        hold: bool,
    ) -> Result<(Route, Arc<AtomicUsize>)> {
        let socket = TcpListener::bind("127.0.0.1:0").await?;
        let mut route = Route::fixture();
        route.client = reqwest::Client::builder()
            .no_proxy()
            .resolve("route.test", socket.local_addr()?)
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        let hits = Arc::new(AtomicUsize::new(0));
        let count = hits.clone();
        tokio::spawn(async move {
            while let Ok((mut connection, _)) = socket.accept().await {
                let mut request = [0; 1024];
                if connection.read(&mut request).await.is_err() {
                    return;
                }
                count.fetch_add(1, Ordering::SeqCst);
                let header = format!(
                    "HTTP/1.1 {status} Test\r\nContent-Length: {advertised}\r\nConnection: close\r\n\r\n"
                );
                if connection.write_all(header.as_bytes()).await.is_err() {
                    continue;
                }
                // A fast header alone is not a useful response.
                tokio::time::sleep(Duration::from_millis(delay)).await;
                let _ = connection.write_all(&body).await;
                if hold {
                    let _ = connection.read(&mut request).await;
                }
            }
        });
        Ok((route, hits))
    }

    #[tokio::test]
    async fn preview_races_a_stalled_body_but_never_duplicates_a_fast_path() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let target = temp.path().join("clip.mp4");
        let data = mp4::sample(1024 * 1024);
        let (slow, seen) = server(200, 3500, data.len(), data.clone()).await?;
        let (fast, used) = server(200, 0, data.len(), data.clone()).await?;
        let progress = std::sync::Mutex::new(Vec::new());
        let at = Instant::now();
        tokio::time::timeout(
            Duration::from_secs(3),
            stream(
                vec![slow.clone(), fast.clone()],
                URL,
                &target,
                |n, total| {
                    progress.lock().unwrap().push((n, total));
                },
            ),
        )
        .await??;
        let history = progress.into_inner().unwrap();
        assert_eq!(
            history.last(),
            Some(&(data.len() as u64, data.len() as u64))
        );
        assert!(history.windows(2).all(|p| p[0].0 <= p[1].0));
        assert_eq!(std::fs::read(&target)?, data);
        assert!(fast.warm() && fast.rank() < slow.rank());
        println!(
            "First verified preview from secondary {:?}, samples {}",
            at.elapsed(),
            history.len()
        );
        stream(vec![fast, slow], URL, &target, |_, _| {}).await?;
        assert_eq!(seen.load(Ordering::SeqCst), 1);
        assert_eq!(used.load(Ordering::SeqCst), 2);
        assert_eq!(std::fs::read_dir(temp.path())?.count(), 1);
        Ok(())
    }

    #[tokio::test]
    async fn preview_recovers_from_a_short_read_and_rejects_a_denied_or_oversized_response()
    -> Result<()> {
        let temp = tempfile::tempdir()?;
        let file = temp.path().join("clip.mp4");
        let data = mp4::sample(524288);
        let (short, _) = server(200, 0, data.len(), data[..65536].to_vec()).await?;
        let (good, count) = server(200, 0, data.len(), data.clone()).await?;
        stream(vec![short.clone(), good.clone()], URL, &file, |_, _| {}).await?;
        assert!(short.rank().0 && good.warm());
        for (status, bytes, why) in [
            (403, 0, "motion.denied"),
            (200, mp4::MAX_PREVIEW + 1, "motion.limit"),
            (404, 0, "motion.missing"),
        ] {
            let (reject, _) = server(status, 0, bytes, Vec::new()).await?;
            let failure = stream(vec![reject, good.clone()], URL, &file, |_, _| {})
                .await
                .unwrap_err();
            assert_eq!(failure.to_string(), why);
        }
        assert_eq!(count.load(Ordering::SeqCst), 1);
        assert_eq!(std::fs::read(&file)?, data);
        let (bad, _) = server(200, 0, 65536, vec![4; 65536]).await?;
        assert!(stream(vec![bad], URL, &file, |_, _| {}).await.is_err());
        assert_eq!(std::fs::read(&file)?, data);
        assert_eq!(std::fs::read_dir(temp.path())?.count(), 1);
        Ok(())
    }

    #[tokio::test]
    async fn closing_a_stalled_preview_discards_only_the_partial_file() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let target = dir.path().join("good.mp4");
        let previous = mp4::sample(65536);
        std::fs::write(&target, &previous)?;
        let (server, hits) = serve(200, 0, 1024 * 1024, vec![0x71; 300_000], true).await?;
        let received = tokio::sync::Notify::new();
        tokio::select! {
            _ = received.notified() => {}
            result = stream(vec![server.clone()], URL, &target, |n, _| {
                if n > 192 * 1024 {
                    received.notify_one();
                }
            }) => panic!("unexpected end of stalled preview: {result:?}"),
            _ = tokio::time::sleep(Duration::from_secs(4)) => panic!("no progress"),
        }
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        assert_eq!(std::fs::read(&target)?, previous);
        assert_eq!(std::fs::read_dir(dir.path())?.count(), 1);
        assert!(
            !server.rank().0,
            "closing the viewer is not a network failure"
        );
        Ok(())
    }

    #[test]
    fn only_paths_on_the_catalogue_origin_are_allowed() {
        for invalid in [
            "//other.test/v",
            r"/\other.test/v",
            "/../v",
            "http://other.test/v",
        ] {
            assert!(source(invalid).is_err());
        }
        assert_eq!(
            source("/media/42/video.mp4").unwrap(),
            format!("{ORIGIN}/media/42/video.mp4")
        );
    }
}
