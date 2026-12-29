//! The old program supervises a signed update until the new window opens.
use crate::file_guard::{move_new, revision};
use anyhow::{Context, Result, ensure};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{Mutex, mpsc},
    time::Duration,
};
#[cfg(windows)]
#[path = "upgrade_cleanup.rs"]
mod cleanup;
const STAGED: &str = "BING-WALLPAPER-STAGED";
const READY: &str = "BING-WALLPAPER-WINDOW-READY";
static PIPE: Mutex<Option<ChildStdin>> = Mutex::new(None);
fn command(exe: &Path) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}
fn target() -> Result<PathBuf> {
    #[cfg(windows)]
    {
        Ok(std::env::current_exe()?)
    }
    #[cfg(target_os = "linux")]
    {
        Ok(
            PathBuf::from(std::env::var_os("APPIMAGE").context("请从 AppImage 更新")?)
                .canonicalize()?,
        )
    }
}
fn marker(child: &mut Child, expected: &str, timeout: Duration) -> Result<()> {
    let expected = expected.to_owned();
    let stdout = child.stdout.take().context("无法读取启动结果")?;
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        for line in BufReader::new(stdout)
            .lines()
            .map_while(std::result::Result::ok)
        {
            if line.trim() == expected {
                let _ = tx.send(Ok(()));
                return;
            }
            if let Some(err) = line.strip_prefix("BING-WALLPAPER-ERROR ") {
                let _ = tx.send(Err(err.to_owned()));
                return;
            }
        }
    });
    rx.recv_timeout(timeout)
        .context("程序启动未确认")?
        .map_err(anyhow::Error::msg)
}
pub fn begin(version: &str) -> Result<()> {
    semver::Version::parse(version)?;
    let mut guard = PIPE.lock().map_err(|_| anyhow::anyhow!("更新正在运行"))?;
    ensure!(guard.is_none(), "更新正在运行");
    let helper = target()?;
    let mut child = command(&helper)
        .args(["--install-wallpaper-update", version])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    if let Err(error) = marker(&mut child, STAGED, Duration::from_secs(180)) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    let mut input = child.stdin.take().context("无法连接更新进程")?;
    input.write_all(b"1")?;
    *guard = Some(input);
    Ok(())
}
pub fn acknowledge() {
    if std::env::var_os("BING_WALLPAPER_CONFIRM_WINDOW").is_some() {
        // The previous executable is still running as our supervisor. Identify
        // it before signalling readiness; it can exit as soon as the pipe flushes.
        #[cfg(windows)]
        let cleanup = cleanup::capture();
        let mut out = std::io::stdout().lock();
        if writeln!(out, "{READY} {}", env!("CARGO_PKG_VERSION"))
            .and_then(|_| out.flush())
            .is_ok()
        {
            #[cfg(windows)]
            if let Some(job) = cleanup {
                job.after_commit();
            }
        }
    }
}
// Never recursively remove the installation directory or any extra files
// placed inside staging. Each payload owns its own temporary file guard.
struct Staging(PathBuf);

impl Staging {
    fn in_parent(parent: &Path) -> Result<Self> {
        let path = tempfile::Builder::new()
            .prefix(".bing-wallpaper-upgrade-")
            .rand_bytes(6)
            .tempdir_in(parent)
            .context("安装目录不可写")?
            .keep();
        Ok(Self(path))
    }
}
impl Drop for Staging {
    fn drop(&mut self) {
        let _ = fs::remove_dir(&self.0);
    }
}

