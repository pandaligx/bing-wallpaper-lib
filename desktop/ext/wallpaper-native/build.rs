use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    env, fs,
    path::{Path, PathBuf},
};

// Flatten the archive's immutable WebP pages once at build time. A sorted
// directory makes every poster available without opening a file or expanding
// the entire catalogue into memory during a fling.
fn digest(hex: &str) -> [u8; 32] {
    assert_eq!(hex.len(), 64);
    assert!(
        hex.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    );
    std::array::from_fn(|i| u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).unwrap())
}

fn bundle_posters(out: &Path, index: &BTreeMap<[u8; 32], String>) {
    let pages: BTreeSet<_> = index.values().collect();
    let mut tiles = BTreeMap::new();
    for key in pages {
        let path = format!("../../../assets/data/spotlight-cards/{key}.tiny");
        println!("cargo:rerun-if-changed={path}");
        let page =
            fs::read(&path).expect("missing Spotlight posters, run scripts/spotlight_cards.py");
        assert!(page.len() > 36 && page.starts_with(b"SPT1"), "{path}");
        let mut hash = Sha256::new();
        hash.update(digest(key));
        hash.update(&page[36..]);
        assert_eq!(hash.finalize()[..], page[4..36], "{path}");
        let mut tail = &page[36..];
        while !tail.is_empty() {
            assert!(tail.len() >= 36, "truncated poster: {path}");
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
            assert_eq!(
                index.get(&id),
                Some(key),
                "stale or misplaced poster: {path}"
            );
            assert!(
                tiles.insert(id, tile.to_vec()).is_none(),
                "repeated poster: {path}"
            );
            tail = &tail[36 + len..];
        }
    }
    // Some storage nodes stream chunked responses. Each verified JPEG length
    // is a progress hint keyed by the same immutable SHA-256 as its poster.
    let mut lengths = BTreeMap::new();
    for line in include_str!("spotlight-bytes.tsv").lines() {
        let (hex, length) = line.split_once('\t').expect("Spotlight digest and length");
        let id = digest(hex);
        let size: u32 = length.parse().expect("JPEG byte length");
        assert!((1..=(32 << 20)).contains(&size));
        assert!(lengths.insert(id, size).is_none(), "duplicate JPEG length");
    }
    assert!(index.keys().eq(tiles.keys()), "missing Spotlight poster");
    assert!(
        index.keys().eq(lengths.keys()),
        "incomplete or stale spotlight-bytes.tsv"
    );
    let mut directory = Vec::with_capacity(tiles.len() * 44);
    let mut payload = Vec::new();
    for (id, bytes) in tiles {
        directory.extend(id);
        directory.extend(u32::try_from(payload.len()).unwrap().to_le_bytes());
        directory.extend(u32::try_from(bytes.len()).unwrap().to_le_bytes());
        directory.extend(lengths[&id].to_le_bytes());
        payload.extend(bytes);
    }
    fs::write(out.join("spotlight-posters.idx"), directory).unwrap();
    fs::write(out.join("spotlight-posters.webp"), payload).unwrap();
}

// Only the three local UI assets are embedded. Development and headless NSH
// builds also work without node. The release scripts require a fresh UI build.
fn embed_surface(out: &Path) {
    let names = ["index.html", "surface.js", "surface.css"];
    println!("cargo:rerun-if-changed=.glass");
    let present = names
        .iter()
        .all(|name| Path::new(".glass").join(name).is_file());
    println!("cargo:rerun-if-env-changed=BING_WALLPAPER_REQUIRE_GLASS");
    assert!(
        present || env::var_os("BING_WALLPAPER_REQUIRE_GLASS").is_none(),
        "Missing desktop UI. Run pnpm -C glass run build before packaging."
    );
    for name in names {
        let bytes = if present {
            let path = Path::new(".glass").join(name);
            println!("cargo:rerun-if-changed={}", path.display());
            let bytes = fs::read(&path).expect("read glass surface");
            assert!(!bytes.is_empty(), "empty glass asset: {name}");
            miniz_oxide::deflate::compress_to_vec_zlib(&bytes, 8)
        } else {
            Vec::new()
        };
        fs::write(out.join(name), bytes).unwrap();
    }
}

fn main() {
    // Test binaries and the installed GUI must share Explorer child-window semantics.
    if std::env::var("TARGET").is_ok_and(|v| v.ends_with("windows-msvc")) {
        let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../windows/compatibility.manifest");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    }
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    embed_surface(&out);
    let mut front_page = Vec::new();
    let mut index = BTreeMap::new();
    for file in [
        "zxyongyo-bing-wallpaper.json",
        "windows-spotlight.json",
        "windows-spotlight-history.json",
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
        if file.starts_with("windows-spotlight") {
            for row in data["images"].as_array().unwrap() {
                let w = row["width"].as_u64().expect("Spotlight width");
                let h = row["height"].as_u64().expect("Spotlight height");
                assert!(
                    w >= 3840 && h >= 2160 && w > h && w.saturating_mul(h) <= 64_000_000,
                    "{file}"
                );
                let id = digest(
                    row["id"]
                        .as_str()
                        .and_then(|v| v.strip_prefix("spotlight-"))
                        .expect("Spotlight image ID"),
                );
                let key = row["card"]
                    .as_str()
                    .expect("missing Spotlight thumbnail reference");
                digest(key);
                // The same photograph can be rediscovered in a second source.
                // Two distinct images on one day must always retain separate IDs.
                if let Some(previous) = index.insert(id, key.to_owned()) {
                    assert_eq!(previous, key, "inconsistent poster for duplicate photo");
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
    bundle_posters(&out, &index);
    fs::write(out.join("spotlight-cover.bin"), front_page).unwrap();
}
