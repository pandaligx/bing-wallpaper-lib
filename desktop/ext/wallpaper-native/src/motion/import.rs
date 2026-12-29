//! Import a user-selected video into the same library as completed downloads.
//! Source files are read-only. A receipt never contains an arbitrary source path.
use super::{Card, Clip, Destination, Key, Receipt, Track, folder, load, mp4};
use crate::{naming, settings::AppSettings};
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
};

const INVALID: &str = "motion.invalidVideo";
pub(super) fn video_extension(p: &Path) -> bool {
    p.extension().and_then(|e| e.to_str()).is_some_and(|s| {
        ["mp4", "m4v", "mov"]
            .iter()
            .any(|ext| s.eq_ignore_ascii_case(ext))
    })
}

pub(super) fn ordinary(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    meta.is_file()
}

/// Native dialogs return paths. Desktop drops arrive as percent-escaped local
/// file URIs. Never follow a browser URL or a remote drag target.
pub(crate) fn selected_path(raw: &str) -> Result<std::path::PathBuf> {
    let path = if let Some(uri) = raw.strip_prefix("file:") {
        // The URL parser collapses file:////server/share to file:///server/share.
        // POSIX then considers it a valid absolute path. Inspect the original
        // separators before normalization, and the decoded local path below.
        ensure!(
            !uri.starts_with("////") && !uri.contains('\\') && !uri.chars().any(char::is_control),
            INVALID
        );
        let value = url::Url::parse(raw)?;
        ensure!(
            value.host().is_none()
                && value.query().is_none()
                && value.fragment().is_none()
                && !value.path().starts_with("//"),
            INVALID
        );
        value.to_file_path().map_err(|_| anyhow::anyhow!(INVALID))?
    } else {
        std::path::PathBuf::from(raw)
    };
    ensure!(path.is_absolute(), INVALID);
    #[cfg(unix)]
    ensure!(
        !path.as_os_str().as_encoded_bytes().starts_with(b"//"),
        INVALID
    );
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        let Some(Component::Prefix(prefix)) = path.components().next() else {
            anyhow::bail!(INVALID);
        };
        ensure!(
            matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)),
            INVALID
        );
        // A filename from the drop target must not select an NTFS alternate stream.
        ensure!(!path.components().any(|component| matches!(component, Component::Normal(name) if name.to_string_lossy().contains(':'))), INVALID);
    }
    Ok(path)
}

fn card(mut clip: Clip, key: String) -> Card {
    clip.card.local_key = key;
    clip.card
}
fn track(path: &Path) -> Result<mp4::Video> {
    let video = mp4::file(path)?;
    ensure!(
        matches!(
            &video.codec,
            b"avc1" | b"avc3" | b"hvc1" | b"hev1" | b"vp09" | b"av01" | b"mp4v"
        ),
        "motion.format"
    );
    Ok(video)
}

/// Copy in bounded chunks. A source which grows or is truncated between the
/// file dialog and commit must not be treated as a successful import.
fn snapshot(path: &Path, work: &Path, length: u64) -> Result<(tempfile::NamedTempFile, String)> {
    let mut output = tempfile::NamedTempFile::new_in(work)?;
    let hash = read_video(path, length, &mut output, |_| false)?;
    output.as_file().sync_all()?;
    Ok((output, hash))
}

/// Check the declared size and compute the digest as we copy. A cancelled
/// preview must also stop the blocking worker, especially on external drives.
pub(crate) fn read_video(
    path: &Path,
    length: u64,
    mut output: impl Write,
    cancelled: impl Fn(u64) -> bool,
) -> Result<String> {
    ensure!(length <= mp4::MAX_VIDEO, "motion.tooLarge");
    let mut input = fs::File::open(path)?;
    let mut sha = Sha256::new();
    let mut total = 0u64;
    let mut chunk = vec![0; 256 * 1024];
    loop {
        ensure!(!cancelled(total), "motion.closed");
        let n = input.read(&mut chunk)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        ensure!(total <= length, "motion.changed");
        sha.update(&chunk[..n]);
        output.write_all(&chunk[..n])?;
    }
    ensure!(total == length, "motion.changed");
    Ok(format!("{:x}", sha.finalize()))
}

