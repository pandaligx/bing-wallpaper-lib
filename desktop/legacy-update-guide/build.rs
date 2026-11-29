use std::{env, fs, path::PathBuf};

fn main() {
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo output directory"));
    let screenshot = "../../docs/screenshots/0.3.0/home-en.webp";
    println!("cargo:rerun-if-changed={screenshot}");
    if env::var("PROFILE").as_deref() == Ok("release") {
        assert!(
            env::var("CARGO_CFG_TARGET_FEATURE")
                .expect("target features")
                .split(',')
                .any(|feature| feature == "crt-static"),
            "build the guide with a static CRT"
        );
    }
    let mut gallery = image::open(screenshot)
        .expect("release screenshot")
        .resize(840, 600, image::imageops::FilterType::Lanczos3)
        .into_rgba8();
    for pixel in gallery.pixels_mut() {
        pixel.0.swap(0, 2); // BI_RGB on Windows uses blue, green, red, unused.
    }
    fs::write(out.join("gallery.bgra"), gallery.as_raw()).expect("write dialog bitmap");
    fs::write(
        out.join("gallery_size.rs"),
        format!("({}, {})", gallery.width(), gallery.height()),
    )
    .expect("write bitmap dimensions");
}
