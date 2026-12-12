//! Optional, user-owned ZIP of original JPEGs. Read a single stored entry by
//! its content ID. Never extract names or trust paths supplied by the archive.
use crate::{paths, spotlight, spotlight_media};
use std::{
    fs::{self, File},
    io::{BufReader, Read},
    path::{Path, PathBuf},
    sync::Mutex,
    time::SystemTime,
};
use zip::{CompressionMethod, ZipArchive};

const NAME: &str = "Spotlight-Originals.zip";
struct Pack {
    path: PathBuf,
    modified: SystemTime,
    len: u64,
    archive: ZipArchive<BufReader<File>>,
}

impl Pack {
    fn read(slot: &mut Option<Self>, file: &Path, id: &str) -> Option<Vec<u8>> {
        let meta = fs::symlink_metadata(file).ok()?;
        if !meta.is_file() || meta.len() > 16 << 30 {
            return None;
        }
        let modified = meta.modified().ok()?;
        if !slot
            .as_ref()
            .is_some_and(|p| p.path == file && p.modified == modified && p.len == meta.len())
        {
            let archive = ZipArchive::new(BufReader::new(File::open(file).ok()?)).ok()?;
            if archive.len() > 50_000 {
                return None;
            }
            *slot = Some(Self {
                path: file.to_owned(),
                modified,
                len: meta.len(),
                archive,
            });
        }
        let mut input = slot.as_mut()?.archive.by_name(&format!("{id}.jpg")).ok()?;
        let len = input.size();
        if input.compression() != CompressionMethod::Stored
            || !input.is_file()
            || input.compressed_size() != len
            || !(4..=spotlight_media::MAX_IMAGE).contains(&len)
        {
            return None;
        }
        let mut bytes = Vec::with_capacity(len as usize);
        (&mut input).take(len + 1).read_to_end(&mut bytes).ok()?;
        (bytes.len() as u64 == len).then_some(bytes)
    }
}

fn portable() -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    if let Some(path) = std::env::var_os("APPIMAGE").map(PathBuf::from)
        && path.is_absolute()
    {
        return Some(path.with_file_name(NAME));
    }
    std::env::current_exe().ok().map(|p| p.with_file_name(NAME))
}

// Cache the central directory only. If a ZIP appears after the first request,
// gets replaced, or disappears while the window is open, the next lookup will
// pick that up. All local and remote sources use the original SHA-256.
pub fn original(id: &str) -> Option<Vec<u8>> {
    static PORTABLE: Mutex<Option<Pack>> = Mutex::new(None);
    static PROFILE: Mutex<Option<Pack>> = Mutex::new(None);
    if !spotlight::valid_id(id) {
        return None;
    }
    let local = paths::app_data_dir().ok().map(|p| p.join(NAME));
    for (candidate, store) in [(portable(), &PORTABLE), (local, &PROFILE)] {
        if let Some(file) = candidate {
            let bytes = Pack::read(&mut *store.lock().ok()?, &file, id);
            if let Some(data) = bytes.filter(|b| spotlight_media::verified(b, id)) {
                return Some(data);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::io::Write;
    use zip::{ZipWriter, write::SimpleFileOptions};

    #[test]
    fn lazy_pack_never_extracts_and_rejects_mislabeled_content() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(NAME);
        let mut slot = None;
        let data = b"\xff\xd8content\xff\xd9";
        let id = format!("spotlight-{:x}", Sha256::digest(data));
        assert!(Pack::read(&mut slot, &path, &id).is_none());
        fs::write(&path, "invalid central directory").unwrap();
        assert!(Pack::read(&mut slot, &path, &id).is_none());
        let wrong = format!("spotlight-{}", "f".repeat(64));
        let mut zip = ZipWriter::new(File::create(&path).unwrap());
        for file in [
            &format!("{id}.jpg"),
            &format!("{wrong}.jpg"),
            &"../unrelated.jpg".to_string(),
        ] {
            zip.start_file(
                file.as_str(),
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
            )
            .unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
        let read = Pack::read(&mut slot, &path, &id).unwrap();
        assert!(spotlight_media::verified(&read, &id));
        let read = Pack::read(&mut slot, &path, &wrong).unwrap();
        assert!(!spotlight_media::verified(&read, &wrong));
        assert!(Pack::read(&mut slot, &path, "missing").is_none());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
