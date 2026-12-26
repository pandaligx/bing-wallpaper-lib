use crate::{paths, preferences, settings::AppSettings};
use anyhow::{Context, Result, anyhow, ensure};
use fs2::FileExt;
use serde_json::Value;
use std::fs;
#[cfg(target_os = "linux")]
use std::process::Command;

#[cfg(windows)]
#[path = "../../../../src/task_scheduler.rs"]
pub mod windows;

#[cfg(windows)]
pub(crate) fn repair_portable_tasks(force: bool) -> Result<()> {
    let root = paths::config_dir()?;
    let marker = root.join("nsh-installed-path");
    let exe = std::env::current_exe()?;
    let key = format!("{}\n{}", env!("CARGO_PKG_VERSION"), exe.display());
    if !force && fs::read_to_string(&marker).is_ok_and(|existing| existing == key) {
        return Ok(());
    }
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root.join("scheduler-config.lock"))?;
    lock.lock_exclusive()?;
    let settings: AppSettings = serde_json::from_str(&preferences::get()?)?;
    if settings.auto_wallpaper_enabled {
        install(true, &settings)?;
    }
    if settings.periodic_task_enabled && windows::is_enabled() {
        install(false, &settings)?;
    }
    if crate::integration::has_startup_entry() {
        crate::integration::startup_enabled(true)?;
    }
    paths::write_atomic(&marker, key.as_bytes())
}

pub fn configure(raw: &str) -> Result<String> {
    let value: Value = serde_json::from_str(raw)?;
    let changes = value.as_object().context("无效的定时设置")?;
    let daily = changes.keys().all(|k| {
        matches!(
            k.as_str(),
            "auto_wallpaper_enabled"
                | "auto_wallpaper_source"
                | "auto_wallpaper_hour"
                | "auto_wallpaper_minute"
        )
    });
    let periodic = changes.keys().all(|k| {
        matches!(
            k.as_str(),
            "periodic_task_enabled"
                | "periodic_interval_minutes"
                | "periodic_daily_first_latest"
                | "periodic_wallpaper_source"
        )
    });
    ensure!(
        !changes.is_empty() && (daily || periodic),
        "请分别保存每日或周期设置"
    );
    let dir = paths::config_dir()?;
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("scheduler-config.lock"))?;
    lock.lock_exclusive()?;
    let mut value: Value = serde_json::from_str(&preferences::get()?)?;
    let previous: AppSettings = serde_json::from_value(value.clone())?;
    let object = value.as_object_mut().context("不能读取设置")?;
    for (k, v) in changes {
        object.insert(k.clone(), v.clone());
    }
    let next: AppSettings = serde_json::from_value(value)?;
    ensure!(
        next.auto_wallpaper_hour < 24
            && next.auto_wallpaper_minute < 60
            && (1..=1439).contains(&next.periodic_interval_minutes),
        "时间超出范围"
    );
    let mut changes = changes.clone();
    if periodic && next.periodic_task_enabled && previous.startup_enabled {
        changes.insert("startup_enabled".into(), Value::Bool(false));
    }
    let trigger_changed = if daily {
        next.auto_wallpaper_enabled != previous.auto_wallpaper_enabled
            || next.auto_wallpaper_hour != previous.auto_wallpaper_hour
            || next.auto_wallpaper_minute != previous.auto_wallpaper_minute
    } else {
        next.periodic_task_enabled != previous.periodic_task_enabled
            || next.periodic_interval_minutes != previous.periodic_interval_minutes
    };
    if !trigger_changed {
        return preferences::edit(&dir, &changes);
    }
    let task_lock = crate::schedule::task_lock(&dir)?;
    task_lock.lock_exclusive()?;
    if daily && (next.auto_wallpaper_enabled || !changes.contains_key("auto_wallpaper_enabled")) {
        let marker = manual_daily_marker(&next, chrono::Local::now().naive_local());
        changes.insert(
            "last_auto_wallpaper_date".into(),
            serde_json::to_value(marker)?,
        );
    }
    if !previous.periodic_task_enabled && next.periodic_task_enabled {
        changes.insert("last_periodic_latest_date".into(), Value::Null);
    }
    if (daily && !previous.auto_wallpaper_enabled && !next.auto_wallpaper_enabled)
        || (periodic && !previous.periodic_task_enabled && !next.periodic_task_enabled)
    {
        return preferences::edit(&dir, &changes);
    }
    let result = install(daily, &next).and_then(|_| preferences::edit(&dir, &changes));
    if let Err(error) = result {
        return match install(daily, &previous) {
            Ok(()) => Err(error),
            Err(restore) => Err(anyhow!("{error:#}；恢复原计划失败：{restore:#}")),
        };
    }
    result
}

