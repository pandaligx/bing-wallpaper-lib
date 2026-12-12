use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    env, fs,
    path::{Path, PathBuf},
};

// Flatten the archive's immutable WebP pages once at build time. A sorted
// directory makes every poster available without opening a file or expanding
// the entire catalogue into memory during a fling.
fn bundle_posters(out: &Path, pages: BTreeSet<String>) {
    let mut tiles = BTreeMap::new();
    for key in pages {
        let path = format!("../../../assets/data/spotlight-cards/{key}.tiny");
        println!("cargo:rerun-if-changed={path}");
        let page =
            fs::read(&path).expect("missing Spotlight posters, run scripts/spotlight_cards.py");
        assert!(page.len() > 36 && page.starts_with(b"SPT1"), "{path}");
        let mut hash = Sha256::new();
        let key_bytes: Vec<_> = (0..64)
            .step_by(2)
            .map(|i| u8::from_str_radix(&key[i..i + 2], 16).unwrap())
            .collect();
        hash.update(key_bytes);
        hash.update(&page[36..]);
        assert_eq!(hash.finalize()[..], page[4..36], "{path}");
        let mut tail = &page[36..];
        while !tail.is_empty() {
            let id: [u8; 32] = tail[..32].try_into().unwrap();
            let len = u32::from_le_bytes(tail[32..36].try_into().unwrap()) as usize;
            assert!(
                (12..=96 * 1024).contains(&len) && len <= tail.len() - 36,
                "{path}"
            );
            let tile = &tail[36..36 + len];
            assert!(
                tile.starts_with(b"RIFF") && &tile[8..12] == b"WEBP",
                "{path}"
            );
            tiles.insert(id, tile.to_vec());
            tail = &tail[36 + len..];
        }
    }
    // Some storage nodes stream chunked responses. Each verified JPEG length
    // is a progress hint keyed by the same immutable SHA-256 as its poster.
    let mut lengths = BTreeMap::new();
    for line in include_str!("spotlight-bytes.tsv").lines() {
        let (hex, length) = line.split_once('\t').expect("Spotlight digest and length");
        assert_eq!(hex.len(), 64);
        let id: [u8; 32] = std::array::from_fn(|n| {
            u8::from_str_radix(&hex[2 * n..2 * n + 2], 16).expect("JPEG SHA-256")
        });
        let size: u32 = length.parse().expect("JPEG byte length");
        assert!((1..=(32 << 20)).contains(&size));
        assert!(lengths.insert(id, size).is_none(), "duplicate JPEG length");
    }
    let mut directory = Vec::with_capacity(tiles.len() * 44);
    let mut payload = Vec::new();
    for (id, bytes) in tiles {
        directory.extend(id);
        directory.extend(u32::try_from(payload.len()).unwrap().to_le_bytes());
        directory.extend(u32::try_from(bytes.len()).unwrap().to_le_bytes());
        directory.extend(lengths.get(&id).copied().unwrap_or_default().to_le_bytes());
        payload.extend(bytes);
    }
    fs::write(out.join("spotlight-posters.idx"), directory).unwrap();
    fs::write(out.join("spotlight-posters.webp"), payload).unwrap();
}

fn main() {
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let mut front_page = Vec::new();
    let mut pages = BTreeSet::new();
    for file in [
        "zxyongyo-bing-wallpaper.json",
        "windows-spotlight.json",
        "windows-spotlight-history.json",
        "windows-spotlight-history-2024.json",
        "windows-spotlight-supplement.json",
    ] {
        let path = format!("../../../assets/data/{file}");
        println!("cargo:rerun-if-changed={path}");
        let bytes = fs::read(&path).expect("read bundled archive");
        let data: serde_json::Value = serde_json::from_slice(&bytes).expect("valid archive JSON");
        assert!(
            data["images"].as_array().is_some_and(|a| !a.is_empty()),
            "{file}"
        );
        assert!(bytes.len() <= 32 * 1024 * 1024);
        if file == "windows-spotlight-supplement.json" {
            let mut links = BTreeSet::<[u8; 32]>::new();
            for row in data["images"].as_array().unwrap() {
                for field in ["url", "capture"] {
                    let url = row[field].as_str().expect("missing source");
                    assert!(url.starts_with("https://") && url.is_ascii());
                    links.insert(Sha256::digest(url.as_bytes()).into());
                }
            }
            fs::write(
                out.join("spotlight-links.idx"),
                links.into_iter().flatten().collect::<Vec<u8>>(),
            )
            .unwrap();
        }
        if file.starts_with("windows-spotlight") {
            for row in data["images"].as_array().unwrap() {
                if let Some(key) = row["card"].as_str() {
                    assert!(key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()));
                    pages.insert(key.to_owned());
                }
            }
        }
        // Keep the first JPEG page for a sharper offline carousel.
        if file == "windows-spotlight.json"
            && let Some(key) = data["images"][0]["card"].as_str()
            && key.len() == 64
            && key.bytes().all(|b| b.is_ascii_hexdigit())
        {
            let page = format!("../../../assets/data/spotlight-cards/{key}.bin");
            println!("cargo:rerun-if-changed={page}");
            if let Ok(bytes) = fs::read(&page)
                && bytes.len() <= 640 * 1024
            {
                front_page = bytes;
            }
        }
        let compressed = miniz_oxide::deflate::compress_to_vec_zlib(&bytes, 9);
        fs::write(out.join(format!("{file}.z")), compressed).unwrap();
    }
    bundle_posters(&out, pages);
    fs::write(out.join("spotlight-cover.bin"), front_page).unwrap();
}
