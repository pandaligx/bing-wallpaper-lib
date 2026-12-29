use anyhow::{Context, Result, bail};
use std::collections::{HashSet, hash_map::DefaultHasher};
use std::ffi::OsString;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, RwLock};
use std::time::UNIX_EPOCH;

static WRITERS: [Mutex<()>; 32] = [const { Mutex::new(()) }; 32];
static CACHE_ACCESS: RwLock<()> = RwLock::new(());

const CACHE_VERSION: u8 = 1;
const THUMBNAIL_WIDTH: u32 = 440;
const THUMBNAIL_HEIGHT: u32 = 248;
const MAX_SOURCE_DIMENSION: u32 = 16_384;
const MAX_DECODE_ALLOC: u64 = 256 * 1024 * 1024;

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub struct SourceFingerprint {
    source: PathBuf,
    length: u64,
    modified_nanos: Option<u128>,
}

pub fn fingerprint(source: &Path) -> Result<SourceFingerprint> {
    let metadata = std::fs::metadata(source)
        .with_context(|| format!("读取本地壁纸元数据失败: {}", source.display()))?;
    if !metadata.is_file() {
        bail!("本地壁纸不是普通文件: {}", source.display());
    }
    let modified_nanos = metadata
        .modified()
        .ok()
        .and_then(|modified| modified.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos());

    Ok(SourceFingerprint {
        source: source.to_path_buf(),
        length: metadata.len(),
        modified_nanos,
    })
}

fn cache_path(fingerprint: &SourceFingerprint) -> Result<PathBuf> {
    Ok(cache_path_in_dir(
        fingerprint,
        &crate::paths::downloaded_thumbnails_dir()?,
    ))
}

fn cache_path_in_dir(fingerprint: &SourceFingerprint, dir: &Path) -> PathBuf {
    let mut hasher = DefaultHasher::new();
    CACHE_VERSION.hash(&mut hasher);
    fingerprint.hash(&mut hasher);
    dir.join(format!("{:016x}.jpg", hasher.finish()))
}

fn control_path(source: &Path) -> PathBuf {
    let mut file_name = source.file_name().map(OsString::from).unwrap_or_default();
    file_name.push(".aria2");
    source.with_file_name(file_name)
}

pub fn is_downloading(source: &Path) -> bool {
    control_path(source).exists()
}

fn cached_image_is_valid(path: &Path) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut file) = std::fs::File::open(path) else {
        return false;
    };
    let mut end = [0; 2];
    if file.seek(SeekFrom::End(-2)).is_err()
        || file.read_exact(&mut end).is_err()
        || end != [0xff, 0xd9]
    {
        return false;
    }
    image::ImageReader::open(path)
        .ok()
        .and_then(|reader| reader.with_guessed_format().ok())
        .and_then(|reader| reader.into_dimensions().ok())
        .is_some_and(|(width, height)| width > 0 && height > 0)
}

pub fn cached_for(fingerprint: &SourceFingerprint) -> Option<PathBuf> {
    let dir = crate::paths::downloaded_thumbnails_dir().ok()?;
    cached_for_in_dir(fingerprint, &dir)
}

fn cached_for_in_dir(fingerprint: &SourceFingerprint, dir: &Path) -> Option<PathBuf> {
    let path = cache_path_in_dir(fingerprint, dir);
    let exists = std::fs::metadata(&path)
        .ok()
        .is_some_and(|metadata| metadata.is_file() && metadata.len() > 0);
    if exists && cached_image_is_valid(&path) {
        Some(path)
    } else {
        None
    }
}

/// 为本地壁纸生成实际的小尺寸 JPEG 缩略图。
///
/// 调用方应在后台线程中串行调用，避免同时解码多张原图造成瞬时内存峰值。
pub fn ensure(source: &Path, expected: &SourceFingerprint) -> Result<PathBuf> {
    with_thumbnail(source, expected, Ok)
}

