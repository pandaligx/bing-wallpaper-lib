use std::{env, fs, path::PathBuf};

fn main() {
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let mut front_page = Vec::new();
    for file in [
        "zxyongyo-bing-wallpaper.json",
        "windows-spotlight.json",
        "windows-spotlight-history.json",
        "windows-spotlight-history-2024.json",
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
        // Bundle only the first page. All other pages are immutable, fetched on demand.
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
    fs::write(out.join("spotlight-cover.bin"), front_page).unwrap();
}
