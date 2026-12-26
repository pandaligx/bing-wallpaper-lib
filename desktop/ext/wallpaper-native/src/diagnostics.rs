use crate::paths;
use anyhow::Result;
use chrono::{DateTime, Local, NaiveDateTime, SecondsFormat, TimeZone};
use fs2::FileExt;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Once,
};

const LIMIT: u64 = 128 * 1024;
const LOG: &str = "diagnostics.log";

fn clean(text: &str) -> String {
    let mut value: String = text.chars().take(4096).collect();
    if let Some(home) = dirs::home_dir() {
        value = value.replace(home.to_string_lossy().as_ref(), "~");
    }
    value
        .split_whitespace()
        .map(|word| {
            if let Ok(url) = url::Url::parse(word.trim_matches(['(', ')', '"']))
                && let Some(host) = url.host_str()
            {
                return format!("{}://{host}", url.scheme());
            }
            if word.starts_with("ghp_") || word.starts_with("github_pat_") {
                return "[redacted]".to_owned();
            }
            word.to_owned()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn append(dir: &Path, message: &str) -> Result<()> {
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("diagnostics.lock"))?;
    lock.lock_exclusive()?;
    let current = dir.join(LOG);
    if current.metadata().is_ok_and(|m| m.len() >= LIMIT) {
        let previous = dir.join("diagnostics.previous.log");
        if previous.try_exists()? {
            fs::remove_file(&previous)?;
        }
        fs::rename(&current, previous)?;
    }
    let mut out = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(current)?;
    writeln!(
        out,
        "{} {}",
        Local::now().to_rfc3339_opts(SecondsFormat::Secs, false),
        clean(message)
    )?;
    Ok(())
}

pub fn record(message: &str) {
    if !message.starts_with("queue:")
        && let Ok(dir) = paths::app_data_dir()
    {
        let _ = append(&dir, message);
    }
}

pub fn install_hook() {
    static INSTALL: Once = Once::new();
    INSTALL.call_once(|| {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |event| {
            record(&event.to_string());
            previous(event);
        }));
    });
}

pub fn path() -> Result<PathBuf> {
    let path = paths::app_data_dir()?.join(LOG);
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)?;
    Ok(path)
}

pub fn report() -> Result<String> {
    let lines = fs::read_to_string(path()?)?;
    let tail: Vec<_> = lines
        .lines()
        .rev()
        .take(16)
        .map(|line| local_line(line, &Local))
        .collect();
    let graphics = crate::WINDOW_GRAPHICS_REPORT
        .get()
        .map(|read| {
            let materials = if crate::platform::opaque_materials() {
                "opaque"
            } else {
                "translucent"
            };
            format!("\n{}\nSystem material: {materials}", read())
        })
        .unwrap_or_default();
    Ok(format!(
        "Bing Wallpaper Library {}.{} · {} {}{graphics}\n{}",
        env!("CARGO_PKG_VERSION"),
        serde_json::from_str::<serde_json::Value>(include_str!("../../../nsh.json"))?["build"],
        std::env::consts::OS,
        std::env::consts::ARCH,
        tail.into_iter().rev().collect::<Vec<_>>().join("\n")
    ))
}

// Old files used UTC for both the event and the GitCode retry deadline.
// Convert at the instant of the event, including the historical DST offset.
fn local_line<T: TimeZone>(line: &str, zone: &T) -> String
where
    T::Offset: std::fmt::Display,
{
    let Some((stamp, message)) = line.split_once(' ') else {
        return line.to_owned();
    };
    let Ok(instant) = DateTime::parse_from_rfc3339(stamp) else {
        return line.to_owned();
    };
    let prefix = "GitCode HTTP 429，保留本地归档，";
    let local_retry = message
        .strip_prefix(prefix)
        .and_then(|s| s.strip_suffix(" 后可重试"))
        .and_then(|s| {
            DateTime::parse_from_rfc3339(s).ok().or_else(|| {
                NaiveDateTime::parse_from_str(s.strip_suffix(" UTC")?, "%F %T")
                    .ok()
                    .map(|d| d.and_utc().fixed_offset())
            })
        })
        .map(|d| {
            format!(
                "{prefix}{} 后可重试",
                d.with_timezone(zone).format("%F %T %:z")
            )
        });
    format!(
        "{} {}",
        instant.with_timezone(zone).format("%F %T %:z"),
        local_retry.as_deref().unwrap_or(message)
    )
}

pub fn issue() -> Result<PathBuf> {
    let mut url = url::Url::parse("https://github.com/pandaligx/bing-wallpaper-lib/issues/new")?;
    let log = report()?;
    let mut tail: Vec<char> = log.chars().rev().take(900).collect();
    tail.reverse();
    let body = format!(
        "### 重现步骤 / Steps to reproduce\n\n\n### 诊断日志 / Diagnostics\n\n    {}",
        tail.into_iter().collect::<String>().replace('\n', "\n    ")
    );
    url.query_pairs_mut().append_pair("body", &body);
    Ok(PathBuf::from(url.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_dates_include_the_offset_and_roll_over_midnight() {
        let zone = chrono::FixedOffset::east_opt(8 * 3600).unwrap();
        let old =
            "2026-12-01T18:00:00Z GitCode HTTP 429，保留本地归档，2026-12-01 18:30:00 UTC 后可重试";
        assert_eq!(
            local_line(old, &zone),
            "2026-12-02 02:00:00 +08:00 GitCode HTTP 429，保留本地归档，2026-12-02 02:30:00 +08:00 后可重试"
        );
        assert_eq!(
            local_line("2026-12-02T02:00:00+08:00 example", &zone),
            "2026-12-02 02:00:00 +08:00 example"
        );
        assert_eq!(local_line("legacy text", &zone), "legacy text");
    }
    #[test]
    fn log_rotates_and_urls_omit_credentials_and_queries() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(LOG), vec![b'x'; LIMIT as usize]).unwrap();
        append(
            dir.path(),
            "GET https://user:pw@bing.com/image?token=secret\nfailed",
        )
        .unwrap();
        assert!(dir.path().join("diagnostics.previous.log").is_file());
        let line = fs::read_to_string(dir.path().join(LOG)).unwrap();
        assert!(line.contains("GET https://bing.com failed"));
        assert_eq!(line.lines().count(), 1);
    }
}
