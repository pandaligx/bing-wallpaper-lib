use crate::{paths, settings::AppSettings};
use anyhow::{Context, Result, ensure};
use fs2::FileExt;
use serde_json::{Value, json};
use std::{fs, io::Write, path::Path};

fn read(dir: &Path) -> Result<(Option<Vec<u8>>, Value)> {
    match fs::read(dir.join("settings.json")) {
        Ok(bytes) => {
            let value: Value = serde_json::from_slice(&bytes).context("现有配置无法解析")?;
            ensure!(value.is_object(), "现有配置格式错误");
            Ok((Some(bytes), value))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok((None, json!({}))),
        Err(e) => Err(e.into()),
    }
}

pub fn load() -> Result<AppSettings> {
    let (_, value) = read(&paths::config_dir()?)?;
    serde_json::from_value(value).context("settings.json 中的设置无效")
}

pub fn get() -> Result<String> {
    Ok(serde_json::to_string(&load()?)?)
}

pub fn update(patch: &str) -> Result<String> {
    let value: Value = serde_json::from_str(patch)?;
    let changes = value.as_object().context("无效的设置")?;
    for key in changes.keys() {
        ensure!(
            matches!(
                key.as_str(),
                "download_resolution"
                    | "download_filename"
                    | "wallpaper_target"
                    | "download_dir"
                    | "theme_preference"
                    | "smooth_wheel"
                    | "show_fps"
                    | "photo_motion"
                    | "auto_update_enabled"
                    | "ui_font_size"
                    | "startup_enabled"
                    | "background_resident_enabled"
                    | "auto_wallpaper_exit_after_done"
                    | "language"
            ),
            "不支持修改此设置"
        );
    }
    edit(&paths::config_dir()?, changes)
}

pub(crate) fn edit(dir: &Path, changes: &serde_json::Map<String, Value>) -> Result<String> {
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("settings.lock"))?;
    lock.lock_exclusive()?;
    let (original, mut value) = read(dir)?;
    let object = value.as_object_mut().context("现有配置格式错误")?;
    for (key, v) in changes {
        object.insert(key.clone(), v.clone());
    }
    let settings: AppSettings = serde_json::from_value(value.clone())?;
    if changes.contains_key("download_filename") {
        crate::naming::validate(&settings.download_filename)?;
    }
    if changes.contains_key("ui_font_size") {
        ensure!(
            (10..=20).contains(&settings.ui_font_size),
            "字号应在 10 至 20 之间"
        );
    }
    if changes.contains_key("download_dir")
        && let Some(path) = &settings.download_dir
    {
        ensure!(path.is_absolute(), "请选择绝对路径");
        fs::create_dir_all(path)?;
        tempfile::NamedTempFile::new_in(path).context("下载目录无法写入")?;
    }
    if let Some(bytes) = original {
        let backup = dir.join("settings.pre-nsh.json");
        if !backup.try_exists()? {
            let mut temp = tempfile::NamedTempFile::new_in(dir)?;
            temp.write_all(&bytes)?;
            temp.as_file().sync_all()?;
            temp.persist_noclobber(backup)?;
        }
    }
    paths::write_atomic(
        &dir.join("settings.json"),
        &serde_json::to_vec_pretty(&value)?,
    )?;
    Ok(serde_json::to_string(&settings)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    fn hold_settings(dir: &Path) -> fs::File {
        use std::os::windows::fs::OpenOptionsExt;
        // Simulate a settings inspector which omitted FILE_SHARE_DELETE.
        fs::OpenOptions::new()
            .read(true)
            .share_mode(0x1 | 0x2)
            .open(dir.join("settings.json"))
            .unwrap()
    }

    #[cfg(windows)]
    #[test]
    fn settings_replace_survives_a_short_lived_reader() {
        let dir = tempfile::tempdir().unwrap();
        let original = br#"{"auto_wallpaper_exit_after_done":false,"unknown":42}"#;
        fs::write(dir.path().join("settings.json"), original).unwrap();
        let reader = hold_settings(dir.path());
        let release = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(45));
            drop(reader);
        });
        let patch = json!({"auto_wallpaper_exit_after_done":true});
        let result = edit(dir.path(), patch.as_object().unwrap());
        release.join().unwrap();
        result.unwrap();
        let (_, saved) = read(dir.path()).unwrap();
        assert_eq!(saved["auto_wallpaper_exit_after_done"], true);
        assert_eq!(saved["unknown"], 42);
        assert_eq!(
            fs::read(dir.path().join("settings.pre-nsh.json")).unwrap(),
            original
        );
    }

    #[cfg(windows)]
    #[test]
    fn settings_replace_rejects_a_persistent_lock_without_losing_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let original = br#"{"auto_wallpaper_enabled":false,"unknown":42}"#;
        fs::write(&path, original).unwrap();
        let reader = hold_settings(dir.path());
        let patch = json!({"auto_wallpaper_enabled":true});
        let error = edit(dir.path(), patch.as_object().unwrap()).unwrap_err();
        assert!(error.to_string().contains("settings.json"));
        assert_eq!(fs::read(&path).unwrap(), original);
        let mut files: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|item| item.unwrap().file_name())
            .collect();
        files.sort();
        assert_eq!(
            files,
            ["settings.json", "settings.lock", "settings.pre-nsh.json"]
        );
        drop(reader);
        edit(dir.path(), patch.as_object().unwrap()).unwrap();
        let (_, saved) = read(dir.path()).unwrap();
        assert_eq!(saved["auto_wallpaper_enabled"], true);
        assert_eq!(saved["unknown"], 42);
    }

    #[test]
    fn backup_is_byte_identical_and_repeat_edits_preserve_unknown_fields() {
        let temp = tempfile::tempdir().unwrap();
        let original = br#"{ "startup_enabled": true, "future_setting": 9 }"#;
        fs::write(temp.path().join("settings.json"), original).unwrap();
        for resolution in ["two_k", "one_k"] {
            let patch = json!({"download_resolution":resolution});
            edit(temp.path(), patch.as_object().unwrap()).unwrap();
        }
        let (_, value) = read(temp.path()).unwrap();
        assert_eq!(value["future_setting"], 9);
        assert_eq!(value["startup_enabled"], true);
        assert_eq!(value["download_resolution"], "one_k");
        assert_eq!(
            fs::read(temp.path().join("settings.pre-nsh.json")).unwrap(),
            original
        );
    }
}
