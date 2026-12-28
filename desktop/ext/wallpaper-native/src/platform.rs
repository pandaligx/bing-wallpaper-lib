use crate::settings::WallpaperTarget;
use anyhow::{Context, Result};
use std::path::Path;

/// Some screen readers request native controls. Others (including Narrator)
/// leave this flag clear, so the title area also exposes an explicit action.
#[cfg(windows)]
pub fn screen_reader_requested() -> bool {
    use ::windows::Win32::UI::WindowsAndMessaging::{
        SPI_GETSCREENREADER, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, SystemParametersInfoW,
    };
    let mut reader = 0_i32;
    // SAFETY: SPI_GETSCREENREADER writes one BOOL into the supplied pointer.
    unsafe {
        SystemParametersInfoW(
            SPI_GETSCREENREADER,
            0,
            Some((&raw mut reader).cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS::default(),
        )
        .is_ok()
            && reader != 0
    }
}

#[cfg(windows)]
pub fn opaque_materials() -> bool {
    use ::windows::{
        Win32::{
            System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW},
            UI::{
                Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW},
                WindowsAndMessaging::{
                    SPI_GETHIGHCONTRAST, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, SystemParametersInfoW,
                },
            },
        },
        core::w,
    };
    let mut contrast = HIGHCONTRASTW {
        cbSize: size_of::<HIGHCONTRASTW>() as u32,
        ..Default::default()
    };
    let mut transparency = 1_u32;
    let mut bytes = size_of::<u32>() as u32;
    // Both APIs write into the supplied structures with their exact byte lengths.
    unsafe {
        let high = SystemParametersInfoW(
            SPI_GETHIGHCONTRAST,
            contrast.cbSize,
            Some((&raw mut contrast).cast()),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        );
        let enabled = RegGetValueW(
            HKEY_CURRENT_USER,
            w!(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"),
            w!("EnableTransparency"),
            RRF_RT_REG_DWORD,
            None,
            Some((&raw mut transparency).cast()),
            Some(&raw mut bytes),
        );
        (high.is_ok() && contrast.dwFlags.contains(HCF_HIGHCONTRASTON))
            || (enabled.is_ok() && transparency == 0)
    }
}

#[cfg(target_os = "macos")]
pub fn opaque_materials() -> bool {
    ["reduceTransparency", "increaseContrast"]
        .iter()
        .any(|key| {
            run(
                "/usr/bin/defaults",
                &["read", "com.apple.universalaccess", key],
            )
            .is_ok_and(|value| value == "1")
        })
}

#[cfg(target_os = "linux")]
pub fn opaque_materials() -> bool {
    // KDE and GNOME expose the same cross-desktop high-contrast preference.
    run(
        "gdbus",
        &[
            "call",
            "--session",
            "--timeout",
            "2",
            "--dest",
            "org.freedesktop.portal.Desktop",
            "--object-path",
            "/org/freedesktop/portal/desktop",
            "--method",
            "org.freedesktop.portal.Settings.ReadOne",
            "org.freedesktop.appearance",
            "contrast",
        ],
    )
    .map_or_else(
        |_| {
            run(
                "gsettings",
                &["get", "org.gnome.desktop.a11y.interface", "high-contrast"],
            )
            .is_ok_and(|value| value == "true")
        },
        |value| value.contains("uint32 1>"),
    )
}

pub fn available() -> bool {
    #[cfg(target_os = "linux")]
    {
        let desktop = std::env::var("XDG_CURRENT_DESKTOP")
            .unwrap_or_default()
            .to_ascii_lowercase();
        if desktop.split(':').any(|s| s == "gnome") {
            return run("gsettings", &["list-schemas"])
                .is_ok_and(|s| s.lines().any(|line| line == "org.gnome.desktop.background"));
        }
        if desktop.split(':').any(|s| s == "kde") {
            return run(
                "gdbus",
                &[
                    "call",
                    "--session",
                    "--dest",
                    "org.freedesktop.DBus",
                    "--object-path",
                    "/org/freedesktop/DBus",
                    "--method",
                    "org.freedesktop.DBus.NameHasOwner",
                    "org.kde.plasmashell",
                ],
            )
            .is_ok_and(|s| s.contains("true"));
        }
        run(
            "gdbus",
            &[
                "introspect",
                "--session",
                "--dest",
                "org.freedesktop.portal.Desktop",
                "--object-path",
                "/org/freedesktop/portal/desktop",
                "--xml",
            ],
        )
        .is_ok_and(|s| s.contains("name=\"org.freedesktop.portal.Wallpaper\""))
    }
    #[cfg(not(target_os = "linux"))]
    {
        true
    }
}

