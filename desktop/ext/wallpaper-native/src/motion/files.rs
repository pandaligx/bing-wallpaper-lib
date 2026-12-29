//! Durable identities and receipts for delivered MP4s. A completed download
//! is a new file, never a replacement for something the user already owns.
use super::{
    catalog, mp4,
    site::{self, Card, Clip, Track},
};
use crate::{naming, paths, preferences, queue, settings::AppSettings};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tokio::sync::watch;

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Key {
    pub id: u32,
    pub format: String,
    pub name: String,
}
impl Key {
    pub fn parse(key: &str) -> Result<Self> {
        let mut parts = key.split(':');
        ensure!(parts.next() == Some("motion"), "motion.key");
        let id = parts.next().context("motion.key")?.parse::<u32>()?;
        let format = parts.next().context("motion.key")?.to_owned();
        let name = parts.next().context("motion.key")?.to_owned();
        ensure!(
            (1..=999_999_999).contains(&id)
                && site::format(&format)
                && site::slug(&name)
                && parts.next().is_none(),
            "motion.key"
        );
        let value = Self { id, format, name };
        ensure!(key == value.text(), "motion.key");
        Ok(value)
    }
    /// Local selections use a content identity, never a remote media ID.
    /// Network and queue entry points deliberately keep using parse().
    pub fn library(text: &str) -> Result<Self> {
        let Some(hash) = text.strip_prefix("video:") else {
            return Self::parse(text);
        };
        ensure!(
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()),
            "motion.key"
        );
        Ok(Self {
            id: 0,
            format: "local".to_owned(),
            name: text.to_owned(),
        })
    }
    pub fn text(&self) -> String {
        if self.id == 0 {
            return self.name.clone();
        }
        format!("motion:{}:{}:{}", self.id, self.format, self.name)
    }
    pub fn url(&self) -> String {
        debug_assert_ne!(self.id, 0);
        format!("{}/dl/{}/{}/", site::ORIGIN, self.format, self.id)
    }
    pub fn filename(&self) -> String {
        catalog::digest(&self.text())
    }
    pub fn track<'a>(&self, clip: &'a Clip) -> Result<&'a Track> {
        ensure!(
            self.name == clip.card.slug && self.id == clip.id,
            "motion.mismatch"
        );
        clip.tracks
            .iter()
            .find(|track| track.format == self.format && site::landscape(track.width, track.height))
            .context("motion.changed")
    }
}

#[derive(Serialize, Deserialize)]
struct Receipt {
    key: String,
    clip: Clip,
    name: String,
    sha256: String,
    length: u64,
    saved: i64,
    #[serde(default)]
    copied: bool,
}
pub(super) struct Entry {
    pub path: PathBuf,
    pub length: u64,
    pub sha256: String,
    pub clip: Clip,
}

fn folder(root: &Path) -> Result<PathBuf> {
    let mut path = root.to_owned();
    for dir in [".bing-downloads", "motion"] {
        path.push(dir);
        if !path.try_exists()? {
            fs::create_dir_all(&path)?;
        }
        let m = path.symlink_metadata()?;
        ensure!(m.is_dir(), "motion.folder");
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            ensure!(m.file_attributes() & 0x400 == 0, "motion.folder");
        }
    }
    Ok(path)
}
fn load(root: &Path, file: &Path) -> Option<Receipt> {
    let bytes = catalog::read(file, 64 * 1024)?;
    let r: Receipt = serde_json::from_slice(&bytes).ok()?;
    let key = Key::library(&r.key).ok()?;
    key.track(&r.clip).ok()?;
    if file.file_stem()?.to_str()? != key.filename()
        || !video_extension(Path::new(&r.name))
        || (key.id == 0 && r.key.strip_prefix("video:")? != r.sha256)
        || (key.id != 0 && !r.name.ends_with(".mp4"))
        || r.name.starts_with('.')
        || r.name.contains(['/', '\\', ':'])
        || r.name.chars().any(char::is_control)
        || r.sha256.len() != 64
        || !r.sha256.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    let meta = root.join(&r.name).symlink_metadata().ok()?;
    (ordinary(&meta) && meta.len() == r.length && r.length <= mp4::MAX_VIDEO).then_some(r)
}
pub(super) fn local() -> Result<Vec<Card>> {
    let root = preferences::load()?.effective_download_dir()?;
    local_in(&root)
}
fn local_in(root: &Path) -> Result<Vec<Card>> {
    if !root.join(".bing-downloads/motion").exists() {
        return Ok(Vec::new());
    }
    let mut rows = Vec::new();
    for p in fs::read_dir(folder(root)?)?.flatten() {
        let file = p.path();
        if !file.extension().is_some_and(|e| e == "json") {
            continue;
        }
        if let Some(receipt) = load(root, &file) {
            let key = Key::library(&receipt.key)?;
            let t = key.track(&receipt.clip)?;
            let badge = format!("{}×{}", t.width, t.height);
            let mut card = receipt.clip.card;
            card.local_key = receipt.key;
            card.badge = badge;
            rows.push((receipt.saved, card));
        }
    }
    rows.sort_by_key(|(t, _)| std::cmp::Reverse(*t));
    Ok(rows.into_iter().map(|(_, c)| c).collect())
}
pub(super) fn find(key: &Key) -> Result<Option<Entry>> {
    let root = preferences::load()?.effective_download_dir()?;
    existing(&root, key)
}
pub(super) fn metadata(key: &Key) -> Result<Option<Entry>> {
    lookup(&preferences::load()?.effective_download_dir()?, key)
}
fn lookup(root: &Path, key: &Key) -> Result<Option<Entry>> {
    let path = folder(root)?.join(format!("{}.json", key.filename()));
    let Some(r) = load(root, &path) else {
        return Ok(None);
    };
    if key.text() != r.key {
        return Ok(None);
    }
    let path = root.join(r.name);
    Ok(Some(Entry {
        path,
        length: r.length,
        sha256: r.sha256,
        clip: r.clip,
    }))
}

