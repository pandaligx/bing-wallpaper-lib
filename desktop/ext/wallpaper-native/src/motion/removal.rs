//! Delete only the exact, still verified library copy the user saw.
//! The UI never supplies a filesystem path to unlink.
use super::{Destination, Key, catalog, folder, load, ordinary};
use crate::{preferences, settings::AppSettings};
use anyhow::{Context, Result, ensure};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{fs, path::Path, time::SystemTime};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::motion) struct Selection {
    name: String,
    token: String,
    #[serde(skip)]
    revision: String,
    managed: bool,
    pub(in crate::motion) playing: bool,
}

pub(in crate::motion) fn describe(key: &Key, expected: &str) -> Result<Selection> {
    let root = preferences::load()?.effective_download_dir()?;
    let item = describe_in(&root, key)?;
    // A completed row may be from an old download directory. Never follow
    // that path to delete anything, or silently select its newer namesake.
    ensure!(
        expected.is_empty() || root.join(&item.name) == Path::new(expected),
        "motion.changed"
    );
    Ok(item)
}

fn describe_in(root: &Path, key: &Key) -> Result<Selection> {
    let file = folder(root)?.join(key.filename()).with_extension("json");
    let r = load(root, &file).context("motion.missingLocal")?;
    ensure!(r.key == key.text(), "motion.changed");
    // Bind the confirmation to this directory, rendition and delivery. A
    // download made again while a dialog is open needs a new confirmation.
    let mut revision = Sha256::new();
    revision.update(root.canonicalize()?.as_os_str().as_encoded_bytes());
    revision.update([0]);
    revision.update(serde_json::to_vec(&r)?);
    let stamp = crate::file_guard::revision(&root.join(&r.name))?;
    revision.update(stamp.as_bytes());
    Ok(Selection {
        name: r.name,
        token: format!("{:x}", revision.finalize()),
        revision: stamp,
        // Older imports did not record whether the app copied or adopted a
        // file. Unlist such an import without touching the original.
        managed: key.id != 0 || r.copied,
        playing: false,
    })
}

pub(in crate::motion) struct Removal {
    dest: Destination,
    selection: Selection,
    modified: Option<SystemTime>,
}

impl Removal {
    pub(in crate::motion) fn verify(
        key: &Key,
        token: &str,
        settings: &AppSettings,
    ) -> Result<Self> {
        let root = settings.effective_download_dir()?;
        let selection = describe_in(&root, key)?;
        ensure!(selection.token == token, "motion.changed");
        // Acquires the same cross-process lock as a downloader/importer and
        // checks the whole file's SHA-256. Do this before locking the player.
        let dest = Destination::open(key, settings)?;
        let file = dest.previous.as_ref().context("motion.changed")?;
        ensure!(file.path == root.join(&selection.name), "motion.changed");
        let modified = fs::symlink_metadata(&file.path)?.modified().ok();
        Ok(Self {
            dest,
            selection,
            modified,
        })
    }

    pub(in crate::motion) fn recheck(&self, key: &Key, current_root: &Path) -> Result<()> {
        ensure!(self.dest.root == current_root, "motion.changed");
        let current = describe_in(current_root, key)?;
        ensure!(current.token == self.selection.token, "motion.changed");
        let file = self.dest.previous.as_ref().context("motion.changed")?;
        let m = fs::symlink_metadata(&file.path)?;
        ensure!(
            ordinary(&m) && m.len() == file.length && m.modified().ok() == self.modified,
            "motion.changed"
        );
        ensure!(
            !current.managed || !m.permissions().readonly(),
            "motion.cannotDelete"
        );
        Ok(())
    }

