//! Select and authenticate a release from the user's selected distribution site.
use crate::region::Source;
use anyhow::{Context, Result, bail, ensure};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use reqwest::{Client, Url, redirect::Policy};
use ring::signature::{ED25519, UnparsedPublicKey};
use semver::Version;
use serde::Deserialize;
use std::time::Duration;

const LIMIT: usize = 2 * 1024 * 1024;
const GITHUB_RELEASES: &str = "https://github.com/pandaligx/bing-wallpaper-lib/releases";
const GITHUB_MANIFEST: &str = "latest/download/signed-release.json";
const GITCODE_RELEASES: &str =
    "https://api.gitcode.com/api/v5/repos/gcw_qWIjmve7/bing-wallpaper-lib/releases?per_page=50";

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<Attachment>,
}

#[derive(Deserialize)]
struct Attachment {
    name: String,
    browser_download_url: String,
}

#[derive(Deserialize)]
struct Envelope {
    payload: String,
    signature: String,
}

#[derive(Deserialize)]
struct Manifest {
    format: u8,
    version: String,
    artifacts: Vec<Artifact>,
    #[serde(default)]
    notes: Notes,
}

#[derive(Default, Deserialize)]
struct Notes {
    #[serde(default)]
    zh: String,
    #[serde(default)]
    en: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Artifact {
    os: String,
    arch: String,
    minimum_system: String,
    filename: String,
    // NSH 0.3.0–0.3.5 require the exact versioned filename. Both names
    // refer to one signed payload, so an older reader can ignore this field.
    #[serde(default)]
    download_name: Option<String>,
    bytes: u64,
    sha256: String,
}

fn version(tag: &str) -> Option<Version> {
    Version::parse(tag.strip_prefix('v').unwrap_or(tag)).ok()
}

pub(crate) fn allowed(source: Source, url: &Url) -> bool {
    let host = url.host_str().unwrap_or("");
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    match source {
        Source::GitHub => {
            host == "github.com"
                || host == "api.github.com"
                || host.ends_with(".githubusercontent.com")
        }
        Source::GitCode => {
            host == "gitcode.com"
                || host.ends_with(".gitcode.com")
                || host == "gitcodeusercontent.com"
                || host.ends_with(".gitcodeusercontent.com")
        }
    }
}

async fn read(client: &Client, source: Source, path: &str) -> Result<Vec<u8>> {
    let url = Url::parse(path)?;
    ensure!(allowed(source, &url), "更新地址与已选地区不匹配");
    let mut response = crate::regional_http::get(client, url).await?;
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(body.len() + chunk.len() <= LIMIT, "发布信息过大");
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

fn authenticate(envelope: &[u8], key: &[u8]) -> Result<(Version, Manifest)> {
    let signed: Envelope = serde_json::from_slice(envelope)?;
    let payload = STANDARD.decode(signed.payload)?;
    let signature = STANDARD.decode(signed.signature)?;
    UnparsedPublicKey::new(&ED25519, key)
        .verify(&payload, &signature)
        .map_err(|_| anyhow::anyhow!("发行清单签名无效"))?;
    let manifest: Manifest = serde_json::from_slice(&payload)?;
    let release = Version::parse(&manifest.version)?;
    ensure!(
        manifest.format == 1 && release.pre.is_empty() && release.build.is_empty(),
        "发行清单版本不匹配"
    );
    Ok((release, manifest))
}

fn verified(envelope: &[u8], key: &[u8], expected: &Version) -> Result<Manifest> {
    let (actual, manifest) = authenticate(envelope, key)?;
    ensure!(&actual == expected, "发行清单版本不匹配");
    Ok(manifest)
}

fn attachment<'a>(release: &'a Release, name: &str) -> Result<&'a str> {
    let mut matches = release.assets.iter().filter(|a| a.name == name);
    let first = matches.next().context("发行附件缺失")?;
    ensure!(matches.next().is_none(), "发行附件名称重复");
    Ok(&first.browser_download_url)
}

fn platform_package() -> Result<(&'static str, &'static str, &'static str)> {
    Ok(match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => ("windows", "x64", "windows-x64.exe"),
        ("linux", "x86_64") => ("linux", "x86_64", "linux-x86_64.AppImage"),
        _ => bail!("当前平台没有更新包"),
    })
}

