//! Desktop video catalogue and playback, intentionally independent of date-based images.
use crate::{disk, message, runtime};
use anyhow::{Context, Result as AppResult, ensure};
use nsh_core::prelude::*;
use std::future::Future;

mod catalog;
mod checkpoint;
#[cfg(windows)]
mod component;
pub(crate) mod desktop;
mod download;
mod files;
mod local_video;
mod media;
mod mp4;
mod network;
mod probe;
mod site;
#[cfg(test)]
mod tests;
#[cfg(any(windows, test))]
mod watch;

pub(crate) fn validate_key(key: &str) -> AppResult<()> {
    files::Key::parse(key).map(|_| ())
}
pub(crate) fn trim() {
    catalog::trim_index();
    network::trim();
}
pub(crate) fn progress() -> Vec<serde_json::Value> {
    download::progress()
}
pub(crate) fn discard(key: &str) -> AppResult<()> {
    files::discard(&files::Key::parse(key)?)
}

async fn request<T: Send + 'static>(
    work: impl Future<Output = AppResult<T>> + Send + 'static,
) -> Result<T, String> {
    // The permission-scoped cache directory belongs to this JS runtime.
    catalog::configure();
    runtime()
        .map_err(message)?
        .spawn(work)
        .await
        .map_err(|e| e.to_string())?
        .map_err(message)
}

async fn resolve(name: String, local: String, refresh: bool) -> AppResult<site::Clip> {
    if local.is_empty() {
        return catalog::detail(&name, refresh).await;
    }
    tokio::task::spawn_blocking(move || {
        let key = files::Key::library(&local)?;
        ensure!(key.name == name, "motion.mismatch");
        let mut clip = files::metadata(&key)?.context("motion.missingLocal")?.clip;
        clip.card.local_key = local;
        Ok(clip)
    })
    .await?
}

#[module]
/// Desktop MP4 catalogue and wallpaper host. Only validated site identifiers cross the bridge.
pub struct Motion;