fn deliver(temp: tempfile::TempPath, root: &Path, stem: &str, ext: &str) -> Result<String> {
    let mut temp = crate::paths::native_temp(temp)?;
    for n in 0..10000 {
        let name = if n == 0 {
            format!("{stem}.{ext}")
        } else {
            format!("{stem} ({n}).{ext}")
        };
        match temp.persist_noclobber(crate::paths::native_path(&root.join(&name))?) {
            Ok(_) => return Ok(name),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => temp = e.path,
            Err(e) => return Err(e.error.into()),
        }
    }
    anyhow::bail!("motion.collision")
}

pub(crate) fn import_video(src: &Path, settings: &AppSettings) -> Result<Card> {
    ensure!(src.is_absolute() && video_extension(src), INVALID);
    let meta = src.symlink_metadata().context("motion.missingLocal")?;
    ensure!(ordinary(&meta) && naming::regular(src), INVALID);
    ensure!(meta.len() <= mp4::MAX_VIDEO, "motion.tooLarge");
    let video = track(src)?;
    let root = settings.effective_download_dir()?;
    let work = folder(&root)?;
    let in_library = src.parent().context(INVALID)?.canonicalize()? == root.canonicalize()?;
    let original = src.file_name().and_then(|n| n.to_str()).context(INVALID)?;
    let adopt = in_library && naming::safe_legacy_name(src) && !original.starts_with('.');
    let (copy, sha256, video) = if adopt {
        (None, naming::digest(src)?, video)
    } else {
        let (copy, hash) = snapshot(src, &work, meta.len())?;
        let verified = track(copy.path())?;
        (Some(copy), hash, verified)
    };
    let key = Key::library(&format!("video:{sha256}"))?;
    let dest = Destination::open(&key, settings)?;
    if let Some(prior) = dest.previous {
        return Ok(card(prior.clip, key.text()));
    }
    // Selecting a previously downloaded original should reveal its existing
    // entry, including the original remote identity and favorite.
    for ent in fs::read_dir(&work)?.flatten() {
        let file = ent.path();
        if file.extension().is_some_and(|ext| ext == "json")
            && let Some(receipt) = load(&root, &file)
            && receipt.sha256 == sha256
            && naming::digest(&root.join(&receipt.name))? == sha256
        {
            return Ok(card(receipt.clip, receipt.key));
        }
    }
    let copy = copy.map(tempfile::NamedTempFile::into_temp_path);
    let copied_revision = copy
        .as_deref()
        .map(crate::file_guard::revision)
        .transpose()?;
    let name = if let Some(temp) = copy {
        let stem = if naming::safe_legacy_name(src) && !original.starts_with('.') {
            src.file_stem()
                .and_then(|s| s.to_str())
                .context(INVALID)?
                .to_owned()
        } else {
            format!("Video-{}", &sha256[..12])
        };
        let ext = src
            .extension()
            .and_then(|s| s.to_str())
            .context(INVALID)?
            .to_ascii_lowercase();
        deliver(temp, &root, &stem, &ext)?
    } else {
        original.to_owned()
    };
    let (width, height) = (video.width, video.height);
    let clip = Clip {
        card: Card {
            slug: key.name.clone(),
            title: Path::new(&name)
                .file_stem()
                .and_then(|v| v.to_str())
                .context(INVALID)?
                .to_owned(),
            badge: format!("{width}×{height}"),
            ..Default::default()
        },
        id: key.id,
        preview: String::new(),
        topics: Vec::new(),
        tracks: vec![Track {
            format: key.format.clone(),
            width,
            height,
            size: String::new(),
        }],
    };
    let receipt = Receipt {
        key: key.text(),
        clip,
        name,
        sha256,
        length: meta.len(),
        copied: !adopt,
        saved: chrono::Utc::now().timestamp_millis(),
    };
    dest.record(&receipt, copied_revision.as_deref())?;
    Ok(card(receipt.clip, receipt.key))
}

#[cfg(test)]
mod tests {
    use super::super::{existing, local_in};
    use super::*;

    fn library(dir: &Path) -> AppSettings {
        AppSettings {
            download_dir: Some(dir.to_path_buf()),
            ..Default::default()
        }
    }