fn manual_daily_marker(s: &AppSettings, now: chrono::NaiveDateTime) -> Option<chrono::NaiveDate> {
    use chrono::Timelike;
    let scheduled = (
        u32::from(s.auto_wallpaper_hour),
        u32::from(s.auto_wallpaper_minute),
    );
    ((now.hour(), now.minute()) > scheduled).then_some(now.date())
}

#[cfg(target_os = "linux")]
fn run(cmd: &mut Command) -> Result<String> {
    let result = cmd.output()?;
    ensure!(
        result.status.success(),
        "{}: {}",
        cmd.get_program().to_string_lossy(),
        String::from_utf8_lossy(&result.stderr).trim()
    );
    Ok(String::from_utf8_lossy(&result.stdout).trim().to_owned())
}

#[cfg(windows)]
fn install(daily: bool, s: &AppSettings) -> Result<()> {
    use ::windows::{
        Win32::System::TaskScheduler::{IDailyTrigger, TASK_RUNLEVEL_LUA, TASK_TRIGGER_DAILY},
        core::{BSTR, Interface},
    };
    if !daily {
        return if s.periodic_task_enabled {
            windows::register(s.periodic_interval_minutes)
        } else {
            windows::unregister()
        };
    }
    const TASK: &str = "BingWallpaperLibDailyWallpaper";
    if !s.auto_wallpaper_enabled {
        return windows::unregister_task(TASK);
    }
    // A local wall-clock time without a UTC offset tracks the user's local
    // hour through daylight saving changes, just like the old daily plan.
    let start = chrono::Local::now()
        .date_naive()
        .and_hms_opt(
            s.auto_wallpaper_hour.into(),
            s.auto_wallpaper_minute.into(),
            0,
        )
        .context("每日执行时间超出范围")?
        .format("%Y-%m-%dT%H:%M:%S")
        .to_string();
    windows::register_task(
        windows::TaskSpec {
            name: TASK,
            description: "Change Bing wallpaper at the configured local time each day",
            argument: "--daily-wallpaper",
            run_level: TASK_RUNLEVEL_LUA,
            time_limit: None,
        },
        |triggers, _| {
            let trigger: IDailyTrigger = unsafe { triggers.Create(TASK_TRIGGER_DAILY) }
                .context("创建每日壁纸触发器失败")?
                .cast()
                .context("读取每日壁纸触发器失败")?;
            unsafe {
                trigger
                    .SetStartBoundary(&BSTR::from(start.as_str()))
                    .context("设置每日壁纸时间失败")?;
                trigger.SetDaysInterval(1).context("设置每日壁纸间隔失败")?;
            }
            Ok(())
        },
    )
}