    pub(in crate::motion) fn commit(self, key: &Key, current_root: &Path) -> Result<()> {
        self.recheck(key, current_root)?;
        let file = self.dest.previous.context("motion.changed")?;
        let receipt = self.dest.work.with_extension("json");
        if self.selection.managed {
            crate::file_guard::remove(&file.path, &self.selection.revision)
                .context("motion.cannotDelete")?;
            // Missing originals already invalidate receipts. An unavailable
            // receipt cleanup must not invite a second destructive click.
            if let Err(e) = fs::remove_file(&receipt)
                && e.kind() != std::io::ErrorKind::NotFound
            {
                log::warn!("Video receipt cleanup: {e}");
            }
        } else {
            fs::remove_file(receipt).context("motion.cannotDelete")?;
        }
        // Never remove an imported source. A rebuilt copy used by the NSH
        // preview is private to the cache, and may still be open on Windows.
        if let Some(cache) = catalog::configured_root()
            && cache.symlink_metadata().is_ok_and(|m| m.is_dir())
            && self.dest.root.canonicalize().ok() != cache.canonicalize().ok()
        {
            let copy = cache.join(format!("local-{}.mp4", file.sha256));
            if copy != file.path && copy.symlink_metadata().is_ok_and(|m| ordinary(&m)) {
                let _ = fs::remove_file(copy);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        motion::{
            files::{self, import_video},
            mp4, site,
        },
        queue::State,
    };
    use tokio::sync::watch;

    fn library(dir: &Path) -> AppSettings {
        AppSettings {
            download_dir: Some(dir.to_owned()),
            ..Default::default()
        }
    }
    fn download(settings: &AppSettings) -> Result<Key> {
        let key = Key::parse("motion:22:hd:lake")?;
        let item = site::detail(
            "lake",
            r#"<h1><span>Lake</span></h1><a href=/dl/hd/22>HD (2Mb) 1920x1080 mp4 file</a>"#,
        )?;
        let dest = Destination::open(&key, settings)?;
        fs::write(&dest.work, mp4::sample(8192))?;
        let (tx, _) = watch::channel(State::Running);
        dest.publish(&key, item, &tx)?;
        Ok(key)
    }

    #[test]
    fn regress_unwritable_receipt_leaves_no_unindexed_video() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let settings = library(root);
        let key = Key::parse("motion:22:hd:lake")?;
        let receipt = Destination::open(&key, &settings)?
            .work
            .with_extension("json");
        fs::create_dir(&receipt)?;
        assert!(download(&settings).is_err());
        let orphan = fs::read_dir(root)?
            .flatten()
            .map(|x| x.path())
            .find(|p| p.extension().is_some_and(|e| e == "mp4"));
        assert!(
            orphan.is_none(),
            "a failed transfer left an unindexed video: {orphan:?}"
        );
        assert!(receipt.is_dir());
        fs::remove_dir(receipt)?;
        download(&settings)?;
        assert_eq!(files::local_in(root)?.len(), 1);
        Ok(())
    }
    #[test]
    fn redelivered_identical_video_invalidates_old_confirmation() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let settings = library(root);
        let key = download(&settings)?;
        let selected = describe_in(root, &key)?;
        let video = root.join(&selected.name);
        let original = root.join("moved.mp4");
        let plan = Removal::verify(&key, &selected.token, &settings)?;
        fs::rename(&video, &original)?;
        fs::copy(&original, &video)?;
        assert!(plan.commit(&key, root).is_err());
        assert!(Removal::verify(&key, &selected.token, &settings).is_err());
        assert_eq!(fs::read(video)?, fs::read(original)?);
        Ok(())
    }
    #[test]
    fn only_the_selected_verified_download_is_unlinked() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let settings = library(root);
        let key = download(&settings)?;
        let receipt = folder(root)?.join(key.filename()).with_extension("json");
        // Released downloads predate the 'copied' field.
        let mut legacy: serde_json::Value = serde_json::from_slice(&fs::read(&receipt)?)?;
        legacy.as_object_mut().unwrap().remove("copied");
        fs::write(&receipt, serde_json::to_vec(&legacy)?)?;
        let other = root.join("lake-copy.mp4");
        fs::write(&other, mp4::sample(8192))?;
        let selected = describe_in(root, &key)?;
        assert!(selected.managed);
        let video = root.join(&selected.name);
        assert_ne!(other, video);
        let plan = Removal::verify(&key, &selected.token, &settings)?;
        assert!(Destination::open(&key, &settings).is_err());
        plan.commit(&key, root)?;
        assert!(!video.exists() && !receipt.exists() && other.exists());
        assert!(files::local_in(root)?.is_empty());
        assert!(Removal::verify(&key, &selected.token, &settings).is_err());
        assert_eq!(download(&settings)?, key);
        Ok(())
    }

    #[test]
    fn read_only_file_stays_in_the_library_after_a_failed_deletion() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let settings = library(root);
        let key = download(&settings)?;
        let selected = describe_in(root, &key)?;
        let video = root.join(&selected.name);
        let plan = Removal::verify(&key, &selected.token, &settings)?;
        let original = fs::metadata(&video)?.permissions();
        let mut protected = original.clone();
        protected.set_readonly(true);
        fs::set_permissions(&video, protected)?;
        let before_stop = plan.recheck(&key, root);
        let result = plan.commit(&key, root);
        fs::set_permissions(&video, original)?;
        assert!(before_stop.is_err());
        assert_eq!(result.unwrap_err().to_string(), "motion.cannotDelete");
        assert_eq!(files::local_in(root)?.len(), 1);
        let retry = describe_in(root, &key)?;
        Removal::verify(&key, &retry.token, &settings)?.commit(&key, root)?;
        assert!(!video.exists());
        Ok(())
    }

    #[test]
    fn cancelled_stale_or_replaced_download_is_kept() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let settings = library(root);
        let key = download(&settings)?;
        let item = describe_in(root, &key)?;
        let video = root.join(&item.name);
        let receipt = folder(root)?.join(key.filename()).with_extension("json");
        drop(Removal::verify(&key, &item.token, &settings)?);
        assert!(video.exists() && receipt.exists());
        assert!(Removal::verify(&key, "wrong", &settings).is_err());
        let elsewhere = tempfile::tempdir()?;
        let plan = Removal::verify(&key, &item.token, &settings)?;
        assert!(plan.commit(&key, elsewhere.path()).is_err());
        let plan = Removal::verify(&key, &item.token, &settings)?;
        let mut r: serde_json::Value = serde_json::from_slice(&fs::read(&receipt)?)?;
        r["saved"] = serde_json::json!(123);
        fs::write(&receipt, serde_json::to_vec(&r)?)?;
        assert!(plan.commit(&key, root).is_err());
        let selected = describe_in(root, &key)?;
        let mut replacement = fs::read(&video)?;
        let last = replacement.last_mut().unwrap();
        *last ^= 0xff;
        fs::write(&video, &replacement)?;
        assert!(Removal::verify(&key, &selected.token, &settings).is_err());
        assert_eq!(fs::read(video)?, replacement);
        r["name"] = serde_json::json!("../innocent.mp4");
        fs::write(&receipt, serde_json::to_vec(&r)?)?;
        assert!(describe_in(root, &key).is_err());
        Ok(())
    }

    #[test]
    fn removing_imports_never_unlinks_an_original_or_an_unknown_legacy_file() -> Result<()> {
        for (adopt, legacy) in [(true, false), (false, false), (true, true), (false, true)] {
            let tmp = tempfile::tempdir()?;
            let root = tmp.path().join("library");
            fs::create_dir(&root)?;
            let settings = library(&root);
            let source = if adopt { &root as &Path } else { tmp.path() }.join("雪山.mp4");
            let bytes = mp4::sample(4096);
            fs::write(&source, &bytes)?;
            let entry = import_video(&source, &settings)?;
            let key = Key::library(&entry.local_key)?;
            let receipt = folder(&root)?.join(key.filename()).with_extension("json");
            if legacy {
                let mut r: serde_json::Value = serde_json::from_slice(&fs::read(&receipt)?)?;
                r.as_object_mut().unwrap().remove("copied");
                fs::write(&receipt, serde_json::to_vec(&r)?)?;
            }
            let review = describe_in(&root, &key)?;
            assert_eq!(review.managed, !adopt && !legacy);
            Removal::verify(&key, &review.token, &settings)?.commit(&key, &root)?;
            assert_eq!(fs::read(&source)?, bytes);
            assert_eq!(root.join(review.name).exists(), adopt || legacy);
            assert!(files::local_in(&root)?.is_empty() && !receipt.exists());
        }
        Ok(())
    }
}