    #[test]
    #[cfg(windows)]
    fn long_import_keeps_the_existing_video_before_choosing_a_suffix() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir
            .path()
            .join("视频".repeat(40))
            .join("library".repeat(14));
        fs::create_dir_all(&root)?;
        let stem = "clip".repeat(24);
        let name = format!("{stem}.mp4");
        fs::write(root.join(&name), b"existing")?;
        let file = tempfile::NamedTempFile::new_in(&root)?.into_temp_path();
        fs::write(&file, b"verified content")?;
        let actual = deliver(file, &root, &stem, "mp4")?;
        assert_eq!(actual, format!("{stem} (1).mp4"));
        assert_eq!(fs::read(root.join(name))?, b"existing");
        assert_eq!(fs::read(root.join(actual))?, b"verified content");
        Ok(())
    }

    #[test]
    fn dialog_paths_and_local_drops_resolve_to_the_same_file() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let path = tmp.path().join("站点 100% #1.mp4");
        let uri = url::Url::from_file_path(&path).unwrap();
        assert_eq!(selected_path(uri.as_str())?, path);
        assert_eq!(selected_path(path.to_str().unwrap())?, path);
        for raw in [
            "file://example.com/movie.mp4",
            "file:///C:/video.mp4?q=1",
            "file:///C:/video.mp4#track",
            #[cfg(windows)]
            r"\\fileserver\share\movie.mp4",
            #[cfg(windows)]
            r"\\.\pipe\movie.mp4",
            #[cfg(windows)]
            r"C:\videos\frame.txt:hidden.mp4",
            "https://example.com/a.mp4",
            "file:////remote/share/a.mp4",
            "file:////C:/videos/a.mp4",
            "file://///remote/share/a.mp4",
            r"file:///\\remote/share/a.mp4",
            #[cfg(unix)]
            "file:///%2Fremote/share/a.mp4",
            #[cfg(unix)]
            "//remote/share/a.mp4",
            "../temp.mp4",
        ] {
            assert!(
                selected_path(raw).is_err(),
                "unexpected local drop: {raw:?}"
            );
        }
        Ok(())
    }
    #[test]
    fn an_unwritable_import_receipt_keeps_both_adopted_and_external_originals() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("library");
        let work = folder(&root)?;
        let settings = library(&root);
        let external = tmp.path().join("lake.mp4");
        let adopted = root.join("lake.mp4");
        let data = mp4::sample(8192);
        fs::write(&external, &data)?;
        let key = Key::library(&format!("video:{}", naming::digest(&external)?))?;
        let receipt = work.join(key.filename()).with_extension("json");
        fs::create_dir(&receipt)?;
        assert!(import_video(&external, &settings).is_err());
        assert!(!adopted.exists());
        assert_eq!(fs::read(&external)?, data);
        fs::copy(&external, &adopted)?;
        assert!(import_video(&adopted, &settings).is_err());
        assert_eq!(fs::read(&adopted)?, data);
        fs::remove_dir(receipt)?;
        assert_eq!(import_video(&adopted, &settings)?.slug, key.text());
        Ok(())
    }
    #[test]
    fn copies_once_does_not_replace_and_never_uses_a_site_id() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("library");
        fs::create_dir(&root)?;
        let settings = library(&root);
        let src = tmp.path().join("天空 & 湖泊.mp4");
        let old = root.join(src.file_name().unwrap());
        fs::write(&old, b"My own video")?;
        let data = mp4::sample(512 * 1024 + 3);
        fs::write(&src, &data)?;
        let first = import_video(&src, &settings)?;
        assert!(Key::parse(&first.local_key).is_err());
        assert_eq!(first.slug, format!("video:{}", naming::digest(&src)?));
        assert_eq!(first.local_key, first.slug);
        assert_eq!(first.title, "天空 & 湖泊 (1)");
        let key = Key::library(&first.local_key)?;
        let stored = existing(&root, &key)?.unwrap();
        assert_eq!(fs::read(&stored.path)?, data);
        assert_eq!(fs::read(&src)?, data);
        assert_eq!(fs::read(&old)?, b"My own video");
        let other = tmp.path().join("duplicate.MOV");
        fs::copy(&src, &other)?;
        let second = import_video(&other, &settings)?;
        assert_eq!(first.local_key, second.local_key);
        assert_eq!(local_in(&root)?.len(), 1);
        fs::remove_file(&src)?;
        fs::remove_file(other)?;
        assert_eq!(fs::read(&stored.path)?, data);
        let mut modified = data;
        *modified.last_mut().unwrap() ^= 1;
        fs::write(&stored.path, modified)?;
        assert!(existing(&root, &key)?.is_none());
        Ok(())
    }

    #[test]
    fn same_folder_is_adopted_without_copy_and_removed_files_are_not_listed() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let file = root.join("Night.M4V");
        fs::write(&file, mp4::sample(512))?;
        let entry = import_video(&file, &library(root))?;
        let key = Key::library(&entry.local_key)?;
        assert_eq!(existing(root, &key)?.unwrap().path, file);
        assert_eq!(
            fs::read_dir(root)?
                .flatten()
                .filter(|f| f.path().is_file())
                .count(),
            1
        );
        assert_eq!(local_in(root)?[0].local_key, entry.local_key);
        fs::remove_file(file)?;
        assert!(local_in(root)?.is_empty());
        Ok(())
    }

    #[test]
    fn rejects_non_video_portrait_truncated_malicious_and_changing_sources() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let path = tmp.path().join("input.mp4");
        let lib = tmp.path().join("archive");
        let settings = library(&lib);
        let mut sample = mp4::sample(300);
        assert!(import_video(Path::new("input.mp4"), &settings).is_err());
        let gif = tmp.path().join("video.gif");
        fs::write(&gif, &sample)?;
        assert!(import_video(&gif, &settings).is_err());
        for data in [&b"not a video"[..], &sample[..sample.len() - 1]] {
            fs::write(&path, data)?;
            assert!(import_video(&path, &settings).is_err());
        }
        let offset = sample.windows(4).position(|s| s == b"avc1").unwrap();
        sample[offset..offset + 4].copy_from_slice(b"zzzz");
        fs::write(&path, &sample)?;
        assert!(import_video(&path, &settings).is_err());
        sample[offset..offset + 4].copy_from_slice(b"avc1");
        sample[offset + 28..offset + 32].copy_from_slice(&[4, 56, 7, 128]);
        fs::write(&path, &sample)?;
        assert!(import_video(&path, &settings).is_err());
        assert!(snapshot(&path, tmp.path(), sample.len() as u64 - 1).is_err());
        assert!(snapshot(&path, tmp.path(), sample.len() as u64 + 1).is_err());
        assert_eq!(fs::read(&path)?, sample);
        assert!(!lib.exists());
        for key in [
            "video:..",
            "video:motion:12:hd:old",
            "video:../test.mp4",
            "video:",
        ] {
            assert!(Key::library(key).is_err());
        }
        for suffix in [
            "A".repeat(64),
            "0".repeat(63),
            "0".repeat(65),
            ".".repeat(64),
            "g".repeat(64),
        ] {
            assert!(Key::library(&format!("video:{suffix}")).is_err());
        }
        Ok(())
    }
    #[test]
    fn altered_receipt_cannot_point_outside_library_or_alias_another_video() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("library");
        fs::create_dir(&root)?;
        let src = tmp.path().join("outside.mp4");
        fs::write(&src, mp4::sample(314))?;
        let item = import_video(&src, &library(&root))?;
        let key = Key::library(&item.local_key)?;
        let receipt = folder(&root)?.join(format!("{}.json", key.filename()));
        let saved: Receipt = serde_json::from_slice(&fs::read(&receipt)?)?;
        let mut attack = serde_json::to_value(&saved)?;
        for name in [
            "../outside.mp4",
            "..\\outside.mp4",
            "C:outside.mp4",
            ".bing-downloads/x.mp4",
        ] {
            attack["name"] = name.into();
            fs::write(&receipt, serde_json::to_vec(&attack)?)?;
            assert!(load(&root, &receipt).is_none());
        }
        attack["name"] = saved.name.into();
        attack["sha256"] = "a".repeat(64).into();
        fs::write(&receipt, serde_json::to_vec(&attack)?)?;
        assert!(local_in(&root)?.is_empty());
        assert_eq!(naming::digest(&src)?, saved.sha256);
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "requires a real fixture and the Windows thumbnail provider"]
    fn real_local_thumbnail_and_preview() -> Result<()> {
        let input =
            std::path::PathBuf::from(std::env::var_os("MOTION_IMPORT_SAMPLE").context("fixture")?);
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let item = import_video(&input, &library(root))?;
        let entry = existing(root, &Key::library(&item.local_key)?)?.unwrap();
        let data = super::super::super::local_video::poster(&entry.path)?;
        let dims = imagesize::blob_size(&data)?;
        println!(
            "video={} thumbnail={}x{} bytes={}",
            item.badge,
            dims.width,
            dims.height,
            data.len()
        );
        assert!(dims.width > dims.height && dims.width >= 128);
        assert_eq!(naming::digest(&input)?, entry.sha256);
        Ok(())
    }
}