#[cfg(windows)]
#[path = "../../../../src/wallpaper_setter.rs"]
pub mod windows;

#[cfg(target_os = "linux")]
fn kde_config_tools() -> Option<(&'static str, &'static str)> {
    let kde = std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default();
    if !kde.split(':').any(|part| part.eq_ignore_ascii_case("kde")) {
        return None;
    }
    [
        ("kwriteconfig6", "kreadconfig6"),
        ("kwriteconfig5", "kreadconfig5"),
    ]
    .into_iter()
    .find(|(write, read)| run(write, &["--help"]).is_ok() && run(read, &["--help"]).is_ok())
}

pub fn lock_screen_available() -> bool {
    #[cfg(target_os = "linux")]
    {
        kde_config_tools().is_some()
    }
    #[cfg(not(target_os = "linux"))]
    {
        cfg!(windows)
    }
}

#[cfg(windows)]
pub fn apply_lock_screen(path: &Path) -> Result<()> {
    use ::windows::{
        Storage::{IStorageFile, StorageFile},
        System::UserProfile::LockScreen,
        Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
        core::{HSTRING, Interface},
    };
    // This runs on a blocking worker. Balance every successful initialization on this thread.
    unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.context("初始化 Windows 锁屏服务失败")?;
    let result = (|| -> Result<()> {
        let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(path.as_os_str()))?
            .get()
            .context("Windows 无法打开锁屏图片")?;
        let storage_file: IStorageFile = file.cast()?;
        LockScreen::SetImageFileAsync(&storage_file)?
            .get()
            .context("Windows 未能设置当前用户的锁屏图片")
    })();
    unsafe { RoUninitialize() };
    result
}

