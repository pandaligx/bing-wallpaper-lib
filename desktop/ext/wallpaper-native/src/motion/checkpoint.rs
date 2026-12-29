//! Persist byte counts, never trusted offsets. Recreate the engine's
//! segment plan from the freshly probed length on every resume.
use super::{catalog, files, probe::Identity};
use crate::paths;
use anyhow::{Result, ensure};
use gosh_dl::{Segment, SegmentState, SegmentedDownload};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read, Seek, SeekFrom},
    path::Path,
};

const MAX_RECORD: usize = 32 * 1024;
#[derive(Serialize, Deserialize)]
struct Checkpoint {
    version: u8,
    source: Identity,
    chunks: Vec<(u64, String)>,
}

fn checksum(input: &mut fs::File, segment: &Segment) -> Result<String> {
    if segment.downloaded == 0 {
        return Ok(String::new());
    }
    input.seek(SeekFrom::Start(segment.start))?;
    let mut digest = Sha256::new();
    let n = io::copy(&mut input.take(segment.downloaded), &mut digest)?;
    ensure!(n == segment.downloaded, "motion.truncated");
    Ok(format!("{digest:x}", digest = digest.finalize()))
}

pub(super) fn save(work: &Path, source: Identity, segments: Vec<Segment>) -> Result<()> {
    let part = work.with_extension("part");
    if !part.try_exists()? {
        return Ok(());
    }
    ensure!(part.symlink_metadata()?.is_file(), "motion.folder");
    let mut input = fs::OpenOptions::new().read(true).write(true).open(part)?;
    input.sync_data()?;
    let chunks = segments
        .iter()
        .map(|s| checksum(&mut input, s).map(|d| (s.downloaded, d)))
        .collect::<Result<_>>()?;
    let data = serde_json::to_vec(&Checkpoint {
        version: 1,
        source,
        chunks,
    })?;
    paths::write_atomic(&work.with_extension("resume"), &data)
}

pub(super) fn restore(
    work: &Path,
    source: &Identity,
    engine: &mut SegmentedDownload,
) -> Result<u64> {
    let saved = work.with_extension("resume");
    let part = work.with_extension("part");
    let state = catalog::read(&saved, MAX_RECORD)
        .and_then(|s| serde_json::from_slice::<Checkpoint>(&s).ok());
    let mut plan = engine.segments().to_vec();
    let Some(record) = state.filter(|r| {
        r.version == 1
            && &r.source == source
            && r.chunks.len() == plan.len()
            && part
                .symlink_metadata()
                .is_ok_and(|m| m.is_file() && m.len() == source.length)
    }) else {
        files::clean(work)?;
        return Ok(0);
    };
    let mut file = fs::File::open(&part)?;
    let mut restored = 0;
    for (segment, (count, hash)) in plan.iter_mut().zip(record.chunks) {
        if count == 0 || count > segment.size() {
            continue;
        }
        segment.downloaded = count;
        if checksum(&mut file, segment)? != hash {
            // One damaged chunk must not invalidate every good chunk.
            segment.downloaded = 0;
            continue;
        }
        restored += count;
        segment.state = if count == segment.size() {
            SegmentState::Completed
        } else {
            SegmentState::Downloading
        };
    }
    if work.try_exists()? {
        fs::remove_file(work)?;
    }
    engine.restore_segments(plan);
    Ok(restored)
}
