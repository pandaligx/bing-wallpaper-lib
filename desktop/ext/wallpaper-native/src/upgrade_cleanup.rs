//! The Windows supervisor runs from the old image, renamed to "previous".
//! Even TempDir cannot unlink a mapped executable. The ready-window pipe is
//! also our proof of which process and which one file to reclaim. This works
//! with old supervisors that know nothing about post-commit housekeeping.
use anyhow::{Result, ensure};
use std::{
    ffi::OsString,
    fs::{self, File, OpenOptions},
    os::windows::{
        ffi::OsStringExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    time::Duration,
};
use windows::{
    Win32::{
        Foundation::{HANDLE, WAIT_OBJECT_0},
        Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, DELETE, FILE_DISPOSITION_INFO,
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FileDispositionInfo,
            GetFileInformationByHandle, SetFileInformationByHandle,
        },
        System::{
            Pipes::GetNamedPipeServerProcessId,
            Threading::{
                GetExitCodeProcess, OpenProcess, PROCESS_NAME_WIN32,
                PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, QueryFullProcessImageNameW,
                WaitForSingleObject,
            },
        },
    },
    core::PWSTR,
};

pub(super) struct Pending {
    supervisor: OwnedHandle,
    previous: PathBuf,
    identity: FileId,
}
#[derive(PartialEq, Debug)]
struct FileId(u32, u32, u32);

fn identity(file: &File) -> Result<FileId> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: borrowed live file handle, initialized output storage.
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info)? };
    ensure!(
        file.metadata()?.is_file()
            && info.dwFileAttributes & 0x400 == 0
            && info.nNumberOfLinks == 1,
        "unexpected backup type"
    );
    Ok(FileId(
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
    ))
}

fn expected(parent: &Path, previous: &Path) -> bool {
    let Some(dir) = previous.parent() else {
        return false;
    };
    previous.file_name().is_some_and(|n| n == "previous")
        && dir.parent() == Some(parent)
        && dir
            .file_name()
            .and_then(|s| s.to_str())
            .and_then(|s| s.strip_prefix(".bing-wallpaper-upgrade-"))
            .is_some_and(|s| s.len() == 6 && s.bytes().all(|c| c.is_ascii_alphanumeric()))
        && ordinary_dir(dir)
}

fn ordinary_dir(dir: &Path) -> bool {
    dir.symlink_metadata()
        .is_ok_and(|m| m.is_dir() && m.file_attributes() & 0x400 == 0)
}
fn open(path: &Path, delete: bool) -> std::io::Result<File> {
    let flags = FILE_READ_ATTRIBUTES.0 | if delete { DELETE.0 } else { 0 };
    OpenOptions::new()
        .access_mode(flags)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
        .open(path)
}

pub(super) fn capture() -> Option<Pending> {
    if !matches!(
        std::env::var("BING_WALLPAPER_UPDATED_FROM").as_deref(),
        Ok("GitHub" | "GitCode")
    ) {
        return None;
    }
    let current = std::env::current_exe().ok()?;
    let mut pid = 0;
    let mut path = vec![0u16; 32768];
    let mut len = path.len() as u32;
    // SAFETY: borrow the stdout pipe. Own only the handle returned by OpenProcess.
    let supervisor = unsafe {
        GetNamedPipeServerProcessId(HANDLE(std::io::stdout().as_raw_handle()), &mut pid).ok()?;
        let h = OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            false,
            pid,
        )
        .ok()?;
        let owned = OwnedHandle::from_raw_handle(h.0);
        QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &mut len)
            .ok()?;
        owned
    };
    let previous = PathBuf::from(OsString::from_wide(path.get(..len as usize)?));
    if !expected(current.parent()?, &previous) {
        return None;
    }
    let identity = identity(&open(&previous, false).ok()?).ok()?;
    Some(Pending {
        supervisor,
        previous,
        identity,
    })
}

fn remove_previous(path: &Path, id: &FileId) -> Result<()> {
    let Some(dir) = path.parent() else {
        return Ok(());
    };
    if !ordinary_dir(dir) {
        return Ok(());
    }
    match open(path, true) {
        Ok(file) => {
            // Re-check on the deleting handle. A renamed or replaced entry,
            // a link, or an unrelated file must not be removed.
            ensure!(identity(&file)? == *id, "backup identity changed");
            let info = FILE_DISPOSITION_INFO {
                DeleteFile: true.into(),
            };
            // SAFETY: exact class/structure pair, borrowed open handle.
            unsafe {
                SetFileInformationByHandle(
                    HANDLE(file.as_raw_handle()),
                    FileDispositionInfo,
                    std::ptr::from_ref(&info).cast(),
                    std::mem::size_of_val(&info) as u32,
                )?;
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    // Never recurse. Preserve any extra contents, including recovery files.
    if ordinary_dir(dir) && fs::read_dir(dir)?.next().is_none() {
        fs::remove_dir(dir)?;
    }
    Ok(())
}
impl Pending {
    pub(super) fn after_commit(self) {
        let _ = std::thread::Builder::new()
            .name("upgrade-finish".into())
            .spawn(move || {
                let process = HANDLE(self.supervisor.as_raw_handle());
                let mut code = 1;
                // SAFETY: self owns the process handle until after this check.
                let committed = unsafe {
                    WaitForSingleObject(process, 15_000) == WAIT_OBJECT_0
                        && GetExitCodeProcess(process, &mut code).is_ok()
                        && code == 0
                };
                if !committed {
                    return;
                }
                for delay in [0, 80, 220, 500, 1000, 2000] {
                    std::thread::sleep(Duration::from_millis(delay));
                    if remove_previous(&self.previous, &self.identity).is_ok() {
                        return;
                    }
                }
            });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cleanup_is_bound_to_one_file_and_one_parent() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let parent = temp.path();
        let stage = parent.join(".bing-wallpaper-upgrade-C2NZ8p");
        fs::create_dir(&stage)?;
        let file = stage.join("previous");
        fs::write(&file, b"old")?;
        assert!(expected(parent, &file));
        assert!(!expected(&stage, &file));
        assert!(!expected(parent, &stage.join("download")));
        for name in [
            "user",
            ".bing-wallpaper-upgrade-",
            ".bing-wallpaper-upgrade-ABC1234",
            ".bing-wallpaper-upgrade-abc--b",
        ] {
            fs::create_dir(parent.join(name))?;
            assert!(!expected(parent, &parent.join(name).join("previous")));
        }
        let id = identity(&open(&file, false)?)?;
        fs::rename(&file, stage.join("keep"))?;
        fs::write(&file, b"user")?;
        assert!(remove_previous(&file, &id).is_err());
        assert_eq!(fs::read(&file)?, b"user");
        fs::remove_file(&file)?;
        fs::rename(stage.join("keep"), &file)?;
        let photo = stage.join("travel.jpg");
        fs::write(&photo, b"photo")?;
        remove_previous(&file, &id)?;
        assert!(!file.exists());
        assert_eq!(fs::read(&photo)?, b"photo");
        fs::remove_file(&photo)?;
        remove_previous(&file, &id)?;
        assert!(!stage.exists());
        Ok(())
    }
}
