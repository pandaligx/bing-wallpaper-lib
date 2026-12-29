//! One live layer per desktop. Explorer keeps the original static wallpaper.
//! No shell settings are replaced and a failed player never retires its predecessor.
use super::{catalog, files};
use crate::{diagnostics, paths, settings::WallpaperTarget};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};

#[cfg(windows)]
#[path = "windows.rs"]
mod backend;
#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod backend;

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
struct Choice {
    key: String,
    display: String,
    paused: bool,
}
impl Choice {
    // Pausing edits the marker, but keeps the same playback session. A static
    // wallpaper or a new selection must prevent an older retry from resurfacing.
    fn matches_selection(&self, current: Option<&Self>) -> bool {
        current.is_some_and(|c| self.key == c.key && self.display == c.display)
    }
    fn selected(&self) -> Result<bool> {
        Ok(self.matches_selection(requested()?.as_ref()))
    }
    fn overlaps(&self, target: &WallpaperTarget) -> bool {
        match target {
            WallpaperTarget::All => true,
            WallpaperTarget::Monitor(id) => self.display.is_empty() || &self.display == id,
        }
    }
}
fn marker() -> Result<PathBuf> {
    Ok(paths::config_dir()?.join("motion-playing.json"))
}
// CHANGE serializes the UI. Scheduled static changes may also run in a
// different process. Lock only the short marker transaction, never decoder
// preparation or shutdown. Readers will see one complete atomic snapshot.
fn marker_lock() -> Result<fs::File> {
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(paths::config_dir()?.join("motion-playing.lock"))?;
    fs2::FileExt::lock_exclusive(&lock)?;
    Ok(lock)
}
fn requested() -> Result<Option<Choice>> {
    let path = marker()?;
    if !path.try_exists()? {
        return Ok(None);
    }
    let data = catalog::read(&path, 8192).context("motion.settings")?;
    let selection: Choice = serde_json::from_slice(&data)?;
    files::Key::library(&selection.key)?;
    ensure!(selection.display.len() <= 2048, "motion.display");
    Ok(Some(selection))
}
fn write(choice: &Choice) -> Result<()> {
    paths::write_atomic(&marker()?, &serde_json::to_vec(choice)?)
}
fn forget() -> Result<()> {
    match fs::remove_file(marker()?) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

#[derive(Default)]
struct Control {
    quit: AtomicBool,
    paused: AtomicBool,
    active: AtomicBool,
    idle: AtomicBool,
    #[cfg(windows)]
    recovering: AtomicBool,
    #[cfg(all(windows, test, debug_assertions))]
    probe: backend::Probe,
}
impl Control {
    fn should_stop(&self) -> bool {
        self.quit.load(Ordering::Acquire)
    }
    fn paused(&self) -> bool {
        self.paused.load(Ordering::Acquire)
    }
    fn active(&self) -> bool {
        self.active.load(Ordering::Acquire)
    }
}
struct Session {
    thread: Option<thread::JoinHandle<()>>,
    choice: Choice,
    title: String,
    control: Arc<Control>,
}
impl Drop for Session {
    fn drop(&mut self) {
        self.control.quit.store(true, Ordering::Release);
        if let Some(handle) = self.thread.take() {
            // Never block the use of static wallpapers if a display driver hangs.
            for _ in 0..45 {
                if handle.is_finished() {
                    let _ = handle.join();
                    break;
                }
                thread::sleep(Duration::from_millis(20));
            }
        }
    }
}
static PLAYER: Mutex<Option<Session>> = Mutex::new(None);
static CHANGE: Mutex<()> = Mutex::new(());
fn player() -> std::sync::MutexGuard<'static, Option<Session>> {
    let mut handle = PLAYER.lock().unwrap_or_else(|e| e.into_inner());
    if handle.as_ref().is_some_and(|s| {
        s.thread
            .as_ref()
            .is_none_or(thread::JoinHandle::is_finished)
    }) {
        handle.take();
    }
    handle
}
fn startup(choice: &Choice, path: &Path, title: String, restoring: bool) -> Result<Session> {
    let control = Arc::new(Control::default());
    control.paused.store(choice.paused, Ordering::Release);
    let (tx, rx) = mpsc::sync_channel(1);
    let flags = control.clone();
    let path = path.to_owned();
    let selected = choice.clone();
    let handle = thread::Builder::new()
        .name("motion-desktop".into())
        .spawn(move || {
            if let Err(e) = backend::run(&path, &selected, restoring, &flags, &tx) {
                let msg = format!("{e:#}");
                if tx.try_send(Err(msg.clone())).is_err() && flags.active() && !flags.should_stop()
                {
                    diagnostics::record(&msg)
                }
            }
        })?;
    let candidate = Session {
        thread: Some(handle),
        choice: choice.clone(),
        title,
        control,
    };
    rx.recv_timeout(Duration::from_secs(15))
        .context("motion.decode")?
        .map_err(anyhow::Error::msg)?;
    Ok(candidate)
}

