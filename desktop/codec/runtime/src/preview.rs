//! A small bounded decode queue. The UI only polls ready frames on its own
//! display clock. A paused or occluded surface naturally stops the worker.
use crate::Decoder;
use anyhow::{Context, Result, ensure};
use std::{
    path::PathBuf,
    sync::{
        Mutex,
        mpsc::{Receiver, SyncSender, TryRecvError, sync_channel},
    },
    thread,
};

static CURRENT: Mutex<Option<(String, PathBuf)>> = Mutex::new(None);

/// Register only a verified file returned by the application's media cache.
/// NSH must never pass a URL or a JS-provided arbitrary path to the codec.
pub fn bind_preview(uri: String, path: PathBuf) -> Result<()> {
    ensure!(
        crate::active() && path.is_absolute() && path.symlink_metadata()?.is_file(),
        "motion.runtimeFile"
    );
    *CURRENT
        .lock()
        .map_err(|_| anyhow::anyhow!("motion.runtimeLock"))? = Some((uri, path));
    Ok(())
}

/// Removing a card invalidates its permission for any subsequent mount.
pub fn clear_preview() {
    if let Ok(mut slot) = CURRENT.lock() {
        *slot = None;
    }
}

/// One complete, immutable BGRA upload. All rows include the declared padding.
pub struct Frame {
    pub pixels: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub stride: u32,
    pub pts_ms: i64,
    pub step_ms: i64,
    pub duration_ms: i64,
}

fn produce(
    path: PathBuf,
    output: &SyncSender<Result<Frame>>,
    pool: Receiver<Vec<u8>>,
) -> Result<()> {
    let large = path.metadata()?.len() > 3 * 1024 * 1024;
    let mut decoder = Decoder::open(&path, (1600, 900), large)?;
    loop {
        let frame = decoder.picture()?;
        let mut pixels = pool.try_recv().unwrap_or_default();
        pixels.clear();
        pixels.extend_from_slice(frame.pixels);
        let upload = Frame {
            pixels,
            width: frame.width,
            height: frame.height,
            stride: frame.stride,
            pts_ms: frame.pts_ms,
            step_ms: frame.step_ms,
            duration_ms: frame.duration_ms,
        };
        if output.send(Ok(upload)).is_err() {
            return Ok(());
        }
    }
}

/// Presentation clock also used by the desktop renderer. Presentation timestamps
/// are relative to the source. Rewind and stalled surfaces reset the anchor.
#[derive(Default)]
pub struct Clock {
    previous: Option<i64>,
    step_ms: i64,
    due: Option<f64>,
}

impl Clock {
    pub fn resume(&mut self) {
        self.due = None;
    }
    pub fn deadline(&self, now: f64, pts_ms: i64) -> f64 {
        let (Some(pts), Some(due)) = (self.previous, self.due) else {
            return now;
        };
        let delta = pts_ms.saturating_sub(pts);
        let delay = if (4..=1000).contains(&delta) {
            delta
        } else {
            self.step_ms
        };
        due + delay as f64 / 1000.0
    }
    pub fn presented(&mut self, now: f64, pts_ms: i64, step_ms: i64) {
        self.due = Some(self.deadline(now, pts_ms).max(now - 0.06));
        self.previous = Some(pts_ms);
        self.step_ms = step_ms.clamp(4, 1000);
    }
}

/// Silent looping preview. Dropping the receiver wakes the worker even if it is
/// blocked on a full queue. No decoder calls or joins occur on the UI thread.
pub struct Preview {
    frames: Receiver<Result<Frame>>,
    recycle: SyncSender<Vec<u8>>,
    pending: Option<Frame>,
    clock: Clock,
    paused: bool,
}
impl Preview {
    /// Returns None for all normal NSH sources, including other local files.
    pub fn for_source(source: &str) -> Option<Result<Self>> {
        let guard = CURRENT.lock().ok()?;
        let (uri, path) = guard.as_ref()?;
        if uri != source {
            return None;
        }
        let path = path.clone();
        drop(guard);
        Some(Self::start(path))
    }
    fn start(path: PathBuf) -> Result<Self> {
        let (out, frames) = sync_channel(1);
        let (recycle, pool) = sync_channel(3);
        thread::Builder::new()
            .name("motion-preview".to_owned())
            .spawn(move || {
                if let Err(err) = produce(path, &out, pool) {
                    let _ = out.send(Err(err));
                }
            })
            .context("motion.runtimeThread")?;
        Ok(Self {
            frames,
            recycle,
            pending: None,
            clock: Clock::default(),
            paused: false,
        })
    }
    /// A paused video still needs its first frame.
    pub fn poll(&mut self, now: f64, paused: bool) -> Result<Option<Frame>> {
        if paused != self.paused {
            self.paused = paused;
            self.clock.resume();
        }
        if paused && self.clock.previous.is_some() {
            return Ok(None);
        }
        if self.pending.is_none() {
            self.pending = match self.frames.try_recv() {
                Ok(result) => Some(result?),
                Err(TryRecvError::Empty) => return Ok(None),
                Err(TryRecvError::Disconnected) => anyhow::bail!("motion.runtimeClosed"),
            };
        }
        let next = self.pending.as_ref().context("motion.runtimeFrame")?;
        if self.clock.deadline(now, next.pts_ms) > now {
            return Ok(None);
        }
        self.clock.presented(now, next.pts_ms, next.step_ms);
        Ok(self.pending.take())
    }
    /// Reuse the upload allocation once the graphics API has copied its data.
    pub fn recycle(&self, frame: Frame) {
        let _ = self.recycle.try_send(frame.pixels);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clock_tracks_pts_handles_loops_and_resumes_without_a_burst() {
        let mut clock = Clock::default();
        assert_eq!(clock.deadline(1., 1000), 1.);
        clock.presented(1., 1000, 33);
        assert!((clock.deadline(1.02, 1040) - 1.04).abs() < 0.00001);
        clock.presented(1.042, 1040, 33);
        assert!((clock.deadline(1.06, 0) - 1.073).abs() < 0.00001);
        clock.resume();
        assert_eq!(clock.deadline(92., 0), 92.);
        clock.presented(92., 0, 33);
        assert!((clock.deadline(92., 34) - 92.034).abs() < 0.00001);
    }
    #[test]
    fn arbitrary_video_urls_do_not_mount_the_decoder() {
        assert!(Preview::for_source("https://example.org/test.mp4").is_none());
        assert!(Preview::for_source("file:///C:/test.mp4").is_none());
    }
}
