//! Optional Linux desktop providers. GTK's built-in preview and MP4 downloads
//! remain usable if neither wallpaper backend is available.
use super::{Choice, Control};
use anyhow::{Context, Result, ensure};
use std::{
    env, fs,
    io::{BufRead, BufReader, Write},
    os::unix::{fs::PermissionsExt, net::UnixStream, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::mpsc::SyncSender,
    thread,
    time::{Duration, Instant},
};

pub(super) const PER_DISPLAY: bool = false;

enum Provider {
    Wayland(PathBuf),
    X11(PathBuf, PathBuf),
}
fn program(name: &str) -> Option<PathBuf> {
    ["/usr/bin", "/usr/local/bin", "/run/current-system/sw/bin"]
        .into_iter()
        .map(|p| Path::new(p).join(name))
        .find(|p| {
            p.metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
}
fn provider() -> Option<Provider> {
    if env::var_os("WAYLAND_DISPLAY").is_some() {
        // GNOME Shell doesn't implement layer-shell. Don't run an Xwayland
        // program on top of the real desktop.
        if env::var("XDG_CURRENT_DESKTOP")
            .unwrap_or_default()
            .to_lowercase()
            .contains("gnome")
        {
            return None;
        }
        Some(Provider::Wayland(program("mpvpaper")?))
    } else if env::var_os("DISPLAY").is_some()
        && env::var("XDG_SESSION_TYPE").is_ok_and(|t| t == "x11")
    {
        Some(Provider::X11(program("xwinwrap")?, program("mpv")?))
    } else {
        None
    }
}
pub(super) fn available() -> bool {
    provider().is_some()
}

struct Process(Child);
impl Drop for Process {
    fn drop(&mut self) {
        if self.0.try_wait().ok().flatten().is_none() {
            let _ = self.0.kill();
        }
        let _ = self.0.wait();
    }
}
fn launch(path: &Path, socket: &Path) -> Result<Process> {
    ensure!(path.is_absolute(), "motion.missing");
    let options = [
        "no-config",
        "no-audio",
        "no-input-default-bindings",
        "load-scripts=no",
        "sub-auto=no",
        "no-osc",
        "loop-file=inf",
        "panscan=1.0",
        "hwdec=auto-safe",
    ];
    let ipc = format!("input-ipc-server={}", socket.display());
    let mut command = match provider().context("motion.media")? {
        Provider::Wayland(binary) => {
            let mut cmd = Command::new(binary);
            cmd.args(["-o", &format!("{} {ipc}", options.join(" ")), "ALL"]);
            cmd
        }
        Provider::X11(wrapper, mpv) => {
            let mut cmd = Command::new(wrapper);
            cmd.args([
                "-ni", "-b", "-s", "-fs", "-st", "-sp", "-nf", "-ov", "-fdt", "--",
            ])
            .arg(mpv)
            .args(["-wid", "WID"]);
            for option in options {
                cmd.arg(format!("--{option}"));
            }
            cmd.arg(format!("--{ipc}")).arg("--");
            cmd
        }
    };
    command
        .arg(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // A complete application exit must not leave a player in the session.
    let pid = std::process::id();
    unsafe {
        command.pre_exec(move || {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM, 0, 0, 0) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            if libc::getppid() as u32 != pid {
                return Err(std::io::Error::from_raw_os_error(libc::ESRCH));
            }
            Ok(())
        });
    }
    Ok(Process(command.spawn()?))
}
struct Ipc(BufReader<UnixStream>);
impl Ipc {
    fn connect(socket: &Path) -> Result<Self> {
        let s = UnixStream::connect(socket)?;
        s.set_read_timeout(Some(Duration::from_millis(600)))?;
        s.set_write_timeout(Some(Duration::from_millis(600)))?;
        Ok(Self(BufReader::new(s)))
    }
    fn request(&mut self, args: serde_json::Value) -> Result<serde_json::Value> {
        let packet = serde_json::json!({"command":args,"request_id":1});
        writeln!(self.0.get_mut(), "{packet}")?;
        loop {
            let mut line = String::new();
            ensure!(self.0.read_line(&mut line)? > 0, "motion.decode");
            let msg: serde_json::Value = serde_json::from_str(&line)?;
            if msg["request_id"] == 1 {
                return Ok(msg);
            }
        }
    }
}
impl Drop for Ipc {
    fn drop(&mut self) {
        let _ = writeln!(
            self.0.get_mut(),
            "{}",
            serde_json::json!({"command":["quit"]})
        );
    }
}

pub(super) fn run(
    path: &Path,
    selected: &Choice,
    _restoring: bool,
    control: &Control,
    tx: &SyncSender<Result<(), String>>,
) -> Result<()> {
    ensure!(selected.display.is_empty(), "motion.display");
    let dir = tempfile::Builder::new()
        .prefix("bwl-")
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in("/tmp")?;
    let socket = dir.path().join("control");
    let mut process = launch(path, &socket)?;
    let start = Instant::now();
    let mut ipc = loop {
        ensure!(
            !control.should_stop()
                && start.elapsed() < Duration::from_secs(9)
                && process.0.try_wait()?.is_none(),
            "motion.decode"
        );
        if let Ok(ipc) = Ipc::connect(&socket) {
            break ipc;
        }
        thread::sleep(Duration::from_millis(75));
    };
    loop {
        let reply = ipc.request(serde_json::json!(["get_property", "video-params/w"]))?;
        if reply["data"].as_u64().unwrap_or(0) > 0 {
            break;
        }
        ensure!(
            start.elapsed() < Duration::from_secs(11) && !control.should_stop(),
            "motion.decode"
        );
        thread::sleep(Duration::from_millis(90));
    }
    tx.send(Ok(()))
        .map_err(|_| anyhow::anyhow!("motion.replaced"))?;
    let mut paused = false;
    let mut last = Instant::now();
    while !control.should_stop() {
        ensure!(process.0.try_wait()?.is_none(), "motion.decode");
        if last.elapsed() >= Duration::from_secs(1) {
            if control.active() && selected.selected().is_ok_and(|yes| !yes) {
                break;
            }
            last = Instant::now();
        }
        let next = control.paused();
        if paused != next {
            let reply = ipc.request(serde_json::json!(["set_property", "pause", next]))?;
            ensure!(reply["error"] == "success", "motion.media");
            paused = next;
        }
        thread::sleep(Duration::from_millis(170));
    }
    Ok(())
}