#[cfg(target_os = "linux")]
pub fn apply_lock_screen(path: &Path) -> Result<()> {
    let (write, read) = kde_config_tools().context("当前桌面不支持独立设置锁屏壁纸")?;
    let uri = url::Url::from_file_path(path).map_err(|_| anyhow::anyhow!("无效的锁屏壁纸路径"))?;
    let group = ["--file", "kscreenlockerrc", "--group", "Greeter"];
    let image: Vec<_> = group
        .into_iter()
        .chain([
            "--group",
            "Wallpaper",
            "--group",
            "org.kde.image",
            "--group",
            "General",
            "--key",
            "Image",
        ])
        .collect();
    let plugin: Vec<_> = group
        .into_iter()
        .chain(["--key", "WallpaperPlugin"])
        .collect();
    for (args, value) in [(&image, uri.as_str()), (&plugin, "org.kde.image")] {
        let mut update = args.clone();
        update.push(value);
        run(write, &update)?;
        anyhow::ensure!(run(read, args)? == value, "KDE 未保存锁屏壁纸设置");
    }
    Ok(())
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn apply_lock_screen(_path: &Path) -> Result<()> {
    anyhow::bail!("当前桌面不支持独立设置锁屏壁纸")
}

pub fn monitors() -> Result<String> {
    #[cfg(windows)]
    {
        let list: Vec<_> = windows::list_monitors()?.into_iter().map(|m|
            serde_json::json!({"id":m.id,"label":m.label,"width":m.width,"height":m.height,"left":m.left,"top":m.top})
        ).collect();
        Ok(serde_json::to_string(&list)?)
    }
    #[cfg(target_os = "linux")]
    {
        if std::env::var("XDG_CURRENT_DESKTOP")
            .unwrap_or_default()
            .to_ascii_lowercase()
            .split(':')
            .any(|v| v == "kde")
        {
            let reply = plasma(
                "print('NSH[' + desktopsForActivity(currentActivity()).filter(d => d.screen >= 0).map(d => d.id + ':' + d.screen).join(',') + ']')",
            )?;
            let body = reply
                .split_once("NSH[")
                .and_then(|(_, s)| s.split_once(']'))
                .context("Plasma 未返回活动屏幕")?
                .0;
            let mut list = Vec::new();
            for pair in body.split(',').filter(|p| !p.is_empty()) {
                let (id, screen) = pair.split_once(':').context("无效的 Plasma 屏幕标识")?;
                list.push(serde_json::json!({"id":id.parse::<u32>()?.to_string(),"label":format!("Display {}",screen.parse::<u32>()?+1)}));
            }
            return Ok(serde_json::to_string(&list)?);
        }
        Ok("[]".to_owned())
    }
}

pub fn apply(path: &Path, target: &WallpaperTarget) -> Result<()> {
    let image = path.canonicalize().context("壁纸文件不可用")?;
    #[cfg(windows)]
    let applied = match target {
        WallpaperTarget::All => windows::set_wallpaper_for_all_monitors(&image),
        WallpaperTarget::Monitor(id) => windows::set_wallpaper_for_monitor(&image, id),
    };
    #[cfg(target_os = "linux")]
    let applied = linux_apply(&image, target);
    if applied.is_ok() {
        crate::motion::desktop::on_static(target);
    }
    applied
}

#[cfg(not(windows))]
fn run(command: &str, args: &[&str]) -> Result<String> {
    let result = std::process::Command::new(command)
        .args(args)
        .output()
        .with_context(|| format!("无法启动 {command}"))?;
    anyhow::ensure!(
        result.status.success(),
        "{command}: {}",
        String::from_utf8_lossy(&result.stderr).trim()
    );
    Ok(String::from_utf8(result.stdout)?.trim().to_owned())
}

#[cfg(target_os = "linux")]
fn plasma(script: &str) -> Result<String> {
    run(
        "gdbus",
        &[
            "call",
            "--session",
            "--dest",
            "org.kde.plasmashell",
            "--object-path",
            "/PlasmaShell",
            "--method",
            "org.kde.PlasmaShell.evaluateScript",
            script,
        ],
    )
}

#[cfg(target_os = "linux")]
fn linux_apply(image: &Path, target: &WallpaperTarget) -> Result<()> {
    let uri = url::Url::from_file_path(image).map_err(|_| anyhow::anyhow!("无效的本地壁纸路径"))?;
    let desktop = std::env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .to_ascii_lowercase();
    if desktop.split(':').any(|part| part == "kde") {
        let id: Option<u32> = target.monitor_id().map(str::parse).transpose()?;
        let script = format!(
            r#"var id = {id}, chosen = desktopsForActivity(currentActivity()).filter(d => d.screen >= 0 && (id === null || d.id === id)); if (!chosen.length) throw Error("显示器已断开"); chosen.forEach(d => {{ d.wallpaperPlugin="org.kde.image"; d.currentConfigGroup=["Wallpaper","org.kde.image","General"]; d.writeConfig("Image",{uri}); }}); print("NSH-DONE");"#,
            id = serde_json::to_string(&id)?,
            uri = serde_json::to_string(uri.as_str())?
        );
        anyhow::ensure!(
            plasma(&script)?.contains("NSH-DONE"),
            "Plasma 未确认设置壁纸"
        );
        return Ok(());
    }
    anyhow::ensure!(target.monitor_id().is_none(), "当前桌面不支持单屏设置");
    if !desktop.split(':').any(|part| part == "gnome") {
        use ashpd::desktop::wallpaper::{SetOn, WallpaperRequest};
        use std::os::fd::AsFd;
        let file = std::fs::File::open(image)?;
        crate::runtime()?
            .block_on(async {
                WallpaperRequest::default()
                    .set_on(SetOn::Background)
                    .show_preview(true)
                    .build_file(&file.as_fd())
                    .await?
                    .response()
            })
            .context("桌面未接受设置壁纸请求")?;
        return Ok(());
    }
    for key in ["picture-uri", "picture-uri-dark"] {
        run(
            "gsettings",
            &["set", "org.gnome.desktop.background", key, uri.as_str()],
        )?;
    }
    Ok(())
}