#[cfg(target_os = "linux")]
fn install(daily: bool, s: &AppSettings) -> Result<()> {
    let (mode, enabled, argument) = if daily {
        ("daily", s.auto_wallpaper_enabled, "--daily-wallpaper")
    } else {
        ("periodic", s.periodic_task_enabled, "--scheduled-wallpaper")
    };
    let dir = dirs::config_dir()
        .context("找不到 XDG 配置目录")?
        .join("systemd/user");
    fs::create_dir_all(&dir)?;
    let unit = format!("bing-wallpaper-{mode}");
    let timer = format!("{unit}.timer");
    let service = format!("{unit}.service");
    if !enabled {
        if dir.join(&timer).try_exists()? {
            run(Command::new("systemctl").args(["--user", "disable", "--now", &timer]))?;
            fs::remove_file(dir.join(&timer))?;
        }
        if dir.join(&service).try_exists()? {
            fs::remove_file(dir.join(service))?;
        }
        run(Command::new("systemctl").args(["--user", "daemon-reload"]))?;
        return Ok(());
    }
    let exe =
        std::path::PathBuf::from(std::env::var_os("APPIMAGE").context("请从 AppImage 配置任务")?)
            .canonicalize()?;
    let exe = exe.to_str().context("任务路径含无效字符")?;
    ensure!(!exe.contains(['\n', '\r']), "任务路径含换行符");
    let program = exe
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('%', "%%")
        .replace('$', "$$");
    // The AppImage runtime can unpack to a directory derived from the file
    // digest before our own lock is acquired. Keep simultaneous timer launches
    // from sharing that tree. systemd removes the directory after each job.
    let service_text = format!(
        "[Unit]\nDescription=Bing wallpaper {mode}\nAfter=graphical-session.target\n\
         [Service]\nType=oneshot\nRuntimeDirectory={unit}\nRuntimeDirectoryMode=0700\n\
         Environment=TMPDIR=%t/{unit}\nExecStart=\"{program}\" {argument}\n"
    );
    let timing = if daily {
        format!(
            "OnCalendar=*-*-* {:02}:{:02}:00\nPersistent=true",
            s.auto_wallpaper_hour, s.auto_wallpaper_minute
        )
    } else {
        // Persistent calendar events catch up after sleep without waking the machine.
        "OnStartupSec=10s\nOnCalendar=minutely\nPersistent=true".to_owned()
    };
    let timer_text = format!(
        "[Unit]\nDescription=Bing wallpaper {mode} timer\n[Timer]\n{timing}\nAccuracySec=1s\n[Install]\nWantedBy=timers.target\n"
    );
    paths::write_atomic(&dir.join(service), service_text.as_bytes())?;
    paths::write_atomic(&dir.join(&timer), timer_text.as_bytes())?;
    run(Command::new("systemctl").args(["--user", "daemon-reload"]))?;
    run(Command::new("systemctl").args(["--user", "enable", &timer]))?;
    run(Command::new("systemctl").args(["--user", "restart", &timer]))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    #[ignore = "exercises the logged-in user's actual scheduler on a disposable CI runner"]
    fn register_native_desktop_tasks() {
        assert_eq!(
            std::env::var("RUNNER_ENVIRONMENT").as_deref(),
            Ok("github-hosted")
        );
        let operation = std::env::var("BING_SCHEDULER_TEST").unwrap();
        assert!(matches!(operation.as_str(), "enable" | "disable"));
        let enabled = operation == "enable";
        let settings = AppSettings {
            auto_wallpaper_enabled: enabled,
            auto_wallpaper_hour: 5,
            auto_wallpaper_minute: 43,
            periodic_task_enabled: enabled,
            periodic_interval_minutes: 1439,
            ..Default::default()
        };
        install(true, &settings).unwrap();
        install(false, &settings).unwrap();
    }

    #[test]
    fn manual_edit_skips_only_a_time_that_has_already_passed() {
        let s = AppSettings {
            auto_wallpaper_hour: 8,
            auto_wallpaper_minute: 30,
            ..Default::default()
        };
        let day = chrono::NaiveDate::from_ymd_opt(2026, 11, 27).unwrap();
        for (hour, minute, expected) in [(7, 59, None), (8, 30, None), (8, 31, Some(day))] {
            assert_eq!(
                manual_daily_marker(&s, day.and_hms_opt(hour, minute, 59).unwrap()),
                expected
            );
        }
    }
}
