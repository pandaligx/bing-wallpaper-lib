//! A foreground-only, read-only origin for the bundled React document.
//! The system web engines need seekable media. A single unguessable scope
//! serves immutable assets and a bounded set of opaque cache handles. There
//! is deliberately no command endpoint, filesystem lookup by URL, or proxy.
use anyhow::Result;
use futures_util::TryStreamExt;
use http_body_util::{BodyExt, Full, StreamBody, combinators::UnsyncBoxBody};
use hyper::{
    Method, Request, Response, StatusCode,
    body::{Bytes, Frame},
    header,
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::TokioIo;
use std::{
    collections::VecDeque,
    convert::Infallible,
    io::{self, SeekFrom},
    net::{Ipv4Addr, TcpListener},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncSeekExt},
    sync::Semaphore,
};
use tokio_util::{io::ReaderStream, sync::CancellationToken};

type Body = UnsyncBoxBody<Bytes, io::Error>;
const DOCUMENT: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/index.html"));
const STYLE: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/surface.css"));
const SCRIPT: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/surface.js"));
const ICON: &[u8] = include_bytes!("../../../icon.png");
const POLICY: &str = concat!(
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; ",
    "img-src 'self' blob: data: https://bing.com https://*.bing.com; ",
    "media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; ",
    "object-src 'none'; base-uri 'none'; form-action 'none'"
);

#[derive(Clone)]
struct Media {
    id: u128,
    path: PathBuf,
    mime: &'static str,
}
struct Session {
    host: String,
    path: String,
    root: String,
    stop: CancellationToken,
    images: Mutex<VecDeque<Media>>,
    video: Mutex<Option<Media>>,
}
static ACTIVE: Mutex<Option<Arc<Session>>> = Mutex::new(None);

pub(super) fn available() -> bool {
    !(DOCUMENT.is_empty() || STYLE.is_empty() || SCRIPT.is_empty())
}

/// This app has one WebView. Its session also scopes outstanding file reads.
pub(super) fn begin() -> Result<String> {
    if !available() {
        return Ok(String::new());
    }
    let (listener, s) = session()?;
    let runtime = crate::runtime()?;
    let listener = {
        let _entered = runtime.enter();
        tokio::net::TcpListener::from_std(listener)?
    };
    let root = s.root.clone();
    if let Some(old) = ACTIVE
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .replace(s.clone())
    {
        old.stop.cancel();
    }
    runtime.spawn(serve(listener, s));
    Ok(root)
}

fn session() -> Result<(TcpListener, Arc<Session>)> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    listener.set_nonblocking(true)?;
    let host = listener.local_addr()?.to_string();
    let path = format!("/{:032x}/", rand::random::<u128>());
    let root = format!("http://{host}{path}");
    Ok((
        listener,
        Arc::new(Session {
            host,
            path,
            root,
            stop: CancellationToken::new(),
            images: Mutex::default(),
            video: Mutex::default(),
        }),
    ))
}

pub(super) fn end(root: &str) {
    if let Some(s) = ACTIVE
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .take_if(|s| s.root == root)
    {
        s.stop.cancel();
    }
}

pub(super) fn clear_video() {
    if let Some(session) = ACTIVE.lock().unwrap_or_else(|p| p.into_inner()).as_ref() {
        session
            .video
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take();
    }
}

pub(super) fn publish(root: &str, src: String, video: bool) -> Result<String, String> {
    let session = ACTIVE
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .clone()
        .filter(|s| s.root == root)
        .ok_or("view closed")?;
    session.register(src, video)
}

impl Session {
    fn register(&self, src: String, video: bool) -> Result<String, String> {
        if self.stop.is_cancelled() {
            return Err("view closed".to_owned());
        }
        if !video
            && (src.starts_with("data:image/jpeg;base64,")
                || src.starts_with("data:image/webp;base64,"))
        {
            return Ok(src);
        }
        let path = url::Url::parse(&src)
            .ok()
            .filter(|url| {
                url.scheme() == "file"
                    && url.host().is_none()
                    && url.query().is_none()
                    && url.fragment().is_none()
            })
            .and_then(|u| u.to_file_path().ok())
            .ok_or("invalid preview")?;
        let mime = match (path.extension().and_then(|s| s.to_str()), video) {
            (Some("mp4"), true) => "video/mp4",
            (Some("jpg" | "jpeg"), false) => "image/jpeg",
            (Some("webp"), false) => "image/webp",
            (Some("png"), false) => "image/png",
            _ => return Err("invalid media type".to_owned()),
        };
        let id = rand::random::<u128>();
        let entry = Media { id, path, mime };
        if video {
            self.video
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .replace(entry);
        } else {
            let mut images = self.images.lock().unwrap_or_else(|p| p.into_inner());
            if images.len() >= 512 {
                images.pop_front();
            }
            images.push_back(entry);
        }
        Ok(format!("media/{id:032x}"))
    }
}

