//! Native services shared by the packaged desktop runners and NSH tests.
#[path = "../../../../src/archive.rs"]
pub mod archive;
mod catalog;
mod diagnostics;
mod file_guard;
mod gallery_memory;
mod history;
#[path = "../../../../src/i18n.rs"]
pub mod i18n;
mod installer;
mod integration;
mod spotlight;
mod spotlight_media;
mod spotlight_origin;
mod spotlight_pack;
pub use installer::supervise as install_update;
mod local;
#[path = "../../../../src/local_thumbnails.rs"]
pub mod local_thumbnails;
#[path = "../../../../src/model.rs"]
pub mod model;
mod motion;
mod naming;
pub mod paths;
mod platform;
mod preferences;
mod queue;
#[cfg(all(test, debug_assertions))]
mod race_tests;
mod region;
mod regional_http;
mod registration;
mod release;
mod schedule;
pub fn run_scheduled(argument: &str) -> anyhow::Result<()> {
    diagnostics::install_hook();
    schedule::run(argument)
        .inspect_err(|error| diagnostics::record(&format!("{argument}: {error:#}")))
}
#[path = "../../../../src/settings.rs"]
pub mod settings;
mod transfer;
#[path = "../../../../src/wallpaper_selection.rs"]
mod wallpaper_selection;

use anyhow::{Context, Result as AppResult};
use nsh_core::prelude::*;
use std::{
    collections::BTreeSet,
    sync::{Mutex, OnceLock},
};
use tokio::runtime::Runtime;

#[cfg(windows)]
pub use spotlight_media::embedded_image;

#[cfg(windows)]
static PORTABLE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
#[cfg(windows)]
static SYSTEM_BACKDROP: OnceLock<bool> = OnceLock::new();
#[cfg(windows)]
pub fn mark_portable(system_backdrop: bool) {
    let _ = SYSTEM_BACKDROP.set(system_backdrop);
    PORTABLE.store(true, std::sync::atomic::Ordering::Release);
}

static RELEASE_IMAGE: OnceLock<fn(&str)> = OnceLock::new();
static WINDOW_FRAME_RATE: OnceLock<fn(bool) -> i32> = OnceLock::new();
static WINDOW_GRAPHICS_REPORT: OnceLock<fn() -> String> = OnceLock::new();

pub fn set_graphics_report(read: fn() -> String) {
    let _ = WINDOW_GRAPHICS_REPORT.set(read);
}

pub fn set_frame_rate_reader(read: fn(bool) -> i32) {
    let _ = WINDOW_FRAME_RATE.set(read);
}

/// Installed by the standalone host that owns the decoded bitmap cache.
pub fn set_image_releaser(release: fn(&str)) {
    let _ = RELEASE_IMAGE.set(release);
}

#[cfg(windows)]
pub fn repair_update_paths() -> AppResult<()> {
    registration::repair_portable_tasks(true)
        .inspect_err(|error| diagnostics::record(&format!("--repair-update-paths: {error:#}")))
}

