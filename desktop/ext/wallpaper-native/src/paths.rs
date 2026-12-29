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

// tempfile and our Windows no-replace rename call Win32 directly. In a
// portable process those calls can reject a path which std::fs just wrote.
// Extend only the I/O arguments. Keep the display name, profile, receipt,
// and engine's resume key unchanged. Do not resolve links on either side.
pub(crate) fn native_path(
    path: &std::path::Path,
) -> std::io::Result<std::borrow::Cow<'_, std::path::Path>> {
    use std::borrow::Cow;
    #[cfg(windows)]
    {
        use std::ffi::OsString;
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        use std::path::{Component, Prefix};
        // The threshold also leaves room for the atomic writer's .tmp name.
        if path.as_os_str().len() >= 230 || !path.is_absolute() {
            let absolute = std::path::absolute(path)?;
            let Some(Component::Prefix(prefix)) = absolute.components().next() else {
                return Err(std::io::ErrorKind::InvalidInput.into());
            };
            let mut extended = OsString::from(r"\\?\");
            match prefix.kind() {
                Prefix::Disk(_) => extended.push(&absolute),
                Prefix::UNC(_, _) => {
                    extended.push(r"UNC\");
                    let tail: Vec<_> = absolute.as_os_str().encode_wide().skip(2).collect();
                    extended.push(OsString::from_wide(&tail));
                }
                Prefix::VerbatimDisk(_) | Prefix::VerbatimUNC(_, _) | Prefix::Verbatim(_) => {
                    return Ok(Cow::Borrowed(path));
                }
                Prefix::DeviceNS(_) => return Err(std::io::ErrorKind::InvalidInput.into()),
            }
            return Ok(Cow::Owned(PathBuf::from(extended)));
        }
    }
    Ok(Cow::Borrowed(path))
}

// An engine path can exceed MAX_PATH even when the final photo name is
// short. Transfer cleanup ownership once, before the first rename attempt.
pub(crate) fn native_temp(temp: tempfile::TempPath) -> std::io::Result<tempfile::TempPath> {
    #[cfg(windows)]
    if let std::borrow::Cow::Owned(extended) = native_path(&temp)? {
        let converted = tempfile::TempPath::try_from_path(extended)?;
        let mut old = temp;
        old.disable_cleanup(true);
        return Ok(converted);
    }
    Ok(temp)
}

pub fn write_atomic(path: &std::path::Path, data: &[u8]) -> Result<()> {
    use std::io::Write;
    let destination = native_path(path)?;
    let mut temp = tempfile::NamedTempFile::new_in(destination.parent().context("缺少父目录")?)
        .with_context(|| format!("创建临时文件以写入 {}", path.display()))?;
    let context = || format!("保存文件 {}", path.display());
    // NamedTempFile::write wraps an OS error in another io::Error with
    // the random temp path. Preserve the raw code (notably ENOSPC) and
    // report the destination that the user can actually identify.
    temp.as_file_mut().write_all(data).with_context(context)?;
    temp.as_file().sync_all().with_context(context)?;
    #[cfg(windows)]
    if matches!(
        path.file_name().and_then(std::ffi::OsStr::to_str),
        Some(
            "settings.json"
                | "favorites.json"
                | "spotlight-favorites.json"
                | "motion-favorites.json"
                | "download-history.json"
        )
    ) {
        // A reader without FILE_SHARE_DELETE can briefly prevent MoveFileExW.
        // Retry only the rename of durable user data on the disk worker.
        // Keep the old file intact and avoid delaying successful or cache writes.
        for delay in [5, 10, 20, 40, 80, 160] {
            match temp.persist(&destination) {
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
    temp.persist(&destination)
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

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::path::Path;

    fn open_inspector(path: &Path) -> std::io::Result<std::fs::File> {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};
        std::fs::OpenOptions::new()
            .read(true)
            .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE).0)
            .open(path)
    }

    #[test]
    fn favorite_and_history_replacements_outlast_a_brief_reader() -> Result<()> {
        for name in [
            "favorites.json",
            "spotlight-favorites.json",
            "motion-favorites.json",
            "download-history.json",
        ] {
            let dir = tempfile::tempdir()?;
            let path = dir.path().join(name);
            let previous = br#"["2026-12-27"]"#;
            std::fs::write(&path, previous)?;
            let reader = open_inspector(&path)?;
            std::thread::scope(|scope| -> Result<()> {
                let release = scope.spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(55));
                    let old = std::fs::read(&path);
                    drop(reader);
                    old
                });
                let saved = write_atomic(&dir.path().join(name), b"[]");
                assert_eq!(release.join().unwrap()?, previous);
                saved
            })?;
            assert_eq!(std::fs::read(dir.path().join(name))?, b"[]");
            assert_eq!(std::fs::read_dir(dir.path())?.count(), 1);
        }
        Ok(())
    }

    #[test]
    fn a_locked_favorite_keeps_the_previous_bytes_and_can_be_retried() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("favorites.json");
        let previous = br#"["2026-12-27"]"#;
        std::fs::write(&path, previous)?;
        let reader = open_inspector(&path)?;
        let err = write_atomic(&path, b"[]").unwrap_err();
        assert!(err.to_string().contains("favorites.json"));
        assert!(matches!(
            err.downcast_ref::<std::io::Error>()
                .and_then(std::io::Error::raw_os_error),
            Some(5 | 32 | 33)
        ));
        assert_eq!(std::fs::read(&path)?, previous);
        assert_eq!(std::fs::read_dir(dir.path())?.count(), 1);
        drop(reader);
        write_atomic(&path, b"[]")?;
        assert_eq!(std::fs::read(path)?, b"[]");
        Ok(())
    }

    #[test]
    fn long_names_are_extended_once_without_following_links() -> Result<()> {
        let long = "图库".repeat(122);
        let unc = format!(r"\\server\share\archive\..\{long}\video.mp4");
        let actual = native_path(Path::new(&unc))?;
        assert_eq!(
            actual.as_os_str(),
            Path::new(&format!(r"\\?\UNC\server\share\{long}\video.mp4")).as_os_str()
        );
        assert_eq!(native_path(&actual)?.as_os_str(), actual.as_os_str());
        let disk = format!("C:/gallery/./{long}/photo.jpg");
        assert_eq!(
            native_path(Path::new(&disk))?.as_os_str(),
            Path::new(&format!(r"\\?\C:\gallery\{long}\photo.jpg")).as_os_str()
        );
        let short = Path::new(r"C:\photos\short.jpg");
        assert!(matches!(native_path(short)?, std::borrow::Cow::Borrowed(_)));
        Ok(())
    }

    #[test]
    fn long_settings_and_staging_paths_are_atomic_and_never_clobber() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let folder = dir.path().join("user".repeat(35)).join("data".repeat(32));
        std::fs::create_dir_all(&folder)?;
        let file = folder.join("settings.json");
        let target = folder.join("original.json");
        write_atomic(&file, b"first")?;
        write_atomic(&file, b"last")?;
        write_atomic(&target, b"unrelated")?;
        assert!(crate::file_guard::move_new(&file, &target).is_err());
        assert_eq!(std::fs::read(&target)?, b"unrelated");
        let backup = folder.join("rollback.json");
        crate::file_guard::move_new(&file, &backup)?;
        assert_eq!(std::fs::read(&backup)?, b"last");
        assert_eq!(std::fs::read_dir(&folder)?.count(), 2);
        Ok(())
    }
}
