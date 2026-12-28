//! Bounded ISO BMFF inspection. Do not load mdat into memory or infer
//! resolution from a filename, parent page or HTTP Content-Type.
use anyhow::{Context, Result, ensure};
use std::{
    fs::File,
    io::{Cursor, Read, Seek, SeekFrom},
    path::Path,
};

pub(super) const MAX_VIDEO: u64 = 1024 * 1024 * 1024;
pub(super) const MAX_PREVIEW: usize = 64 * 1024 * 1024;
const MAX_INDEX: u64 = 16 * 1024 * 1024;
const INVALID: &str = "motion.invalidVideo";

#[derive(Debug, Clone)]
pub(super) struct Video {
    pub width: u32,
    pub height: u32,
    pub codec: [u8; 4],
}

fn header<R: Read>(input: &mut R, left: u64) -> Result<([u8; 4], u64, u64)> {
    ensure!(left >= 8, INVALID);
    let mut raw = [0u8; 8];
    input.read_exact(&mut raw)?;
    let kind = raw[4..8].try_into()?;
    let (size, prefix) = match u32::from_be_bytes(raw[..4].try_into()?) {
        0 => (left, 8),
        1 => {
            input.read_exact(&mut raw)?;
            (u64::from_be_bytes(raw), 16)
        }
        n => (u64::from(n), 8),
    };
    ensure!(prefix <= size && size <= left, INVALID);
    Ok((kind, prefix, size))
}

fn walk<'a>(mut data: &'a [u8], wanted: &[u8; 4]) -> Result<Vec<&'a [u8]>> {
    let mut found = Vec::new();
    while !data.is_empty() {
        let (kind, prefix, size) = header(&mut Cursor::new(data), data.len() as u64)?;
        if &kind == wanted {
            ensure!(found.len() < 128, INVALID);
            found.push(&data[prefix as usize..size as usize]);
        }
        data = &data[size as usize..];
    }
    Ok(found)
}
fn child<'a>(data: &'a [u8], wanted: &[u8; 4]) -> Result<&'a [u8]> {
    walk(data, wanted)?.first().copied().context(INVALID)
}

fn track(index: &[u8]) -> Result<Video> {
    for trak in walk(index, b"trak")? {
        let mdia = child(trak, b"mdia")?;
        let kind = child(mdia, b"hdlr")?.get(8..12).context(INVALID)?;
        if kind != b"vide" {
            continue;
        }
        let stbl = child(child(mdia, b"minf")?, b"stbl")?;
        let descriptions = child(stbl, b"stsd")?.get(8..).context(INVALID)?;
        let (codec, prefix, size) =
            header(&mut Cursor::new(descriptions), descriptions.len() as u64)?;
        let entry = &descriptions[prefix as usize..size as usize];
        ensure!(
            entry.len() >= 28 && !matches!(&codec, b"encv" | b"gif " | b"GIF "),
            INVALID
        );
        let width = u32::from(u16::from_be_bytes([entry[24], entry[25]]));
        let height = u32::from(u16::from_be_bytes([entry[26], entry[27]]));
        ensure!(super::site::landscape(width, height), INVALID);
        return Ok(Video {
            width,
            height,
            codec,
        });
    }
    anyhow::bail!(INVALID)
}
fn inspect<R: Read + Seek>(mut input: R, size: u64) -> Result<Video> {
    ensure!((32..=MAX_VIDEO).contains(&size), INVALID);
    let mut cursor = 0;
    let mut index = None;
    let mut payload = false;
    let mut count = 0;
    while cursor < size {
        ensure!(count < 4096, INVALID);
        input.seek(SeekFrom::Start(cursor))?;
        let (kind, prefix, length) = header(&mut input, size - cursor)?;
        ensure!(cursor != 0 || &kind == b"ftyp", INVALID);
        match &kind {
            b"moov" => {
                ensure!(index.is_none() && length <= MAX_INDEX, INVALID);
                let mut raw = vec![0; (length - prefix) as usize];
                input.read_exact(&mut raw)?;
                index = Some(track(&raw)?);
            }
            b"mdat" if length > prefix => payload = true,
            _ => {}
        }
        count += 1;
        cursor += length;
    }
    ensure!(payload, INVALID);
    index.context(INVALID)
}
pub(super) fn file(path: &Path) -> Result<Video> {
    let meta = path.symlink_metadata()?;
    ensure!(meta.is_file(), INVALID);
    inspect(File::open(path)?, meta.len())
}
#[cfg(test)]
pub(super) fn preview(data: &[u8]) -> Result<Video> {
    ensure!(data.len() <= MAX_PREVIEW, INVALID);
    inspect(Cursor::new(data), data.len() as u64)
}

#[cfg(test)]
pub(super) fn sample(payload: usize) -> Vec<u8> {
    fn block(name: &[u8; 4], data: &[u8]) -> Vec<u8> {
        [&((data.len() as u32 + 8).to_be_bytes())[..], name, data].concat()
    }
    let mut descriptor = vec![0; 28];
    descriptor[24..].copy_from_slice(&[7, 128, 4, 56]);
    let stsd = block(
        b"stsd",
        &[vec![0, 0, 0, 0, 0, 0, 0, 1], block(b"avc1", &descriptor)].concat(),
    );
    let mdia = block(
        b"mdia",
        &[
            block(b"hdlr", b"00000000vide"),
            block(b"minf", &block(b"stbl", &stsd)),
        ]
        .concat(),
    );
    [
        block(b"ftyp", b"isom0000"),
        block(b"moov", &block(b"trak", &mdia)),
        block(b"mdat", &vec![13; payload]),
    ]
    .concat()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checks_the_video_track_even_if_the_site_claims_desktop() {
        let mut data = sample(2048);
        let offset = data.windows(4).position(|v| v == b"avc1").unwrap();
        data[offset + 28..offset + 32].copy_from_slice(&[4, 56, 7, 128]);
        assert!(preview(&data).is_err());
        data[offset + 28..offset + 32].copy_from_slice(&[7, 128, 4, 56]);
        data[offset..offset + 4].copy_from_slice(b"gif ");
        assert!(preview(&data).is_err());
    }
    #[test]
    fn inspects_video_without_decoding_payload() {
        let v = sample(8000);
        let info = preview(&v).unwrap();
        assert_eq!(
            (info.width, info.height, info.codec),
            (1920, 1080, *b"avc1")
        );
        for n in 0..250 {
            assert!(preview(&v[..n]).is_err())
        }
        assert!(preview(&v[..v.len() - 1]).is_err());
        let mut bad = v;
        bad[..4].copy_from_slice(&[0, 0, 0, 1]);
        bad[8..16].fill(255);
        assert!(preview(&bad).is_err());
    }
}
