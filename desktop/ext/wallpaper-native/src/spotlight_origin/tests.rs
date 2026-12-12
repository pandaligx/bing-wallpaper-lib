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
            _ => {
                microsoft += 1;
                assert_eq!(cn.len(), 1);
                assert_eq!(cn[0].url.as_str(), photo.url);
            }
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