fn prepare(
    provider: crate::region::Source,
    version: &str,
    work: &Path,
    current: &Path,
) -> Result<tempfile::TempPath> {
    let mut payload = tempfile::Builder::new()
        .prefix("download-")
        .tempfile_in(work)?;
    crate::release::copy_verified(provider, version, &mut payload)?;
    payload
        .as_file()
        .set_permissions(fs::metadata(current)?.permissions())?;
    Ok(payload.into_temp_path())
}
fn activate(
    current: &Path,
    next: &mut tempfile::TempPath,
    backup: &Path,
    launch: impl FnOnce(&Path) -> Result<()>,
) -> Result<()> {
    let original = revision(current)?;
    let candidate = revision(next)?;
    let verify_backup = || -> Result<()> {
        ensure!(revision(backup)? == original, "备份已更改，已保留现场");
        Ok(())
    };
    let restore = || -> Result<()> {
        verify_backup()?;
        move_new(backup, current).context("无法还原旧版本")
    };
    move_new(current, backup).context("无法备份正在运行的版本")?;
    if let Err(e) = move_new(next, current) {
        restore()?;
        return Err(e);
    }
    // The temporary pathname is free as soon as rename succeeds. Never
    // unlink a new occupant when this guard is dropped after startup.
    next.disable_cleanup(true);
    if let Err(e) = launch(current) {
        // Keep the candidate at its known path if no verified predecessor
        // remains. Verify again at the actual restore after moving it aside.
        verify_backup()?;
        // The failed binary may already have been removed or replaced by
        // another installer. Only move our own file; never clobber a newcomer.
        if current.try_exists()? {
            ensure!(
                revision(current)? == candidate,
                "安装位置已更改，已保留旧版本备份"
            );
            if next.try_exists()? {
                let spare =
                    tempfile::NamedTempFile::new_in(backup.parent().context("没有备份目录")?)?;
                let name = spare.path().to_owned();
                spare.close()?;
                let mut unused = tempfile::TempPath::try_from_path(name)?;
                unused.disable_cleanup(true);
                *next = unused;
            }
            move_new(current, next).context("无法移开失败的新版本")?;
            ensure!(
                revision(next)? == candidate,
                "安装文件已更改，已保留旧版本备份"
            );
            next.disable_cleanup(false);
        }
        restore()?;
        return Err(e);
    }
    Ok(())
}
// The in-process PIPE only serializes clicks in one window. Two supervisors
// can both pass a revision check before either rename. Hold the installed
// file itself from before STAGED until acknowledgement or rollback. The
// claim follows the file when renamed and needs no portable sidecar.
struct Installation(fs::File);

impl Installation {
    fn claim(path: &Path) -> Result<Self> {
        let file = fs::File::open(path)?;
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use windows::Win32::{Foundation::HANDLE, Storage::FileSystem::LockFile};
            // Windows locks exclude readers too. Reserve a single byte at
            // 4 GiB, outside the mapped program, without extending the file.
            // SAFETY: the handle is borrowed from the live read handle.
            unsafe { LockFile(HANDLE(file.as_raw_handle()), 0, 1, 1, 0)? };
        }
        #[cfg(unix)]
        fs2::FileExt::try_lock_exclusive(&file)?;
        Ok(Self(file))
    }
}

impl Drop for Installation {
    fn drop(&mut self) {
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use windows::Win32::{Foundation::HANDLE, Storage::FileSystem::UnlockFile};
            // SAFETY: same handle and byte range as the successful LockFile.
            let _ = unsafe { UnlockFile(HANDLE(self.0.as_raw_handle()), 0, 1, 1, 0) };
        }
        #[cfg(unix)]
        let _ = fs2::FileExt::unlock(&self.0);
    }
}

fn with_installation(current: &Path, install: impl FnOnce() -> Result<()>) -> Result<()> {
    let _lease = Installation::claim(current).context("无法独占更新程序")?;
    install()
}

