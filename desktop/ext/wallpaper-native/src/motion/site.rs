//! The only place that interprets remote markup. Never execute scripts or
//! turn an arbitrary site-provided URL into a request or a filename.
use anyhow::{Context, Result, ensure};
use html5ever::tokenizer::{
    BufferQueue, EndTag, StartTag, Tag, Token, TokenSink, TokenSinkResult, Tokenizer,
    states::RawKind,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub(super) const HOST: &str = "motionbgs.com";
pub(super) const ORIGIN: &str = "https://motionbgs.com";
pub(super) const INDEX_LIMIT: usize = 16 * 1024 * 1024;
pub(super) const HTML_LIMIT: usize = 2 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct Card {
    pub slug: String,
    pub title: String,
    pub cover: String,
    pub badge: String,
    #[serde(default)]
    pub stamp: String,
    #[serde(default)]
    pub local_key: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct Topic {
    pub key: String,
    pub title: String,
    pub children: Vec<Topic>,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default)]
pub(super) struct Page {
    pub items: Vec<Card>,
    pub more: bool,
    pub groups: Vec<Topic>,
    pub stale: bool,
    pub total: Option<usize>,
    #[serde(
        default,
        rename = "directorySize",
        skip_serializing_if = "Option::is_none"
    )]
    pub directory_size: Option<usize>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct Track {
    pub format: String,
    pub width: u32,
    pub height: u32,
    pub size: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Clip {
    pub card: Card,
    pub id: u32,
    pub preview: String,
    pub tracks: Vec<Track>,
    pub topics: Vec<String>,
}

pub(super) struct Index {
    pub items: Vec<Card>,
    pub tags: Vec<String>,
}

pub(super) fn slug(value: &str) -> bool {
    (1..=220).contains(&value.len())
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
}

pub(super) fn format(value: &str) -> bool {
    (1..=12).contains(&value.len())
        && !value.starts_with('m')
        && !value.contains("gif")
        && !value.contains("phone")
        && !value.contains("mobile")
        && value
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
}

pub(super) fn page_path(key: &str, page: u32) -> Result<String> {
    ensure!((1..=2000).contains(&page), "motion.page");
    let prefix = match key {
        "home" => "/".to_owned(),
        "4k" => format!("/{key}/"),
        _ => {
            let tag = key
                .strip_prefix("tag:")
                .filter(|v| slug(v))
                .context("motion.category")?;
            format!("/tag:{tag}/")
        }
    };
    Ok(if page == 1 {
        prefix
    } else {
        format!("{prefix}{page}/")
    })
}

pub(super) fn item_path(name: &str) -> Result<String> {
    ensure!(slug(name), "motion.slug");
    Ok(format!("/{name}"))
}

fn path(value: &str) -> &str {
    value.strip_prefix(ORIGIN).unwrap_or(value)
}

fn item(value: &str) -> Option<&str> {
    let name = path(value).strip_prefix('/')?;
    slug(name).then_some(name)
}

fn topic(value: &str) -> Option<&str> {
    let name = path(value).strip_prefix("/tag:")?.strip_suffix('/')?;
    slug(name).then_some(name)
}

fn id(value: &str) -> Option<u32> {
    if value.len() > 9 || !value.bytes().all(|v| v.is_ascii_digit()) {
        return None;
    }
    value.parse().ok().filter(|v| *v > 0)
}

pub(super) fn landscape(width: u32, height: u32) -> bool {
    width > height && height >= 32 && width <= 16384 && width * height <= 67_108_864
}

fn pixels(value: &str) -> Option<(u32, u32)> {
    let (w, h) = value.split_once(['x', '×'])?;
    let w = w.trim().parse().ok()?;
    let h = h.trim().parse().ok()?;
    landscape(w, h).then_some((w, h))
}

/// Files in the media cache are always local copies of single files under
/// /media/{numeric id}. Reject query strings, path components and foreign URLs.
pub(super) fn media_id(value: &str, video: bool) -> Option<u32> {
    let rest = if !video && let Some(thumb) = value.strip_prefix("/i/c/") {
        let (size, tail) = thumb.split_once('/')?;
        pixels(size)?;
        tail.strip_prefix("media/")?
    } else {
        value.strip_prefix("/media/")?
    };
    let (number, file) = rest.split_once('/')?;
    if file.len() > 270
        || file.starts_with('.')
        || file.contains("..")
        || !file
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    {
        return None;
    }
    let extension = file.rsplit_once('.')?.1;
    if (video && extension != "mp4") || (!video && !matches!(extension, "jpg" | "webp")) {
        return None;
    }
    id(number)
}

fn tidy(text: &str) -> String {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|v| !v.is_control() && !matches!(v,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        .take(256)
        .collect()
}

fn friendly(name: &str) -> String {
    name.split(['-', '_'])
        .filter(|s| !s.is_empty())
        .map(|word| {
            let mut title = word.to_owned();
            title[..1].make_ascii_uppercase();
            title
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Sitemap dates are last modification dates, not release or filming dates.
pub(super) fn sitemap(xml: &str) -> Result<Index> {
    ensure!(xml.len() <= INDEX_LIMIT, "motion.limit");
    let doc = roxmltree::Document::parse_with_options(
        xml,
        roxmltree::ParsingOptions {
            nodes_limit: 500_000,
            allow_dtd: false,
            ..Default::default()
        },
    )
    .context("motion.index")?;
    let root = doc.root_element();
    ensure!(root.has_tag_name("urlset"), "motion.index");
    let mut items = Vec::new();
    let mut tags = Vec::new();
    let mut seen = HashSet::new();
    for row in root.children().filter(|n| n.has_tag_name("url")) {
        let text = |name: &str| {
            row.children()
                .find(|n| n.has_tag_name(name))
                .and_then(|e| e.text())
                .unwrap_or("")
                .trim()
        };
        let Some(loc) = text("loc").strip_prefix(ORIGIN) else {
            continue;
        };
        if let Some(tag) = topic(loc) {
            tags.push(tag.to_owned());
        } else if let Some(name) = item(loc)
            && seen.insert(name)
        {
            let stamp = text("lastmod")
                .get(..10)
                .filter(|s| s.parse::<chrono::NaiveDate>().is_ok())
                .unwrap_or_default();
            items.push(Card {
                slug: name.to_owned(),
                title: friendly(name),
                stamp: stamp.into(),
                ..Default::default()
            });
        }
    }
    ensure!(!items.is_empty(), "motion.index");
    items.reverse();
    items.sort_by(|a, b| b.stamp.cmp(&a.stamp));
    tags.sort();
    tags.dedup();
    Ok(Index { items, tags })
}

fn attr<'a>(tag: &'a Tag, name: &str) -> &'a str {
    tag.attrs
        .iter()
        .find(|v| v.name.local.as_ref() == name)
        .map(|v| v.value.as_ref())
        .unwrap_or_default()
}
fn class(tag: &Tag, name: &str) -> bool {
    attr(tag, "class")
        .split_ascii_whitespace()
        .any(|s| s == name)
}

#[derive(Default)]
struct Anchor {
    href: String,
    title: String,
    text: String,
    badge: String,
    cover: String,
    menu: usize,
    crumbs: bool,
}

#[derive(Default)]
struct Markup {
    title: String,
    cover: String,
    preview: String,
    next: String,
    links: Vec<Anchor>,
    link: Option<Anchor>,
    in_heading: bool,
    in_video: bool,
    crumbs: bool,
    menu: bool,
    depth: usize,
    field: &'static str,
}

impl TokenSink for Markup {
    type Handle = ();
    fn process_token(&mut self, token: Token, _: u64) -> TokenSinkResult<()> {
        match token {
            Token::TagToken(tag) if tag.kind == StartTag => {
                let name = tag.name.as_ref();
                match name {
                    "script" => return TokenSinkResult::RawData(RawKind::ScriptData),
                    "style" => return TokenSinkResult::RawData(RawKind::Rawtext),
                    "title" | "textarea" => return TokenSinkResult::RawData(RawKind::Rcdata),
                    "nav" => {
                        self.crumbs = attr(&tag, "aria-label").eq_ignore_ascii_case("breadcrumb")
                    }
                    "div" if attr(&tag, "id") == "MegaMenuDD" => {
                        self.menu = true;
                        self.depth = 0;
                    }
                    "ul" if self.menu => self.depth += 1,
                    "link" if attr(&tag, "rel") == "next" => {
                        self.next = path(attr(&tag, "href")).to_owned()
                    }
                    "a" => {
                        self.field = "";
                        self.link = Some(Anchor {
                            href: path(attr(&tag, "href")).to_string(),
                            menu: self.depth,
                            crumbs: self.crumbs,
                            ..Default::default()
                        });
                    }
                    "h1" => self.in_heading = true,
                    "span" => {
                        self.field = if self.in_heading {
                            "heading"
                        } else if class(&tag, "ttl") {
                            "title"
                        } else if class(&tag, "frm") {
                            "badge"
                        } else {
                            ""
                        };
                    }
                    "video" if self.preview.is_empty() => {
                        self.in_video = true;
                        self.cover = path(attr(&tag, "poster")).to_owned();
                    }
                    "source" if self.in_video && self.preview.is_empty() => {
                        let src = path(attr(&tag, "src"));
                        if media_id(src, true).is_some() {
                            self.preview = src.to_owned();
                        }
                    }
                    "img" => {
                        let src = path(attr(&tag, "src"));
                        if media_id(src, false).is_some()
                            && let Some(link) = &mut self.link
                        {
                            link.cover = src.to_owned();
                        }
                    }
                    _ => {}
                }
            }
            Token::TagToken(tag) if tag.kind == EndTag => match tag.name.as_ref() {
                "a" => {
                    if let Some(link) = self.link.take() {
                        self.links.push(link);
                    }
                }
                "span" => self.field = "",
                "ul" if self.menu => {
                    self.depth = self.depth.saturating_sub(1);
                    self.menu = self.depth > 0;
                }
                "nav" => {
                    self.menu = false;
                    self.depth = 0;
                    self.crumbs = false;
                }
                "h1" => self.in_heading = false,
                "video" => self.in_video = false,
                _ => {}
            },
            Token::CharacterTokens(s) => {
                if self.field == "heading" {
                    self.title.push_str(&s);
                }
                if let Some(link) = &mut self.link {
                    link.text.push_str(&s);
                    match self.field {
                        "title" => link.title.push_str(&s),
                        "badge" => link.badge.push_str(&s),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
        TokenSinkResult::Continue
    }
}
fn parse(html: &str) -> Result<Markup> {
    ensure!(html.len() <= HTML_LIMIT, "motion.limit");
    let mut input = BufferQueue::default();
    input.push_back(html.into());
    let mut tokenizer = Tokenizer::new(Markup::default(), Default::default());
    let _ = tokenizer.feed(&mut input);
    tokenizer.end();
    Ok(tokenizer.sink)
}

pub(super) fn listing(key: &str, number: u32, html: &str) -> Result<Page> {
    let doc = parse(html)?;
    let next = page_path(key, number + 1).unwrap_or_default();
    let mut result = Page::default();
    let mut seen = HashSet::new();
    let mut featured = false;
    for link in doc.links {
        if !next.is_empty()
            && link.href == next
            && (link.text.trim().eq_ignore_ascii_case("next") || key == "home")
        {
            result.more = true;
        }
        if let Some(name) = topic(&link.href) {
            let title = tidy(&link.text);
            if !title.is_empty() {
                let t = Topic {
                    key: format!("tag:{name}"),
                    title,
                    children: Vec::new(),
                };
                if link.menu == 1 {
                    result.groups.push(t);
                } else if link.menu == 2
                    && let Some(parent) = result.groups.last_mut()
                {
                    parent.children.push(t);
                }
            }
            continue;
        }
        let Some(name) = item(&link.href) else {
            continue;
        };
        let title = tidy(&link.title);
        if title.is_empty() || !seen.insert(name.to_owned()) {
            continue;
        }
        let badge = tidy(&link.badge);
        if !link.cover.is_empty() {
            featured = true;
        }
        result.items.push(Card {
            slug: name.into(),
            title,
            cover: link.cover,
            badge,
            ..Default::default()
        });
    }
    result.more |= !next.is_empty() && doc.next == next;
    ensure!(featured && !result.items.is_empty(), "motion.layout");
    if number > 1 {
        result.groups.clear();
    }
    Ok(result)
}

fn download(link: &Anchor) -> Option<(u32, Track)> {
    let (fmt, n) = link
        .href
        .strip_prefix("/dl/")?
        .trim_end_matches('/')
        .split_once('/')?;
    if !format(fmt) {
        return None;
    }
    let size = link
        .text
        .split_once('(')
        .and_then(|(_, v)| v.split_once(')'))
        .map(|(v, _)| tidy(v))
        .filter(|s| {
            s.len() <= 18
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b" .,".contains(&c))
        })
        .unwrap_or_default();
    let lower = link.text.to_lowercase();
    if lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|word| matches!(word, "gif" | "phone" | "mobile" | "smartphone"))
    {
        return None;
    }
    let (rest, _) = lower.rsplit_once(" mp4")?;
    // Adjacent HTML divs do not imply a space.
    let text = rest.rsplit(')').next()?.trim();
    let (width, height) = pixels(text)?;
    Some((
        id(n)?,
        Track {
            format: fmt.into(),
            width,
            height,
            size,
        },
    ))
}

pub(super) fn detail(name: &str, html: &str) -> Result<Clip> {
    ensure!(slug(name), "motion.slug");
    let doc = parse(html)?;
    let mut tracks = Vec::new();
    let mut topics = Vec::new();
    let mut code = None;
    let mut seen = HashSet::new();
    for a in doc.links {
        if a.crumbs && topic(&a.href).is_some() {
            topics.push(tidy(&a.text));
        }
        if let Some((i, track)) = download(&a) {
            ensure!(code.is_none_or(|n| n == i), "motion.mismatch");
            code = Some(i);
            if seen.insert(track.format.clone()) {
                tracks.push(track);
            }
        }
    }
    let id = code.context("motion.noMedia")?;
    tracks.sort_by_key(|v| std::cmp::Reverse(u64::from(v.width) * u64::from(v.height)));
    let mut title = tidy(&doc.title);
    if title.is_empty() {
        title = friendly(name);
    }
    let cover = if media_id(&doc.cover, false) == Some(id) {
        doc.cover
    } else {
        String::new()
    };
    let preview = if media_id(&doc.preview, true) == Some(id) {
        doc.preview
    } else {
        String::new()
    };
    let card = Card {
        slug: name.to_owned(),
        title,
        cover,
        ..Default::default()
    };
    Ok(Clip {
        card,
        id,
        preview,
        tracks,
        topics,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    const VIDEO: &str = r#"<nav aria-label=Breadcrumb><a href=/tag:nature/>Nature</a></nav><h1><span>Lake &amp; sky</span> Live Wallpaper</h1>
    <video poster=/i/c/960x540/media/12/lake.jpg><source src=/media/12/lake.960x540.mp4></video>
    <a href=/mobile/lake>Mobile</a>
    <a href=/dl/4k/12><span>4K</span> (5.2Mb)<div>3840x2160 mp4 file</div></a>
    <a href='/dl/hd/12/'>HD (1Mb) 1920×1080 mp4 file</a>
    <a href=/dl/gif/12>GIF (1Mb) 800x450 gif file</a>"#;

    #[test]
    fn variants_are_never_inferred_from_posters() {
        let d = detail("lake", VIDEO).unwrap();
        assert_eq!(d.card.title, "Lake & sky");
        assert_eq!(d.topics, ["Nature"]);
        assert!(d.tracks.len() == 2);
        assert_eq!(d.tracks[1].width, 1920);
        assert!(!format("gif") && !format("mhd"));
        assert!(detail("lake", &VIDEO.replace("/dl/hd/12/", "/dl/hd/88/")).is_err());
        assert!(page_path("mobile", 1).is_err() && page_path("gifs", 1).is_err());
        assert!(
            detail(
                "lake",
                &VIDEO.replace("/dl/", "https://invalid.invalid/dl/")
            )
            .is_err()
        );
        assert!(
            detail("lake", &VIDEO.replace("/media/12/", "/media/34/"))
                .unwrap()
                .preview
                .is_empty()
        );
    }
    #[test]
    fn desktop_only_when_a_phone_or_gif_is_mislabeled() {
        let mixed = VIDEO.replace("1920×1080", "1080×1920");
        let clip = detail("lake", &mixed).unwrap();
        assert_eq!(clip.tracks.len(), 1);
        assert_eq!(clip.tracks[0].format, "4k");
        assert!(detail("lake", &mixed.replace("3840x2160", "2160x3840")).is_err());
        assert!(detail("lake", &mixed.replace("4K</span>", "4K Mobile</span>")).is_err());
        assert!(detail("lake", &mixed.replace("4K</span>", "GIF</span>")).is_err());
        for fmt in ["gif", "gifhd", "phonehd", "mobile", "m4k"] {
            assert!(!format(fmt));
        }
        assert!(media_id("/i/c/540x960/media/12/lake.jpg", false).is_none());
    }
    #[test]
    fn follows_only_the_next_page_and_preserves_hierarchy() {
        let html = r#"<link href="https://motionbgs.com/tag:nature/2/" rel=next>
        <nav><div id=MegaMenuDD><ul><li><a href=/tag:nature/>Nature</a>
        <ul><li><a href=/tag:forest/>Forest</a></li></ul></li></ul></div></nav>
        <script>var x='<a href=/fake><span class=ttl>Fake</span></a>'</script>
        <a href=/lake><img src=/i/c/364x205/media/12/lake.jpg><span class=ttl>Lake</span><span class=frm>4K</span></a>"#;
        let p = listing("tag:nature", 1, html).unwrap();
        assert_eq!(p.groups[0].children[0].key, "tag:forest");
        assert_eq!(p.items.len(), 1);
        assert!(p.more);
        assert!(!listing("tag:forest", 1, html).unwrap().more);
        assert!(page_path("tag:../test", 2).is_err());
        assert!(media_id("/media/1/../other.mp4", true).is_none());
        assert!(media_id("https://host/media/1/other.mp4", true).is_none());
        assert!(media_id("/media/1/name.mp4?key=1", true).is_none());
        assert!(listing("home", 1, "<title>Please wait</title>").is_err());
    }
    #[test]
    fn directory_deduplicates_mobile_and_rejects_foreign_locations() {
        let xml = r#"<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <url><loc>https://motionbgs.com/lake</loc><lastmod>2025-01-02</lastmod></url>
        <url><loc>https://motionbgs.com/mobile/lake</loc></url>
        <url><loc>https://motionbgs.com/tag:nature/</loc></url>
        <url><loc>https://motionbgs.com.invalid/fake</loc></url></urlset>"#;
        let index = sitemap(xml).unwrap();
        assert_eq!(index.items.len(), 1);
        assert!(item("/mobile/lake").is_none());
        assert_eq!(item("/Mixed-CASE"), Some("Mixed-CASE"));
        assert_eq!(index.tags, ["nature"]);
        assert_eq!(index.items[0].stamp, "2025-01-02");
    }
}

#[cfg(test)]
#[test]
#[ignore = "requires a local copy of the public MotionBGS pages"]
fn official_markup() -> Result<()> {
    use std::{fs, path::PathBuf};
    let dir = PathBuf::from(std::env::var_os("MOTION_FIXTURES").context("MOTION_FIXTURES")?);
    let load = |name: &str| fs::read_to_string(dir.join(name));
    let index = sitemap(&load("sitemap.xml")?)?;
    let first = listing("home", 1, &load("home.html")?)?;
    println!(
        "{} desktop entries, {} tags, {} groups and {} children, {} on home",
        index.items.len(),
        index.tags.len(),
        first.groups.len(),
        first.groups.iter().map(|t| t.children.len()).sum::<usize>(),
        first.items.len()
    );
    ensure!(
        index.items.len() > 9000
            && index.tags.len() > 200
            && first.groups.len() >= 14
            && first.more
    );
    for topic in &first.groups {
        println!("{} · {}", topic.title, topic.children.len());
        for t in std::iter::once(topic).chain(&topic.children) {
            ensure!(page_path(&t.key, 1)?.starts_with("/tag:"));
        }
    }
    for (cat, name) in [("tag:nature", "check-nature"), ("4k", "check-4k")] {
        for (page, suffix) in [(1, ""), (2, "2")] {
            let list = listing(cat, page, &load(&format!("{name}{suffix}.html"))?)?;
            ensure!(
                list.more
                    && list.items.len() >= 24
                    && list
                        .items
                        .iter()
                        .all(|i| media_id(&i.cover, false).is_some())
            );
        }
    }
    for file in fs::read_dir(&dir)? {
        let path = file?.path();
        let name = path.file_stem().unwrap().to_string_lossy();
        if path.extension().is_none_or(|e| e != "html")
            || !slug(&name)
            || name.starts_with("mobile-")
        {
            continue;
        }
        let html = fs::read_to_string(path.clone())?;
        if !html.contains("href=/dl/") {
            continue;
        }
        let clip = detail(&name, &html).with_context(|| name.to_string())?;
        println!("{name} · {} tracks · #{}", clip.tracks.len(), clip.id);
        ensure!(
            !clip.preview.is_empty()
                && !clip.card.cover.is_empty()
                && clip
                    .tracks
                    .iter()
                    .all(|t| t.width > t.height && t.format != "gif")
        );
    }
    Ok(())
}