const WINDOWS_EXE: &str = "BingWallpaperLib.exe";

fn platform_asset<'a>(
    manifest: &'a Manifest,
    expected: &Version,
    (os, arch, suffix): (&str, &str, &str),
) -> Result<(&'a Artifact, &'a str)> {
    let mut candidates = manifest
        .artifacts
        .iter()
        .filter(|a| a.os == os && a.arch == arch);
    let asset = candidates.next().context("清单缺少当前平台")?;
    ensure!(
        candidates.next().is_none()
            && asset.bytes > 0
            && asset.sha256.len() == 64
            && asset.sha256.bytes().all(|b| b.is_ascii_hexdigit()),
        "发行附件元数据无效"
    );
    let versioned = format!("BingWallpaperLib-v{expected}-{suffix}");
    let windows = (os, arch) == ("windows", "x64");
    let name = match asset.download_name.as_deref() {
        Some(WINDOWS_EXE) if windows && asset.filename == versioned => WINDOWS_EXE,
        None if asset.filename == versioned || (windows && asset.filename == WINDOWS_EXE) => {
            &asset.filename
        }
        _ => bail!("发行附件名称无效"),
    };
    Ok((asset, name))
}

pub async fn check(source: Source, download: bool) -> Result<String> {
    match check_release(source, download).await {
        Err(e) if e.is::<crate::regional_http::Limited>() => {
            let limited = e.downcast::<crate::regional_http::Limited>()?;
            Ok(serde_json::json!({"state":"deferred", "retryAt":limited.0, "provider":source.name()}).to_string())
        }
        result => result,
    }
}

// Pin the binary to the authenticated version, even if the publisher
// advances the latest release between checking and downloading.
fn github_download(expected: &Version, filename: &str) -> String {
    format!("{GITHUB_RELEASES}/download/v{expected}/{filename}")
}