async fn serve(listener: tokio::net::TcpListener, s: Arc<Session>) {
    let connections = Arc::new(Semaphore::new(20));
    loop {
        let accepted = tokio::select! {
            biased;
            _ = s.stop.cancelled() => return,
            result = listener.accept() => result,
        };
        let Ok((socket, peer)) = accepted else {
            // A cancelled TCP handshake is local to one connection.
            // Do not take down every subsequent preview.
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        };
        let Ok(permit) = connections.clone().try_acquire_owned() else {
            continue;
        };
        if !peer.ip().is_loopback() {
            continue;
        }
        let page = s.clone();
        let stop = s.stop.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let service = service_fn(move |request| respond(page.clone(), request));
            // Connections are independent and cancellable, including an MP4
            // reader waiting on a paused player when the window disappears.
            let mut builder = http1::Builder::new();
            builder.max_buf_size(16 * 1024).keep_alive(false);
            tokio::select! {
                _ = stop.cancelled() => {},
                _ = tokio::time::timeout(Duration::from_secs(90),
                    builder.serve_connection(TokioIo::new(socket),service)) => {}
            }
        });
    }
}

fn full(data: Bytes) -> Body {
    Full::new(data)
        .map_err(|never| match never {})
        .boxed_unsync()
}

fn reply(status: StatusCode, mime: &'static str, body: Body) -> Response<Body> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::REFERRER_POLICY, "no-referrer")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CONTENT_SECURITY_POLICY, POLICY)
        .header("cross-origin-resource-policy", "same-origin")
        .header(
            "permissions-policy",
            "camera=(), microphone=(), geolocation=()",
        )
        .body(body)
        .expect("static response headers")
}
fn not_found() -> Response<Body> {
    reply(StatusCode::NOT_FOUND, "text/plain", full(Bytes::new()))
}

impl Session {
    fn resource<'a, T>(&self, req: &'a Request<T>) -> Option<&'a str> {
        if self.stop.is_cancelled()
            || !matches!(*req.method(), Method::GET | Method::HEAD)
            || req.uri().authority().is_some()
            || req.uri().query().is_some()
            || [
                header::HOST,
                header::ORIGIN,
                header::RANGE,
                header::HeaderName::from_static("sec-fetch-site"),
            ]
            .iter()
            .any(|name| req.headers().get_all(name).iter().nth(1).is_some())
            || req.headers().get(header::HOST)?.as_bytes() != self.host.as_bytes()
            || req
                .headers()
                .get("sec-fetch-site")
                .is_some_and(|v| v != "none" && v != "same-origin")
            || req
                .headers()
                .get(header::ORIGIN)
                .is_some_and(|v| v.as_bytes() != format!("http://{}", self.host).as_bytes())
        {
            return None;
        }
        req.uri().path().strip_prefix(&self.path)
    }
    fn asset(&self, name: &str) -> Option<Media> {
        let raw = name.strip_prefix("media/")?;
        if raw.len() != 32 || !raw.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        let id = u128::from_str_radix(raw, 16).ok()?;
        if let Some(m) = self.video.lock().ok()?.as_ref().filter(|m| m.id == id) {
            return Some(m.clone());
        }
        self.images
            .lock()
            .ok()?
            .iter()
            .find(|m| m.id == id)
            .cloned()
    }
}