fn set(choice: Choice, restoring: bool) -> Result<()> {
    let key = files::Key::library(&choice.key)?;
    let saved = files::find(&key)?.context("motion.missing")?;
    let path = std::path::absolute(saved.path)?;
    ensure!(path.is_file(), "motion.missing");
    let mut candidate = startup(&choice, &path, saved.clip.card.title, restoring)?;
    // Another process can finish an auto-wallpaper job during decoder startup.
    let transaction = marker_lock()?;
    if restoring {
        ensure!(requested()?.as_ref() == Some(&choice), "motion.replaced");
    } else {
        write(&choice)?;
    }
    candidate.choice = choice;
    candidate.control.active.store(true, Ordering::Release);
    let previous = player().replace(candidate);
    drop(transaction);
    drop(previous);
    Ok(())
}
pub(super) fn apply(key: String, display: String) -> Result<()> {
    ensure!(display.len() <= 2048, "motion.display");
    let _lock = CHANGE.lock().unwrap_or_else(|e| e.into_inner());
    set(
        Choice {
            key,
            display,
            paused: false,
        },
        false,
    )
}
pub(super) fn restore() -> Result<bool> {
    let _lock = CHANGE.lock().unwrap_or_else(|e| e.into_inner());
    if player().is_some() {
        return Ok(true);
    }
    let Some(choice) = requested()? else {
        return Ok(false);
    };
    set(choice, true)?;
    Ok(true)
}
pub(super) fn pause(paused: bool) -> Result<()> {
    let _lock = CHANGE.lock().unwrap_or_else(|e| e.into_inner());
    let _transaction = marker_lock()?;
    let mut guard = player();
    let session = guard.as_mut().context("motion.missing")?;
    let next = Choice {
        paused,
        ..session.choice.clone()
    };
    ensure!(
        requested()?.as_ref() == Some(&session.choice),
        "motion.replaced"
    );
    write(&next)?;
    session.choice = next;
    session.control.paused.store(paused, Ordering::Release);
    Ok(())
}
fn owns_video(key: &str) -> Result<bool> {
    let active = player().as_ref().is_some_and(|s| s.choice.key == key);
    Ok(active || requested()?.is_some_and(|choice| choice.key == key))
}

pub(super) fn describe_removal(key: &str, expected: &str) -> Result<String> {
    let mut review = files::removal::describe(&files::Key::library(key)?, expected)?;
    review.playing = owns_video(key)?;
    Ok(serde_json::to_string(&review)?)
}

pub(super) fn remove_video(key: &str, token: &str, allow_stop: bool) -> Result<()> {
    let id = files::Key::library(key)?;
    let verified = files::removal::Removal::verify(&id, token, &crate::preferences::load()?)?;
    let _lock = CHANGE.lock().unwrap_or_else(|e| e.into_inner());
    let root = crate::preferences::load()?.effective_download_dir()?;
    let transaction = marker_lock()?;
    if owns_video(key)? {
        // Never allow an older dialog to stop a newly selected desktop.
        ensure!(allow_stop, "motion.playing");
        verified.recheck(&id, &root)?;
        if let Some(choice) = requested()?
            && choice.key == key
        {
            forget()?;
        }
        let removed = {
            let mut active = player();
            if active.as_ref().is_some_and(|s| s.choice.key == key) {
                active.take()
            } else {
                None
            }
        };
        drop(transaction);
        drop(removed);
    } else {
        drop(transaction);
    }
    verified.commit(&id, &root)?;
    if id.id == 0
        && let Err(err) = catalog::favorite(key, None)
    {
        crate::diagnostics::record(&format!("Video favorite cleanup: {err}"));
    }
    Ok(())
}

