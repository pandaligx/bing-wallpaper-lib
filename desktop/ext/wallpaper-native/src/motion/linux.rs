//! Optional Linux desktop providers. GTK's built-in preview and MP4 downloads
//! remain usable if neither wallpaper backend is available.
use super::{Choice, Control};
use anyhow::{Context, Result, ensure};
use std::{
    env, fs,
    io::{BufRead, BufReader, ErrorKind, Read, Write},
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
        // mpv is a grandchild of the application on X11. In particular, IPC
        // may not exist yet when startup is interrupted. Allow normal quit
        // first, then signal the dedicated group while we own its leader.
        for attempt in 0..24 {
            if self.0.try_wait().ok().flatten().is_some() {
                return;
            }
            if attempt == 4 {
                self.signal_group(libc::SIGTERM);
            }
            thread::sleep(Duration::from_millis(20));
        }
        self.signal_group(libc::SIGKILL);
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
impl Process {
    fn signal_group(&self, signal: libc::c_int) {
        if let Ok(pid) = libc::pid_t::try_from(self.0.id())
            && pid > 1
        {
            // SAFETY: launch uses process_group(0); no other application or
            // terminal shares this group and the creator owns the unreaped PID.
            unsafe {
                libc::killpg(pid, signal);
            }
        }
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
        .process_group(0)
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
        s.set_read_timeout(Some(Duration::from_millis(125)))?;
        s.set_write_timeout(Some(Duration::from_millis(600)))?;
        Ok(Self(BufReader::new(s)))
    }
    // mpv may publish the socket before it finishes starting its video output.
    // A socket timeout is a chance to check for stop, not a failed decode. Never
    // re-send a command or drop a partial UTF-8 line while waiting for its reply.
    fn request_until(
        &mut self,
        args: serde_json::Value,
        deadline: Instant,
        control: &Control,
    ) -> Result<serde_json::Value> {
        const MAX_LINE: u64 = 256 * 1024;
        ensure!(
            Instant::now() < deadline && !control.should_stop(),
            "motion.decode"
        );
        let packet = serde_json::json!({"command":args,"request_id":1});
        writeln!(self.0.get_mut(), "{packet}")?;
        let mut line = Vec::new();
        loop {
            ensure!(
                Instant::now() < deadline && !control.should_stop(),
                "motion.decode"
            );
            let remaining = MAX_LINE - line.len() as u64;
            ensure!(remaining > 0, "motion.decode");
            match self.0.by_ref().take(remaining).read_until(b'\n', &mut line) {
                Err(e)
                    if matches!(
                        e.kind(),
                        ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted
                    ) =>
                {
                    continue;
                }
                Err(e) => return Err(e.into()),
                Ok(0) => anyhow::bail!("motion.decode"),
                Ok(_) => ensure!(line.last() == Some(&b'\n'), "motion.decode"),
            }
            let msg: serde_json::Value = serde_json::from_slice(&line)?;
            if msg["request_id"] == 1 {
                return Ok(msg);
            }
            line.clear();
        }
    }
    #[cfg(test)]
    fn request(&mut self, args: serde_json::Value) -> Result<serde_json::Value> {
        self.request_until(
            args,
            Instant::now() + Duration::from_secs(11),
            &Control::default(),
        )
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
        let reply = ipc.request_until(
            serde_json::json!(["get_property", "video-params/w"]),
            start + Duration::from_secs(11),
            control,
        )?;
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
            let reply = ipc.request_until(
                serde_json::json!(["set_property", "pause", next]),
                Instant::now() + Duration::from_secs(3),
                control,
            )?;
            ensure!(reply["error"] == "success", "motion.media");
            paused = next;
        }
        thread::sleep(Duration::from_millis(170));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn cold_player_keeps_one_request_through_partial_replies() -> Result<()> {
        let (client, mut other) = UnixStream::pair()?;
        client.set_read_timeout(Some(Duration::from_millis(75)))?;
        other.set_read_timeout(Some(Duration::from_secs(4)))?;
        let mut ipc = Ipc(BufReader::new(client));
        thread::scope(|scope| -> Result<()> {
            let receiver = scope.spawn(move || -> Result<()> {
                let mut line = String::new();
                BufReader::new(&other).read_line(&mut line)?;
                let packet: serde_json::Value = serde_json::from_str(&line)?;
                assert_eq!(packet["command"], json!(["get_property", "video-params/w"]));
                other.write_all(b"{\"event\":\"start-file\"}\n{\"data\":6")?;
                thread::sleep(Duration::from_millis(750));
                other.write_all(b"40,\"request_id\":1,\"error\":\"success\"}\n")?;
                line.clear();
                BufReader::new(&other).read_line(&mut line)?;
                assert_eq!(
                    serde_json::from_str::<serde_json::Value>(&line)?["command"],
                    json!(["quit"])
                );
                Ok(())
            });
            let reply = ipc.request(json!(["get_property", "video-params/w"]));
            drop(ipc);
            assert_eq!(reply?["data"], 640);
            receiver.join().unwrap()
        })
    }

    #[test]
    fn stalled_provider_obeys_stop_and_deadline() -> Result<()> {
        for stop in [true, false] {
            let (client, _other) = UnixStream::pair()?;
            client.set_read_timeout(Some(Duration::from_millis(75)))?;
            let mut ipc = Ipc(BufReader::new(client));
            let control = Control::default();
            let started = Instant::now();
            let budget = if stop {
                Duration::from_secs(10)
            } else {
                Duration::from_millis(230)
            };
            thread::scope(|scope| {
                if stop {
                    scope.spawn(|| {
                        thread::sleep(Duration::from_millis(180));
                        control
                            .quit
                            .store(true, std::sync::atomic::Ordering::Release);
                    });
                }
                let result =
                    ipc.request_until(json!(["get_property", "pid"]), started + budget, &control);
                assert_eq!(result.unwrap_err().to_string(), "motion.decode");
            });
            assert!(started.elapsed() >= Duration::from_millis(180));
            assert!(started.elapsed() < Duration::from_secs(5));
        }
        Ok(())
    }

    #[test]
    #[ignore = "Disposable X11 session with mpv, xwinwrap and a silent fixture"]
    fn x11_player_decodes_pauses_resumes_and_exits_with_its_wrapper() -> Result<()> {
        let path = PathBuf::from(env::var_os("BWL_MOTION_X11_TEST").context("fixture")?);
        ensure!(matches!(provider(), Some(Provider::X11(_, _))));
        let dir = tempfile::Builder::new()
            .prefix("bwl-test-")
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in("/tmp")?;
        let socket = dir.path().join("control");
        let mut process = launch(&path, &socket)?;
        let start = Instant::now();
        let mut ipc = loop {
            ensure!(process.0.try_wait()?.is_none(), "wrapper exited before IPC");
            ensure!(start.elapsed() < Duration::from_secs(12), "no mpv socket");
            if let Ok(client) = Ipc::connect(&socket) {
                break client;
            }
            thread::sleep(Duration::from_millis(75));
        };
        while ipc.request(json!(["get_property", "video-params/w"]))?["data"] != 640 {
            ensure!(start.elapsed() < Duration::from_secs(15), "decode timeout");
            thread::sleep(Duration::from_millis(50));
        }
        let pid = ipc.request(json!(["get_property", "pid"]))?["data"]
            .as_u64()
            .context("mpv pid")?;
        let child_dir = PathBuf::from(format!("/proc/{pid}"));
        ensure!(child_dir.is_dir());
        let position = |ipc: &mut Ipc| -> Result<f64> {
            ipc.request(json!(["get_property", "playback-time"]))?["data"]
                .as_f64()
                .context("playback time")
        };
        let wait = || thread::sleep(Duration::from_millis(450));
        wait();
        let playing = position(&mut ipc)?;
        assert_eq!(
            ipc.request(json!(["set_property", "pause", true]))?["error"],
            "success"
        );
        wait();
        let paused = position(&mut ipc)?;
        wait();
        let still = position(&mut ipc)?;
        ensure!((paused - still).abs() < 0.05);
        assert_eq!(
            ipc.request(json!(["set_property", "pause", false]))?["error"],
            "success"
        );
        wait();
        let resumed = position(&mut ipc)?;
        ensure!((resumed - still).abs() > 0.1, "frozen output");
        println!(
            "mpv 640x360 {pid} playing={playing} paused={paused} still={still} resumed={resumed}"
        );
        // Simulate an early decoder failure, before the IPC layer can send quit.
        drop(process);
        for _ in 0..35 {
            if !child_dir.is_dir() {
                break;
            }
            thread::sleep(Duration::from_millis(40));
        }
        ensure!(!child_dir.is_dir(), "mpv outlived its wrapper");
        drop(ipc);
        let control = Control::default();
        let choice = Choice {
            key: "motion:7286:hd:starlit-landscape".into(),
            display: String::new(),
            paused: false,
        };
        let (ready, rx) = std::sync::mpsc::sync_channel(1);
        thread::scope(|scope| -> Result<()> {
            let worker = scope.spawn(|| run(&path, &choice, false, &control, &ready));
            rx.recv_timeout(Duration::from_secs(18))?
                .map_err(anyhow::Error::msg)?;
            control
                .paused
                .store(true, std::sync::atomic::Ordering::Release);
            wait();
            control
                .paused
                .store(false, std::sync::atomic::Ordering::Release);
            wait();
            let active = !worker.is_finished();
            control
                .quit
                .store(true, std::sync::atomic::Ordering::Release);
            worker.join().unwrap()?;
            ensure!(active, "player stopped before quit");
            Ok(())
        })
    }

    #[test]
    #[ignore = "Requires a hosted GNOME Wayland session or explicit capability fixture"]
    fn gnome_wayland_does_not_attempt_an_xwayland_wallpaper() -> Result<()> {
        ensure!(env::var_os("WAYLAND_DISPLAY").is_some());
        ensure!(
            env::var("XDG_CURRENT_DESKTOP")?
                .to_lowercase()
                .contains("gnome")
        );
        assert!(!available());
        let state: serde_json::Value = serde_json::from_str(&super::super::status())?;
        assert_eq!(state["available"], false);
        assert!(super::super::preview_available());
        assert!(
            matches!(launch(Path::new("/unused.mp4"),Path::new("/unused.sock")),
            Err(e) if e.to_string() == "motion.media")
        );
        Ok(())
    }
}
