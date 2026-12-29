use super::{
    catalog,
    download::{self, Request},
    files::{self, Key},
    mp4,
    network::Route,
    site,
};
use crate::{
    naming,
    queue::{self, State},
};
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    io::{Seek, SeekFrom, Write},
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    sync::watch,
};

#[test]
#[ignore = "live silent landscape only, isolated profile"]
fn official_originals() -> Result<()> {
    ensure!(
        std::env::var_os("BING_WALLPAPER_TEST_PROFILE").is_some(),
        "test profile required"
    );
    crate::runtime()?.block_on(async {
        let clip = catalog::detail("starlit-landscape", false).await?;
        for (fmt, n, sha) in [
            (
                "hd",
                4117034,
                "2b6d37dbee04b688d1bbde060f7d59d6d2d905fa169fc8f1eca4c350aef614a3",
            ),
            (
                "4k",
                22244301,
                "b9c76ec0edac72f41213a8456de0d45326de4eb36d79ee26bb0330714a4d329a",
            ),
        ] {
            let key = Key::parse(&format!("motion:7286:{fmt}:starlit-landscape"))?;
            let expected = key.track(&clip)?;
            queue::begin(&key.text())?;
            let now = Instant::now();
            let outcome = download::download(key.text()).await;
            queue::finish(&key.text());
            let (path, reused) = outcome?;
            let movie = mp4::file(&path)?;
            let size = path.metadata()?.len();
            let hash = naming::digest(&path)?;
            println!(
                "{} x {} · {} · {size} bytes · {} ms · reused={reused} · {hash}",
                movie.width,
                movie.height,
                String::from_utf8_lossy(&movie.codec),
                now.elapsed().as_millis()
            );
            ensure!(
                movie.width == expected.width
                    && movie.height == expected.height
                    && size == n
                    && hash == sha
            );
            ensure!(download::download(key.text()).await? == (path, true));
        }
        ensure!(files::local()?.len() >= 2);
        Ok(())
    })
}

#[derive(Default)]
struct Samples {
    peak: AtomicUsize,
    live: AtomicUsize,
    starts: Mutex<Vec<usize>>,
    requests: AtomicUsize,
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Ranges,
    Whole,
    Invalid,
    IgnoreAfterProbe,
    BusyOnce,
    Deny,
    Truncated,
}
async fn mirror(bytes: Vec<u8>, mode: Mode) -> Result<(String, Arc<Samples>)> {
    let server = TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}/sample", server.local_addr()?);
    let logs = Arc::new(Samples::default());
    let sample = logs.clone();
    let data = Arc::new(bytes);
    tokio::spawn(async move {
        while let Ok((socket, _)) = server.accept().await {
            let mut reader = BufReader::new(socket);
            let log = sample.clone();
            let video = data.clone();
            tokio::spawn(async move {
                let mut line = String::new();
                let mut span = None;
                loop {
                    line.clear();
                    if reader.read_line(&mut line).await? == 0 || line == "\r\n" {
                        break;
                    }
                    if let Some(v) = line.to_lowercase().trim().strip_prefix("range: bytes=") {
                        let (a, b) = v.split_once('-').context("range")?;
                        span = Some((a.parse::<usize>()?, b.parse::<usize>()?));
                    }
                }
                let n = log.requests.fetch_add(1, Ordering::SeqCst);
                if mode == Mode::Deny || (mode == Mode::BusyOnce && n == 0) {
                    let status = if mode == Mode::Deny {
                        "403 Forbidden"
                    } else {
                        "503 Busy"
                    };
                    reader.into_inner().write_all(format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await?;
                    return Ok(());
                }
                let len = video.len();
                let (first, last) = span.unwrap_or((0, len - 1));
                let requested = (last + 1).min(len) - first;
                let probe = requested == 65536;
                let partial = span.is_some()
                    && mode != Mode::Whole
                    && mode != Mode::Truncated
                    && (mode != Mode::IgnoreAfterProbe || probe);
                let (from, to) = if partial {
                    (first, last.min(len - 1))
                } else {
                    (0, len - 1)
                };
                let status = if partial {
                    let offset = if mode == Mode::Invalid {
                        from + 1
                    } else {
                        from
                    };
                    format!("206 Partial Content\r\nContent-Range: bytes {offset}-{to}/{len}")
                } else {
                    "200 OK".to_string()
                };
                let mut stream = reader.into_inner();
                stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nContent-Type: video/mp4\r\nConnection: close\r\n\r\n",to-from+1).as_bytes()).await?;
                if !probe {
                    log.starts.lock().unwrap().push(from);
                    let n = log.live.fetch_add(1, Ordering::SeqCst) + 1;
                    log.peak.fetch_max(n, Ordering::SeqCst);
                }
                for chunk in video[from..=to].chunks(16 * 1024) {
                    if stream.write_all(chunk).await.is_err() || mode == Mode::Truncated {
                        break;
                    }
                    if partial && !probe {
                        tokio::time::sleep(Duration::from_millis(7)).await;
                    }
                }
                if !probe {
                    log.live.fetch_sub(1, Ordering::SeqCst);
                }
                Ok::<_, anyhow::Error>(())
            });
        }
    });
    Ok((url, logs))
}

