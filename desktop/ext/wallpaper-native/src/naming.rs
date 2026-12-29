//! User-visible names and private download identities are deliberately separate.
//! A date identifies one Bing entry but can have many independent Spotlight photos.
use crate::{
    local_thumbnails, model::filename_title_part, paths, queue, settings::DownloadResolution,
    spotlight::Photo, transfer::ImageSource,
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs, io,
    path::{Path, PathBuf},
};
use tempfile::TempPath;

const BAD: &str = "<>:\"/\\|?*";
const DEFAULT_TITLE: &str = "Windows Spotlight";

fn invalid(c: char) -> bool {
    c.is_control()
        || BAD.contains(c)
        || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

fn reserved(stem: &str) -> bool {
    let device = stem
        .split('.')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_uppercase();
    if matches!(
        device.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) {
        return true;
    }
    device
        .strip_prefix("COM")
        .or_else(|| device.strip_prefix("LPT"))
        .is_some_and(|n| {
            matches!(
                n,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
}

/// Only re-use a legacy filename as a *new* destination when it satisfies
/// today's filename limits. Older local downloads can still be read.
pub(crate) fn safe_legacy_name(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| {
            name.len() <= 225
                && name.encode_utf16().count() <= 160
                && !name.chars().any(invalid)
                && !reserved(name)
        })
}

fn title(value: &str, fallback: &str) -> String {
    let safe = filename_title_part(value);
    let safe = safe.trim_matches([' ', '.']);
    if safe.is_empty() || safe.chars().any(invalid) {
        fallback.into()
    } else {
        safe.into()
    }
}

pub(crate) fn label(resolution: DownloadResolution) -> &'static str {
    match resolution {
        DownloadResolution::Original => "UHD",
        DownloadResolution::FourK => "4K",
        DownloadResolution::TwoK => "2K",
        DownloadResolution::OneK => "1K",
    }
}

// Parse once, so braces in a photograph's title never become template tokens.
fn expand(
    template: &str,
    date: &str,
    caption: &str,
    source: &str,
    quality: &str,
) -> Result<String> {
    ensure!(
        template.chars().count() <= 120 && !template.chars().any(invalid),
        "文件名含有无效字符或超过 120 个字符"
    );
    let pattern = template.trim();
    let lower = pattern.to_ascii_lowercase();
    let mut rest = match lower.rsplit_once('.') {
        Some((stem, "jpg" | "jpeg")) => &pattern[..stem.len()],
        _ => pattern,
    };
    ensure!(
        !rest.starts_with('.') && !rest.ends_with([' ', '.']),
        "文件名无效"
    );
    let mut result = String::new();
    while let Some(at) = rest.find(['{', '}']) {
        let (prefix, suffix) = rest.split_at(at);
        result.push_str(prefix);
        let (token, tail) = suffix
            .strip_prefix('{')
            .and_then(|s| s.split_once('}'))
            .context("文件名模板括号不匹配")?;
        result.push_str(match token {
            "date" => date,
            "title" => caption,
            "source" => source,
            "resolution" => quality,
            _ => bail!("未知的文件名变量"),
        });
        rest = tail;
    }
    result.push_str(rest);
    ensure!(!result.trim().is_empty(), "请输入文件名");
    Ok(result)
}

pub(crate) fn validate(template: &str) -> Result<()> {
    if !template.is_empty() {
        let stem = expand(template, "2026-01-01", "Landscape", "Bing", "UHD")?;
        ensure!(!reserved(&stem), "文件名是系统保留名称");
    }
    Ok(())
}

// Reserve space for collision suffixes and legacy download markers. Count both
// UTF-8 bytes (Linux/macOS) and UTF-16 units (Windows). Never split a code point.
fn bounded(stem: &str) -> &str {
    let mut units = 0;
    for (pos, ch) in stem.char_indices() {
        units += ch.len_utf16();
        if pos + ch.len_utf8() > 210 || units > 145 {
            return stem[..pos].trim_end_matches([' ', '.']);
        }
    }
    stem.trim_end_matches([' ', '.'])
}

pub(crate) fn filename(
    entry: &ImageSource,
    template: &str,
    resolution: DownloadResolution,
) -> Result<String> {
    let (date, source, caption) = match entry {
        ImageSource::Bing(p) => {
            let primary = p
                .headline
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&p.title);
            (p.date, "Bing", title(primary, "Bing"))
        }
        ImageSource::Spotlight(p) => (p.date, DEFAULT_TITLE, title(&p.title, DEFAULT_TITLE)),
    };
    let stem = if template.is_empty() {
        // Preserve Bing's established headline, location and original suffix.
        match entry {
            ImageSource::Bing(p) => p
                .file_name()
                .trim_end_matches(".jpg")
                .chars()
                .filter(|c| !invalid(*c))
                .collect(),
            ImageSource::Spotlight(_) => format!("{date}_{caption}"),
        }
    } else {
        expand(
            template,
            &date.to_string(),
            &caption,
            source,
            label(resolution),
        )?
    };
    let stem = bounded(stem.trim_start_matches([' ', '.']));
    ensure!(!stem.is_empty() && !stem.chars().any(invalid), "文件名无效");
    let prefix = if reserved(stem) { "_" } else { "" };
    let suffix = if template.is_empty() && resolution == DownloadResolution::Original {
        ".uhd"
    } else {
        ""
    };
    Ok(format!("{prefix}{stem}{suffix}.jpg"))
}

/// The date in a video filename is the local save date. MotionBGS lists
/// last-modified dates, not reliable publication dates.
pub(crate) fn video_filename(
    template: &str,
    caption: &str,
    id: u32,
    dimensions: &str,
) -> Result<String> {
    let caption = title(caption, "MotionBGS");
    let stem = if template.is_empty() {
        format!("{caption} [{id}] {dimensions}")
    } else {
        expand(
            template,
            &chrono::Local::now().date_naive().to_string(),
            &caption,
            "MotionBGS",
            dimensions,
        )?
    };
    let stem = bounded(stem.trim_start_matches([' ', '.']));
    ensure!(!stem.is_empty() && !stem.chars().any(invalid), "文件名无效");
    let prefix = if reserved(stem) { "_" } else { "" };
    Ok(format!("{prefix}{stem}.mp4"))
}

#[derive(Serialize, Deserialize)]
struct Receipt {
    name: String,
    sha256: String,
    origin: String,
}

pub(crate) struct Output {
    pub(crate) path: PathBuf,
    receipt: PathBuf,
    origin: String,
    expected: Option<String>,
}

pub(crate) fn digest(path: &Path) -> Result<String> {
    let mut hash = Sha256::new();
    let mut input = fs::File::open(path)?;
    io::copy(&mut input, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

pub(crate) fn regular(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|m| m.is_file()) && !local_thumbnails::is_downloading(path)
}

fn read_receipt(receipt: &Path, root: &Path, origin: &str) -> Option<(PathBuf, String)> {
    let meta = receipt.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > 2048 {
        return None;
    }
    let r: Receipt = serde_json::from_slice(&fs::read(receipt).ok()?).ok()?;
    if r.origin != origin
        || !r.name.ends_with(".jpg")
        || r.name.starts_with('.')
        || r.name.chars().any(invalid)
        || reserved(&r.name)
        || r.sha256.len() != 64
    {
        return None;
    }
    let path = root.join(&r.name);
    regular(&path).then_some((path, r.sha256))
}

fn original_receipt(root: &Path, id: &str) -> PathBuf {
    root.join(".bing-downloads")
        .join(format!("{id}-original.json"))
}

/// A custom name must remain discoverable for offline preview. The caller
/// authenticates the actual original bytes against the photo ID.
pub(crate) fn local_original(root: &Path, p: &Photo) -> PathBuf {
    read_receipt(&original_receipt(root, &p.id), root, &p.id)
        .map(|(path, _)| path)
        .unwrap_or_else(|| root.join(format!("{}_{}.jpg", p.date, p.id)))
}

impl Output {
    pub(crate) fn plan(
        root: &Path,
        entry: &ImageSource,
        template: &str,
        resolution: DownloadResolution,
        variant: Option<(u32, u32)>,
    ) -> Result<Self> {
        if let ImageSource::Spotlight(photo) = entry {
            ensure!(crate::spotlight::valid_id(&photo.id), "无效的聚焦标识");
        }
        let path = root.join(filename(entry, template, resolution)?);
        let stage = root.join(".bing-downloads");
        let (receipt, origin, expected) = match entry {
            ImageSource::Bing(p) => {
                let receipt = stage.join(format!("{}-{}.json", p.date, label(resolution)));
                let origin = format!("{:x}", Sha256::digest(p.download_url(resolution)));
                (receipt, origin, None)
            }
            ImageSource::Spotlight(p) => match variant {
                Some((w, h)) => (
                    stage.join(format!("{}-{w}x{h}.json", p.id)),
                    p.id.clone(),
                    None,
                ),
                None => (
                    original_receipt(root, &p.id),
                    p.id.clone(),
                    Some(p.id.trim_start_matches("spotlight-").to_owned()),
                ),
            },
        };
        Ok(Self {
            path,
            receipt,
            origin,
            expected,
        })
    }

    pub(crate) fn has_receipt(&self) -> bool {
        self.receipt.symlink_metadata().is_ok()
    }

    pub(crate) fn existing(&self) -> Option<PathBuf> {
        let (path, sha) = read_receipt(&self.receipt, self.path.parent()?, &self.origin)?;
        if self
            .expected
            .as_ref()
            .is_some_and(|expected| expected != &sha)
        {
            return None;
        }
        (digest(&path).ok()? == sha).then_some(path)
    }

    /// Persist without a time-of-check/time-of-use overwrite. Same-day photos
    /// and identical templates may be finishing on different worker threads.
    pub(crate) fn publish(
        &self,
        temp: TempPath,
        control: &tokio::sync::watch::Sender<queue::State>,
    ) -> Result<PathBuf> {
        let mut temp = paths::native_temp(temp)?;
        let sha256 = digest(&temp)?;
        ensure!(
            self.expected.as_ref().is_none_or(|s| s == &sha256),
            "聚焦原图 SHA-256 不匹配"
        );
        let stem = self
            .path
            .file_stem()
            .and_then(|s| s.to_str())
            .context("文件名无效")?;
        queue::commit(control)?;
        // A fixed name (or a date with many photos) should not rescan every
        // lower suffix on every save. This single hint is advisory only.
        static HINT: std::sync::Mutex<Option<(PathBuf, u32)>> = std::sync::Mutex::new(None);
        let next = HINT
            .lock()
            .ok()
            .and_then(|hint| {
                hint.as_ref()
                    .filter(|(base, _)| base == &self.path)
                    .map(|(_, n)| *n)
            })
            .unwrap_or(2);
        for n in std::iter::once(1).chain(next..=50_000).chain(2..next) {
            let path = if n == 1 {
                self.path.clone()
            } else {
                self.path.with_file_name(format!("{stem} ({n}).jpg"))
            };
            if local_thumbnails::is_downloading(&path) || path.symlink_metadata().is_ok() {
                continue;
            }
            match temp.persist_noclobber(paths::native_path(&path)?) {
                Ok(()) => {
                    if let Ok(mut hint) = HINT.lock() {
                        *hint = Some((self.path.clone(), n + 1));
                    }
                    let name = path
                        .file_name()
                        .context("无法读取文件名")?
                        .to_string_lossy()
                        .into_owned();
                    let receipt = Receipt {
                        name,
                        sha256,
                        origin: self.origin.clone(),
                    };
                    if let Err(error) =
                        paths::write_atomic(&self.receipt, &serde_json::to_vec(&receipt)?)
                    {
                        // A verified photo was already saved. Never remove it or
                        // create another download just because metadata failed.
                        crate::diagnostics::record(&format!(
                            "写入下载记录 {}: {error:#}",
                            self.receipt.display()
                        ));
                    }
                    return Ok(path);
                }
                Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => {
                    temp = error.path
                }
                Err(error) => {
                    return Err(error.error)
                        .with_context(|| format!("无法保存下载的壁纸 {}", path.display()));
                }
            }
        }
        bail!("同名文件过多，请在命名规则中加入日期或标题")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{settings::AppSettings, spotlight, transfer};
    use DownloadResolution::*;
    use std::sync::{Arc, Barrier};

    const ISSUE_SIX: &str =
        "spotlight-384f93c3ebc5af6be92140684793bdc8b7c30cb89a52923f4fd170f11bfbbcdf";

    fn bing() -> ImageSource {
        let mut item = crate::archive::bundled_entries().pop().unwrap();
        item.headline = Some("湖边日出".into());
        item.title = "镜湖，湖南 (© Author)".into();
        item.date = "2026-03-15".parse().unwrap();
        ImageSource::Bing(item)
    }

    #[test]
    fn issue_six_and_bing_use_the_same_templates() {
        let sample = ImageSource::Spotlight(spotlight::entry(ISSUE_SIX).unwrap());
        assert_eq!(
            filename(&sample, "{date}-{title}", Original).unwrap(),
            "2026-12-11-Get your steppes in.jpg"
        );
        assert_eq!(
            filename(&sample, "", Original).unwrap(),
            "2026-12-11_Get your steppes in.uhd.jpg"
        );
        assert_eq!(
            filename(&bing(), "{date}-{title}", FourK).unwrap(),
            "2026-03-15-湖边日出.jpg"
        );
        assert_eq!(
            filename(&bing(), "", Original).unwrap(),
            "2026-03-15_湖边日出_镜湖_湖南.uhd.jpg"
        );
        assert_eq!(
            filename(&bing(), "{source}_{title}_{resolution}.JPG", TwoK).unwrap(),
            "Bing_湖边日出_2K.jpg"
        );
        let mut untitled = spotlight::entry(ISSUE_SIX).unwrap();
        untitled.title = "© Photographer".into();
        assert_eq!(
            filename(&ImageSource::Spotlight(untitled), "{title}", Original).unwrap(),
            "Windows Spotlight.jpg"
        );
    }

    #[test]
    fn names_stay_in_folder_and_titles_are_never_interpreted_as_templates() {
        for bad in [
            "../name",
            r"..\name",
            r"C:\photo",
            " ",
            ".jpg",
            "A/B",
            "{date",
            "A}",
            "{day}",
            "a?b",
            ".private",
            "a\0b",
            "file:stream",
            "nul.txt",
            "AUX",
            "COM1.foo",
            "LpT³",
            "con .jpg",
            "x\u{202e}gpj",
            "{date}.",
            "a|b",
            "{title}*",
        ] {
            assert!(validate(bad).is_err(), "{bad}");
        }
        assert!(validate(&"a".repeat(121)).is_err());
        let mut item = spotlight::entry(ISSUE_SIX).unwrap();
        item.title = "A/B:{source}★".into();
        assert_eq!(
            filename(&ImageSource::Spotlight(item.clone()), "{title}", OneK).unwrap(),
            "A_B_{source}★.jpg"
        );
        item.title = "控制🌄".repeat(100);
        let name = filename(
            &ImageSource::Spotlight(item.clone()),
            "{date}-{title}",
            Original,
        )
        .unwrap();
        assert!(
            name.starts_with("2026-12-11-控制🌄") && name.len() <= 214 && name.ends_with(".jpg")
        );
        item.title = "CON".into();
        assert_eq!(
            filename(&ImageSource::Spotlight(item.clone()), "{title}", Original).unwrap(),
            "_CON.jpg"
        );
        item.id = "bad".to_owned();
        assert!(
            Output::plan(
                Path::new("."),
                &ImageSource::Spotlight(item),
                "",
                Original,
                None
            )
            .is_err()
        );
        assert!(!safe_legacy_name(Path::new("2026-12-11_\u{202e}abcd.jpg")));
        assert!(!safe_legacy_name(Path::new(&"A".repeat(170))));
        assert!(safe_legacy_name(Path::new("2026-12-11_旅行.uhd.jpg")));
    }

    fn incoming(root: &Path, payload: &[u8]) -> TempPath {
        let temp = tempfile::NamedTempFile::new_in(root)
            .unwrap()
            .into_temp_path();
        fs::write(&temp, payload).unwrap();
        temp
    }

    #[cfg(windows)]
    fn long_gallery(dir: &Path, target: usize) -> Result<PathBuf> {
        use std::os::windows::ffi::OsStrExt;
        let mut root = dir.to_path_buf();
        let length = |p: &Path| p.as_os_str().encode_wide().count();
        while length(&root) < target {
            root.push("图库".repeat(((target - length(&root)) / 2).clamp(1, 32)));
        }
        fs::create_dir_all(root.join(".bing-downloads"))?;
        Ok(root)
    }

    #[cfg(windows)]
    #[test]
    fn long_spotlight_staging_preserves_the_origin_and_receipt() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let payload = b"verified 4k JPEG placeholder";
        let mut photo = spotlight::entry(ISSUE_SIX)?;
        photo.id = format!("spotlight-{:x}", Sha256::digest(payload));
        for size in [70, 148, 192, 278] {
            let root = long_gallery(dir.path(), size)?;
            let input = root
                .join(".bing-downloads")
                .join(format!("{}-res.cdn.office.net.part", photo.id));
            fs::write(&input, payload)?;
            let target = Output::plan(
                &root,
                &ImageSource::Spotlight(photo.clone()),
                "",
                Original,
                None,
            )?;
            let (control, _) = tokio::sync::watch::channel(queue::State::Running);
            let result = target.publish(TempPath::try_from_path(&input)?, &control);
            println!(
                "input={} target={} result={:?}",
                input.to_string_lossy().encode_utf16().count(),
                target.path.to_string_lossy().encode_utf16().count(),
                result.as_ref().err()
            );
            let saved = result?;
            assert_eq!(saved, target.path);
            assert!(!input.try_exists()?);
            assert_eq!(fs::read(&saved)?, payload);
            assert_eq!(target.existing(), Some(saved.clone()));
            assert_eq!(local_original(&root, &photo), saved);
        }
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn long_user_filename_does_not_replace_an_existing_photo() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = long_gallery(dir.path(), 182)?;
        let title = "video".repeat(22);
        let target = Output::plan(&root, &bing(), &title, FourK, None)?;
        fs::write(&target.path, b"keep me")?;
        let (control, _) = tokio::sync::watch::channel(queue::State::Running);
        let result = target.publish(incoming(&root, b"original"), &control)?;
        assert_eq!(result, root.join(format!("{title} (2).jpg")));
        assert_eq!(fs::read(&target.path)?, b"keep me");
        assert_eq!(target.existing(), Some(result));
        Ok(())
    }

    #[test]
    fn one_control_cannot_publish_a_second_copy() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        fs::create_dir(root.join(".bing-downloads"))?;
        let target = Output::plan(root, &bing(), "{title}", FourK, None)?;
        let (controller, _) = tokio::sync::watch::channel(queue::State::Running);
        let first = target.publish(incoming(root, b"first"), &controller)?;
        assert!(
            target
                .publish(incoming(root, b"second"), &controller)
                .is_err()
        );
        assert_eq!(target.existing(), Some(first.clone()));
        assert_eq!(fs::read(first)?, b"first");
        assert_eq!(
            fs::read_dir(root)?
                .flatten()
                .filter(|p| p.path().is_file())
                .count(),
            1
        );
        Ok(())
    }

    #[test]
    fn same_day_same_title_concurrent_publish_keeps_every_image_and_reuses_each() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join(".bing-downloads")).unwrap();
        let barrier = Arc::new(Barrier::new(8));
        let outputs: Vec<_> = (0..8u8)
            .map(|i| {
                let mut photo = spotlight::entry(ISSUE_SIX).unwrap();
                photo.id = format!("spotlight-{:x}", Sha256::digest([i]));
                Output::plan(
                    root,
                    &ImageSource::Spotlight(photo),
                    "{date}-{title}",
                    Original,
                    None,
                )
                .unwrap()
            })
            .collect();
        std::thread::scope(|scope| {
            for (i, output) in outputs.iter().enumerate() {
                let barrier = barrier.clone();
                scope.spawn(move || {
                    let file = incoming(root, &[i as u8]);
                    barrier.wait();
                    let path = output
                        .publish(file, &tokio::sync::watch::channel(queue::State::Running).0)
                        .unwrap();
                    assert_eq!(output.existing().as_ref(), Some(&path));
                    assert_eq!(fs::read(path).unwrap(), [i as u8]);
                });
            }
        });
        assert!(root.join("2026-12-11-Get your steppes in.jpg").is_file());
        for i in 2..=8 {
            assert!(
                root.join(format!("2026-12-11-Get your steppes in ({i}).jpg"))
                    .is_file()
            );
        }
    }

    #[test]
    fn a_corrupt_reference_or_foreign_file_never_replaces_another_download() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join(".bing-downloads")).unwrap();
        let plan = Output::plan(root, &bing(), "{title}", FourK, None).unwrap();
        fs::write(root.join("湖边日出.jpg.aria2"), b"old job").unwrap();
        fs::write(root.join("湖边日出 (2).jpg"), b"mine").unwrap();
        let saved = plan
            .publish(
                incoming(root, b"new"),
                &tokio::sync::watch::channel(queue::State::Running).0,
            )
            .unwrap();
        assert_eq!(saved, root.join("湖边日出 (3).jpg"));
        assert_eq!(plan.existing(), Some(saved.clone()));
        fs::write(saved, b"not ours").unwrap();
        assert!(plan.existing().is_none());
        assert_eq!(fs::read(root.join("湖边日出 (2).jpg")).unwrap(), b"mine");
        let entry = Receipt {
            name: "../wrong.jpg".into(),
            origin: plan.origin.clone(),
            sha256: "a".repeat(64),
        };
        fs::write(&plan.receipt, serde_json::to_vec(&entry).unwrap()).unwrap();
        assert!(plan.existing().is_none());
        assert!(
            plan.publish(
                incoming(root, b"x"),
                &tokio::sync::watch::channel(queue::State::Cancelled).0
            )
            .is_err()
        );
        assert!(!root.join("湖边日出 (4).jpg").exists());
    }

    #[test]
    #[ignore = "requires the optional user-owned 4K originals pack in a disposable debug profile"]
    fn issue_six_real_original_and_same_day_downloads() {
        assert!(
            cfg!(debug_assertions) && std::env::var_os("BING_WALLPAPER_TEST_PROFILE").is_some()
        );
        let dir = tempfile::tempdir().unwrap();
        let mut set = AppSettings {
            download_dir: Some(dir.path().to_owned()),
            download_filename: "{date}-{title}".into(),
            ..Default::default()
        };
        let get = |p: Photo, settings: AppSettings| {
            transfer::controlled_download(
                ImageSource::Spotlight(p),
                settings,
                tokio::sync::watch::channel(queue::State::Running).0,
            )
        };
        crate::runtime().unwrap().block_on(async {
            let sample = spotlight::entry(ISSUE_SIX).unwrap();
            let (path, reused) = get(sample.clone(), set.clone()).await.unwrap();
            assert!(!reused);
            assert_eq!(
                path.file_name().unwrap(),
                "2026-12-11-Get your steppes in.jpg"
            );
            assert_eq!(digest(&path).unwrap(), &ISSUE_SIX[10..]);
            assert_eq!(transfer::validate_image(&path).unwrap(), (3840, 2160));
            assert_eq!(local_original(dir.path(), &sample), path);
            assert_eq!(
                get(sample.clone(), set.clone()).await.unwrap(),
                (path.clone(), true)
            );
            set.download_filename = "{date}".into();
            let matching: Vec<_> = spotlight::test_archive()
                .into_values()
                .filter(|p| p.date == sample.date && p.id != sample.id)
                .take(3)
                .collect();
            assert_eq!(matching.len(), 3);
            let batch = tokio::join!(
                get(matching[0].clone(), set.clone()),
                get(matching[1].clone(), set.clone()),
                get(matching[2].clone(), set.clone())
            );
            for (result, entry) in [batch.0, batch.1, batch.2].into_iter().zip(matching) {
                let (saved, reused) = result.unwrap();
                assert!(!reused);
                assert_eq!(digest(&saved).unwrap(), &entry.id[10..]);
                assert_eq!(get(entry, set.clone()).await.unwrap(), (saved, true));
            }
            let mut names: Vec<_> = fs::read_dir(dir.path())
                .unwrap()
                .flatten()
                .filter(|e| e.path().is_file())
                .map(|e| e.file_name())
                .collect();
            names.sort();
            println!("Verified original filenames {names:?}");
            assert_eq!(names.len(), 4);
        });
    }
}
