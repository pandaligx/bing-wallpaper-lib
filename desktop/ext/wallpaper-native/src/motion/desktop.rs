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
    if restoring {
        ensure!(requested()?.as_ref() == Some(&choice), "motion.replaced");
    } else {
        write(&choice)?;
    }
    candidate.choice = choice;
    candidate.control.active.store(true, Ordering::Release);
    let previous = player().replace(candidate);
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
        drop(removed);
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
    forget()?;
    let removed = player().take();
    drop(removed);
    Ok(())
}
pub(crate) fn on_static(target: &WallpaperTarget) {
    let _lock = CHANGE.lock().unwrap_or_else(|e| e.into_inner());
    if matches!(requested(), Ok(None)) && player().is_none() {
        return;
    }
    if requested().is_ok_and(|v| v.is_some_and(|c| !c.overlaps(target))) {
        return;
    }
    if let Err(e) = forget() {
        diagnostics::record(&format!("motion.stop: {e}"))
    }
    let removed = player().take();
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
