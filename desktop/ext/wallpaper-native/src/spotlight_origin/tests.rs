use super::*;
use crate::{queue, settings::AppSettings, spotlight::Photo, transfer::ImageSource};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, path::Path};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn archive() -> impl Iterator<Item = Photo> {
    crate::spotlight::test_archive().into_values()
}

#[test]
fn regional_originals_derive_only_from_pinned_sources() {
    let (mut github, mut archive_org, mut microsoft) = (0, 0, 0);
    for photo in archive() {
        let cn = routes(&photo, Some(region::Source::GitCode)).unwrap();
        let global = routes(&photo, Some(region::Source::GitHub)).unwrap();
        assert_eq!(global[0].url.as_str(), photo.url);
        assert!(
            cn.iter()
                .all(|r| r.url.scheme() == "https" && r.host() != "raw.githubusercontent.com")
        );
        match global[0].host() {
            "raw.githubusercontent.com" => {
                github += 1;
                assert_eq!(cn.len(), 4);
                let parts: Vec<_> = global[0]
                    .url
                    .path()
                    .trim_start_matches('/')
                    .splitn(4, '/')
                    .collect();
                let expected = format!("/gh/{}/{}@{}/{}", parts[0], parts[1], parts[2], parts[3]);
                assert!(
                    cn[..3]
                        .iter()
                        .all(|r| r.kind == Kind::Static && r.url.path() == expected)
                );
                assert_eq!(cn[3].host(), "api.github.com");
                assert!(cn[3].url.path().ends_with(photo.git_blob.as_ref().unwrap()));
            }
            "archive.org" => {
                archive_org += 1;
                assert_eq!(cn.len(), 3, "{}", photo.url);
                assert_ne!(cn[0].host(), cn[1].host());
                assert!(cn.iter().all(|r| spotlight::allowed(&r.url)));
                assert_eq!(cn[2].url.as_str(), photo.url);
            }
            "res.public.onecdn.static.microsoft" => {
                microsoft += 1;
                assert_eq!(
                    cn.iter().map(Route::host).collect::<Vec<_>>(),
                    [
                        "res.cdn.office.net",
                        "res-2.cdn.office.net",
                        "res-2.public.onecdn.static.microsoft",
                        "res.public.onecdn.static.microsoft"
                    ]
                );
                assert!(
                    cn.iter()
                        .chain(&global)
                        .all(|r| r.microsoft() && r.url.path() == global[0].url.path())
                );
                assert_eq!(global.len(), 4);
                assert!(cn[0].stream_only());
                assert!(!cn[1].stream_only());
                assert_eq!(cn[1].kind, Kind::MicrosoftRange);
                assert_eq!(cn[0].kind, Kind::Microsoft);
                assert_eq!(cn[3].url.as_str(), photo.url);
            }
            _ => assert_eq!(cn.len(), 1),
        }
    }
    println!(
        "CN routes: {github} GitHub, {archive_org} Internet Archive and {microsoft} Microsoft, zero raw requests"
    );
    assert!(github > 1500 && archive_org > 2500 && microsoft > 300);
}

#[test]
fn untrusted_feeds_cannot_inject_endpoints() {
    let mut photo = archive()
        .find(|p| p.url.contains("raw.githubusercontent.com"))
        .unwrap();
    let domestic = Some(region::Source::GitCode);
    photo.git_blob = Some("../contents".into());
    assert!(
        routes(&photo, domestic)
            .unwrap()
            .iter()
            .all(|r| r.kind != Kind::Blob)
    );
    for url in [
        "https://localhost/images/file.jpg",
        "https://raw.githubusercontent.com/arbitrary/repo/main/1.jpg",
        "https://archive.org/download/random/p.jpg",
        "http://res.public.onecdn.static.microsoft/image",
        "https://api.github.com/repos/user/repo/git/blobs/abc",
        "file:///tmp/p.jpg",
    ] {
        photo.url = url.to_owned();
        assert!(routes(&photo, domestic).is_err(), "{url}");
    }
}

fn fixture() -> (Photo, Vec<u8>) {
    let mut bytes = Vec::new();
    image::codecs::jpeg::JpegEncoder::new(&mut bytes)
        .encode_image(&image::RgbImage::new(32, 18))
        .unwrap();
    let photo = serde_json::from_value(serde_json::json!({
        "id":format!("spotlight-{:x}", Sha256::digest(&bytes)), "date":"2024-01-01",
        "title":"", "description":"", "copyright":"", "url":"", "width":32, "height":18
    }))
    .unwrap();
    (photo, bytes)
}

