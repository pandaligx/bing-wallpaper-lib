//! Never replace history that the UI could not read. Keep corrupt bytes
//! separately before allowing the download center to start a fresh queue.
use anyhow::{Context, Result, ensure};
use serde::de::IgnoredAny;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

const MAX_BYTES: usize = 32 * 1024 * 1024;
const NAME: &str = "download-history.json";

fn read_limited(path: &Path) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= MAX_BYTES, "下载历史过大");
    Ok(bytes)
}

fn preserve(dir: &Path, bytes: &[u8]) -> Result<PathBuf> {
    let path = dir.join(format!("download-history-{:x}.bak", Sha256::digest(bytes)));
    if !path.try_exists()? {
        let mut temp = tempfile::NamedTempFile::new_in(crate::paths::native_path(dir)?)?;
        temp.write_all(bytes)?;
        temp.as_file().sync_all()?;
        match temp.persist_noclobber(crate::paths::native_path(&path)?) {
            Ok(_) => return Ok(path),
            Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.error.into()),
        }
    }
    ensure!(
        fs::symlink_metadata(&path)?.is_file() && read_limited(&path)? == bytes,
        "下载历史备份已更改"
    );
    Ok(path)
}

pub(super) fn read(dir: &Path) -> Result<(String, Option<PathBuf>)> {
    let path = dir.join(NAME);
    if !path.try_exists()? {
        return Ok(("[]".to_owned(), None));
    }
    let bytes = read_limited(&path)?;
    let payload = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes);
    // Check only the envelope without materializing a second list of jobs.
    // The UI validates individual rows, preserving usable neighbors.
    if let Ok(text) = std::str::from_utf8(payload)
        && serde_json::from_str::<Vec<IgnoredAny>>(text).is_ok()
    {
        return Ok((text.to_owned(), None));
    }
    let backup = preserve(dir, &bytes).context("无法保留原下载历史")?;
    Ok(("[]".to_owned(), Some(backup)))
}

pub(super) fn save(dir: &Path, rows: &str) -> Result<()> {
    ensure!(rows.len() <= MAX_BYTES, "下载历史过大");
    crate::paths::write_atomic(&dir.join(NAME), rows.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_history_has_one_exact_recovery_copy_before_the_next_save() -> Result<()> {
        for corrupt in [
            b"[{\"date\":\"2026-12".as_slice(),
            b"\xff\xfe",
            b"null",
            b"{}",
            b"",
        ] {
            let dir = tempfile::tempdir()?;
            let root = dir.path();
            let original = root.join(NAME);
            assert_eq!(read(root)?, ("[]".to_string(), None));
            fs::write(&original, corrupt)?;
            let (rows, saved) = read(root)?;
            assert_eq!(rows, "[]");
            let saved = saved.expect("original bytes must be recoverable");
            assert_eq!(fs::read(&saved)?, corrupt);
            assert_eq!(fs::read(&original)?, corrupt);
            assert_eq!(read(root)?.1.as_ref(), Some(&saved));
            assert_eq!(fs::read_dir(root)?.count(), 2);
            save(root, r#"[{"state":"Pause"}]"#)?;
            assert_eq!(fs::read(&saved)?, corrupt);
            assert!(read(root)?.1.is_none());
        }
        Ok(())
    }

    #[test]
    fn a_different_backup_or_a_persistent_read_error_blocks_replacement() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let original = root.join(NAME);
        fs::write(&original, b"broken")?;
        let backup = read(root)?.1.unwrap();
        fs::write(&backup, b"unrelated")?;
        assert!(read(root).is_err());
        assert_eq!(fs::read(&backup)?, b"unrelated");
        assert_eq!(fs::read(&original)?, b"broken");
        fs::remove_file(&original)?;
        fs::create_dir(&original)?;
        assert!(read(root).is_err());
        Ok(())
    }

    #[test]
    fn bom_and_bad_rows_do_not_hide_valid_neighbors() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let body = r#"[null,{"date":"2026-12-29","state":"Done"}]"#;
        fs::write(dir.path().join(NAME), format!("\u{feff}{body}"))?;
        assert_eq!(read(dir.path())?, (body.to_owned(), None));
        assert_eq!(fs::read_dir(dir.path())?.count(), 1);
        Ok(())
    }
}
