use crate::{file_guard, local_thumbnails};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::path::{Component, Path, PathBuf};

fn image_path(root: &Path, name: &str) -> Result<PathBuf> {
    let name_path = Path::new(name);
    let mut parts = name_path.components();
    ensure!(
        matches!(parts.next(), Some(Component::Normal(_)))
            && parts.next().is_none()
            && !name.contains(['/', '\\', ':']),
        "无效的本地图片名称"
    );
    let ext = name_path
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    ensure!(
        matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp"),
        "不支持该图片格式"
    );
    Ok(root.join(name_path))
}

fn check_file(path: &Path) -> Result<()> {
    ensure!(
        std::fs::symlink_metadata(path)
            .with_context(|| format!("读取本地图片 {}", path.display()))?
            .file_type()
            .is_file()
            && !local_thumbnails::is_downloading(path),
        "文件不可用或仍在下载"
    );
    Ok(())
}

fn file(root: &Path, name: &str) -> Result<PathBuf> {
    let path = image_path(root, name)?;
    check_file(&path)?;
    Ok(path)
}

fn current_folder() -> Result<PathBuf> {
    crate::preferences::load()?.effective_download_dir()
}

// A queued gallery request may start after the file was deleted. Only absence of
// the requested source is normal. Cache, permissions and decoder failures still surface.
fn with_present_file<T>(
    root: &Path,
    name: &str,
    read: impl FnOnce(&Path) -> Result<T>,
) -> Result<Option<T>> {
    let path = image_path(root, name)?;
    match check_file(&path).and_then(|()| read(&path)) {
        Ok(value) => Ok(Some(value)),
        Err(error)
            if error.chain().any(|e| {
                e.downcast_ref::<std::io::Error>()
                    .is_some_and(|e| e.kind() == std::io::ErrorKind::NotFound)
            }) && std::fs::symlink_metadata(&path)
                .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) =>
        {
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

pub fn files() -> Result<String> {
    let root = current_folder()?;
    list_files(&root)
}

pub(crate) fn list_files(root: &Path) -> Result<String> {
    let mut revisions = std::collections::BTreeMap::new();
    for entry in
        std::fs::read_dir(root).with_context(|| format!("读取本地图库 {}", root.display()))?
    {
        let entry = entry?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if let Ok(path) = file(root, &name) {
            // A picture may be readable but have no revision (e.g. an
            // unavailable volume). Keep it visible, never delete it blind.
            revisions.insert(name, file_guard::revision(&path).unwrap_or_default());
        }
    }
    let names: Vec<_> = revisions.keys().rev().collect();
    Ok(serde_json::json!({"folder":root,"names":names,"revisions":revisions}).to_string())
}

fn gallery_read<T>(
    folder: &str,
    name: &str,
    read: impl FnOnce(&Path) -> Result<T>,
) -> Result<Option<T>> {
    let root = current_folder()?;
    if root != Path::new(folder) {
        return Ok(None);
    }
    with_present_file(&root, name, read)
}

pub fn image(folder: &str, name: &str, preview: bool) -> Result<Option<String>> {
    gallery_read(folder, name, |path| image_data(path, preview))
}

fn image_data(path: &Path, preview: bool) -> Result<String> {
    let data = if preview {
        let mut reader = image::ImageReader::open(path)?.with_guessed_format()?;
        let mut limits = image::Limits::default();
        limits.max_image_height = Some(16384);
        limits.max_image_width = Some(16384);
        limits.max_alloc = Some(256 * 1024 * 1024);
        reader.limits(limits);
        let img = reader.decode()?.thumbnail(1920, 1080);
        let mut buf = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 85)
            .encode_image(&img.to_rgb8())?;
        buf
    } else {
        local_thumbnails::with_thumbnail(path, &local_thumbnails::fingerprint(path)?, |p| {
            Ok(std::fs::read(p)?)
        })?
    };
    Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(data)))
}

pub fn details(folder: &str, name: &str) -> Result<Option<String>> {
    gallery_read(folder, name, |path| {
        let (width, height) = image::ImageReader::open(path)?
            .with_guessed_format()?
            .into_dimensions()?;
        Ok(
            serde_json::json!({"width":width,"height":height,"bytes":path.metadata()?.len()})
                .to_string(),
        )
    })
}