async fn respond<T>(s: Arc<Session>, req: Request<T>) -> Result<Response<Body>, Infallible> {
    let Some(name) = s.resource(&req) else {
        return Ok(not_found());
    };
    let head = req.method() == Method::HEAD;
    let (mime, data) = match name {
        "index.html" => ("text/html; charset=utf-8", DOCUMENT),
        "surface.js" => ("text/javascript; charset=utf-8", SCRIPT),
        "surface.css" => ("text/css; charset=utf-8", STYLE),
        "icon.png" => ("image/png", ICON),
        "catalog.json" => {
            let result = tokio::task::spawn_blocking(crate::catalog::list).await;
            return Ok(match result {
                Ok(Ok(json)) => {
                    let len = json.len();
                    let mut res = reply(
                        StatusCode::OK,
                        "application/json",
                        full(if head { Bytes::new() } else { json.into() }),
                    );
                    res.headers_mut().insert(header::CONTENT_LENGTH, len.into());
                    res
                }
                _ => not_found(),
            });
        }
        _ => {
            if let Some(day) = name.strip_prefix("bing/") {
                return Ok(bing_preview(day, head)
                    .await
                    .unwrap_or_else(|_| not_found()));
            }
            let Some(item) = s.asset(name) else {
                return Ok(not_found());
            };
            return Ok(file_response(item, head, req.headers().get(header::RANGE))
                .await
                .unwrap_or_else(|_| not_found()));
        }
    };
    let mut res = reply(
        StatusCode::OK,
        mime,
        full(Bytes::from_static(if head { b"" } else { data })),
    );
    if name != "icon.png" {
        res.headers_mut().insert(
            header::CONTENT_ENCODING,
            header::HeaderValue::from_static("deflate"),
        );
    }
    res.headers_mut()
        .insert(header::CONTENT_LENGTH, data.len().into());
    Ok(res)
}

// Web views cannot read cross-origin image byte progress. Only an indexed
// Bing date may be requested here. Keep the vetted URL, redirect checks and
// system proxy in Rust and let a cancelled fetch drop the upstream stream.
async fn bing_preview(day: &str, head: bool) -> Result<Response<Body>> {
    const MAX: u64 = 24 * 1024 * 1024;
    anyhow::ensure!(day.len() == 10);
    let photo = crate::catalog::entry(day)?;
    let url = url::Url::parse(&photo.preview_url())?;
    anyhow::ensure!(
        crate::transfer::bing_asset(&url)
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
    );
    let client = crate::transfer::image_client()?;
    let request = if head {
        client.head(url)
    } else {
        client.get(url)
    };
    let response = request.send().await?.error_for_status()?;
    let length = response.content_length();
    anyhow::ensure!(length.is_none_or(|n| (1..=MAX).contains(&n)));
    anyhow::ensure!(
        response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|h| h.to_str().ok())
            .is_some_and(|ct| ct.split(';').next() == Some("image/jpeg"))
    );
    let body = if head {
        full(Bytes::new())
    } else {
        let frames =
            futures_util::stream::try_unfold((response, MAX), |(mut input, budget)| async move {
                let Some(chunk) = input.chunk().await.map_err(io::Error::other)? else {
                    return Ok::<_, io::Error>(None);
                };
                let left = budget
                    .checked_sub(chunk.len() as u64)
                    .ok_or_else(|| io::Error::other("oversize"))?;
                Ok(Some((Frame::data(chunk), (input, left))))
            });
        StreamBody::new(frames).boxed_unsync()
    };
    let mut res = reply(StatusCode::OK, "image/jpeg", body);
    if let Some(n) = length {
        res.headers_mut().insert(header::CONTENT_LENGTH, n.into());
    }
    Ok(res)
}

/// Inclusive single range. Invalid and multipart requests receive 416.
fn range(raw: &str, length: u64) -> Option<(u64, u64)> {
    let (a, b) = raw.strip_prefix("bytes=")?.split_once('-')?;
    let last = length.checked_sub(1)?;
    if !a.bytes().chain(b.bytes()).all(|c| c.is_ascii_digit()) {
        return None;
    }
    let (lo, hi) = if a.is_empty() {
        let count = b.parse().ok()?;
        (length.saturating_sub(count), last)
    } else {
        (
            a.parse().ok()?,
            if b.is_empty() {
                last
            } else {
                last.min(b.parse().ok()?)
            },
        )
    };
    (lo <= hi).then_some((lo, hi))
}