/// Hold the cache read lock until the consumer has opened or copied the resulting file.
pub fn with_thumbnail<T>(
    source: &Path,
    expected: &SourceFingerprint,
    consume: impl FnOnce(PathBuf) -> Result<T>,
) -> Result<T> {
    let _read = CACHE_ACCESS.read().unwrap_or_else(|e| e.into_inner());
    let dir = crate::paths::downloaded_thumbnails_dir()?;
    consume(ensure_in_dir(source, expected, &dir)?)
}

fn ensure_in_dir(source: &Path, expected: &SourceFingerprint, dir: &Path) -> Result<PathBuf> {
    if is_downloading(source) {
        bail!("本地壁纸仍在下载: {}", source.display());
    }
    if fingerprint(source)? != *expected {
        bail!("本地壁纸已发生变化: {}", source.display());
    }
    // The same photo may be requested by multiple virtual cells before either is decoded.
    let mut hasher = DefaultHasher::new();
    expected.hash(&mut hasher);
    let _writer = WRITERS[hasher.finish() as usize % WRITERS.len()]
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if let Some(path) = cached_for_in_dir(expected, dir) {
        return Ok(path);
    }

    let target = cache_path_in_dir(expected, dir);
    std::fs::create_dir_all(dir)?;
    let mut reader = image::ImageReader::open(source)
        .with_context(|| format!("打开本地壁纸失败: {}", source.display()))?
        .with_guessed_format()
        .with_context(|| format!("识别本地壁纸格式失败: {}", source.display()))?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_SOURCE_DIMENSION);
    limits.max_image_height = Some(MAX_SOURCE_DIMENSION);
    limits.max_alloc = Some(MAX_DECODE_ALLOC);
    reader.limits(limits);

    let image = reader
        .decode()
        .with_context(|| format!("解码本地壁纸失败: {}", source.display()))?;
    if fingerprint(source)? != *expected || is_downloading(source) {
        bail!("生成缩略图时本地壁纸发生变化: {}", source.display());
    }

    let thumbnail = image.thumbnail(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT);
    drop(image);
    let mut temporary = tempfile::NamedTempFile::new_in(dir)?;
    image::codecs::jpeg::JpegEncoder::new(temporary.as_file_mut())
        .encode_image(&thumbnail.to_rgb8())
        .with_context(|| format!("保存本地壁纸缩略图失败: {}", target.display()))?;

    if fingerprint(source)? != *expected || is_downloading(source) {
        bail!("写入缩略图时本地壁纸发生变化: {}", source.display());
    }
    if let Err(error) = temporary.persist(&target) {
        // Another process may already have published the same immutable fingerprint.
        if !cached_image_is_valid(&target) {
            return Err(error)
                .with_context(|| format!("写入本地壁纸缩略图失败: {}", target.display()));
        }
    }
    Ok(target)
}

/// Remove the original and its thumbnail as one operation with respect to cache readers.
pub fn remove_source(source: &Path) -> Result<()> {
    remove_source_checked(source, || Ok(std::fs::remove_file(source)?))
}

/// Hold the cache writer lock through the caller's final identity check.
/// A stale selection must keep the original and its thumbnail together.
pub fn remove_source_checked(source: &Path, unlink: impl FnOnce() -> Result<()>) -> Result<()> {
    let _write = CACHE_ACCESS.write().unwrap_or_else(|e| e.into_inner());
    let thumbnail = fingerprint(source).and_then(|fp| cache_path(&fp)).ok();
    unlink().with_context(|| format!("无法删除图片 {}", source.display()))?;
    if let Some(path) = thumbnail {
        let _ = std::fs::remove_file(path);
    }
    Ok(())
}

pub fn clear() -> Result<()> {
    prune(&[])
}