fn runtime() -> AppResult<&'static Runtime> {
    static RUNTIME: OnceLock<Result<Runtime, String>> = OnceLock::new();
    RUNTIME
        .get_or_init(|| {
            // JPEG work and disk operations run in the blocking pool. Extra
            // network reactor threads only add wakeups on high-core desktops.
            let workers = std::thread::available_parallelism().map_or(2, |n| n.get().clamp(2, 6));
            tokio::runtime::Builder::new_multi_thread()
                .worker_threads(workers)
                .thread_name("wallpaper-io")
                .enable_all()
                .build()
                .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(|e| anyhow::anyhow!(e.clone()))
}
fn message(error: anyhow::Error) -> String {
    format!("{error:#}")
}

async fn disk<T: Send + 'static>(
    operation: &'static str,
    f: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> Result<T, String> {
    runtime()
        .map_err(message)?
        .spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
        .context(operation)
        .map_err(message)
}

fn monitor_target(
    monitor: Option<String>,
    fallback: settings::WallpaperTarget,
) -> settings::WallpaperTarget {
    match monitor {
        None => fallback,
        Some(id) if id.is_empty() => settings::WallpaperTarget::All,
        Some(id) => settings::WallpaperTarget::Monitor(id),
    }
}

enum WallpaperDestination {
    Desktop(Option<String>),
    LockScreen,
}

impl WallpaperDestination {
    fn apply(self, path: &std::path::Path, fallback: settings::WallpaperTarget) -> AppResult<()> {
        match self {
            Self::Desktop(monitor) => platform::apply(path, &monitor_target(monitor, fallback)),
            Self::LockScreen => platform::apply_lock_screen(path),
        }
    }
}

async fn download_image(
    date: String,
    destination: Option<WallpaperDestination>,
) -> Result<String, String> {
    runtime()
        .map_err(message)?
        .spawn(async move {
            let key = date.clone();
            let (entry, settings) = tokio::task::spawn_blocking(move || {
                Ok::<_, anyhow::Error>((transfer::ImageSource::lookup(&key)?, preferences::load()?))
            })
            .await??;
            let target = settings.wallpaper_target.clone();
            let result =
                transfer::controlled_download(entry, settings, queue::control(&date)).await;
            if result
                .as_ref()
                .is_err_and(|e| e.to_string() == "queue:cancelled")
            {
                transfer::discard_paused(&date).await?;
            }
            let (path, reused) = result?;
            if let Some(destination) = destination {
                let file = path.clone();
                tokio::task::spawn_blocking(move || destination.apply(&file, target)).await??;
            }
            // The UI may have selected a different desktop while the file
            // downloaded. Return native path components so it can apply the
            // winner through the same folder checks as the local gallery.
            Ok::<_, anyhow::Error>(
                serde_json::json!({
                    "path": path, "reused": reused, "folder":path.parent(),
                    "name":path.file_name().and_then(|v| v.to_str())
                })
                .to_string(),
            )
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(message)
}

fn favorites() -> AppResult<BTreeSet<chrono::NaiveDate>> {
    match std::fs::read(paths::favorites_file()?) {
        Ok(data) => serde_json::from_slice(&data).context("favorites.json 中的收藏日期无法读取"),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeSet::new()),
        Err(e) => Err(e.into()),
    }
}

fn saved_keys() -> AppResult<String> {
    let mut keys = spotlight::favorites()?;
    keys.extend(favorites()?.into_iter().map(|date| date.to_string()));
    Ok(serde_json::to_string(&keys)?)
}

fn toggle_favorite(key: String) -> AppResult<String> {
    static LOCK: Mutex<()> = Mutex::new(());
    let _guard = LOCK.lock().map_err(|_| anyhow::anyhow!("收藏不可用"))?;
    if spotlight::valid_id(&key) {
        spotlight::toggle(key)?;
    } else {
        let entry = catalog::entry(&key)?;
        let mut dates = favorites()?;
        if !dates.insert(entry.date) {
            dates.remove(&entry.date);
        }
        paths::write_atomic(&paths::favorites_file()?, &serde_json::to_vec(&dates)?)?;
    }
    saved_keys()
}

// Decoded thumbnails and their GPU copies share NSH's process budget. At the
// default window size 40 MiB covers the active rows and recent reversals.
// Scale with the gallery rather than evicting the next row on a large display.
fn gallery_budget(megapixels: u32, host_limit: usize) -> usize {
    let mib = match megapixels {
        0 | 1 => 40,
        2..=5 => megapixels as usize * 48,
        _ => return host_limit,
    };
    (mib << 20).min(host_limit)
}

#[native_module("wallpaper-native")]
fn native(registry: &mut Registry) {
    diagnostics::install_hook();
    registry.module::<Library>();
    registry.module::<motion::Motion>();
}

#[module]
/// Wallpaper catalogue, verified downloads, monitor selection and local preferences.
pub struct Library;

#[module]
impl Library {
    /// Record a UI operation failure in the local rotating log.
    pub async fn log_error(text: String) -> Result<(), String> {
        disk("记录诊断信息", move || {
            diagnostics::record(&text);
            Ok(())
        })
        .await
    }
    /// Text shown to the user before sharing a diagnostic report.
    pub async fn diagnostic_report() -> Result<String, String> {
        disk("读取诊断报告", diagnostics::report).await
    }
    /// Original high-resolution application icon, including in the standalone executable.
    pub fn brand_icon() -> String {
        use base64::Engine;
        let png = include_bytes!("../../../icon.png");
        format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(png)
        )
    }
    /// Detect a desktop provider that can set the wallpaper for this session.
    pub async fn can_apply_wallpaper() -> Result<bool, String> {
        disk("检查桌面壁纸支持", || Ok(platform::available())).await
    }
    /// Zero denotes a suspended gallery, after its images have unmounted.
    /// Keep leased resources (including any currently displayed surface).
    /// A late decode must not silently repopulate the two idle cache tiers.
    pub fn gallery_viewport(megapixels: u32) {
        let loader = nsh_core::image::loader::loader();
        let (pixels, encoded) = gallery_memory::host_limits();
        let (pixels, encoded) = if megapixels == 0 {
            (0, 0)
        } else {
            (gallery_budget(megapixels, pixels), encoded)
        };
        gallery_memory::apply(pixels, encoded);
        if megapixels == 0 {
            loader.clear();
            motion::trim();
            // Clear last. NSH 0.11.1's image budget already asks the system
            // allocator to return free pages here on GNU/Linux.
            Self::trim_images();
        }
    }

    /// Reduce both LRU tiers for a short absence. A pressured host requests
    /// immediate suspension instead, after the UI drops its remaining leases.
    pub fn gallery_idle(mib: u32) -> bool {
        if gallery_memory::under_pressure() {
            return false;
        }
        let (pixels, encoded) = gallery_memory::idle_limits(mib, gallery_memory::host_limits());
        gallery_memory::apply(pixels, encoded);
        true
    }
    /// Drop unused decoded images while keeping leases for visible views.
    pub fn trim_images() {
        nsh_core::image::budget().clear();
    }
    /// Release one gallery URL when this host exposes its decoded image cache.
    pub fn release_image(url: String) -> bool {
        if let Some(release) = RELEASE_IMAGE.get() {
            release(&url);
            true
        } else {
            false
        }
    }

    /// Main window submissions per second, or -1 when using the NSH monitor.
    pub fn window_frame_rate(reset: bool) -> i32 {
        WINDOW_FRAME_RATE.get().map_or(-1, |read| read(reset))
    }
    /// Repair enabled legacy tasks after the portable GUI is successfully opened or moved.
    pub async fn repair_tasks() -> Result<(), String> {
        #[cfg(windows)]
        if PORTABLE.load(std::sync::atomic::Ordering::Acquire) {
            return disk("修复自启和壁纸任务", || {
                registration::repair_portable_tasks(false)
            })
            .await;
        }
        Ok(())
    }
    /// Read persisted task history from the application data directory.
    pub async fn download_history() -> Result<String, String> {
        disk("读取下载历史", || {
            let (text, backup) = history::read(&paths::app_data_dir()?)?;
            if let Some(backup) = backup {
                diagnostics::record(&format!("下载历史无法解析，已备份到 {}", backup.display()));
            }
            Ok(text)
        })
        .await
    }
    /// Save the queue states after a transition, independently of engine segment data.
    pub async fn save_download_history(rows: String) -> Result<(), String> {
        disk("保存下载历史", move || {
            history::save(&paths::app_data_dir()?, &rows)
        })
        .await
    }
    /// Check the fixed-time task while the window is open, including after wake.
    pub async fn tick_daily() -> Result<String, String> {
        disk("检查每日壁纸任务", schedule::tick_daily).await
    }
    /// Confirm that the upgraded UI can read and display its offline library.
    pub fn window_ready() {
        installer::acknowledge();
    }
    /// Report an installation failure to the restored application's window.
    pub async fn last_update_error() -> Result<String, String> {
        disk("读取上次更新结果", installer::last_error).await
    }
    /// Prepare a verified installation and await the user's application exit.
    pub async fn install_update(version: String) -> Result<(), String> {
        #[cfg(windows)]
        if !PORTABLE.load(std::sync::atomic::Ordering::Acquire) {
            return Err("请从便携 exe 安装更新".into());
        }
        disk("安装软件更新", move || installer::begin(&version)).await
    }
    /// Return the embedded desktop application version.
    pub fn app_version() -> String {
        env!("CARGO_PKG_VERSION").to_owned()
    }
    /// Check whether the desktop has a system tray host.
    pub fn tray_available() -> bool {
        integration::tray_available()
    }
    /// Tell the window whether this launch requested background mode.
    pub fn background_launch() -> bool {
        std::env::args().any(|a| a == "--background")
    }
    /// Return the operating system used for native integration.
    pub fn host_os() -> String {
        std::env::consts::OS.to_owned()
    }
    /// Configure login startup for the installed portable application.
    pub async fn configure_startup(enabled: bool) -> Result<(), String> {
        disk("设置登录启动", move || {
            integration::startup_enabled(enabled)
        })
        .await
    }
    /// Open a project location or the configured download directory.
    pub async fn open_location(kind: String) -> Result<(), String> {
        disk("打开项目位置", move || {
            integration::open_location(&kind)
        })
        .await
    }
    /// Preview the exact export name, without opening a file or creating a job.
    /// The gallery has loaded the selected record before settings is opened.
    pub fn filename_example(key: String, template: String, resolution: String) -> String {
        let Ok(entry) = transfer::ImageSource::lookup(&key) else {
            return String::new();
        };
        let Ok(quality) = serde_json::from_value(serde_json::Value::String(resolution)) else {
            return String::new();
        };
        naming::validate(&template)
            .and_then(|()| naming::filename(&entry, &template, quality))
            .unwrap_or_default()
    }
    /// Return the effective wallpaper download directory.
    pub async fn download_folder() -> Result<String, String> {
        disk("读取下载目录", || {
            Ok(crate::preferences::load()?
                .effective_download_dir()?
                .to_string_lossy()
                .into_owned())
        })
        .await
    }
    /// Apply the selected daily wallpaper source immediately.
    pub async fn change_now() -> Result<(), String> {
        disk("更换桌面壁纸", || schedule::run("--change-now")).await
    }
    /// Translate the requested labels with the legacy six-language catalogue.
    pub fn labels(language: String, locale: String, keys: String) -> Result<String, String> {
        let selected: i18n::LanguagePreference =
            serde_json::from_value(serde_json::Value::String(language))
                .map_err(|e| e.to_string())?;
        let selected = if selected == i18n::LanguagePreference::System {
            i18n::LanguagePreference::from_locale(&locale)
        } else {
            selected
        };
        let keys: Vec<String> = serde_json::from_str(&keys).map_err(|e| e.to_string())?;
        let labels: std::collections::BTreeMap<_, _> = keys
            .iter()
            .map(|k| (k, i18n::translate(selected, k)))
            .collect();
        Ok(serde_json::json!({"locale":selected.gpui_locale(),"labels":labels}).to_string())
    }
    /// Read the corrected offline catalogue, newest date first.
    pub async fn catalog() -> Result<String, String> {
        runtime()
            .map_err(message)?
            .spawn_blocking(catalog::list)
            .await
            .map_err(|e| e.to_string())?
            .map_err(message)
    }

    /// Pixel dimensions of the original served by Bing, independent of its preview.
    pub async fn bing_original_size(date: String) -> Result<String, String> {
        runtime()
            .map_err(message)?
            .spawn(transfer::bing_original_size(date))
            .await
            .map_err(|e| e.to_string())?
            .map_err(message)
    }

    /// Resolve the first frame synchronously from the indexed gallery JPEG.
    pub fn spotlight_poster(id: String) -> String {
        spotlight_media::poster(&id).unwrap_or_default()
    }

    /// Fetch a full gallery card for a new arrival outside the bundled snapshot.
    pub async fn spotlight_thumbnail(id: String) -> Result<String, String> {
        runtime()
            .map_err(message)?
            .spawn(spotlight_media::show(id, false))
            .await
            .map_err(|e| e.to_string())?
            .map_err(message)
    }

    /// Cancel superseded full-screen requests without cancelling user downloads.
    pub fn focus_spotlight(id: String) {
        spotlight_media::focus(id);
    }

    /// Active JPEG bytes received and total (zero if unknown), or no active stream.
    pub fn spotlight_preview_progress(id: String) -> Vec<u32> {
        spotlight_origin::progress(&id)
    }

    /// Reuse the same SHA-256 verified file as the grid and the download queue.
    pub async fn spotlight_preview(id: String) -> Result<String, String> {
        runtime()
            .map_err(message)?
            .spawn(spotlight_media::preview(id))
            .await
            .map_err(|e| e.to_string())?
            .map_err(message)
    }

    /// Changes when a refresh changes the rows or their metadata.
    pub fn catalog_revision() -> u32 {
        spotlight_media::configure();
        catalog::revision()
    }

    /// Merge the regional archive and recent official records into the local catalogue.
    pub async fn refresh() -> Result<String, String> {
        let source = region::selected()
            .and_then(|s| s.context("请选择更新地区"))
            .map_err(message)?;
        runtime()
            .map_err(message)?
            .spawn(catalog::refresh(source))
            .await
            .map_err(|e| e.to_string())?
            .map_err(message)
    }

    /// Selected release provider, or an empty string when the region is unknown.
    pub fn source() -> Result<String, String> {
        Ok(region::selected()
            .map_err(message)?
            .map_or("", |s| s.name())
            .to_owned())
    }

    /// Check this region's release and authenticate its manifest before showing a newer version.
    pub async fn check_update(download: bool) -> Result<String, String> {
        let source = region::selected()
            .and_then(|s| s.context("请选择更新地区"))
            .map_err(message)?;
        runtime()
            .map_err(message)?
            .spawn(release::check(source, download))
            .await
            .map_err(|e| e.to_string())?
            .map_err(message)
    }

    /// Saved region mode, including automatic selection independently of the resolved provider.
    pub fn region_preference() -> Result<String, String> {
        region::preference().map_err(message)
    }

    /// Persist the user's automatic, mainland or international region selection.
    pub fn set_source(value: String) -> Result<(), String> {
        region::select(&value).map_err(message)
    }

    /// List saved Bing dates and Spotlight IDs after the archive has loaded.
    pub async fn favorites() -> Result<String, String> {
        disk("读取收藏", saved_keys).await
    }

    /// Toggle one item, preserving earlier favorites outside the active gallery.
    pub async fn favorite(date: String) -> Result<String, String> {
        disk("更新收藏", move || toggle_favorite(date)).await
    }

    /// Download and validate the selected resolution, optionally setting it as the desktop.
    pub async fn download(date: String, apply: bool) -> Result<String, String> {
        download_image(date, apply.then_some(WallpaperDestination::Desktop(None))).await
    }

    /// Apply a download to one screen (empty ID means all screens) for this operation.
    pub async fn download_to_monitor(date: String, monitor: String) -> Result<String, String> {
        download_image(date, Some(WallpaperDestination::Desktop(Some(monitor)))).await
    }

    /// Download or reuse the selected image and apply it only to the lock screen.
    pub async fn download_to_lock_screen(date: String) -> Result<String, String> {
        download_image(date, Some(WallpaperDestination::LockScreen)).await
    }

    /// Whether the current desktop has a separate lock-screen image provider.
    pub async fn can_apply_lock_screen() -> Result<bool, String> {
        disk("检查锁屏壁纸支持", || {
            Ok(platform::lock_screen_available())
        })
        .await
    }

    /// Reserve a date before the asynchronous download starts, including its metadata probe.
    pub fn begin_download(date: String) -> Result<(), String> {
        queue::begin(&date).map_err(message)
    }

    /// Release the UI worker's reservation after its completion has been handled.
    pub fn finish_download(date: String) {
        queue::finish(&date);
    }

    /// Stop a queued or active image. Cancelling a previously paused image discards its partial transfer.
    pub async fn stop_download(date: String, cancel: bool) -> Result<(), String> {
        if !queue::stop(&date, cancel).map_err(message)? && cancel {
            if date.starts_with("motion:") {
                return disk("MotionBGS", move || motion::discard(&date)).await;
            }
            runtime()
                .map_err(message)?
                .spawn(async move { transfer::discard_paused(&date).await })
                .await
                .map_err(|e| e.to_string())?
                .map_err(message)?;
        }
        Ok(())
    }

    /// Snapshot transfer states and byte counters.
    pub fn progress() -> Result<String, String> {
        transfer::progress().map_err(message)
    }

    /// Stop an active transfer, keeping its resumable bytes.
    pub async fn pause(id: String) -> Result<(), String> {
        runtime()
            .map_err(message)?
            .spawn(async move { transfer::pause(&id).await })
            .await
            .map_err(|e| e.to_string())?
            .map_err(message)
    }

    /// Enumerate monitor IDs supported by the desktop wallpaper provider.
    pub async fn monitors() -> Result<String, String> {
        disk("读取显示器", platform::monitors).await
    }

    /// Distinct from the user's transparency preference. A fallback frame
    /// needs an opaque canvas, but local controls may still use highlights.
    pub fn system_backdrop_available() -> bool {
        #[cfg(windows)]
        {
            SYSTEM_BACKDROP.get().copied().unwrap_or(true)
        }
        #[cfg(not(windows))]
        {
            cfg!(target_os = "macos")
        }
    }

    /// Whether native accessibility or appearance settings request solid surfaces.
    pub async fn opaque_materials() -> Result<bool, String> {
        disk("读取系统透明度设置", || {
            Ok(platform::opaque_materials())
        })
        .await
    }

    /// Return the effective preferences, including values used by the legacy Windows app.
    pub async fn preferences() -> Result<String, String> {
        disk("读取设置", preferences::get).await
    }

    /// Atomically merge changes, backing up the original settings on the first write.
    pub async fn configure(patch: String) -> Result<String, String> {
        disk("保存设置", move || preferences::update(&patch)).await
    }

    /// Install or remove one user-level daily or repeating task and save its preferences.
    pub async fn configure_schedule(patch: String) -> Result<String, String> {
        disk("保存自动壁纸计划", move || {
            registration::configure(&patch)
        })
        .await
    }

    /// List completed images in the user's existing download folder.
    pub async fn local_files() -> Result<String, String> {
        disk("扫描本地图库", local::files).await
    }
    /// Read the selected local file's dimensions and size on demand.
    pub async fn local_details(name: String, folder: String) -> Result<Option<String>, String> {
        disk("读取图片信息", move || local::details(&folder, &name)).await
    }

    /// Read a cached thumbnail or a preview bounded to 1080p.
    pub async fn local_image(
        name: String,
        preview: bool,
        folder: String,
    ) -> Result<Option<String>, String> {
        static THUMBNAILS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
        let _permit = if preview {
            None
        } else {
            Some(THUMBNAILS.acquire().await.map_err(|e| e.to_string())?)
        };
        disk("加载本地图片", move || {
            local::image(&folder, &name, preview)
        })
        .await
    }

    /// Apply a completed local image without contacting a remote server.
    pub async fn apply_local(name: String, folder: String) -> Result<(), String> {
        disk("设置本地壁纸", move || {
            local::apply(&folder, &name, WallpaperDestination::Desktop(None))
        })
        .await
    }

    /// Apply an existing image to a one-time display selection.
    pub async fn apply_local_to_monitor(
        name: String,
        monitor: String,
        folder: String,
    ) -> Result<(), String> {
        disk("设置显示器壁纸", move || {
            local::apply(&folder, &name, WallpaperDestination::Desktop(Some(monitor)))
        })
        .await
    }

    /// Apply a validated original from the current local gallery to the lock screen.
    pub async fn apply_local_lock_screen(name: String, folder: String) -> Result<(), String> {
        disk("设置本地锁屏壁纸", move || {
            local::apply(&folder, &name, WallpaperDestination::LockScreen)
        })
        .await
    }

    /// Read signed release notes after a supervised update launches its new window.
    pub async fn installed_notes() -> Result<String, String> {
        disk("读取更新日志", release::installed_notes).await
    }

    /// Delete a confirmed selection and report the result for each name.
    pub async fn delete_local(names: String, folder: String) -> Result<String, String> {
        disk("删除本地图片", move || local::delete(&folder, &names)).await
    }

    /// Remove only generated thumbnails.
    pub async fn clear_thumbnail_cache() -> Result<(), String> {
        disk("清理缩略图缓存", integration::clear_cache).await
    }
}

#[cfg(test)]
mod tests {
    use super::gallery_budget;

    #[test]
    fn image_budget_scales_with_the_viewport_and_respects_the_host() {
        let cap = 256 << 20;
        assert_eq!(gallery_budget(0, cap), 40 << 20);
        assert_eq!(gallery_budget(1, cap), 40 << 20);
        assert_eq!(gallery_budget(2, cap), 96 << 20);
        assert_eq!(gallery_budget(4, cap), 192 << 20);
        assert_eq!(gallery_budget(9, cap), cap);
        assert_eq!(gallery_budget(u32::MAX, 24 << 20), 24 << 20);
    }
}
