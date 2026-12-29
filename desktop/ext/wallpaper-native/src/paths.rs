use anyhow::{Context, Result};
use std::path::PathBuf;

fn directory(base: Option<PathBuf>) -> Result<PathBuf> {
    // Development runners can exercise migration on a disposable copy of a profile.
    #[cfg(debug_assertions)]
    let base = std::env::var_os("BING_WALLPAPER_TEST_PROFILE")
        .map(PathBuf::from)
        .or(base);
    let path = base
        .context("无法定位用户数据目录")?
        .join("BingWallpaperLib");
    std::fs::create_dir_all(&path).with_context(|| format!("创建应用目录 {}", path.display()))?;
    Ok(path)
}

pub fn app_data_dir() -> Result<PathBuf> {
    directory(dirs::data_local_dir())
}

pub fn default_wallpapers_dir() -> Result<PathBuf> {
    let path = app_data_dir()?.join("Wallpapers");
    std::fs::create_dir_all(&path)?;
    Ok(path)
}

pub fn cache_file() -> Result<PathBuf> {
    let base = if cfg!(windows) {
        app_data_dir()?
    } else {
        directory(dirs::cache_dir())?
    };
    Ok(base.join("wallpapers_cache.json"))
}

pub fn favorites_file() -> Result<PathBuf> {
    Ok(app_data_dir()?.join("favorites.json"))
}

pub fn downloaded_thumbnails_dir() -> Result<PathBuf> {
    let base = if cfg!(windows) {
        app_data_dir()?
    } else {
        directory(dirs::cache_dir())?
    };
    let path = base.join("downloaded-thumbnails");
    std::fs::create_dir_all(&path)?;
    Ok(path)
}

pub fn config_dir() -> Result<PathBuf> {
    directory(
        dirs::config_dir()
            .filter(|_| cfg!(target_os = "linux"))
            .or_else(dirs::data_local_dir),
    )
}

pub fn write_atomic(path: &std::path::Path, data: &[u8]) -> Result<()> {
    use std::io::Write;
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().context("缺少父目录")?)
        .with_context(|| format!("创建临时文件以写入 {}", path.display()))?;
    let context = || format!("保存文件 {}", path.display());
    // NamedTempFile::write wraps an OS error in another io::Error with
    // the random temp path. Preserve the raw code (notably ENOSPC) and
    // report the destination that the user can actually identify.
    temp.as_file_mut().write_all(data).with_context(context)?;
    temp.as_file().sync_all().with_context(context)?;
    #[cfg(windows)]
    if path.ends_with("settings.json") {
        // A reader without FILE_SHARE_DELETE can briefly prevent MoveFileExW.
        // Retry the same flushed file on the settings worker. Never delete or
        // truncate the previous settings and never delay the success path.
        for delay in [5, 10, 20, 40, 80, 160] {
            match temp.persist(path) {
                Ok(_) => return Ok(()),
                // ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION.
                Err(e) if matches!(e.error.raw_os_error(), Some(5 | 32 | 33)) => {
                    temp = e.file;
                    std::thread::sleep(std::time::Duration::from_millis(delay));
                }
                Err(e) => return Err(e.error).with_context(context),
            }
        }
    }
    temp.persist(path)
        .map_err(|e| e.error)
        .with_context(context)?;
    Ok(())
}

// Decode only while constructing the index. Do not retain a second copy of the JSON.
pub(crate) fn unpack(bytes: &[u8]) -> Result<String> {
    let text = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(bytes, 32 * 1024 * 1024)
        .map_err(|_| anyhow::anyhow!("Invalid embedded wallpaper archive"))?;
    Ok(String::from_utf8(text)?)
}

pub(crate) fn bundled_bing() -> String {
    unpack(include_bytes!(concat!(
        env!("OUT_DIR"),
        "/zxyongyo-bing-wallpaper.json.z"
    )))
    .unwrap_or_else(|error| {
        log::error!("{error}");
        String::new()
    })
}
