//! Stress cases for the production state machines. Test-only, isolated roots.
//! BWL_RACE_SEED replays the requested delays. The OS chooses the actual
//! interleaving, so trace both the requested delays and observed outcome.
use crate::{
    file_guard, naming::Output, paths, preferences, queue, schedule, settings::DownloadResolution,
    transfer::ImageSource,
};
use anyhow::{Result, ensure};
use fs2::FileExt;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::Barrier,
    thread,
    time::{Duration, Instant},
};

fn options() -> (u64, u32) {
    let seed = std::env::var("BWL_RACE_SEED")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(3669);
    let rounds = std::env::var("BWL_RACE_ROUNDS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(8u32);
    (seed, rounds.clamp(1, 2048))
}

fn jitter(state: &mut u64) -> u64 {
    *state = state
        .wrapping_mul(6364136223846793005)
        .wrapping_add(1442695040888963407);
    (*state >> 32) % 24
}

fn delay(turns: u64) {
    // A yield alone can finish long before a publisher has hashed the data.
    // Spread both sides of the publish decision over a sub-millisecond span.
    let start = Instant::now();
    let deadline = Duration::from_micros(turns * 32);
    while start.elapsed() < deadline {
        thread::yield_now();
    }
}

fn incoming(root: &Path, data: &[u8]) -> tempfile::TempPath {
    let tmp = tempfile::NamedTempFile::new_in(root)
        .unwrap()
        .into_temp_path();
    fs::write(&tmp, data).unwrap();
    tmp
}

#[test]
fn publish_pause_cancel_shutdown_and_retry() -> Result<()> {
    let (seed, rounds) = options();
    let mut random = seed;
    let mut photo = crate::archive::bundled_entries().pop().unwrap();
    photo.headline = Some("same name".into());
    photo.date = "2096-02-03".parse()?;
    let key = photo.date.to_string();
    let image = ImageSource::Bing(photo);
    let mut counts = [0; 3];
    let mut late_stops = 0;
    for round in 0..rounds {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        fs::create_dir(root.join(".bing-downloads"))?;
        let occupied = root.join("same name.jpg");
        fs::write(&occupied, b"other")?;
        let output = Output::plan(root, &image, "{title}", DownloadResolution::FourK, None)?;
        let data = format!("complete {seed} {round}");
        let files = [
            incoming(root, data.as_bytes()),
            incoming(root, data.as_bytes()),
        ];
        let waits: [u64; 4] = std::array::from_fn(|_| jitter(&mut random));
        let start = Instant::now();
        queue::begin(&key)?;
        assert!(queue::begin(&key).is_err());
        let tx = queue::control(&key);
        let go = Barrier::new(4);
        let cancel = round % 3 == 0;
        let paused = round % 3 != 2;
        let results = thread::scope(|s| {
            let publishers: Vec<_> = files
                .into_iter()
                .enumerate()
                .map(|(i, file)| {
                    let (gate, target, ctrl) = (&go, &output, &tx);
                    s.spawn(move || {
                        gate.wait();
                        delay(waits[i]);
                        target.publish(file, ctrl)
                    })
                })
                .collect();
            let stop = s.spawn(|| {
                go.wait();
                delay(waits[2]);
                if paused {
                    assert!(queue::stop(&key, false).unwrap());
                }
            });
            go.wait();
            delay(waits[3]);
            if cancel {
                assert!(queue::stop(&key, true)?);
            }
            stop.join().unwrap();
            Ok::<_, anyhow::Error>(
                publishers
                    .into_iter()
                    .map(|p| p.join().unwrap())
                    .collect::<Vec<_>>(),
            )
        })?;
        let state = *tx.borrow();
        let committed = state == queue::State::Committing;
        let successes = results.iter().filter(|r| r.is_ok()).count();
        late_stops += u32::from(paused && committed);
        println!(
            "seed={seed} round={round} publish pause={paused} cancel={cancel} waits={waits:?} observed={state:?} files={successes} us={}",
            start.elapsed().as_micros()
        );
        assert_eq!(successes, usize::from(committed));
        let expectation = if cancel {
            queue::State::Cancelled
        } else {
            queue::State::Paused
        };
        if !committed {
            assert!(paused);
            assert_eq!(state, expectation);
            assert!(output.existing().is_none());
        }
        counts[if committed {
            0
        } else if cancel {
            2
        } else {
            1
        }] += 1;
        queue::finish(&key);
        assert!(!queue::stop(&key, true)?);
        if !committed {
            queue::begin(&key)?;
            let fresh = queue::control(&key);
            assert!(!tx.same_channel(&fresh));
            assert!(queue::commit(&tx).is_err());
            output.publish(incoming(root, data.as_bytes()), &fresh)?;
            queue::finish(&key);
        }
        let verified = output.existing().expect("complete receipt");
        assert_eq!(fs::read(verified)?, data.as_bytes());
        assert_eq!(fs::read(&occupied)?, b"other");
        assert_eq!(fs::read_dir(root)?.count(), 3, "stale partial or duplicate");
    }
    println!(
        "seed={seed} rounds={rounds} committed/paused/cancelled={counts:?} late_stop={late_stops}"
    );
    Ok(())
}

#[test]
fn replacement_while_deleting_and_previewing() -> Result<()> {
    let (seed, rounds) = options();
    let mut random = seed;
    for round in 0..rounds {
        let dir = tempfile::tempdir()?;
        let a = dir.path().join("image.jpg");
        let retired = dir.path().join("retired.jpg");
        let incoming = dir.path().join("incoming.jpg");
        fs::write(&a, b"selected")?;
        let before = file_guard::revision(&a)?;
        fs::write(&incoming, b"new file")?;
        let new_id = file_guard::revision(&incoming)?;
        let go = Barrier::new(3);
        let waits: [u64; 3] = std::array::from_fn(|_| jitter(&mut random));
        let start = Instant::now();
        let removed = thread::scope(|scope| {
            let delete = scope.spawn(|| {
                go.wait();
                delay(waits[0]);
                file_guard::remove(&a, &before)
            });
            let reader = scope.spawn(|| {
                go.wait();
                delay(waits[1]);
                if let Ok(contents) = fs::read(&a) {
                    assert!(contents == b"selected" || contents == b"new file");
                }
            });
            go.wait();
            delay(waits[2]);
            // The replacing application never overwrites a locked path.
            let _ = file_guard::move_new(&a, &retired);
            let published = file_guard::move_new(&incoming, &a).is_ok();
            reader.join().unwrap();
            let removed = delete.join().unwrap().is_ok();
            if !published {
                if a.try_exists()? {
                    file_guard::move_new(&a, &retired)?;
                }
                file_guard::move_new(&incoming, &a)?;
            }
            Ok::<_, anyhow::Error>(removed)
        })?;
        println!(
            "seed={seed} round={round} delete waits={waits:?} removed={removed} us={}",
            start.elapsed().as_micros()
        );
        assert_eq!(fs::read(&a)?, b"new file");
        assert_eq!(file_guard::revision(&a)?, new_id);
        assert!(file_guard::remove(&a, &before).is_err());
        if !removed {
            assert_eq!(fs::read(&retired)?, b"selected");
        }
        assert!(fs::read_dir(dir.path())?.all(|p| p.unwrap().file_type().unwrap().is_file()));
    }
    Ok(())
}

const WORKER: &str = "BWL_RACE_PROCESS_ROLE";
const NOTE: &[u8] =
    br#"{"legacy_note":"preserve","auto_wallpaper_enabled":false,"periodic_task_enabled":false}"#;

fn child(role: &str, root: &Path) -> Result<()> {
    ensure!(
        root.file_name()
            .is_some_and(|n| n.to_string_lossy().starts_with("bwl-race-schedule-"))
    );
    let config = paths::config_dir()?;
    ensure!(config == root.join("BingWallpaperLib"));
    ensure!(root.join("start").is_file());
    match role {
        "interrupted" => {
            // Stop with a live lock, uncommitted bytes and an active job.
            // A process exit bypasses normal Rust destructors.
            let lock = schedule::task_lock(&config)?;
            lock.try_lock_exclusive()?;
            let photos = paths::default_wallpapers_dir()?;
            queue::begin("2026-12-28")?;
            let _pending = incoming(&photos, b"incomplete data");
            crate::history::save(&config, r#"[{"date":"2026-12-28","state":"Active"}]"#)?;
            let _unsaved = incoming(&config, b"{");
            fs::write(root.join(role), b"in flight")?;
            std::process::exit(37);
        }
        "window" => {
            fs::write(root.join("waiting"), b"waiting")?;
            assert_eq!(schedule::tick_daily()?, "2026-12-29T08:00:00Z");
        }
        "daily" | "periodic" => {
            let trigger = if role == "daily" {
                "--daily-wallpaper"
            } else {
                "--scheduled-wallpaper"
            };
            schedule::run(trigger)?;
        }
        "style" | "download" => {
            let args = if role == "style" {
                r#"{"ui_font_size":14}"#
            } else {
                r#"{"download_filename":"{title}-{date}"}"#
            };
            for _ in 0..12 {
                preferences::update(args)?;
            }
        }
        _ => anyhow::bail!("unexpected test role"),
    }
    fs::write(root.join(role), b"finished")?;
    Ok(())
}

#[test]
fn cross_process_daily_periodic_and_foreground() -> Result<()> {
    if let Ok(role) = std::env::var(WORKER) {
        let profile = std::env::var_os("BING_WALLPAPER_TEST_PROFILE").unwrap();
        return child(&role, &PathBuf::from(profile));
    }
    let profile = tempfile::Builder::new()
        .prefix("bwl-race-schedule-")
        .tempdir()?;
    let root = profile.path();
    let config = root.join("BingWallpaperLib");
    fs::create_dir(&config)?;
    fs::write(config.join("settings.json"), NOTE)?;
    let lock = schedule::task_lock(&config)?;
    lock.lock_exclusive()?;
    fs::write(root.join("start"), b"locked")?;
    let start = Instant::now();
    let roles = ["window", "daily", "periodic", "style", "download"];
    let mut jobs = Vec::new();
    for role in roles {
        jobs.push(
            Command::new(std::env::current_exe()?)
                .args([
                    "--exact",
                    "race_tests::cross_process_daily_periodic_and_foreground",
                    "--nocapture",
                ])
                .env(WORKER, role)
                .env("BING_WALLPAPER_TEST_PROFILE", root)
                .spawn()?,
        );
    }
    let deadline = Duration::from_secs(25);
    let before = ["waiting", "daily", "periodic", "style", "download"];
    while before.iter().any(|name| !root.join(name).is_file()) && start.elapsed() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
    let blocked = !root.join("window").is_file();
    let acquired = before.iter().all(|name| root.join(name).is_file());
    let marker = json!({"last_auto_wallpaper_date":"2026-12-29","last_daily_wallpaper_completion":"2026-12-29T08:00:00Z"});
    let saved = preferences::edit(&config, marker.as_object().unwrap());
    drop(lock);
    for (role, mut job) in roles.into_iter().zip(jobs) {
        while job.try_wait()?.is_none() && start.elapsed() < deadline + Duration::from_secs(10) {
            thread::sleep(Duration::from_millis(10));
        }
        if job.try_wait()?.is_none() {
            let _ = job.kill();
        }
        assert!(
            job.wait()?.success() && root.join(role).is_file(),
            "child {role}"
        );
    }
    saved?;
    assert!(blocked && acquired);
    let state: Value = serde_json::from_slice(&fs::read(config.join("settings.json"))?)?;
    assert_eq!(state["last_auto_wallpaper_date"], "2026-12-29");
    assert_eq!(state["legacy_note"], "preserve");
    assert_eq!(state["ui_font_size"], 14);
    assert_eq!(state["download_filename"], "{title}-{date}");
    assert_eq!(fs::read(config.join("settings.pre-nsh.json"))?, NOTE);
    println!(
        "five children, triggers skipped while owned, UI observed completion, 24 settings edits, backup unchanged in {:?}",
        start.elapsed()
    );
    let interrupted = Command::new(std::env::current_exe()?)
        .args([
            "--exact",
            "race_tests::cross_process_daily_periodic_and_foreground",
            "--nocapture",
        ])
        .env(WORKER, "interrupted")
        .env("BING_WALLPAPER_TEST_PROFILE", root)
        .status()?;
    assert_eq!(interrupted.code(), Some(37));
    assert_eq!(fs::read(root.join("interrupted"))?, b"in flight");
    let recovered = schedule::task_lock(&config)?;
    recovered.try_lock_exclusive()?;
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(config.join("settings.json"))?)?,
        state
    );
    assert_eq!(
        crate::history::read(&config)?.0,
        r#"[{"date":"2026-12-28","state":"Active"}]"#
    );
    let photos = config.join("Wallpapers");
    assert_eq!(fs::read_dir(&photos)?.count(), 1);
    let listing: Value = serde_json::from_str(&crate::local::list_files(&photos)?)?;
    assert_eq!(listing["names"], json!([]));
    println!(
        "abrupt exit: lock reclaimed, settings preserved, active job recoverable, no partial photo"
    );
    Ok(())
}