async fn check_release(source: Source, download: bool) -> Result<String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(25))
        .user_agent("BingWallpaperLib/0.3")
        .redirect(Policy::custom(move |attempt| {
            if attempt.previous().len() < 8 && allowed(source, attempt.url()) {
                attempt.follow()
            } else {
                attempt.error("更新请求重定向到了未验证的地址")
            }
        }))
        .build()?;
    let current = Version::parse(env!("CARGO_PKG_VERSION"))?;
    let up_to_date = || serde_json::json!({"state":"current","provider":source.name()}).to_string();
    let (bytes, listing) = match source {
        // Public release assets are independent of the shared anonymous REST
        // quota. Only the signed envelope is read through the moving alias.
        Source::GitHub => {
            let url = format!("{GITHUB_RELEASES}/{GITHUB_MANIFEST}");
            (read(&client, source, &url).await?, None)
        }
        Source::GitCode => {
            let releases: Vec<Release> =
                serde_json::from_slice(&read(&client, source, GITCODE_RELEASES).await?)?;
            let candidate = releases
                .into_iter()
                .filter(|r| !r.draft && !r.prerelease)
                .filter_map(|r| version(&r.tag_name).map(|v| (v, r)))
                .filter(|(v, _)| v.pre.is_empty() && v.build.is_empty() && *v > current)
                .max_by(|a, b| a.0.cmp(&b.0));
            let Some((expected, release)) = candidate else {
                return Ok(up_to_date());
            };
            let url = attachment(&release, "signed-release.json")?;
            (read(&client, source, url).await?, Some((expected, release)))
        }
    };
    let key = option_env!("BING_WALLPAPER_UPDATE_PUBLIC_KEY")
        .filter(|s| !s.is_empty())
        .context("此测试构建未配置正式更新公钥")?;
    let (expected, manifest) = authenticate(&bytes, &URL_SAFE_NO_PAD.decode(key)?)?;
    if let Some((tag, _)) = &listing {
        ensure!(tag == &expected, "发行清单版本不匹配");
    }
    if expected <= current {
        return Ok(up_to_date());
    }
    let (asset, filename) = platform_asset(&manifest, &expected, platform_package()?)?;
    let download_url = match listing {
        Some((_, release)) => attachment(&release, filename)?.to_owned(),
        None => github_download(&expected, filename),
    };
    ensure!(
        allowed(source, &Url::parse(&download_url)?),
        "发行附件来自其他地区"
    );
    let notes = match source {
        Source::GitCode => &manifest.notes.zh,
        Source::GitHub => &manifest.notes.en,
    };
    if download {
        use fs2::FileExt;
        let root = crate::paths::app_data_dir()?
            .join("updates")
            .join(source.name())
            .join(expected.to_string());
        std::fs::create_dir_all(&root)?;
        let lock = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(root.join("update.lock"))?;
        lock.try_lock_exclusive().context("更新包正在下载")?;
        let target = root.join(filename);
        crate::paths::write_atomic(&root.join("signed-release.json"), &bytes)?;
        let expected_bytes = asset.bytes;
        let expected_hash = asset.sha256.clone();
        let existing = target.clone();
        let digest = expected_hash.clone();
        if tokio::task::spawn_blocking(move || reuse_staged(&existing, expected_bytes, &digest))
            .await??
        {
            return Ok(
                serde_json::json!({"state":"staged","version":expected.to_string(),"minimum":asset.minimum_system,"bytes":asset.bytes,"notes":notes,"path":target})
                    .to_string(),
            );
        }
        let origin = crate::transfer::probe(&client, &download_url, Some(expected_bytes)).await?;
        let staging = crate::transfer::fetch(&origin, &root, "update.partial").await?;
        let path = tokio::task::spawn_blocking(move || {
            let temporary = tempfile::TempPath::try_from_path(
                crate::paths::native_path(&staging)?.into_owned(),
            )?;
            verify_file(&temporary, expected_bytes, &expected_hash)?;
            temporary.persist_noclobber(crate::paths::native_path(&target)?)?;
            Ok::<_, anyhow::Error>(target)
        })
        .await??;
        return Ok(
            serde_json::json!({"state":"staged","version":expected.to_string(),"minimum":asset.minimum_system,"bytes":asset.bytes,"notes":notes,"path":path})
                .to_string(),
        );
    }
    Ok(serde_json::json!({"state":"available","version":expected.to_string(),"notes":notes,"minimum":asset.minimum_system,"bytes":asset.bytes,"provider":source.name()}).to_string())
}

/// Only the replacement process launched by the update supervisor announces this release.
pub fn installed_notes() -> Result<String> {
    let Some(provider) = std::env::var_os("BING_WALLPAPER_UPDATED_FROM") else {
        return Ok(String::new());
    };
    let name = provider.to_string_lossy();
    ensure!(name == "GitCode" || name == "GitHub", "无效的更新来源");
    let current = Version::parse(env!("CARGO_PKG_VERSION"))?;
    let path = crate::paths::app_data_dir()?
        .join("updates")
        .join(name.as_ref())
        .join(current.to_string())
        .join("signed-release.json");
    let key = option_env!("BING_WALLPAPER_UPDATE_PUBLIC_KEY").context("缺少更新公钥")?;
    let manifest = verified(
        &std::fs::read(&path)
            .with_context(|| format!("读取已安装版本的更新清单 {}", path.display()))?,
        &URL_SAFE_NO_PAD.decode(key)?,
        &current,
    )?;
    let cn = name == "GitCode";
    Ok(serde_json::json!({"version": current.to_string(), "cn": cn,
        "text": if cn { manifest.notes.zh } else { manifest.notes.en }})
    .to_string())
}