fn job(work: &std::path::Path, url: String, key: &str) -> Request {
    Request {
        url,
        referer: "http://localhost/".to_string(),
        work: work.to_owned(),
        key: key.into(),
    }
}
async fn pause(req: &Request) -> Result<()> {
    let (tx, mut rx) = watch::channel(State::Running);
    let watcher = async {
        for _ in 0..500 {
            if download::progress()
                .iter()
                .any(|p| p["id"] == req.key && p["received"].as_u64().is_some_and(|n| n >= 131072))
            {
                tx.send_replace(State::Paused);
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        tx.send_replace(State::Paused);
    };
    let (outcome, _) = tokio::join!(
        download::fetch(req, &mut rx, vec![Route::fixture()]),
        watcher
    );
    ensure!(outcome.unwrap_err().to_string().contains("queue:paused"));
    ensure!(req.work.with_extension("resume").is_file() && !req.work.exists());
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 3)]
async fn highest_parallelism_and_a_new_worker_resume_only_valid_chunks() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let work = temp.path().join("file");
    let bytes = mp4::sample(16 * 1024 * 1024);
    let (url, log) = mirror(bytes.clone(), Mode::Ranges).await?;
    let req = job(&work, url.clone(), "test:resume");
    pause(&req).await?;
    let mut part = fs::OpenOptions::new()
        .write(true)
        .open(work.with_extension("part"))?;
    part.seek(SeekFrom::Start(4200))?;
    part.write_all(b"bit-flip")?;
    drop(part);
    log.starts.lock().unwrap().clear();
    let (_tx, mut rx) = watch::channel(State::Running);
    let report = download::fetch(
        &job(&work, url, "test:resume"),
        &mut rx,
        vec![Route::fixture()],
    )
    .await?;
    println!(
        "lanes={} resumed={} peak={}",
        report.lanes,
        report.resumed,
        log.peak.load(Ordering::SeqCst)
    );
    ensure!(report.lanes == 16 && report.resumed > 0 && log.peak.load(Ordering::SeqCst) >= 8);
    ensure!(
        log.starts.lock().unwrap().contains(&0),
        "corrupt first part must be transferred again"
    );
    ensure!(fs::read(work)? == bytes);
    Ok(())
}

#[tokio::test]
async fn a_transient_first_range_retries_but_denial_stops_immediately() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let work = temp.path().join("file");
    let bytes = mp4::sample(200_000);
    let (url, log) = mirror(bytes.clone(), Mode::BusyOnce).await?;
    let (_tx, mut rx) = watch::channel(State::Running);
    let route = Route::fixture();
    download::fetch(&job(&work, url, "test:busy"), &mut rx, vec![route.clone()]).await?;
    ensure!(log.requests.load(Ordering::SeqCst) >= 4 && route.warm());
    ensure!(fs::read(&work)? == bytes);
    let (url, log) = mirror(bytes.clone(), Mode::Deny).await?;
    let err = download::fetch(&job(&work, url, "test:deny"), &mut rx, vec![route])
        .await
        .unwrap_err();
    ensure!(err.to_string().contains("motion.denied"));
    ensure!(log.requests.load(Ordering::SeqCst) == 1 && fs::read(work)? == bytes);
    Ok(())
}

#[tokio::test]
async fn old_partial_is_discarded_when_remote_content_changes_at_equal_length() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let work = temp.path().join("file");
    let mut bytes = mp4::sample(4 * 1024 * 1024);
    let (url, _) = mirror(bytes.clone(), Mode::Ranges).await?;
    pause(&job(&work, url, "test:replaced")).await?;
    bytes[8192] = 1;
    let (url, _) = mirror(bytes.clone(), Mode::Ranges).await?;
    let (_tx, mut rx) = watch::channel(State::Running);
    let report = download::fetch(
        &job(&work, url, "test:replaced"),
        &mut rx,
        vec![Route::fixture()],
    )
    .await?;
    ensure!(report.resumed == 0 && fs::read(work)? == bytes);
    Ok(())
}
#[tokio::test]
async fn ignore_range_goes_single_stream_and_invalid_replies_fail() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let bytes = mp4::sample(3 * 1024 * 1024);
    for (i, mode) in [
        Mode::Whole,
        Mode::IgnoreAfterProbe,
        Mode::Invalid,
        Mode::Truncated,
    ]
    .into_iter()
    .enumerate()
    {
        let work = temp.path().join(format!("file{i}"));
        let (url, _) = mirror(bytes.clone(), mode).await?;
        let (_tx, mut rx) = watch::channel(State::Running);
        let req = job(&work, url, "test:fallback");
        let result = download::fetch(&req, &mut rx, vec![Route::fixture()]).await;
        if matches!(mode, Mode::Whole | Mode::IgnoreAfterProbe) {
            ensure!(result?.lanes == 1 && fs::read(work)? == bytes);
        } else {
            ensure!(result.is_err());
        }
    }
    Ok(())
}

#[test]
fn preserves_user_files_and_respects_the_shared_template() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().to_path_buf();
    let settings = crate::settings::AppSettings {
        download_dir: Some(root.clone()),
        download_filename: "{source}-{title}-{resolution}".into(),
        ..Default::default()
    };
    let key = Key::parse("motion:22:hd:lake")?;
    let clip = site::detail(
        "lake",
        r#"<h1><span>Lake</span></h1><a href=/dl/hd/22>HD (2Mb) 1920x1080 mp4 file</a>"#,
    )?;
    let dest = files::Destination::open(&key, &settings)?;
    let user = root.join("MotionBGS-Lake-1920x1080.mp4");
    fs::write(&user, b"kept")?;
    fs::write(&dest.work, mp4::sample(4096))?;
    let (tx, _) = watch::channel(State::Running);
    let output = dest.publish(&key, clip, &tx)?;
    ensure!(output != user && fs::read(&user)? == b"kept");
    drop(dest);
    let second = files::Destination::open(&key, &settings)?;
    ensure!(second.previous.unwrap().path == output);
    Ok(())
}