pub(super) fn stop() -> Result<()> {
    let _lock = CHANGE.lock().unwrap_or_else(|e| e.into_inner());
    let transaction = marker_lock()?;
    forget()?;
    let removed = player().take();
    drop(transaction);
    drop(removed);
    Ok(())
}
pub(crate) fn on_static(target: &WallpaperTarget) {
    let _lock = CHANGE.lock().unwrap_or_else(|e| e.into_inner());
    let transaction = match marker_lock() {
        Ok(guard) => guard,
        Err(err) => {
            diagnostics::record(&format!("motion.stop: {err}"));
            return;
        }
    };
    match requested() {
        Ok(None) if player().is_none() => return,
        Ok(Some(choice)) if !choice.overlaps(target) => return,
        _ => {}
    }
    if let Err(e) = forget() {
        diagnostics::record(&format!("motion.stop: {e}"))
    }
    let removed = player().take();
    drop(transaction);
    drop(removed);
}
pub(super) fn preview_available() -> bool {
    #[cfg(windows)]
    return backend::available();
    #[cfg(not(windows))]
    true
}
pub(super) fn status() -> String {
    let system = backend::available();
    let one = backend::PER_DISPLAY;
    #[cfg(windows)]
    let (installable, installed) = (true, super::component::installed());
    #[cfg(not(windows))]
    let (installable, installed) = (false, false);
    let mut state = serde_json::json!({"available":system||installable,"individual":one,
        "system":system,"installable":installable,"installed":installed});
    #[cfg(windows)]
    {
        state["packageBytes"] = bwl_motion_runtime::asset::ZIP_BYTES.into();
    }
    let current = player();
    if let Some(s) = current.as_ref() {
        state["key"] = s.choice.key.clone().into();
        state["title"] = s.title.clone().into();
        state["display"] = s.choice.display.clone().into();
        state["paused"] = s.choice.paused.into();
        state["idle"] = s.control.idle.load(Ordering::Acquire).into();
        #[cfg(windows)]
        if s.control.recovering.load(Ordering::Acquire) {
            state["recovering"] = true.into();
        }
    } else if marker().is_ok_and(|p| p.is_file()) {
        // A removable drive or selected display may be temporarily absent.
        // Keep the user's choice and let them retry or remove it explicitly.
        state["restorePending"] = true.into();
    }
    state.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    // This test changes PLAYER and the environment-dependent marker. Run in a
    // separate test process with a unique, empty profile even in parallel suites.
    #[cfg(debug_assertions)]
    #[test]
    fn stale_pause_cannot_undo_a_scheduled_static_change() -> Result<()> {
        const GUARD: &str = "BWL_RACE_PAUSE_CHILD";
        let Some(parent) = std::env::var_os(GUARD) else {
            let profile = tempfile::Builder::new()
                .prefix("bwl-race-pause-")
                .tempdir()?;
            let result = std::process::Command::new(std::env::current_exe()?)
                .args([
                    "--exact",
                    "motion::desktop::tests::stale_pause_cannot_undo_a_scheduled_static_change",
                    "--nocapture",
                ])
                .env(GUARD, profile.path())
                .env("BING_WALLPAPER_TEST_PROFILE", profile.path())
                .output()?;
            assert!(
                result.status.success(),
                "{}",
                String::from_utf8_lossy(&result.stderr)
            );
            assert!(profile.path().join("done").is_file());
            return Ok(());
        };
        let parent = PathBuf::from(parent);
        let root = paths::config_dir()?;
        ensure!(
            parent
                .file_name()
                .is_some_and(|s| s.to_string_lossy().starts_with("bwl-race-pause-"))
                && root == parent.join("BingWallpaperLib")
                && !marker()?.try_exists()?
        );
        let choice = Choice {
            key: "motion:7286:4k:starlit-landscape".into(),
            display: String::new(),
            paused: false,
        };
        write(&choice)?;
        let control = Arc::new(Control::default());
        let worker = control.clone();
        player().replace(Session {
            thread: Some(thread::spawn(move || {
                while !worker.should_stop() {
                    thread::sleep(Duration::from_millis(5));
                }
            })),
            choice,
            title: String::new(),
            control: control.clone(),
        });
        // An independent writer owns the marker transaction, as in the
        // scheduled task process. A UI pause must re-read after that commit.
        let owner = fs::File::create(root.join("motion-playing.lock"))?;
        fs2::FileExt::lock_exclusive(&owner)?;
        let (tx, rx) = mpsc::sync_channel(1);
        let writer = thread::spawn(move || tx.send(pause(true)).unwrap());
        let early = rx.recv_timeout(Duration::from_millis(140));
        forget()?;
        drop(owner);
        assert!(
            matches!(early, Err(mpsc::RecvTimeoutError::Timeout)),
            "pause bypassed the scheduled task's marker transaction: {early:?}"
        );
        assert_eq!(
            rx.recv_timeout(Duration::from_secs(10))?
                .unwrap_err()
                .to_string(),
            "motion.replaced"
        );
        writer.join().unwrap();
        assert!(!control.paused() && requested()?.is_none());
        drop(player().take());
        fs::write(parent.join("done"), b"checked")?;
        Ok(())
    }
    #[test]
    fn retry_is_bound_to_the_selected_video_and_display() {
        let selected = Choice {
            key: "clip".into(),
            display: "screen-1".into(),
            paused: false,
        };
        let mut current = selected.clone();
        current.paused = true;
        assert!(selected.matches_selection(Some(&current)));
        assert!(!selected.matches_selection(None));
        current.key = "other".into();
        assert!(!selected.matches_selection(Some(&current)));
        current.key.clone_from(&selected.key);
        current.display.clear();
        assert!(!selected.matches_selection(Some(&current)));
    }
    #[test]
    fn static_only_clears_overlapping_outputs() {
        let mut choice = Choice {
            key: "motion:123:hd:sunset".into(),
            display: "port2".into(),
            paused: false,
        };
        assert!(choice.overlaps(&WallpaperTarget::All));
        assert!(!choice.overlaps(&WallpaperTarget::Monitor("port1".into())));
        assert!(choice.overlaps(&WallpaperTarget::Monitor("port2".into())));
        choice.display.clear();
        assert!(choice.overlaps(&WallpaperTarget::Monitor("port1".into())));
    }
}