#[test]
fn preview_counts_only_the_most_advanced_live_stream_of_the_selected_photo() {
    let id = "spotlight-".to_owned() + &"5".repeat(64);
    let other = "spotlight-".to_owned() + &"6".repeat(64);
    assert!(progress(&id).is_empty());
    let first = Reading::start(&id, Some(800));
    let second = Reading::start(&id, Some(800));
    let different = Reading::start(&other, None);
    first.received.store(260, Ordering::Relaxed);
    second.received.store(64, Ordering::Relaxed);
    different.received.store(777, Ordering::Relaxed);
    assert_eq!(progress(&id), [260, 800]);
    assert_eq!(progress(&other), [777, 0]);
    second.received.store(512, Ordering::Relaxed);
    assert_eq!(progress(&id), [512, 800]);
    drop(second);
    assert_eq!(progress(&id), [260, 800]);
    drop(first);
    assert!(progress(&id).is_empty());
    drop(different);
    assert!(progress(&other).is_empty());
}

#[test]
fn chunked_responses_use_a_known_length_for_pinned_photos() {
    let id = "spotlight-d611b75350e6e95d32d2f9a23ac1c6084ccc76d824693610e609f50a18478ecd";
    let known = Reading::start(id, None);
    assert_eq!(known.total, 2373540);
    assert_eq!(spotlight_media::original_length("broken"), None);
}

