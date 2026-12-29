use std::{env, fs, path::PathBuf};

fn main() {
    // Test binaries and the installed GUI must share Explorer child-window semantics.
    if std::env::var("TARGET").is_ok_and(|v| v.ends_with("windows-msvc")) {
        let manifest =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("compatibility.manifest");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    }
    // The N editions can run the regular gallery without the optional Media
    // Feature Pack. The video bridge checks the runtime before mounting Video.
    println!("cargo:rustc-link-lib=delayimp");
    println!("cargo:rustc-link-arg=/DELAYLOAD:mfplat.dll");
    let icon = fs::canonicalize("../../ico/icon.ico").expect("workspace icon");
    let version = env!("CARGO_PKG_VERSION");
    let manifest: serde_json::Value =
        serde_json::from_slice(&fs::read("../nsh.json").expect("read NSH manifest"))
            .expect("valid NSH manifest");
    let build = manifest["build"]
        .as_u64()
        .and_then(|n| u16::try_from(n).ok())
        .expect("Windows build number must fit a version component");
    if env::var("PROFILE").as_deref() == Ok("release") {
        assert!(
            env::var("CARGO_CFG_TARGET_FEATURE")
                .unwrap_or_default()
                .split(',')
                .any(|f| f == "crt-static"),
            "The portable Windows executable requires a statically linked CRT"
        );
    }
    let resource = fs::read_to_string("../../ico/icon.rc")
        .expect("workspace resource template")
        .replace(
            "\"icon.ico\"",
            &format!(
                "\"{}\"",
                icon.display()
                    .to_string()
                    .trim_start_matches(r"\\?\")
                    .replace('\\', "/")
            ),
        )
        .replace(
            "0,2,37,0",
            &format!("{},{build}", version.replace('.', ",")),
        )
        .replace("\"bing-wallpaper-lib\"", "\"BingWallpaperLib\"")
        .replace("\"必应每日壁纸库.exe\"", "\"BingWallpaperLib.exe\"")
        .replace("0.2.37.0", &format!("{version}.{build}"));
    let rc = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo output directory")).join("app.rc");
    fs::write(&rc, resource).expect("write versioned Windows resource");
    println!("cargo:rerun-if-changed=../nsh.json");
    println!("cargo:rerun-if-changed=../../ico/icon.rc");
    println!("cargo:rerun-if-changed=../../ico/icon.ico");
    embed_resource::compile(rc, embed_resource::NONE)
        .manifest_optional()
        .expect("compile Windows resources");
}