/// Copy the staged distribution artifact and authenticate the actual copy on the installation volume.
pub(crate) fn copy_verified(
    source: Source,
    version_text: &str,
    destination: &mut tempfile::NamedTempFile,
) -> Result<()> {
    let expected = Version::parse(version_text)?;
    ensure!(
        expected > Version::parse(env!("CARGO_PKG_VERSION"))? && expected.pre.is_empty(),
        "无效的更新版本"
    );
    let root = crate::paths::app_data_dir()?
        .join("updates")
        .join(source.name())
        .join(expected.to_string());
    let key = option_env!("BING_WALLPAPER_UPDATE_PUBLIC_KEY")
        .filter(|k| !k.is_empty())
        .context("缺少更新公钥")?;
    let manifest_path = root.join("signed-release.json");
    let envelope = std::fs::read(&manifest_path)
        .with_context(|| format!("读取已下载的更新清单 {}", manifest_path.display()))?;
    ensure!(envelope.len() <= LIMIT, "清单过大");
    let manifest = verified(&envelope, &URL_SAFE_NO_PAD.decode(key)?, &expected)?;
    let (asset, name) = platform_asset(&manifest, &expected, platform_package()?)?;
    let mut staged = std::fs::File::open(root.join(name))?;
    ensure!(staged.metadata()?.len() == asset.bytes, "更新包长度不匹配");
    std::io::copy(&mut staged, destination.as_file_mut())?;
    destination.as_file().sync_all()?;
    verify_file(destination.path(), asset.bytes, &asset.sha256)
}

fn reuse_staged(path: &std::path::Path, length: u64, digest: &str) -> Result<bool> {
    if !path.try_exists()? {
        return Ok(false);
    }
    if matches_file(path, length, digest)? {
        return Ok(true);
    }
    // Only the owned staging copy is discarded; the installed program remains usable.
    std::fs::remove_file(path)?;
    Ok(false)
}

fn matches_file(path: &std::path::Path, length: u64, digest: &str) -> Result<bool> {
    use sha2::{Digest, Sha256};
    let mut file = std::fs::File::open(path)?;
    if file.metadata()?.len() != length {
        return Ok(false);
    }
    let mut hash = Sha256::new();
    let read = std::io::copy(&mut file, &mut hash)?;
    Ok(read == length && format!("{:x}", hash.finalize()).eq_ignore_ascii_case(digest))
}