fn existing(root: &Path, key: &Key) -> Result<Option<Entry>> {
    let Some(entry) = lookup(root, key)? else {
        return Ok(None);
    };
    Ok((naming::digest(&entry.path)? == entry.sha256).then_some(entry))
}

#[path = "removal.rs"]
pub(super) mod removal;

#[path = "import.rs"]
mod import;
pub(super) use import::{import_video, read_video, selected_path};
use import::{ordinary, video_extension};

pub(super) struct Destination {
    pub root: PathBuf,
    pub work: PathBuf,
    pub template: String,
    pub previous: Option<Entry>,
    _lock: fs::File,
}
impl Destination {
    /// Only a managed, newly published file can be rolled back. A user file
    /// adopted in-place, or a new occupant of the same name, must survive.
    fn record(&self, receipt: &Receipt, created: Option<&str>) -> Result<()> {
        let record = || -> Result<()> {
            paths::write_atomic(
                &self.work.with_extension("json"),
                &serde_json::to_vec(receipt)?,
            )
        };
        if let Err(error) = record() {
            if let Some(revision) = created {
                let file = self.root.join(&receipt.name);
                crate::file_guard::remove(&file, revision)
                    .with_context(|| format!("{error:#} · 文件保留在 {}", file.display()))?;
            }
            return Err(error);
        }
        Ok(())
    }

    pub fn open(key: &Key, settings: &AppSettings) -> Result<Self> {
        let root = settings.effective_download_dir()?;
        let work = folder(&root)?.join(key.filename());
        let lock = work.with_extension("lock");
        ensure!(
            !lock.exists() || lock.symlink_metadata()?.is_file(),
            "motion.folder"
        );
        let lock = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(lock)?;
        fs2::FileExt::try_lock_exclusive(&lock).context("motion.busy")?;
        let previous = existing(&root, key)?;
        Ok(Self {
            root,
            work,
            previous,
            template: settings.download_filename.clone(),
            _lock: lock,
        })
    }

    pub fn publish(
        &self,
        key: &Key,
        clip: Clip,
        tx: &watch::Sender<queue::State>,
    ) -> Result<PathBuf> {
        let t = key.track(&clip)?;
        let verified = mp4::file(&self.work)?;
        ensure!(
            (verified.width, verified.height) == (t.width, t.height),
            "motion.dimensions"
        );
        log::debug!(
            "MotionBGS verified {}×{} {}",
            verified.width,
            verified.height,
            String::from_utf8_lossy(&verified.codec)
        );
        let filename = naming::video_filename(
            &self.template,
            &clip.card.title,
            clip.id,
            &format!("{}x{}", t.width, t.height),
        )?;
        let length = self.work.metadata()?.len();
        let sha256 = naming::digest(&self.work)?;
        let revision = crate::file_guard::revision(&self.work)?;
        queue::commit(tx)?;
        let mut temp =
            tempfile::TempPath::try_from_path(paths::native_path(&self.work)?.into_owned())?;
        for n in 0..10000 {
            let name = if n == 0 {
                filename.clone()
            } else {
                format!("{} ({n}).mp4", filename.trim_end_matches(".mp4"))
            };
            let target = self.root.join(&name);
            match temp.persist_noclobber(paths::native_path(&target)?) {
                Ok(()) => {
                    let receipt = Receipt {
                        key: key.text(),
                        clip,
                        name,
                        sha256,
                        length,
                        copied: true,
                        saved: chrono::Utc::now().timestamp_millis(),
                    };
                    self.record(&receipt, Some(&revision))?;
                    return Ok(target);
                }
                Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => temp = e.path,
                Err(e) => return Err(e.error.into()),
            }
        }
        anyhow::bail!("motion.collision")
    }
}

pub(super) fn discard(key: &Key) -> Result<()> {
    let settings = preferences::load()?;
    let dest = Destination::open(key, &settings)?;
    clean(&dest.work)
}
pub(super) fn clean(work: &Path) -> Result<()> {
    for file in [
        work.to_path_buf(),
        work.with_extension("part"),
        work.with_extension("resume"),
    ] {
        match fs::remove_file(file) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keys_cannot_target_other_resources() {
        for s in [
            "motion:1:mhd:lake",
            "motion:1:gif:lake",
            "motion:1:4k:../a",
            "motion:0:hd:b",
            "motion:1:hd:lake:x",
            "motion:1:hd:http://other",
            "motion:01:4k:lake",
        ] {
            assert!(Key::parse(s).is_err(), "{s}");
        }
        let key = Key::parse("motion:7286:4k:starlit-landscape").unwrap();
        assert_eq!(key.url(), "https://motionbgs.com/dl/4k/7286/");
    }
}
