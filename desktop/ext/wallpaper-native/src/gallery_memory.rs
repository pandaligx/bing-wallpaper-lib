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