pub fn apply(folder: &str, name: &str, destination: crate::WallpaperDestination) -> Result<()> {
    let settings = crate::preferences::load()?;
    let root = settings.effective_download_dir()?;
    ensure!(root == Path::new(folder), "下载目录已更改，请刷新图库");
    let path = file(&root, name)?;
    crate::transfer::validate_image(&path)?;
    destination.apply(&path, settings.wallpaper_target)
}

pub fn delete(folder: &str, names: &str) -> Result<String> {
    let root = current_folder()?;
    delete_in_folder(&root, Path::new(folder), names)
}

fn delete_in_folder(root: &Path, expected: &Path, names: &str) -> Result<String> {
    ensure!(root == expected, "下载目录已更改，请刷新图库");
    let selected: std::collections::BTreeMap<String, String> = serde_json::from_str(names)?;
    let mut deleted = Vec::new();
    let mut failed = Vec::new();
    for (name, expected_revision) in selected {
        let result = with_present_file(root, &name, |path| {
            local_thumbnails::remove_source_checked(path, || {
                check_file(path)?;
                file_guard::remove(path, &expected_revision)
            })
        });
        match result {
            Ok(_) => deleted.push(name),
            Err(e) => failed.push(serde_json::json!({"name":name,"error":format!("{e:#}")})),
        }
    }
    Ok(serde_json::json!({"deleted":deleted,"failed":failed}).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn selection(root: &Path, names: &[&str]) -> String {
        let listing: Value = serde_json::from_str(&list_files(root).unwrap()).unwrap();
        let map = names
            .iter()
            .map(|name| (*name, listing["revisions"][name].as_str().unwrap_or("")))
            .collect::<std::collections::BTreeMap<_, _>>();
        serde_json::to_string(&map).unwrap()
    }

    #[test]
    fn regress_same_name_replacement_during_confirm() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let name = "landscape.jpg";
        let first = root.join(name);
        std::fs::write(&first, b"original")?;
        let selected = selection(root, &[name]);
        let mtime = first.metadata()?.modified()?;
        std::fs::rename(&first, root.join("moved.jpg"))?;
        std::fs::write(&first, b"replaced")?;
        std::fs::File::options()
            .write(true)
            .open(&first)?
            .set_modified(mtime)?;
        let result: Value = serde_json::from_str(&delete_in_folder(root, root, &selected)?)?;
        assert!(first.is_file(), "a different picture was deleted: {result}");
        assert_eq!(std::fs::read(&first)?, b"replaced");
        assert_eq!(result["failed"].as_array().unwrap().len(), 1);
        assert!(delete_in_folder(root, root, &json!([name]).to_string()).is_err());
        assert_eq!(std::fs::read(root.join("moved.jpg"))?, b"original");
        Ok(())
    }

    #[test]
    #[ignore = "downloads one original Bing image twice into a temporary gallery"]
    fn download_original_delete_and_download_again() {
        use crate::{archive, settings::AppSettings, transfer};
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let settings = AppSettings {
            download_dir: Some(root.into()),
            ..Default::default()
        };
        let photo = archive::bundled_entries()
            .into_iter()
            .find(|p| p.date.to_string() == "2026-10-12")
            .unwrap();
        let url = photo.download_url(settings.download_resolution);
        assert!(url.ends_with("_UHD.jpg"));
        crate::runtime().unwrap().block_on(async {
            transfer::init_live_test_engine().await;
            let (path, reused) = transfer::download_with_status(photo.clone(), settings.clone())
                .await
                .unwrap();
            assert!(!reused);
            let name = path.file_name().unwrap().to_str().unwrap();
            let pixels = transfer::validate_image(&path).unwrap();
            let bytes = std::fs::read(&path).unwrap();
            let fingerprint = local_thumbnails::fingerprint(&path).unwrap();
            for preview in [false, true] {
                assert!(
                    with_present_file(root, name, |p| image_data(p, preview))
                        .unwrap()
                        .is_some()
                );
            }
            let deleted: Value = serde_json::from_str(
                &delete_in_folder(root, root, &selection(root, &[name])).unwrap(),
            )
            .unwrap();
            assert_eq!(deleted, json!({"deleted":[name],"failed":[]}));
            assert!(local_thumbnails::cached_for(&fingerprint).is_none());
            assert!(
                with_present_file(root, name, |p| image_data(p, false))
                    .unwrap()
                    .is_none()
            );
            let (new, reused) = transfer::download_with_status(photo.clone(), settings.clone())
                .await
                .unwrap();
            assert_eq!(new, path);
            assert!(!reused);
            assert_eq!(std::fs::read(&new).unwrap(), bytes);
            assert!(
                transfer::download_with_status(photo, settings)
                    .await
                    .unwrap()
                    .1
            );
            println!(
                "Original {name}, {} x {}, {} bytes; both downloads identical",
                pixels.0,
                pixels.1,
                bytes.len()
            );
        });
    }

    #[test]
    fn confirmed_deletion_retires_queued_reads_and_allows_the_same_name_again() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let name = "2026-10-12_从铁轨到潮汐.uhd.jpg";
        let path = root.join(name);
        image::RgbImage::new(32, 18).save(&path).unwrap();
        let select = selection(root, &[name]);
        let first = image_data(&path, false).unwrap();
        let thumb =
            local_thumbnails::cached_for(&local_thumbnails::fingerprint(&path).unwrap()).unwrap();
        let go = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            let reader = scope.spawn(|| {
                with_present_file(root, name, |path| {
                    go.wait(); // validated the source, but has not opened it yet
                    go.wait();
                    image_data(path, true)
                })
            });
            go.wait();
            let result: Value =
                serde_json::from_str(&delete_in_folder(root, root, &select).unwrap()).unwrap();
            go.wait();
            assert_eq!(result, json!({"deleted":[name],"failed":[]}));
            assert!(reader.join().unwrap().unwrap().is_none());
        });
        assert!(!thumb.exists());
        for preview in [false, true] {
            assert!(
                with_present_file(root, name, |p| image_data(p, preview))
                    .unwrap()
                    .is_none()
            );
        }
        let again: Value =
            serde_json::from_str(&delete_in_folder(root, root, &select).unwrap()).unwrap();
        assert_eq!(again, json!({"deleted":[name],"failed":[]}));
        image::RgbImage::from_pixel(64, 36, image::Rgb([255, 255, 255]))
            .save(&path)
            .unwrap();
        assert_ne!(
            first,
            with_present_file(root, name, |p| image_data(p, false))
                .unwrap()
                .unwrap()
        );
        local_thumbnails::remove_source(&path).unwrap();
    }

    #[test]
    fn scope_partial_failure_and_non_source_errors_are_preserved() {
        let dir = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let root = dir.path();
        let name = "same.jpg";
        for folder in [root, other.path()] {
            std::fs::write(folder.join(name), b"corrupt image").unwrap();
        }
        assert!(with_present_file(root, name, |p| image_data(p, true)).is_err());
        // A missing cache entry while the original still exists is a real read error.
        assert!(
            with_present_file(root, name, |_| Ok(std::fs::read(root.join("absent"))?)).is_err()
        );
        assert!(delete_in_folder(other.path(), root, &selection(root, &[name])).is_err());
        std::fs::write(root.join("part.jpg"), b"partial").unwrap();
        std::fs::write(root.join("part.jpg.aria2"), b"resume").unwrap();
        let result: Value = serde_json::from_str(
            &delete_in_folder(
                root,
                root,
                &selection(root, &[name, "part.jpg", "../same.jpg", "gone.jpg", name]),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(result["deleted"], json!(["gone.jpg", name]));
        assert_eq!(result["failed"].as_array().unwrap().len(), 2);
        assert!(root.join("part.jpg").is_file());
        assert!(other.path().join(name).is_file());
    }
    #[test]
    fn only_completed_regular_pictures_in_the_selected_folder_are_eligible() {
        let temp = tempfile::tempdir().unwrap();
        std::fs::write(temp.path().join("old.jpg"), b"original").unwrap();
        std::fs::write(temp.path().join("old.jpg.aria2"), b"resume").unwrap();
        std::fs::write(temp.path().join("new.jpg"), b"image").unwrap();
        assert!(file(temp.path(), "new.jpg").is_ok());
        for name in [
            "old.jpg",
            "../new.jpg",
            "a/new.jpg",
            "file.exe",
            "new.jpg:extra.jpg",
        ] {
            assert!(file(temp.path(), name).is_err());
        }
    }
}