#[module]
impl Motion {
    /// One page of desktop cards with the site's current navigation, or the offline library.
    pub async fn list(
        key: String,
        query: String,
        page: u32,
        refresh: bool,
    ) -> Result<String, String> {
        request(async move {
            Ok(serde_json::to_string(
                &catalog::page(&key, &query, page, refresh).await?,
            )?)
        })
        .await
    }
    /// No remote requests on startup. File I/O stays outside the JS and network threads.
    pub async fn inventory() -> Result<String, String> {
        catalog::configure();
        disk("Video library", || {
            let keys: Vec<_> = files::local()?
                .into_iter()
                .map(|card| card.local_key)
                .collect();
            Ok(serde_json::json!({
                "directory":catalog::directory_count(),
                "saved":catalog::saved_count()?,
                "local":keys.len(),
                "keys":keys
            })
            .to_string())
        })
        .await
    }
    /// Check the remote directory only after the user visits Live wallpapers.
    pub async fn directory_size() -> Result<u32, String> {
        request(catalog::directory_size()).await
    }
    /// Copy the selected video once into the current library. Never submit it to a network queue.
    pub async fn import_video(path: String) -> Result<String, String> {
        disk("Import video", move || {
            let source = files::selected_path(&path)?;
            let item = files::import_video(&source, &crate::preferences::load()?)?;
            Ok(serde_json::to_string(&item)?)
        })
        .await
    }
    /// Resolve a local copy and bind confirmation to this edition and folder.
    pub async fn review_removal(key: String, expected_path: String) -> Result<String, String> {
        disk("Video", move || {
            desktop::describe_removal(&key, &expected_path)
        })
        .await
    }
    /// Remove one confirmed video. An imported original stays in its original location.
    pub async fn remove_video(key: String, token: String, allow_stop: bool) -> Result<(), String> {
        disk("Video", move || {
            desktop::remove_video(&key, &token, allow_stop)
        })
        .await
    }
    /// A key, never an arbitrary path from the queue, selects the file to show.
    pub async fn reveal(key: String) -> Result<(), String> {
        disk("Video folder", move || {
            let entry =
                files::metadata(&files::Key::library(&key)?)?.context("motion.missingLocal")?;
            local_video::reveal(&entry.path)
        })
        .await
    }
    /// The full tag index for discovery outside the mega-menu.
    pub async fn tags() -> Result<Vec<String>, String> {
        request(catalog::tags()).await
    }
    /// Fetch desktop tracks, in descending original resolution.
    pub async fn detail(name: String, local: String, refresh: bool) -> Result<String, String> {
        request(async move {
            let clip = resolve(name, local, refresh).await?;
            let saved = catalog::saved(&clip.card.slug)?;
            Ok(serde_json::json!({"clip":clip,"saved":saved}).to_string())
        })
        .await
    }
    /// Add/remove a favorite without affecting Bing or Spotlight.
    pub async fn favorite(name: String, local: String, save: bool) -> Result<bool, String> {
        request(async move {
            let card = if save {
                Some(resolve(name.clone(), local, false).await?.card)
            } else {
                None
            };
            tokio::task::spawn_blocking(move || catalog::favorite(&name, card)).await?
        })
        .await
    }
    /// Load a cached poster for one currently mounted virtual cell.
    pub async fn poster(id: u32, name: String, cover: String) -> Result<String, String> {
        let token = media::request_tile(id);
        request(async move { media::poster(id, name, cover, token).await }).await
    }
    /// Do not keep fetching posters when cells leave the viewport.
    pub fn cancel_poster(id: u32) {
        media::cancel_tile(id);
    }
    /// Set the single active preview. Zero cancels the previous request.
    pub fn focus(id: u32) {
        media::focus(id);
    }
    /// Current bytes and total (zero when the server did not send a length).
    pub fn preview_progress(id: u32) -> Vec<u32> {
        media::progress(id)
    }
    /// Serve only a checked, local MP4 from the preview cache.
    pub async fn preview(
        id: u32,
        name: String,
        local: String,
        fallback: bool,
    ) -> Result<String, String> {
        request(async move {
            let compatible = fallback || !desktop::preview_available();
            #[cfg(windows)]
            if compatible {
                tokio::task::spawn_blocking(component::activate)
                    .await?
                    .context("motion.media")?;
            }
            #[cfg(not(windows))]
            ensure!(!compatible, "motion.media");
            let src = media::preview(id, name, local).await?;
            #[cfg(windows)]
            if compatible {
                media::bind(id, &src)?;
            }
            Ok(src)
        })
        .await
    }
    /// One explicit user action downloads and activates only the pinned library.
    pub async fn install_player() -> Result<(), String> {
        #[cfg(windows)]
        return request(component::install()).await;
        #[cfg(not(windows))]
        Err("motion.runtimeUnsupported".to_owned())
    }
    /// Download percentage plus validation and commit phases. No background polling.
    pub fn install_progress() -> u32 {
        #[cfg(windows)]
        return component::progress();
        #[cfg(not(windows))]
        0
    }
    /// Use the shared download queue, original track and a resumable transaction.
    pub async fn download(key: String) -> Result<String, String> {
        request(async move {
            let (path, reused) = download::download(key).await?;
            Ok(serde_json::json!({"path":path,"reused":reused}).to_string())
        })
        .await
    }
    /// Apply an already committed video. Never downloads anything implicitly.
    pub async fn apply(key: String, display: Option<String>) -> Result<(), String> {
        disk("MotionBGS", move || {
            let display = match display {
                Some(id) => id,
                None => match crate::preferences::load()?.wallpaper_target {
                    crate::settings::WallpaperTarget::All => String::new(),
                    crate::settings::WallpaperTarget::Monitor(id) => id,
                },
            };
            desktop::apply(key, display)
        })
        .await
    }
    /// Playback capability and the current live wallpaper.
    pub async fn state() -> Result<String, String> {
        disk("MotionBGS", || Ok(desktop::status())).await
    }
    /// Re-open only the last explicitly chosen, verified local wallpaper.
    pub async fn restore() -> Result<bool, String> {
        disk("MotionBGS", desktop::restore).await
    }
    /// Pause/resume the background independently of the preview.
    pub async fn pause(paused: bool) -> Result<(), String> {
        disk("MotionBGS", move || desktop::pause(paused)).await
    }
    /// Remove the desktop layer and reveal the underlying wallpaper.
    pub async fn stop() -> Result<(), String> {
        disk("MotionBGS", desktop::stop).await
    }
}