async fn file_response(
    item: Media,
    head: bool,
    requested: Option<&header::HeaderValue>,
) -> io::Result<Response<Body>> {
    let meta = tokio::fs::symlink_metadata(&item.path).await?;
    if !meta.is_file() || meta.len() == 0 {
        return Ok(not_found());
    }
    let mut file = File::open(&item.path).await?;
    let length = file.metadata().await?.len();
    if length != meta.len() {
        return Ok(not_found());
    }
    let (lo, hi, status) = match requested {
        None => (0, length - 1, StatusCode::OK),
        Some(req) => match req.to_str().ok().and_then(|v| range(v, length)) {
            Some((lo, hi)) => (lo, hi, StatusCode::PARTIAL_CONTENT),
            None => {
                let mut res = reply(
                    StatusCode::RANGE_NOT_SATISFIABLE,
                    "text/plain",
                    full(Bytes::new()),
                );
                res.headers_mut().insert(
                    header::CONTENT_RANGE,
                    format!("bytes */{length}").parse().unwrap(),
                );
                return Ok(res);
            }
        },
    };
    let size = hi - lo + 1;
    let body = if head {
        full(Bytes::new())
    } else {
        file.seek(SeekFrom::Start(lo)).await?;
        let frames = ReaderStream::with_capacity(file.take(size), 64 * 1024).map_ok(Frame::data);
        StreamBody::new(frames).boxed_unsync()
    };
    let mut res = reply(status, item.mime, body);
    let headers = res.headers_mut();
    if requested.is_some() {
        headers.insert(
            header::CONTENT_RANGE,
            format!("bytes {lo}-{hi}/{length}").parse().unwrap(),
        );
    }
    headers.insert(
        header::ACCEPT_RANGES,
        header::HeaderValue::from_static("bytes"),
    );
    headers.insert(header::CONTENT_LENGTH, size.into());
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(s: &Session, name: &str) -> hyper::http::request::Builder {
        Request::builder()
            .uri(format!("{}{name}", s.path))
            .header(header::HOST, &s.host)
    }

    #[tokio::test]
    async fn session_checks_authority_origin_site_and_immutable_route() {
        let (_server, page) = session().unwrap();
        let direct = req(&page, "index.html")
            .header(header::ORIGIN, format!("http://{}", page.host))
            .header("sec-fetch-site", "same-origin")
            .body(())
            .unwrap();
        let good = respond(page.clone(), direct).await.unwrap();
        assert_eq!(good.status(), StatusCode::OK);
        assert_eq!(good.headers()[header::REFERRER_POLICY], "no-referrer");
        assert_eq!(good.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(
            good.headers()["cross-origin-resource-policy"],
            "same-origin"
        );
        assert!(
            !good
                .headers()
                .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN)
        );
        let policy = good.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        assert!(policy.contains("script-src 'self';"));
        assert!(policy.contains("frame-ancestors 'none';"));
        for bad in [
            Request::builder()
                .uri("/index.html")
                .header(header::HOST, &page.host),
            Request::builder()
                .uri(format!("{}index.html", page.root))
                .header(header::HOST, &page.host),
            Request::builder()
                .uri(format!("{}index.html", page.path))
                .header(header::HOST, "localhost:1234"),
            req(&page, "index.html").header(header::HOST, "bad.test"),
            req(&page, "index.html").header(header::ORIGIN, "null"),
            req(&page, "index.html").header("sec-fetch-site", "cross-site"),
            req(&page, "index.html").header("sec-fetch-site", "same-site"),
            req(&page, "index.html").method(Method::POST),
            req(&page, "index.html?name=1"),
            req(&page, "../index.html"),
            req(&page, "%2e%2e/secret.txt"),
            req(&page, "file:///windows.ini"),
            req(&page, "media/%2fprivate"),
            req(&page, "command"),
            req(&page, "bing/not-a-day"),
        ] {
            let bad = bad.body(()).unwrap();
            let label = bad.uri().clone();
            let response = respond(page.clone(), bad).await.unwrap();
            assert_eq!(response.status(), StatusCode::NOT_FOUND, "{label}");
        }
        page.stop.cancel();
        assert_eq!(
            respond(page.clone(), req(&page, "icon.png").body(()).unwrap())
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );
        assert!(
            page.register("data:image/jpeg;base64,AA==".into(), false)
                .is_err()
        );
    }

    #[test]
    fn accepts_only_one_satisfiable_span_with_checked_arithmetic() {
        for (raw, valid) in [
            ("bytes=0-0", (0, 0)),
            ("bytes=22-", (22, 99)),
            ("bytes=0-101", (0, 99)),
            ("bytes=-20", (80, 99)),
            ("bytes=-101", (0, 99)),
            ("bytes=99-99", (99, 99)),
        ] {
            assert_eq!(range(raw, 100), Some(valid), "{raw}");
            assert_eq!(range(raw, 0), None);
        }
        for raw in [
            "bytes=100-",
            "bytes=-0",
            "bytes=-",
            "bytes=4-2",
            "bytes=3-4,9-11",
            "bytes=1--1",
            "bits=0-1",
            "bytes=4 -7",
            "bytes=+1-2",
            "bytes=-18446744073709551616",
        ] {
            assert_eq!(range(raw, 100), None, "{raw}");
        }
    }

    #[tokio::test]
    async fn mp4_seeks_return_correct_bytes_and_revoked_handles_do_not_retarget() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("蓝色星空 4K.mp4");
        std::fs::write(&path, b"0123456789").unwrap();
        let uri = url::Url::from_file_path(&path).unwrap();
        let (_server, page) = session().unwrap();
        let name = page.register(uri.to_string(), true).unwrap();
        assert_eq!(name.len(), 38);
        assert!(!name.contains("mp4"));
        let head = req(&page, &name).method(Method::HEAD).body(()).unwrap();
        let info = respond(page.clone(), head).await.unwrap();
        assert_eq!(info.status(), StatusCode::OK);
        assert_eq!(info.headers()[header::CONTENT_LENGTH], "10");
        assert_eq!(info.headers()[header::CONTENT_TYPE], "video/mp4");
        assert!(
            info.into_body()
                .collect()
                .await
                .unwrap()
                .to_bytes()
                .is_empty()
        );

        let get = |range: &str| req(&page, &name).header(header::RANGE, range);
        let piece = respond(page.clone(), get("bytes=2-6").body(()).unwrap())
            .await
            .unwrap();
        assert_eq!(piece.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(piece.headers()[header::CONTENT_RANGE], "bytes 2-6/10");
        assert_eq!(piece.headers()[header::CONTENT_LENGTH], "5");
        assert_eq!(
            piece.into_body().collect().await.unwrap().to_bytes(),
            "23456"
        );
        let out_of_bounds = respond(page.clone(), get("bytes=11-").body(()).unwrap())
            .await
            .unwrap();
        assert_eq!(out_of_bounds.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(out_of_bounds.headers()[header::CONTENT_RANGE], "bytes */10");
        let multiple = get("bytes=0-1")
            .header(header::RANGE, "bytes=2-3")
            .body(())
            .unwrap();
        assert_eq!(
            respond(page.clone(), multiple).await.unwrap().status(),
            StatusCode::NOT_FOUND
        );
        let next = page.register(uri.to_string(), true).unwrap();
        assert_ne!(name, next);
        assert!(page.asset(&name).is_none());
        assert!(page.asset(&next).is_some());
        std::fs::remove_file(&path).unwrap();
        let missing = req(&page, &next).body(()).unwrap();
        assert_eq!(
            respond(page.clone(), missing).await.unwrap().status(),
            StatusCode::NOT_FOUND
        );
    }

    #[test]
    fn image_handles_are_bounded_scoped_and_separate_from_video() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("cover.jpg");
        let uri = url::Url::from_file_path(path).unwrap().to_string();
        let (_a, a) = session().unwrap();
        let (_b, b) = session().unwrap();
        assert_ne!(a.path, b.path);
        for url in [
            "file://remote/share/cover.jpg",
            "https://example.test/cover.jpg",
            "file:///C:/sample.exe",
            "data:text/html,x",
            "file:///C:/cover.jpg?file=foo",
        ] {
            assert!(a.register(url.to_owned(), false).is_err(), "{url}");
        }
        assert!(a.register(uri.clone(), true).is_err());
        let first = a.register(uri.clone(), false).unwrap();
        assert!(b.asset(&first).is_none());
        for _ in 0..512 {
            let current = a.register(uri.clone(), false).unwrap();
            assert!(a.asset(&current).is_some());
        }
        assert_eq!(a.images.lock().unwrap().len(), 512);
        assert!(a.asset(&first).is_none());
    }
}