fn verify_file(path: &std::path::Path, length: u64, digest: &str) -> Result<()> {
    ensure!(
        matches_file(path, length, digest)?,
        "更新包长度或 SHA-256 不匹配"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixed_windows_name_keeps_legacy_alias_and_is_never_a_path() {
        let version = Version::new(0, 3, 6);
        let windows = ("windows", "x64", "windows-x64.exe");
        let linux = ("linux", "x86_64", "linux-x86_64.AppImage");
        let legacy = "BingWallpaperLib-v0.3.6-windows-x64.exe";
        let mut row = serde_json::json!({
          "os": "windows", "arch":"x64", "minimumSystem":"10.0.17763",
          "filename":legacy, "sha256":"9".repeat(64), "bytes":16,
        });
        let selected = |rows: serde_json::Value, platform| {
            let manifest: Manifest = serde_json::from_value(serde_json::json!({
                "format":1, "version":"0.3.6", "artifacts":rows,
            }))
            .unwrap();
            platform_asset(&manifest, &version, platform).map(|(_, name)| name.to_owned())
        };
        let pick = |row: &serde_json::Value| selected(serde_json::json!([row]), windows);
        assert_eq!(pick(&row).unwrap(), legacy);
        row["downloadName"] = WINDOWS_EXE.into();
        assert_eq!(pick(&row).unwrap(), WINDOWS_EXE);
        assert!(selected(serde_json::json!([row, row]), windows).is_err());
        for invalid in [
            "../BingWallpaperLib.exe",
            r"C:\other.exe",
            "BingWallpaperLib-v0.3.5-windows-x64.exe",
            "other.exe",
            "",
        ] {
            row["downloadName"] = invalid.into();
            assert!(pick(&row).is_err());
            row["downloadName"] = WINDOWS_EXE.into();
            row["filename"] = invalid.into();
            assert!(pick(&row).is_err());
            row["filename"] = legacy.into();
        }
        row["downloadName"] = serde_json::Value::Null;
        row["filename"] = WINDOWS_EXE.into();
        assert_eq!(pick(&row).unwrap(), WINDOWS_EXE);
        row["os"] = "linux".into();
        row["arch"] = "x86_64".into();
        assert!(selected(serde_json::json!([row]), linux).is_err());
        row["filename"] = "BingWallpaperLib-v0.3.6-linux-x86_64.AppImage".into();
        assert!(selected(serde_json::json!([row]), linux).is_ok());
        row["downloadName"] = WINDOWS_EXE.into();
        assert!(selected(serde_json::json!([row]), linux).is_err());
    }

    #[test]
    fn rejects_corrupt_or_incomplete_update_files() {
        use sha2::{Digest, Sha256};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("release.partial");
        std::fs::write(&path, b"original").unwrap();
        let digest = format!("{:x}", Sha256::digest(b"original"));
        assert!(verify_file(&path, 8, &digest).is_ok());
        assert!(verify_file(&path, 9, &digest).is_err());
        std::fs::write(&path, b"modified").unwrap();
        assert!(verify_file(&path, 8, &digest).is_err());
        assert!(!reuse_staged(&path, 8, &digest).unwrap());
        assert!(!path.exists());
        std::fs::write(&path, b"original").unwrap();
        assert!(reuse_staged(&path, 8, &digest).unwrap());
        assert!(path.is_file());
    }
    use ring::{
        rand::SystemRandom,
        signature::{Ed25519KeyPair, KeyPair},
    };
    #[test]
    fn verifies_exact_manifest_bytes_and_release_tag() {
        let doc = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
        let pair = Ed25519KeyPair::from_pkcs8(doc.as_ref()).unwrap();
        let payload = br#"{"format":1,"version":"1.0.0","artifacts":[],"notes":{"zh":"CN notes","en":"EN notes"}}"#;
        let sig = pair.sign(payload);
        let wrap = |bytes: &[u8]| {
            serde_json::to_vec(&serde_json::json!({"payload":STANDARD.encode(bytes),"signature":STANDARD.encode(sig.as_ref())})).unwrap()
        };
        let expected = Version::new(1, 0, 0);
        let notes = verified(&wrap(payload), pair.public_key().as_ref(), &expected)
            .unwrap()
            .notes;
        assert_eq!(
            (notes.zh.as_str(), notes.en.as_str()),
            ("CN notes", "EN notes")
        );
        assert!(verified(&wrap(b"changed"), pair.public_key().as_ref(), &expected).is_err());
        assert!(
            verified(
                &wrap(payload),
                pair.public_key().as_ref(),
                &Version::new(1, 0, 1)
            )
            .is_err()
        );
    }
    #[test]
    fn github_latest_checks_the_signature_and_pins_a_stable_tag() {
        let doc = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
        let pair = Ed25519KeyPair::from_pkcs8(doc.as_ref()).unwrap();
        let key = pair.public_key().as_ref();
        let envelope = |number: &str| {
            let payload = serde_json::to_vec(&serde_json::json!({
                "format":1, "version":number, "artifacts":[]
            }))
            .unwrap();
            serde_json::to_vec(&serde_json::json!({
                "payload":STANDARD.encode(&payload),
                "signature":STANDARD.encode(pair.sign(&payload).as_ref())
            }))
            .unwrap()
        };
        let bytes = envelope("0.3.6");
        let (version, _) = authenticate(&bytes, key).unwrap();
        assert!(authenticate(&bytes, &[0; 32]).is_err());
        for v in ["0.3.6-test.1", "0.3.6+build.1", "0.3.6/invalid", "latest"] {
            assert!(authenticate(&envelope(v), key).is_err(), "{v}");
        }
        let url = github_download(&version, WINDOWS_EXE);
        assert_eq!(
            url,
            "https://github.com/pandaligx/bing-wallpaper-lib/releases/download/v0.3.6/BingWallpaperLib.exe"
        );
        assert!(allowed(Source::GitHub, &Url::parse(&url).unwrap()));
        assert!(!allowed(Source::GitCode, &Url::parse(&url).unwrap()));
    }
    #[test]
    fn forbids_switching_providers_on_redirect() {
        let link = Url::parse("https://release-assets.githubusercontent.com/file").unwrap();
        assert!(allowed(Source::GitHub, &link));
        assert!(!allowed(Source::GitCode, &link));
        for value in [
            "https://gitcode.com.example.org/file",
            "http://gitcode.com/file",
        ] {
            assert!(!allowed(Source::GitCode, &Url::parse(value).unwrap()));
        }
    }
}