enum Reply {
    Reset,
    Stall,
    Bytes(Vec<u8>),
    Drip(Vec<u8>),
    Pause(Vec<u8>, tokio::sync::oneshot::Receiver<()>),
    Raw(&'static str),
}

async fn server(reply: Reply) -> Route {
    let socket = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let url = Url::parse(&format!("http://{}/image", socket.local_addr().unwrap())).unwrap();
    tokio::spawn(async move {
        let (mut stream, _) = socket.accept().await.unwrap();
        if matches!(reply, Reply::Reset) {
            return;
        }
        let mut buf = [0u8; 2048];
        let _ = stream.read(&mut buf).await;
        match reply {
            Reply::Bytes(bytes) => {
                let header = format!(
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
                    bytes.len()
                );
                let _ = stream.write_all(header.as_bytes()).await;
                let _ = stream.write_all(&bytes).await;
            }
            Reply::Drip(bytes) => {
                let header = format!(
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
                    bytes.len()
                );
                let _ = stream.write_all(header.as_bytes()).await;
                for (i, chunk) in bytes.chunks(bytes.len().div_ceil(10)).enumerate() {
                    if i > 0 {
                        tokio::time::sleep(Duration::from_secs(2)).await;
                    }
                    if stream.write_all(chunk).await.is_err() {
                        break;
                    }
                }
            }
            Reply::Pause(bytes, resume) => {
                let header = format!(
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
                    bytes.len()
                );
                let _ = stream.write_all(header.as_bytes()).await;
                let split = bytes.len() / 4;
                let _ = stream.write_all(&bytes[..split]).await;
                if resume.await.is_ok() {
                    let _ = stream.write_all(&bytes[split..]).await;
                }
            }
            Reply::Raw(raw) => {
                let _ = stream.write_all(raw.as_bytes()).await;
            }
            Reply::Stall => {
                let _ = tokio::time::timeout(Duration::from_secs(8), stream.read(&mut buf)).await;
            }
            Reply::Reset => unreachable!(),
        }
    });
    Route {
        url,
        kind: Kind::Static,
    }
}

#[test]
fn paused_http_preview_tracks_the_bytes_read_and_releases_them_on_cancel() {
    let (mut photo, mut jpeg) = fixture();
    // A separate valid JPEG comment makes this fixture unique to this test.
    jpeg.splice(2..2, [0xff, 0xfe, 0, 4, b'5', b'7']);
    photo.id = format!("spotlight-{:x}", Sha256::digest(&jpeg));
    crate::runtime().unwrap().block_on(async {
        for cancel in [false, true] {
            let (tx, rx) = tokio::sync::oneshot::channel();
            let route = server(Reply::Pause(jpeg.clone(), rx)).await;
            let mut pending = Box::pin(request(&route, &photo));
            let expected = [(jpeg.len() / 4) as u32, jpeg.len() as u32];
            let observed = async {
                while progress(&photo.id) != expected {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
            };
            tokio::select! {
                result = &mut pending => panic!("expected a paused transfer: {result:?}"),
                result = tokio::time::timeout(Duration::from_secs(3), observed) => result.unwrap(),
            }
            if cancel {
                drop(pending);
            } else {
                tx.send(()).unwrap();
                assert_eq!(pending.await.unwrap(), jpeg);
            }
            assert!(progress(&photo.id).is_empty());
        }
    });
}

#[test]
fn disconnects_bad_responses_and_stalls_dont_win_or_block() {
    let (mut photo, original) = fixture();
    crate::runtime().unwrap().block_on(async {
        let mut corrupt = original.clone();
        corrupt[10] ^= 1;
        let routes = vec![
            server(Reply::Reset).await,
            server(Reply::Stall).await,
            server(Reply::Bytes(corrupt)).await,
            server(Reply::Bytes(original.clone())).await,
        ];
        let result = tokio::time::timeout(Duration::from_secs(4), race(&photo, routes))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(result, original);
        let bad = vec![
            server(Reply::Raw(
                "HTTP/1.1 200 OK\r\nContent-Length: 200000000\r\n\r\n",
            ))
            .await,
            server(Reply::Raw(
                "HTTP/1.1 200 OK\r\nContent-Length: 90\r\n\r\npartial",
            ))
            .await,
            server(Reply::Raw(
                "HTTP/1.1 302 Found\r\nLocation: https://example.com\r\nContent-Length: 0\r\n\r\n",
            ))
            .await,
            server(Reply::Bytes(b"<html>blocked</html>".to_vec())).await,
        ];
        let failure = race(&photo, bad).await.unwrap_err().to_string();
        for message in ["302", "SHA-256", "大小上限"] {
            assert!(failure.contains(message), "{failure}");
        }
        photo.width += 1;
        assert!(
            race(&photo, vec![server(Reply::Bytes(original)).await])
                .await
                .is_err()
        );
    });
}

#[test]
fn moving_on_or_closing_cancels_a_waiting_preview() {
    let mut photos = archive();
    let id = photos.next().unwrap().id;
    let next = photos.next().unwrap().id;
    crate::runtime().unwrap().block_on(async {
        // Hold the per-photo lock so no request can escape the test. The
        // viewer must abandon a queued load even while a save owns the lock.
        let _guard = spotlight_media::acquire(&id).await.unwrap();
        for target in [next, String::new()] {
            spotlight_media::focus(id.clone());
            let load = spotlight_media::preview(id.clone());
            tokio::pin!(load);
            assert!(
                tokio::time::timeout(Duration::from_millis(20), &mut load)
                    .await
                    .is_err()
            );
            spotlight_media::focus(target);
            let url = tokio::time::timeout(Duration::from_secs(1), load)
                .await
                .unwrap()
                .unwrap();
            assert!(url.is_empty());
        }
        // A stale carousel slide must also relinquish a slow connection.
        let load = spotlight_media::preview(id.clone());
        tokio::pin!(load);
        assert!(
            tokio::time::timeout(Duration::from_millis(20), &mut load)
                .await
                .is_err()
        );
        // Select a different ID on the same lock stripe so the test never
        // attempts a real network request.
        let next_slide = photos.find(|p| p.id[10..12] == id[10..12]).unwrap();
        let second = spotlight_media::preview(next_slide.id);
        tokio::pin!(second);
        tokio::select! {
            biased;
            _ = &mut second => (),
            _ = tokio::time::sleep(Duration::from_millis(1))=>()
        }
        assert!(
            tokio::time::timeout(Duration::from_secs(1), load)
                .await
                .unwrap()
                .unwrap()
                .is_empty()
        );
    });
}

#[test]
fn fallback_restarts_with_a_verified_get_on_an_alternate_server() {
    let (photo, bytes) = fixture();
    crate::runtime().unwrap().block_on(async {
        let routes = vec![
            server(Reply::Stall).await,
            server(Reply::Bytes(bytes.clone())).await,
        ];
        let result = tokio::time::timeout(Duration::from_secs(3), fallback(&photo, routes))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(result, bytes);
    });
}

fn check_file(path: &Path, photo: &Photo) {
    assert_eq!(
        image::image_dimensions(path).unwrap(),
        (photo.width, photo.height)
    );
    assert!(spotlight_media::verified(
        &fs::read(path).unwrap(),
        &photo.id
    ));
}

#[test]
#[ignore = "run in an empty debug test profile, update-region=cn, no originals pack"]
fn live_domestic_preview_and_save() {
    assert!(cfg!(debug_assertions) && std::env::var_os("BING_WALLPAPER_TEST_PROFILE").is_some());
    assert_eq!(region::selected().unwrap(), Some(region::Source::GitCode));
    let mut examples = BTreeMap::new();
    for p in archive() {
        let url = Url::parse(&p.url).unwrap();
        let key = match url.host_str().unwrap() {
            "archive.org" => url.path().split('/').nth(2).unwrap(),
            "raw.githubusercontent.com" => url.path().split('/').nth(1).unwrap(),
            _ => "Microsoft",
        };
        examples.entry(key.to_owned()).or_insert(p);
    }
    assert!(examples.len() >= 18);
    crate::runtime().unwrap().block_on(async {
        for (key, photo) in examples {
            let routes = candidates(&photo).unwrap();
            assert!(
                routes
                    .iter()
                    .all(|r| r.host() != "raw.githubusercontent.com")
            );
            assert!(spotlight_media::stored(&photo.id).await.unwrap().is_none());
            let save = |dir: &Path| {
                transfer::controlled_download(
                    ImageSource::Spotlight(photo.clone()),
                    AppSettings {
                        download_dir: Some(dir.to_owned()),
                        ..Default::default()
                    },
                    tokio::sync::watch::channel(queue::State::Running).0,
                )
            };
            let temp = tempfile::tempdir().unwrap();
            let start = Instant::now();
            let (file, reused) = save(temp.path()).await.unwrap();
            assert!(!reused);
            let download = start.elapsed();
            check_file(&file, &photo);
            let start = Instant::now();
            let uri = spotlight_media::preview(photo.id.clone()).await.unwrap();
            let cold = start.elapsed();
            check_file(&Url::parse(&uri).unwrap().to_file_path().unwrap(), &photo);
            let start = Instant::now();
            assert_eq!(
                uri,
                spotlight_media::preview(photo.id.clone()).await.unwrap()
            );
            let hot = start.elapsed();
            let other = tempfile::tempdir().unwrap();
            let (from_cache, reused) = save(other.path()).await.unwrap();
            assert!(!reused);
            check_file(&from_cache, &photo);
            println!(
                "verified {key} {} {}x{} {}ms download, {}ms preview, {}ms cached",
                photo.date,
                photo.width,
                photo.height,
                download.as_millis(),
                cold.as_millis(),
                hot.as_millis()
            );
        }
    });
}

#[test]
#[ignore = "requires the optional user-owned ZIP for this exact archive"]
fn read_every_original_offline() {
    let mut count = 0;
    for p in archive() {
        let jpg =
            crate::spotlight_pack::original(&p.id).unwrap_or_else(|| panic!("missing {}", p.id));
        if let Some(n) = spotlight_media::original_length(&p.id) {
            assert_eq!(n as usize, jpg.len(), "wrong byte length for {}", p.id);
        }
        let dimensions = imagesize::blob_size(&jpg).unwrap();
        assert_eq!(
            (dimensions.width, dimensions.height),
            (p.width as usize, p.height as usize)
        );
        count += 1;
    }
    println!("verified ZIP originals: {count}");
}

#[test]
#[ignore = "reads the newest Microsoft photo set from the Office hosts, no local originals or system proxy changes"]
fn live_microsoft_without_static_microsoft() {
    let mut photos: Vec<_> = archive()
        .filter(|p| {
            p.url
                .starts_with("https://res.public.onecdn.static.microsoft/creativeservice/")
        })
        .collect();
    let latest = photos.iter().map(|p| p.date).max().unwrap();
    photos.retain(|p| p.date == latest);
    assert!(!photos.is_empty());
    let mut times = Vec::new();
    crate::runtime().unwrap().block_on(async {
        for photo in &photos {
            let mut nodes = routes(photo, Some(region::Source::GitCode)).unwrap();
            nodes.retain(|r| r.host().ends_with(".cdn.office.net"));
            assert_eq!(nodes.len(), 2);
            microsoft::prefer_recent(&mut nodes);
            let start = Instant::now();
            let bytes = race(photo, nodes.clone()).await.unwrap();
            let ms = start.elapsed().as_millis();
            times.push(ms);
            microsoft::prefer_recent(&mut nodes);
            assert!(spotlight_media::verified(&bytes, &photo.id));
            println!(
                "live {} {} {} {}x{} {} {}ms",
                nodes[0].host(),
                photo.date,
                photo.id,
                photo.width,
                photo.height,
                bytes.len(),
                ms
            );
        }
    });
    times.sort_unstable();
    println!(
        "Microsoft {} verified {}, median {}ms, p95 {}ms, max {}ms, no static.microsoft or local cache",
        latest,
        times.len(),
        times[times.len() / 2],
        times[(times.len() * 95).div_ceil(100) - 1],
        times.last().unwrap()
    );
}

fn as_microsoft(mut route: Route) -> Route {
    route.kind = Kind::MicrosoftRange;
    route
}

#[test]
fn microsoft_creative_rewrites_are_not_general_host_aliases() {
    let input = "https://res.public.onecdn.static.microsoft/creativeservice/asset.jpg";
    for bad in [
        input.replace("https:", "http:"),
        input.replace("/asset.jpg", "/folder/asset.jpg"),
        input.replace("asset.jpg", "%2Ftest.jpg"),
        input.replace("asset.jpg", "asset.png"),
        input.replace("creativeservice", "other"),
        input.replace("microsoft", "microsoft.invalid"),
        input.replace("res.public", "user@res.public"),
        format!("{input}?alternate=true"),
        format!("{input}#part"),
    ] {
        assert!(
            microsoft::routes(&Url::parse(&bad).unwrap(), true).is_none(),
            "{bad}"
        );
    }
    let nodes = microsoft::routes(&Url::parse(input).unwrap(), true).unwrap();
    for r in &nodes[..3] {
        assert!(!spotlight::allowed(&r.url));
        assert!(microsoft::routes(&r.url, true).is_none());
    }
}

#[test]
fn failed_microsoft_nodes_cannot_block_a_verified_full_body() {
    crate::runtime()
        .unwrap()
        .block_on(check_microsoft_fallback());
}

async fn check_microsoft_fallback() {
    let (photo, jpeg) = fixture();

    let hung = as_microsoft(server(Reply::Stall).await);
    let valid = as_microsoft(server(Reply::Bytes(jpeg.clone())).await);
    let wrong =
        "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 1-2/3\r\nContent-Length: 2\r\n\r\nxx";
    let bad = as_microsoft(server(Reply::Raw(wrong)).await);
    let result = tokio::time::timeout(Duration::from_secs(3), race(&photo, vec![hung, bad, valid]))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(result, jpeg);
    for reply in [
        Reply::Raw(
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-15/16\r\nContent-Length: 2\r\n\r\nxx",
        ),
        Reply::Raw(
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-524287/64000000\r\nContent-Length: 2\r\n\r\nxx",
        ),
        Reply::Raw(
            "HTTP/1.1 302 Found\r\nLocation: https://example.com\r\nContent-Length: 0\r\n\r\n",
        ),
        Reply::Raw("HTTP/1.1 200 OK\r\nContent-Length: 55000000\r\n\r\n"),
        Reply::Bytes(b"blocked".to_vec()),
    ] {
        assert!(
            request(&as_microsoft(server(reply).await), &photo)
                .await
                .is_err()
        );
    }
}

// A real multipart response where one connection closes in the middle of
// its slice. The next request must ask only for the missing suffix.
#[test]
fn microsoft_range_download_recovers_without_duplicate_bytes() {
    crate::runtime()
        .unwrap()
        .block_on(check_interrupted_ranges());
}

async fn check_interrupted_ranges() {
    let (mut photo, mut jpeg) = fixture();
    let comment = [vec![0xff, 0xfe, 0xff, 0xff], vec![0x61; 65533]].concat();
    jpeg.splice(2..2, comment.repeat(36));
    photo.id = format!("spotlight-{:x}", Sha256::digest(&jpeg));
    let jpeg = Arc::new(jpeg);

    let socket = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let route = Route {
        url: Url::parse(&format!("http://{}/image", socket.local_addr().unwrap())).unwrap(),
        kind: Kind::MicrosoftRange,
    };
    let all = jpeg.clone();
    let (resume, wait) = tokio::sync::oneshot::channel();
    let serve = tokio::spawn(async move {
        let mut servers = JoinSet::new();
        let mut wait = Some(wait);
        for i in 0..5 {
            let (mut stream, _) = socket.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let mut n = 0;
            while !buf[..n].ends_with(b"\r\n\r\n") {
                let m = stream.read(&mut buf[n..]).await.unwrap();
                assert!(m > 0);
                n += m;
            }
            let range = std::str::from_utf8(&buf[..n]).unwrap().to_ascii_lowercase();
            let (s, e) = range
                .lines()
                .find_map(|l| l.strip_prefix("range: bytes="))
                .unwrap()
                .split_once('-')
                .unwrap();
            let (s, e) = (s.parse::<usize>().unwrap(), e.parse::<usize>().unwrap());
            let all = all.clone();
            let paused = if i == 4 { wait.take() } else { None };
            servers.spawn(async move {
                // First 512 KiB request is cut after 64 KiB.
                let stop = if s == 0 { 65536 } else { e + 1 };
                let header = format!(
                    "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {s}-{e}/{}\r\n\
                      Content-Length: {}\r\nConnection: close\r\n\r\n",
                    all.len(),
                    e + 1 - s
                );
                stream.write_all(header.as_bytes()).await.unwrap();
                if let Some(wait) = paused {
                    wait.await.unwrap();
                }
                stream.write_all(&all[s..stop]).await.unwrap();
                (s, stop)
            });
        }
        let mut requests = Vec::new();
        while let Some(part) = servers.join_next().await {
            requests.push(part.unwrap());
        }
        requests.sort_unstable();
        requests
    });
    let run = async {
        let mut loading = Box::pin(request(&route, &photo));
        let total = jpeg.len() as u32;
        let mut last = 0;
        loop {
            tokio::select! {
                r=&mut loading=>panic!("unfinished range completed: {:?}",r.map(|v|v.len())),
                _=tokio::time::sleep(Duration::from_millis(5))=>{}
            }
            let p = progress(&photo.id);
            if !p.is_empty() {
                assert!(last <= p[0] && p[0] < total);
                assert_eq!(p[1], total);
                last = p[0];
                if last >= total / 2 {
                    break;
                }
            }
        }
        resume.send(()).unwrap();
        assert_eq!(loading.await.unwrap(), *jpeg);
        let ranges = serve.await.unwrap();
        assert_eq!(ranges[0], (0, 65536));
        assert_eq!(ranges[1], (65536, 512 * 1024));
        for w in ranges.windows(2) {
            assert_eq!(w[0].1, w[1].0);
        }
        assert_eq!(ranges.last().unwrap().1, jpeg.len());
        assert!(progress(&photo.id).is_empty());
    };
    tokio::time::timeout(Duration::from_secs(7), run)
        .await
        .unwrap();
}

#[test]
#[ignore = "18s localhost comparison against the previous 16s deadline"]
fn slow_steady_body_survives_the_old_deadline() {
    let (photo, jpeg) = fixture();
    crate::runtime().unwrap().block_on(async {
        let old = server(Reply::Drip(jpeg.clone())).await;
        let next = as_microsoft(server(Reply::Drip(jpeg.clone())).await);
        let start = Instant::now();
        let previous = async {
            let body = next
                .client()
                .unwrap()
                .get(old.url)
                .timeout(Duration::from_secs(16))
                .send()
                .await
                .unwrap();
            let error = body.bytes().await.unwrap_err();
            assert!(error.is_timeout());
            println!(
                "old full response timeout {}ms",
                start.elapsed().as_millis()
            );
        };
        let updated = async {
            let result = request(&next, &photo).await.unwrap();
            assert_eq!(result, jpeg);
            assert!(start.elapsed() > Duration::from_secs(16));
            println!("new verified steady body {}ms", start.elapsed().as_millis());
        };
        tokio::join!(previous, updated);
    });
}

#[test]
#[ignore = "tests real Microsoft byte ranges without falling back to another host"]
fn live_microsoft_ranges_and_save() {
    let mut photos: Vec<_> = archive()
        .filter(|p| {
            p.url
                .contains("res.public.onecdn.static.microsoft/creativeservice/")
        })
        .collect();
    photos.sort_by_key(|p| std::cmp::Reverse(p.date));
    assert!(cfg!(debug_assertions) && std::env::var_os("BING_WALLPAPER_TEST_PROFILE").is_some());
    assert_eq!(region::selected().unwrap(), Some(region::Source::GitCode));
    crate::runtime().unwrap().block_on(async {
        for photo in photos.iter().take(3) {
            let nodes = routes(photo, Some(region::Source::GitCode)).unwrap();
            for node in nodes.iter().filter(|r| r.kind == Kind::MicrosoftRange) {
                let start = Instant::now();
                let bytes = request(node, photo).await.unwrap();
                println!(
                    "verified segmented {} {} {}ms {}",
                    node.host(),
                    photo.id,
                    start.elapsed().as_millis(),
                    bytes.len()
                );
            }
        }
        for (i, photo) in photos.iter().take(3).enumerate() {
            let nodes = routes(photo, Some(region::Source::GitCode)).unwrap();
            nodes[i % 2].verified();
            let dir = tempfile::tempdir().unwrap();
            assert!(spotlight_media::stored(&photo.id).await.unwrap().is_none());
            let start = Instant::now();
            let (file, reused) = transfer::controlled_download(
                ImageSource::Spotlight(photo.clone()),
                AppSettings {
                    download_dir: Some(dir.path().to_owned()),
                    ..Default::default()
                },
                tokio::sync::watch::channel(queue::State::Running).0,
            )
            .await
            .unwrap();
            assert!(!reused);
            check_file(&file, photo);
            println!(
                "verified download {} {}x{} {}ms (preferred {}, completed {})",
                photo.id,
                photo.width,
                photo.height,
                start.elapsed().as_millis(),
                nodes[i % 2].host(),
                candidates(photo).unwrap()[0].host()
            );
        }
    });
}

#[test]
fn microsoft_rejected_ranges_restart_on_a_clean_stream() {
    crate::runtime().unwrap().block_on(check_rejected_ranges());
}
async fn check_rejected_ranges() {
    let (photo, jpeg) = fixture();
    let socket = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let route = Route {
        url: Url::parse(&format!("http://{}/test", socket.local_addr().unwrap())).unwrap(),
        kind: Kind::MicrosoftRange,
    };
    let expected = jpeg.clone();
    let server = tokio::spawn(async move {
        for retry in [false, true] {
            let (mut stream, _) = socket.accept().await.unwrap();
            let mut headers = String::new();
            let mut input = tokio::io::BufReader::new(&mut stream);
            loop {
                use tokio::io::AsyncBufReadExt;
                assert!(input.read_line(&mut headers).await.unwrap() > 0);
                if headers.ends_with("\r\n\r\n") {
                    break;
                }
            }
            assert_eq!(headers.to_ascii_lowercase().contains("\r\nrange:"), !retry);
            if retry {
                let header = format!(
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
                    expected.len()
                );
                stream.write_all(header.as_bytes()).await.unwrap();
                stream.write_all(&expected).await.unwrap();
            } else {
                let answer=b"HTTP/1.1 416 Range Not Satisfiable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
                stream.write_all(answer).await.unwrap();
            }
        }
    });
    assert_eq!(request(&route, &photo).await.unwrap(), jpeg);
    server.await.unwrap();
}

#[test]
fn stalled_archive_pair_admits_the_redirect_without_waiting_for_timeouts() {
    crate::runtime().unwrap().block_on(async {
        let (photo, bytes) = fixture();
        let mut first = server(Reply::Stall).await;
        first.kind = Kind::ArchiveStorage;
        let mut second = server(Reply::Stall).await;
        second.kind = Kind::ArchiveStorage;
        let third = server(Reply::Bytes(bytes.clone())).await;
        let start = Instant::now();
        let result = tokio::time::timeout(
            Duration::from_secs(6),
            race(&photo, vec![first, second, third]),
        )
        .await
        .expect("third archive route did not start")
        .unwrap();
        assert_eq!(result, bytes);
        assert!(start.elapsed() >= Duration::from_secs(2));
    });
}

#[test]
#[ignore = "9.5s local stalled body after first valid bytes from an archive node"]
fn archive_recovers_when_a_transfer_pauses_for_more_than_eight_seconds() {
    let (photo, jpeg) = fixture();
    crate::runtime().unwrap().block_on(async {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let mut slow = server(Reply::Pause(jpeg.clone(), rx)).await;
        slow.kind = Kind::ArchiveStorage;
        let t = Instant::now();
        let resumed = async {
            tokio::time::sleep(Duration::from_millis(9500)).await;
            tx.send(()).unwrap();
        };
        let pending = request(&slow, &photo);
        let (result, ()) = tokio::join!(pending, resumed);
        assert_eq!(result.unwrap(), jpeg);
        println!(
            "archive node survived {}ms including a 9500ms idle period",
            t.elapsed().as_millis()
        );
    });
}

#[test]
#[ignore = "run with a fresh CN test profile, deny all Microsoft asset hosts except res-2.cdn.office.net using a child-only test proxy"]
fn live_microsoft_primary_unavailable() {
    assert!(cfg!(debug_assertions) && std::env::var_os("BING_WALLPAPER_TEST_PROFILE").is_some());
    assert_eq!(region::selected().unwrap(), Some(region::Source::GitCode));
    let photo = archive()
        .filter(|p| {
            p.url
                .contains("res.public.onecdn.static.microsoft/creativeservice/")
        })
        .max_by_key(|p| p.date)
        .unwrap();
    crate::runtime().unwrap().block_on(async {
        assert!(spotlight_media::stored(&photo.id).await.unwrap().is_none());
        let dir = tempfile::tempdir().unwrap();
        let start = Instant::now();
        let (file, reused) = transfer::controlled_download(
            ImageSource::Spotlight(photo.clone()),
            AppSettings {
                download_dir: Some(dir.path().to_owned()),
                ..Default::default()
            },
            tokio::sync::watch::channel(queue::State::Running).0,
        )
        .await
        .unwrap();
        let downloaded = start.elapsed();
        assert!(!reused);
        check_file(&file, &photo);
        let selected = candidates(&photo).unwrap();
        assert_eq!(selected[0].host(), "res-2.cdn.office.net");
        let start = Instant::now();
        let uri = spotlight_media::preview(photo.id.clone()).await.unwrap();
        let preview = start.elapsed();
        check_file(&Url::parse(&uri).unwrap().to_file_path().unwrap(), &photo);
        println!(
            "verified backup {} {} {}x{} {}ms save {}ms preview",
            selected[0].host(),
            photo.id,
            photo.width,
            photo.height,
            downloaded.as_millis(),
            preview.as_millis()
        );
    });
}

// Keep a real engine task at its first HTTP read until the test explicitly
// releases it. The alternate uses another loopback socket and a separate body.
async fn held_origin(jpeg: Vec<u8>) -> (transfer::Origin, tokio::sync::watch::Sender<bool>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = Url::parse(&format!(
        "http://{}/photo.jpg",
        listener.local_addr().unwrap()
    ))
    .unwrap();
    let (release, mut ready) = tokio::sync::watch::channel(false);
    tokio::spawn(async move {
        loop {
            let (mut socket, _) = tokio::select! {
                incoming = listener.accept() => incoming.unwrap(),
                state = ready.changed() => {
                    if state.is_err() { break }
                    continue;
                }
            };
            let mut request = [0; 2048];
            let Ok(n) = socket.read(&mut request).await else {
                continue;
            };
            if ready.wait_for(|value| *value).await.is_err() {
                break;
            }
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                jpeg.len()
            );
            let _ = socket.write_all(header.as_bytes()).await;
            if !request[..n].starts_with(b"HEAD ") {
                let _ = socket.write_all(&jpeg).await;
            }
        }
    });
    (transfer::Origin::stream(url), release)
}

async fn engine_rescue_case(stop: Option<queue::State>, wrong: bool) {
    use gosh_dl::{DownloadEngine, EngineConfig};
    use tokio::sync::{oneshot, watch};
    let (mut photo, mut jpeg) = fixture();
    // A unique JPEG comment prevents tests of other downloads from showing
    // up as this one's HTTP progress when the test suite runs in parallel.
    jpeg.splice(
        2..2,
        [255, 254, 0, 5, b'd', stop.is_some() as u8, wrong as u8],
    );
    photo.id = format!("spotlight-{:x}", Sha256::digest(&jpeg));
    let (origin, release) = held_origin(jpeg.clone()).await;
    let root = tempfile::tempdir().unwrap();
    let engine =
        DownloadEngine::new(EngineConfig::default().database_path(root.path().join("engine.db")))
            .await
            .unwrap();
    let (send, mut control) = watch::channel(queue::State::Running);
    let (finish, wait) = oneshot::channel();
    let mut second = jpeg.clone();
    if wrong {
        second[6] ^= 1;
    }
    let alternate = as_microsoft(server(Reply::Pause(second, wait)).await);
    let name = format!("{}-res.cdn.office.net.part", photo.id);
    let path = root.path().join(&name);
    let result = {
        let job = transfer::run_engine(
            &engine,
            &origin,
            root.path(),
            &name,
            &mut control,
            Some((&alternate, &photo)),
        );
        tokio::pin!(job);
        let waiting = async {
            while progress(&photo.id).first().copied().unwrap_or_default() == 0 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        };
        tokio::select! {
            out = &mut job => panic!("engine ended before alternate sent bytes: {out:?}"),
            _ = waiting => ()
        }
        assert!(engine.list().iter().any(|job| job.state.is_active()));
        assert!(!path.exists() || fs::metadata(&path).unwrap().len() == 0);
        if let Some(state) = stop {
            send.send_replace(state);
        } else {
            finish.send(()).unwrap();
            if wrong {
                // The wrong JPEG must not win, or be polled again after EOF.
                assert!(
                    tokio::time::timeout(Duration::from_millis(350), &mut job)
                        .await
                        .is_err()
                );
                assert!(progress(&photo.id).is_empty());
                release.send_replace(true);
            }
        }
        job.await
    };
    assert!(progress(&photo.id).is_empty());
    if let Some(state) = stop {
        assert_eq!(
            result.unwrap_err().to_string(),
            queue::check(state).unwrap_err().to_string()
        );
        assert!(!path.exists());
    } else if wrong {
        assert!(result.unwrap().is_none());
        assert_eq!(fs::read(path).unwrap(), jpeg);
    } else {
        assert_eq!(result.unwrap().unwrap(), jpeg);
        assert!(!path.exists());
    }
    assert!(!engine.list().iter().any(|job| job.state.is_active()));
    engine.shutdown().await.unwrap();
}

#[test]
fn stalled_download_yields_only_to_verified_bytes() {
    crate::runtime().unwrap().block_on(async {
        for wrong in [false, true] {
            tokio::time::timeout(Duration::from_secs(8), engine_rescue_case(None, wrong))
                .await
                .unwrap();
        }
    });
}

#[test]
fn cancelling_or_pausing_between_mirrors_leaves_no_live_reader() {
    crate::runtime().unwrap().block_on(async {
        for state in [queue::State::Cancelled, queue::State::Paused] {
            tokio::time::timeout(
                Duration::from_secs(8),
                engine_rescue_case(Some(state), false),
            )
            .await
            .unwrap();
        }
    });
}

#[test]
fn direct_progress_excludes_previews_and_never_adds_mirrors() {
    let id = format!("spotlight-{}", "7e".repeat(32));
    let first = Reading::start(&id, Some(400));
    let second = Reading::start(&id, Some(400));
    first.received.store(120, Ordering::Relaxed);
    second.received.store(260, Ordering::Relaxed);
    let rows = || {
        let samples: Vec<serde_json::Value> =
            serde_json::from_str(&transfer::progress().unwrap()).unwrap();
        samples
            .into_iter()
            .filter(|v| v["date"] == id)
            .collect::<Vec<_>>()
    };
    assert!(rows().is_empty());
    queue::begin(&id).unwrap();
    let active = rows();
    assert_eq!(active.len(), 1);
    assert_eq!(active[0]["received"], 260);
    assert_eq!(active[0]["total"], 400);
    drop(second);
    assert_eq!(rows()[0]["received"], 120);
    crate::runtime()
        .unwrap()
        .block_on(transfer::pause(&id))
        .unwrap();
    assert!(rows().is_empty());
    queue::finish(&id);
}
