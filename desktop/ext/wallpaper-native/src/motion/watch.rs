//! Sample the renderer, not the application's UI. Only elapsed *active*
//! playback counts towards a stall. A timer lateness after sleep is not a
//! missed frame, and both media time and frame counts wrap at a loop.
use std::time::Duration;

#[derive(Clone, Copy, Debug)]
pub(super) struct Sample {
    pub position: f64,
    pub frames: Option<u64>,
    pub ended: bool,
    pub stopped: bool,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub(super) enum Action {
    Keep,
    Resume,
    Rewind,
    Repaint,
    Replace,
}

#[derive(Default)]
pub(super) struct Watch {
    previous: Option<Sample>,
    has_counter: bool,
    stalled: Duration,
    repaired: bool,
    last: Option<Duration>,
}

impl Watch {
    pub(super) fn reset(&mut self) {
        *self = Self::default();
    }
    pub(super) fn observe(&mut self, now: Duration, sample: Sample, suspended: bool) -> Action {
        if suspended {
            self.reset();
            return Action::Keep;
        }
        let dt = now.saturating_sub(self.last.unwrap_or(now));
        if dt > Duration::from_secs(4) {
            self.reset();
        }
        self.last = Some(now);
        let old = self.previous.replace(sample);
        // Some Media Foundation paths expose an unimplemented counter
        // as a permanent zero. Once it has worked, even a stall at zero
        // after a loop must still be detected.
        self.has_counter |= sample.frames.is_some_and(|n| n > 0);
        let progress = old.is_some_and(|a| match (a.frames, sample.frames) {
            // A clock may continue without any video being presented.
            (Some(a), Some(b)) if self.has_counter => a != b,
            _ => sample.position.is_finite() && (sample.position - a.position).abs() >= 0.001,
        });
        if progress && !sample.stopped && !sample.ended {
            self.stalled = Duration::ZERO;
            self.repaired = false;
        } else if old.is_some() {
            self.stalled += dt;
        }
        if self.stalled >= Duration::from_secs(8) {
            return Action::Replace;
        }
        if self.repaired {
            return Action::Keep;
        }
        let action = if sample.ended {
            Action::Rewind
        } else if sample.stopped {
            Action::Resume
        } else if self.stalled >= Duration::from_secs(3) {
            Action::Repaint
        } else {
            return Action::Keep;
        };
        self.repaired = true;
        action
    }
}

#[derive(Default)]
pub(super) struct Recovery {
    attempts: u32,
}
impl Recovery {
    pub(super) fn wait(&mut self, healthy: Duration) -> Duration {
        if healthy >= Duration::from_secs(60) {
            self.attempts = 0;
        }
        let delay = match self.attempts {
            0 => 250,
            1 => 1_000,
            2 => 3_000,
            3 => 8_000,
            4 => 16_000,
            _ => 30_000,
        };
        self.attempts = self.attempts.saturating_add(1);
        Duration::from_millis(delay)
    }
    pub(super) fn attempts(&self) -> u32 {
        self.attempts
    }
    pub(super) fn log_now(&self) -> bool {
        self.attempts <= 3 || self.attempts.is_power_of_two()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Action::*;
    fn at(sec: u64) -> Duration {
        Duration::from_secs(sec)
    }
    fn sample(n: u64) -> Sample {
        Sample {
            position: n as f64,
            frames: Some(n * 30),
            ended: false,
            stopped: false,
        }
    }
    #[test]
    fn cyclic_media_can_loop_for_a_day_without_being_restarted() {
        let mut w = Watch::default();
        for sec in 0..86400 {
            assert_eq!(w.observe(at(sec), sample(sec % 23), false), Keep);
        }
    }
    #[test]
    fn stalled_surface_with_a_ticking_clock_repairs_once_then_replaces() {
        let mut w = Watch::default();
        for sec in 0..=8 {
            let s = Sample {
                frames: Some(21),
                ..sample(sec)
            };
            assert_eq!(
                w.observe(at(sec), s, false),
                match sec {
                    3 => Repaint,
                    8 => Replace,
                    _ => Keep,
                }
            );
        }
    }
    #[test]
    fn no_stats_fallback_watches_timestamp_and_recovers_after_a_progress_sample() {
        let mut w = Watch::default();
        for t in 0..=16 {
            let s = Sample {
                frames: None,
                ..sample(t / 5)
            };
            assert_eq!(
                w.observe(at(t), s, false),
                if t % 5 == 3 { Repaint } else { Keep }
            );
        }
    }
    #[test]
    fn pause_and_system_sleep_are_not_playback_failures() {
        let mut w = Watch::default();
        for t in [0, 1, 2, 100, 101, 102] {
            assert_eq!(w.observe(at(t), sample(1), false), Keep);
        }
        for t in 103..=200 {
            assert_eq!(w.observe(at(t), sample(1), true), Keep);
        }
        for t in 201..=204 {
            assert_eq!(w.observe(at(t), sample(t), false), Keep);
        }
    }
    #[test]
    fn a_transient_end_is_rewound_but_an_explicit_pause_is_preserved() {
        let mut w = Watch::default();
        let eof = Sample {
            ended: true,
            stopped: true,
            ..sample(17)
        };
        assert_eq!(w.observe(at(1), eof, true), Keep);
        assert_eq!(w.observe(at(2), eof, false), Rewind);
        assert_eq!(w.observe(at(3), eof, false), Keep);
        assert_eq!(w.observe(at(4), sample(1), false), Keep);
        assert_eq!(
            w.observe(
                at(5),
                Sample {
                    stopped: true,
                    ..sample(2)
                },
                false
            ),
            Resume
        );
        assert_eq!(w.observe(at(6), sample(3), false), Keep);
    }
    #[test]
    fn a_missing_zero_counter_is_distinct_from_a_counter_frozen_on_loop() {
        let mut w = Watch::default();
        let zero = |t| Sample {
            frames: Some(0),
            ..sample(t)
        };
        for i in 0..30 {
            assert_eq!(w.observe(at(i), zero(i), false), Keep);
        }
        assert_eq!(w.observe(at(30), sample(10), false), Keep);
        for i in 31..=39 {
            assert_eq!(
                w.observe(at(i), zero(i), false),
                match i {
                    34 => Repaint,
                    39 => Replace,
                    _ => Keep,
                }
            );
        }
    }
    #[test]
    fn repeated_losses_back_off_with_no_restart_storm() {
        let mut r = Recovery::default();
        for (i, ms) in [250, 1000, 3000, 8000, 16000, 30000, 30000, 30000]
            .into_iter()
            .enumerate()
        {
            assert_eq!(r.wait(at(1)).as_millis(), ms);
            assert_eq!(r.attempts(), i as u32 + 1);
            assert_eq!(r.log_now(), matches!(i, 0 | 1 | 2 | 3 | 7));
        }
        assert_eq!(r.wait(at(60)).as_millis(), 250);
    }
}
