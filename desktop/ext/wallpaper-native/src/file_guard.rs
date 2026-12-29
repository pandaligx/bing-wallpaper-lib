//! A confirmation belongs to one file, not to the next occupant of its path.
use anyhow::{Context, Result, ensure};
use std::{fs, io, path::Path};

#[cfg(windows)]
mod win {
    use super::*;
    use std::os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle};
    use windows::{
        Win32::{
            Foundation::HANDLE,
            Storage::FileSystem::{
                BY_HANDLE_FILE_INFORMATION, DELETE, FILE_DISPOSITION_INFO,
                FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_READ,
                FileDispositionInfo, GetFileInformationByHandle, MoveFileW,
                SetFileInformationByHandle,
            },
        },
        core::PCWSTR,
    };

    pub(super) fn open(path: &Path, delete: bool) -> io::Result<fs::File> {
        let mut options = fs::OpenOptions::new();
        options
            .access_mode(FILE_READ_ATTRIBUTES.0 | if delete { DELETE.0 } else { 0 })
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0);
        if delete {
            // Keep writers and renames out from the last check through disposition.
            options.share_mode(FILE_SHARE_READ.0);
        }
        options.open(path)
    }

    pub(super) fn revision(file: &fs::File) -> Result<String> {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: borrow a live file handle for the duration of this call.
        unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info)? };
        ensure!(info.dwFileAttributes & (0x400 | 0x10) == 0, "文件已更改");
        let pair = |hi: u32, lo: u32| (u64::from(hi) << 32) | u64::from(lo);
        // NTFS can transfer a recycled pathname's creation time to the file
        // moved into it. The volume, file ID, length and write time survive.
        let modified = info.ftLastWriteTime;
        Ok(format!(
            "{:x}.{:x}.{:x}.{:x}",
            info.dwVolumeSerialNumber,
            pair(info.nFileIndexHigh, info.nFileIndexLow),
            pair(info.nFileSizeHigh, info.nFileSizeLow),
            pair(modified.dwHighDateTime, modified.dwLowDateTime)
        ))
    }

    pub(super) fn remove(file: &fs::File) -> Result<()> {
        let info = FILE_DISPOSITION_INFO {
            DeleteFile: true.into(),
        };
        // SAFETY: the class and size match the live input. This unlinks only
        // the object checked on this handle, without resolving the name again.
        unsafe {
            SetFileInformationByHandle(
                HANDLE(file.as_raw_handle()),
                FileDispositionInfo,
                std::ptr::from_ref(&info).cast(),
                std::mem::size_of_val(&info) as u32,
            )?;
        }
        Ok(())
    }

    pub(super) fn move_new(from: &Path, to: &Path) -> Result<()> {
        let wide = |path: &Path| {
            path.as_os_str()
                .encode_wide()
                .chain([0])
                .collect::<Vec<u16>>()
        };
        let from = wide(&crate::paths::native_path(from)?);
        let to = wide(&crate::paths::native_path(to)?);
        // SAFETY: both buffers are NUL-terminated and kept alive until return.
        // MoveFileW rejects a destination that was concurrently created.
        unsafe { MoveFileW(PCWSTR(from.as_ptr()), PCWSTR(to.as_ptr()))? };
        Ok(())
    }
}

pub(crate) fn revision(path: &Path) -> Result<String> {
    #[cfg(windows)]
    return win::revision(&win::open(path, false)?);
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let info = fs::symlink_metadata(path)?;
        ensure!(info.is_file(), "文件已更改");
        Ok(format!(
            "{:x}.{:x}.{:x}.{:x}.{:x}",
            info.dev(),
            info.ino(),
            info.len(),
            info.mtime(),
            info.mtime_nsec()
        ))
    }
}

pub(crate) fn move_new(from: &Path, to: &Path) -> Result<()> {
    #[cfg(windows)]
    return win::move_new(from, to);
    #[cfg(target_os = "linux")]
    {
        use std::{ffi::CString, os::unix::ffi::OsStrExt};
        let from = CString::new(from.as_os_str().as_bytes())?;
        let to = CString::new(to.as_os_str().as_bytes())?;
        // SAFETY: valid NUL-terminated paths. Never fall back to a replacing rename.
        let rc = unsafe {
            libc::renameat2(
                libc::AT_FDCWD,
                from.as_ptr(),
                libc::AT_FDCWD,
                to.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        };
        if rc != 0 {
            return Err(io::Error::last_os_error().into());
        }
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "linux")))]
    {
        fs::hard_link(from, to)?;
        fs::remove_file(from)?;
        Ok(())
    }
}

pub(crate) fn remove(path: &Path, expected: &str) -> Result<()> {
    let changed = "文件已更改，请刷新后重试";
    #[cfg(windows)]
    {
        let file = win::open(path, true).context("无法独占删除文件")?;
        ensure!(win::revision(&file)? == expected, "{changed}");
        win::remove(&file)
    }
    #[cfg(unix)]
    {
        // POSIX unlink is name-based. Claim a private name on this filesystem
        // and check it again. Never recursively delete a recovery directory.
        ensure!(revision(path)? == expected, "{changed}");
        let dir = tempfile::Builder::new()
            .prefix(".bing-remove-")
            .tempdir_in(path.parent().context("无上级目录")?)?
            .keep();
        let staged = dir.join("selected");
        let result = (|| -> Result<()> {
            move_new(path, &staged)?;
            let check = revision(&staged);
            if check.as_deref().is_ok_and(|id| id == expected) {
                match fs::remove_file(&staged) {
                    Ok(()) => return Ok(()),
                    Err(error) => {
                        move_new(&staged, path)
                            .with_context(|| format!("文件保留在 {}", staged.display()))?;
                        return Err(error.into());
                    }
                }
            }
            move_new(&staged, path).with_context(|| format!("文件保留在 {}", staged.display()))?;
            anyhow::bail!("{changed}")
        })();
        let _ = fs::remove_dir(&dir);
        result
    }
}
