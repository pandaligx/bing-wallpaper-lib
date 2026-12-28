//! The old program supervises a signed update until the new window opens.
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
    ensure!(!backup.try_exists()?, "备份已存在");
    fs::rename(current, backup).context("无法备份正在运行的版本")?;
    if let Err(e) = fs::rename(&*next, current) {
        fs::rename(backup, current).context("无法还原旧版本")?;
        return Err(e.into());
    }
    // The temporary pathname is free as soon as rename succeeds. Never
    // unlink a new occupant when this guard is dropped after startup.
    next.disable_cleanup(true);
    if let Err(e) = launch(current) {
        if next.try_exists()? {
            *next = tempfile::NamedTempFile::new_in(backup.parent().context("没有备份目录")?)?
                .into_temp_path();
        }
        fs::rename(current, &*next).context("无法移开失败的新版本")?;
        next.disable_cleanup(false);
        fs::rename(backup, current).context("无法还原旧版本")?;
        return Err(e);
    }
    Ok(())
}
fn run(version: &str) -> Result<()> {
    let current = target()?;
    let parent = current.parent().context("没有安装目录")?;
    let staging = Staging::in_parent(parent)?;
    let provider = crate::region::selected()?.context("请选择更新地区")?;
    let mut next = prepare(provider, version, staging.0.as_path(), &current)?;
    println!("{STAGED}");
    std::io::stdout().flush()?;
    let mut input = std::io::stdin().lock();
    let mut commit = [0];
    input.read_exact(&mut commit)?;
    ensure!(commit == *b"1", "更新已取消");
    std::io::copy(&mut input, &mut std::io::sink())?;
    std::thread::sleep(Duration::from_millis(500));
    let backup = staging.0.as_path().join("previous");
    let result = activate(&current, &mut next, &backup, |p| {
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
        if current.try_exists()? {
            command(&current).spawn()?;
        }
        return Err(error);
    }
    // On Windows the old executable remains mapped during supervision.
    // Only the replacement can retire it after observing a successful exit.
    #[cfg(target_os = "linux")]
    let _ = fs::remove_file(backup);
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
    let result = run(version);
    if let Err(error) = &result {
        let _ = writeln!(std::io::stdout(), "BING-WALLPAPER-ERROR {error:#}");
    }
    result
}
#[cfg(test)]
mod tests {
    use super::*;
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
}
