use std::{env, fs, path::PathBuf};

fn main() {
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo output directory"));
    let screenshot = "../../docs/screenshots/0.3.0/home-en.webp";
    let icon = "../../ico/icon.ico";
    for input in [screenshot, icon, "guide.rc", "guide.manifest"] {
        println!("cargo:rerun-if-changed={input}");
    }
    if env::var("PROFILE").as_deref() == Ok("release") {
        assert!(
            env::var("CARGO_CFG_TARGET_FEATURE")
                .expect("target features")
                .split(',')
                .any(|feature| feature == "crt-static"),
            "build the guide with a static CRT"
        );
    }
    // A native bitmap also satisfies 0.2.37's 1 MiB executable-size check.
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
    let resource_path = |path: &std::path::Path| {
        fs::canonicalize(path)
            .expect("resource file")
            .display()
            .to_string()
            .trim_start_matches(r"\\?\")
            .replace('\\', "/")
    };
    let rc = fs::read_to_string("guide.rc")
        .expect("dialog template")
        .replace("@ICON@", &resource_path(icon.as_ref()))
        .replace("@MANIFEST@", &resource_path("guide.manifest".as_ref()));
    let output = out.join("guide.rc");
    fs::write(&output, rc).expect("write dialog resource");
    embed_resource::compile(output, embed_resource::NONE)
        .manifest_required()
        .expect("compile Windows dialog resource");
}