fn run(current: &Path, version: &str) -> Result<()> {
    let old_revision = revision(current)?;
    let parent = current.parent().context("没有安装目录")?;
    let staging = Staging::in_parent(parent)?;
    let provider = crate::region::selected()?.context("请选择更新地区")?;
    let mut next = prepare(provider, version, staging.0.as_path(), current)?;
    println!("{STAGED}");
    std::io::stdout().flush()?;
    let mut input = std::io::stdin().lock();
    let mut commit = [0];
    input.read_exact(&mut commit)?;
    ensure!(commit == *b"1", "更新已取消");
    std::io::copy(&mut input, &mut std::io::sink())?;
    std::thread::sleep(Duration::from_millis(500));
    let backup = staging.0.as_path().join("previous");
    ensure!(
        revision(current)? == old_revision,
        "原程序已更改，请重新检查更新"
    );
    let result = activate(current, &mut next, &backup, |p| {
        let mut child = command(p)
            .env("BING_WALLPAPER_CONFIRM_WINDOW", "1")
            .env("BING_WALLPAPER_UPDATED_FROM", provider.name())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .spawn()?;
        let result = marker(
            &mut child,
            &format!("{READY} {version}"),
            Duration::from_secs(90),
        );
        if result.is_err() {
            let _ = child.kill();
            let _ = child.wait();
        }
        result
    });
    if let Err(error) = result {
        if let Ok(dir) = crate::paths::config_dir() {
            let _ = crate::paths::write_atomic(
                &dir.join("last-update-error"),
                format!("{error:#}").as_bytes(),
            );
        }
        if backup.try_exists()? {
            anyhow::bail!("{error:#} · {}", staging.0.display());
        }
        if revision(current).is_ok_and(|id| id == old_revision) {
            command(current).spawn()?;
        }
        return Err(error);
    }
    // On Windows the old executable remains mapped during supervision.
    // Only the replacement can retire it after observing a successful exit.
    #[cfg(target_os = "linux")]
    let _ = crate::file_guard::remove(&backup, &old_revision);
    Ok(())
}
pub fn last_error() -> Result<String> {
    let file = crate::paths::config_dir()?.join("last-update-error");
    match fs::read_to_string(&file) {
        Ok(text) => {
            match fs::remove_file(&file) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
                Err(e) => {
                    return Err(e).with_context(|| format!("清理更新错误记录 {}", file.display()));
                }
            }
            Ok(text)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(e).with_context(|| format!("读取更新错误记录 {}", file.display())),
    }
}
pub fn supervise(version: &str) -> Result<()> {
    let result =
        target().and_then(|current| with_installation(&current, || run(&current, version)));
    if let Err(error) = &result {
        let _ = writeln!(std::io::stdout(), "BING-WALLPAPER-ERROR {error:#}");
    }
    result
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_one_installer_owns_the_program_through_rename_and_rollback() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let current = dir.path().join("installed");
        let previous = dir.path().join("previous");
        let unrelated = dir.path().join("another");
        fs::write(&current, b"original")?;
        fs::write(&unrelated, b"independent")?;
        let second = |path: &Path| {
            assert!(
                with_installation(path, || Ok(())).is_err(),
                "a second installer could also stage the same program"
            );
        };
        let failed = with_installation(&current, || {
            second(&current);
            with_installation(&unrelated, || Ok(()))?;
            assert_eq!(fs::read(&current)?, b"original");
            move_new(&current, &previous)?;
            second(&previous);
            move_new(&previous, &current)?;
            second(&current);
            anyhow::bail!("failed to open a window")
        });
        assert_eq!(failed.unwrap_err().to_string(), "failed to open a window");
        with_installation(&current, || Ok(()))?;
        assert_eq!(fs::read(&current)?, b"original");
        assert_eq!(fs::read(&unrelated)?, b"independent");
        assert_eq!(fs::read_dir(dir.path())?.count(), 2);
        Ok(())
    }

    #[test]
    fn staging_preserves_unexpected_contents_and_recovery_files() -> Result<()> {
        let parent = tempfile::tempdir()?;
        let empty = Staging::in_parent(parent.path())?;
        let location = empty.0.clone();
        drop(empty);
        assert!(!location.exists());
        let stage = Staging::in_parent(parent.path())?;
        let previous = stage.0.join("previous");
        let unrelated = stage.0.join("other.jpg");
        fs::write(&previous, b"old")?;
        fs::write(&unrelated, b"original")?;
        drop(stage);
        assert_eq!(fs::read(previous)?, b"old");
        assert_eq!(fs::read(unrelated)?, b"original");
        Ok(())
    }
    #[test]
    fn activation_never_removes_a_reused_temporary_name() -> Result<()> {
        for succeeds in [false, true] {
            let root = tempfile::tempdir()?;
            let current = root.path().join("installed");
            let old = root.path().join("previous");
            let mut next = tempfile::NamedTempFile::new_in(root.path())?.into_temp_path();
            let other = next.to_path_buf();
            fs::write(&current, b"old")?;
            fs::write(&next, b"new")?;
            let result = activate(&current, &mut next, &old, |_| {
                fs::write(&other, b"someone else's file")?;
                ensure!(succeeds);
                Ok(())
            });
            assert_eq!(result.is_ok(), succeeds);
            drop(next);
            assert_eq!(fs::read(other)?, b"someone else's file");
            assert_eq!(fs::read(current)?, if succeeds { b"new" } else { b"old" });
        }
        Ok(())
    }
    #[test]
    fn failed_launch_restores_original_and_keeps_unrelated_files() {
        let temp = tempfile::tempdir().unwrap();
        let current = temp.path().join("portable");
        let mut next = tempfile::NamedTempFile::new_in(temp.path())
            .unwrap()
            .into_temp_path();
        let old = temp.path().join("backup");
        fs::write(&current, b"old").unwrap();
        fs::write(&next, b"new").unwrap();
        let other = temp.path().join("holiday.jpg");
        fs::write(&other, b"picture").unwrap();
        assert!(
            activate(&current, &mut next, &old, |_| anyhow::bail!(
                "window failed"
            ))
            .is_err()
        );
        assert_eq!(fs::read(&current).unwrap(), b"old");
        assert_eq!(fs::read(&next).unwrap(), b"new");
        activate(&current, &mut next, &old, |p| {
            ensure!(fs::read(p)? == b"new");
            Ok(())
        })
        .unwrap();
        assert_eq!(fs::read(&old).unwrap(), b"old");
        assert_eq!(fs::read(&other).unwrap(), b"picture");
    }

    #[test]
    fn regress_rollback_after_new_executable_disappears() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let current = root.join("portable");
        let backup = root.join("previous");
        fs::write(&current, b"old")?;
        let mut next = tempfile::NamedTempFile::new_in(root)?.into_temp_path();
        fs::write(&next, b"new")?;
        let result = activate(&current, &mut next, &backup, |p| {
            fs::remove_file(p)?;
            anyhow::bail!("startup failed")
        });
        assert!(result.is_err());
        assert!(
            current.exists(),
            "the install path is empty even though the verified backup is available"
        );
        assert_eq!(fs::read(&current)?, b"old");
        Ok(())
    }

    #[test]
    fn regress_rollback_preserves_third_party_replacement() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let current = root.join("portable");
        let backup = root.join("previous");
        fs::write(&current, b"old")?;
        let mut next = tempfile::NamedTempFile::new_in(root)?.into_temp_path();
        fs::write(&next, b"new")?;
        let result = activate(&current, &mut next, &backup, |p| {
            fs::rename(p, root.join("elsewhere"))?;
            fs::write(p, b"independent replacement")?;
            anyhow::bail!("startup failed")
        });
        assert!(result.is_err());
        drop(next);
        assert_eq!(fs::read(&current)?, b"independent replacement");
        assert_eq!(fs::read(&backup)?, b"old");
        Ok(())
    }

    #[test]
    fn racing_restart_preserves_a_replaced_backup() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let current = dir.path().join("program");
        let backup = dir.path().join("previous");
        let saved = dir.path().join("other-version");
        fs::write(&current, b"old")?;
        let mut next = tempfile::NamedTempFile::new_in(dir.path())?.into_temp_path();
        fs::write(&next, b"new")?;
        let changed = activate(&current, &mut next, &backup, |_| {
            std::thread::scope(|s| {
                s.spawn(|| -> Result<()> {
                    fs::rename(&backup, &saved)?;
                    fs::write(&backup, b"independent")?;
                    Ok(())
                })
                .join()
                .unwrap()
            })?;
            anyhow::bail!("simulated lost startup signal")
        });
        assert!(changed.is_err());
        assert_eq!(fs::read(saved)?, b"old");
        assert_eq!(fs::read(backup)?, b"independent");
        assert_eq!(
            fs::read(current)?,
            b"new",
            "do not retire the candidate without a verified predecessor"
        );
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn busy_program_survives_an_update_attempt_and_can_retry() -> Result<()> {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir()?;
        let current = dir.path().join("program");
        let backup = dir.path().join("previous");
        fs::write(&current, b"old")?;
        let mut next = tempfile::NamedTempFile::new_in(dir.path())?.into_temp_path();
        fs::write(&next, b"new")?;
        let busy = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&current)?;
        assert!(activate(&current, &mut next, &backup, |_| panic!("file locked")).is_err());
        assert_eq!(fs::read(&current)?, b"old");
        assert_eq!(fs::read(&next)?, b"new");
        assert!(!backup.try_exists()?);
        drop(busy);
        activate(&current, &mut next, &backup, |_| Ok(()))?;
        assert_eq!(fs::read(backup)?, b"old");
        assert_eq!(fs::read(current)?, b"new");
        Ok(())
    }

    #[test]
    fn an_existing_backup_is_never_a_rename_target() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let current = dir.path().join("installed");
        let backup = dir.path().join("previous");
        let mut next = tempfile::NamedTempFile::new_in(dir.path())?.into_temp_path();
        fs::write(&current, b"active")?;
        fs::write(&backup, b"independent")?;
        fs::write(&next, b"new")?;
        assert!(activate(&current, &mut next, &backup, |_| panic!("unexpected start")).is_err());
        assert_eq!(fs::read(current)?, b"active");
        assert_eq!(fs::read(backup)?, b"independent");
        assert_eq!(fs::read(&next)?, b"new");
        Ok(())
    }
}