/// 删除已不属于当前下载目录文件集合的缩略图和遗留临时文件。
pub fn prune(sources: &[PathBuf]) -> Result<()> {
    let _write = CACHE_ACCESS.write().unwrap_or_else(|e| e.into_inner());
    let dir = crate::paths::downloaded_thumbnails_dir()?;
    let retained: HashSet<PathBuf> = sources
        .iter()
        .filter_map(|source| fingerprint(source).ok())
        .filter_map(|fingerprint| cache_path(&fingerprint).ok())
        .collect();

    for entry in std::fs::read_dir(&dir)
        .with_context(|| format!("扫描本地壁纸缩略图失败: {}", dir.display()))?
    {
        let path = entry?.path();
        if path.extension().is_some_and(|extension| extension == "jpg") && !retained.contains(&path)
        {
            let _ = std::fs::remove_file(path);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn test_source(suffix: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "bing-wallpaper-thumbnail-{}-{suffix}.jpg",
            uuid::Uuid::new_v4()
        ))
    }

    fn test_cache_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "bing-wallpaper-thumbnail-cache-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn caches_and_invalidates_thumbnail_when_source_changes() {
        let source = test_source("cache");
        let cache_dir = test_cache_dir();
        image::DynamicImage::new_rgb8(32, 18)
            .save_with_format(&source, image::ImageFormat::Jpeg)
            .unwrap();
        let first_fingerprint = fingerprint(&source).unwrap();
        let first_thumbnail = ensure_in_dir(&source, &first_fingerprint, &cache_dir).unwrap();
        assert_eq!(
            cached_for_in_dir(&first_fingerprint, &cache_dir),
            Some(first_thumbnail.clone())
        );

        std::fs::OpenOptions::new()
            .append(true)
            .open(&source)
            .unwrap()
            .write_all(&[0])
            .unwrap();
        let second_fingerprint = fingerprint(&source).unwrap();
        assert_ne!(first_fingerprint, second_fingerprint);
        assert_eq!(cached_for_in_dir(&second_fingerprint, &cache_dir), None);

        let _ = std::fs::remove_file(source);
        let _ = std::fs::remove_dir_all(cache_dir);
    }

    #[test]
    fn concurrent_requests_publish_complete_thumbnails_from_rgba() {
        let root = tempfile::tempdir().unwrap();
        let cache = root.path().join("new-cache");
        let source = root.path().join("wallpaper.png");
        image::DynamicImage::new_rgba8(240, 180)
            .save(&source)
            .unwrap();
        let key = fingerprint(&source).unwrap();
        let start = std::sync::Barrier::new(8);
        std::thread::scope(|threads| {
            for _ in 0..8 {
                threads.spawn(|| {
                    start.wait();
                    let path = ensure_in_dir(&source, &key, &cache).unwrap();
                    assert!(image::open(path).unwrap().width() > 0);
                });
            }
        });
        assert_eq!(std::fs::read_dir(cache).unwrap().count(), 1);
    }

    #[test]
    fn rejects_corrupt_sources_without_leaving_temporary_files() {
        let source = test_source("corrupt");
        let cache_dir = test_cache_dir();
        std::fs::write(&source, b"not an image").unwrap();
        let source_fingerprint = fingerprint(&source).unwrap();
        let target = cache_path_in_dir(&source_fingerprint, &cache_dir);
        let temporary = target.with_extension("tmp.jpg");

        assert!(ensure_in_dir(&source, &source_fingerprint, &cache_dir).is_err());
        assert!(!temporary.exists());

        let _ = std::fs::remove_file(source);
        let _ = std::fs::remove_dir_all(cache_dir);
    }

    #[test]
    fn replaces_corrupt_cached_thumbnail() {
        let source = test_source("invalid-cache");
        let cache_dir = test_cache_dir();
        image::DynamicImage::new_rgb8(32, 18)
            .save_with_format(&source, image::ImageFormat::Jpeg)
            .unwrap();
        let source_fingerprint = fingerprint(&source).unwrap();
        let target = cache_path_in_dir(&source_fingerprint, &cache_dir);
        std::fs::write(&target, b"invalid jpeg").unwrap();

        assert_eq!(cached_for_in_dir(&source_fingerprint, &cache_dir), None);
        assert!(ensure_in_dir(&source, &source_fingerprint, &cache_dir).is_ok());
        assert!(cached_image_is_valid(&target));

        let _ = std::fs::remove_file(source);
        let _ = std::fs::remove_dir_all(cache_dir);
    }
}
