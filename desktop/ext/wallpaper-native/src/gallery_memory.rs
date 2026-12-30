//! Image budgets for the single desktop window. The desktop video player
//! owns its surfaces independently of the NSH gallery.
use nsh_core::image::{budget, loader::loader};
use std::sync::OnceLock;

const MIB: usize = 1 << 20;

/// Capture the host limits once, including when launching directly to tray.
pub(super) fn host_limits() -> (usize, usize) {
    static HOST: OnceLock<(usize, usize)> = OnceLock::new();
    *HOST.get_or_init(|| (budget().limit(), loader().encoded_limit()))
}

/// Keep most of a short absence's allowance for decoded cards. The limits
/// bound idle data, not any pixels still leased by mounted views.
pub(super) fn idle_limits(mib: u32, (pixels, encoded): (usize, usize)) -> (usize, usize) {
    let bytes = mib.min(16) as usize * MIB;
    ((bytes * 3 / 4).min(pixels), (bytes / 4).min(encoded))
}

pub(super) fn apply(pixels: usize, encoded: usize) {
    if loader().encoded_limit() != encoded {
        loader().set_encoded_limit(encoded);
    }
    if budget().limit() != pixels {
        budget().set_limit(pixels);
    }
}

#[cfg(any(windows, target_os = "linux", test))]
fn scarce(total: u64, available: u64) -> bool {
    // Reserve 1/16 of RAM for the rest of the system, capped on large hosts.
    total != 0 && available < (total / 16).min(1024 * MIB as u64)
}

#[cfg(windows)]
pub(super) fn under_pressure() -> bool {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: status is a writable MEMORYSTATUSEX with its required size set.
    let read = unsafe { GlobalMemoryStatusEx(&mut status) };
    read.is_ok() && scarce(status.ullTotalPhys, status.ullAvailPhys)
}

#[cfg(target_os = "linux")]
pub(super) fn under_pressure() -> bool {
    std::fs::read_to_string("/proc/meminfo").is_ok_and(|info| pressure_from_meminfo(&info))
}

#[cfg(any(target_os = "linux", test))]
fn pressure_from_meminfo(info: &str) -> bool {
    let bytes = |name| {
        info.lines()
            .find_map(|line| line.strip_prefix(name))?
            .split_whitespace()
            .next()?
            .parse::<u64>()
            .ok()?
            .checked_mul(1024)
    };
    match (bytes("MemTotal:"), bytes("MemAvailable:")) {
        (Some(total), Some(available)) => scarce(total, available),
        _ => false,
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
pub(super) fn under_pressure() -> bool {
    false
}

// GTK and the decoders can leave large free spans in glibc after their
// buffers are dropped. Only trim after a sustained absence, off the UI
// thread. A restore invalidates both a sleeping and a queued worker.
#[cfg(any(test, all(target_os = "linux", target_env = "gnu")))]
mod idle_pages {
    use std::sync::atomic::{AtomicU64, Ordering};

    #[derive(Default)]
    struct Epoch(AtomicU64);

    impl Epoch {
        fn advance(&self) -> u64 {
            self.0.fetch_add(1, Ordering::Relaxed).wrapping_add(1)
        }

        fn current(&self, task: u64) -> bool {
            self.0.load(Ordering::Relaxed) == task
        }
    }

    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    pub(crate) fn viewport(suspended: bool) {
        static EPOCH: Epoch = Epoch(AtomicU64::new(0));
        let task = EPOCH.advance();
        if !suspended {
            return;
        }
        let Ok(runtime) = crate::runtime() else {
            return;
        };
        runtime.spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(1800)).await;
            if EPOCH.current(task) {
                tokio::task::spawn_blocking(move || {
                    if EPOCH.current(task) {
                        // SAFETY: glibc's MT-safe hint only releases free pages.
                        // No image, decoder or application pointer is passed in.
                        unsafe { libc::malloc_trim(0) };
                    }
                });
            }
        });
    }

    #[test]
    fn restoring_then_hiding_never_reuses_the_old_request() {
        let epoch = Epoch::default();
        let first = epoch.advance();
        assert!(epoch.current(first));
        epoch.advance();
        assert!(!epoch.current(first));
        let next = epoch.advance();
        assert!(!epoch.current(first));
        assert!(epoch.current(next));
    }
}
#[cfg(all(target_os = "linux", target_env = "gnu"))]
pub(super) use idle_pages::viewport as reclaim_idle_pages;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idle_caps_each_tier_and_never_grows_past_the_host() {
        let host = (256 * MIB, 32 * MIB);
        assert_eq!(idle_limits(8, host), (6 * MIB, 2 * MIB));
        assert_eq!(idle_limits(16, host), (12 * MIB, 4 * MIB));
        assert_eq!(idle_limits(u32::MAX, host), idle_limits(16, host));
        assert_eq!(idle_limits(8, (128, 0)), (128, 0));
        assert_eq!(idle_limits(0, host), (0, 0));
    }

    #[test]
    fn pressure_uses_available_ram_and_ignores_missing_readings() {
        assert!(pressure_from_meminfo(
            "MemTotal: 8388608 kB\nMemAvailable: 524287 kB"
        ));
        assert!(!pressure_from_meminfo(
            "MemTotal: 8388608 kB\nMemAvailable: 524288 kB"
        ));
        assert!(!pressure_from_meminfo(
            "MemTotal: 8388608 kB\nMemFree: 0 kB"
        ));
        assert!(!pressure_from_meminfo("MemAvailable: ?\nMemTotal: 0 kB"));
        assert!(!scarce(128 << 30, 2 << 30));
    }
}
