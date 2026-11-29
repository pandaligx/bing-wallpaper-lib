//! 构建脚本：在 Windows 目标上为最终 exe 嵌入应用图标（`ico/icon.ico`）。
//!
//! 注意：这里只嵌入图标资源，**不**嵌入 Windows Manifest —— 管理员权限提权改为在
//! `src/elevate.rs` 中运行时处理（详见 AGENTS.md §5），以避免与 `gpui` 自身通过
//! `windows-manifest` feature 内嵌的清单资源在链接期发生资源冲突。

fn main() {
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os == "windows" {
        println!("cargo:rerun-if-changed=ico/icon.rc");
        println!("cargo:rerun-if-changed=ico/icon.ico");
        let resource = if std::env::var_os("CARGO_FEATURE_LEGACY_MANUAL_MIGRATION").is_some() {
            let template = "desktop/legacy-update-guide/guide.rc";
            println!("cargo:rerun-if-changed={template}");
            let icon = std::fs::canonicalize("ico/icon.ico").expect("app icon");
            let icon = icon
                .to_string_lossy()
                .trim_start_matches(r"\\?\")
                .replace('\\', "/");
            let rc = std::fs::read_to_string(template)
                .expect("guide dialog template")
                .replace("@ICON@", &icon);
            let file = std::path::PathBuf::from(
                std::env::var_os("OUT_DIR").expect("Cargo output directory"),
            )
            .join("guide.rc");
            std::fs::write(&file, rc).expect("write native resources");
            file
        } else {
            "ico/icon.rc".into()
        };
        embed_resource::compile(resource, embed_resource::NONE)
            .manifest_optional()
            .unwrap();
    }
}
