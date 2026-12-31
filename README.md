# Bing Daily Wallpaper Library

**English** · [简体中文](README.zh-CN.md)

## About

Bing Daily Wallpaper Library is a free wallpaper app for Windows and Linux. Find a Bing photo you remember by date or place, save original 4K Windows Spotlight images, or turn a favorite video into a live wallpaper.

Schedule a fresh background each day, download a whole month of photos at once, or import your own clips. Your downloaded photos and videos stay available offline.

[![GitHub Stars](https://img.shields.io/github/stars/pandaligx/bing-wallpaper-lib?style=flat&label=GitHub%20Stars&color=916819)](https://github.com/pandaligx/bing-wallpaper-lib/stargazers)
[![Total GitHub release asset downloads](https://img.shields.io/github/downloads/pandaligx/bing-wallpaper-lib/total?style=flat&label=GitHub%20downloads&color=286B78)](https://github.com/pandaligx/bing-wallpaper-lib/releases)
[![Windows x64 and Linux x86_64](docs/badges/platforms.svg)](#download)
[![Rust + NSH](docs/badges/project.svg)](desktop/README.md)

## Download

[![Free download for Windows x64](docs/badges/download-windows-en.svg)](https://github.com/pandaligx/bing-wallpaper-lib/releases/download/v0.3.7/BingWallpaperLib.exe)
[![Free download for Linux x86_64](docs/badges/download-linux-en.svg)](https://github.com/pandaligx/bing-wallpaper-lib/releases/download/v0.3.7/BingWallpaperLib-v0.3.7-linux-x86_64.AppImage)

| System | Getting started |
| --- | --- |
| Windows x64 | Open the portable executable. The target is Windows 10 1809 or later. Tested on Windows 11. |
| Linux x86_64 | Allow the AppImage to run as a program in its file properties, then open it. The package includes its GTK runtime and supports GNOME and KDE Plasma. |

If you use 0.3.6, update from the app on either platform. When the download finishes, select the restart button in the title bar. The Windows updater keeps your current file name and location.

**Stable release 0.3.7** · [Release notes](https://github.com/pandaligx/bing-wallpaper-lib/releases/tag/v0.3.7#english) · [GitHub Releases](https://github.com/pandaligx/bing-wallpaper-lib/releases/tag/v0.3.7) · [GitCode Releases](https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib/releases/v0.3.7)

## Live wallpapers and local videos

- Open **Home → Live wallpapers** to browse categories or search by keyword. Select a cover for a muted preview, then choose a download quality. Pause and resume downloads at any time.
- Drag a landscape MP4, M4V or MOV into **Local library** or select **Import videos**. Imports keep the source file intact and accept files up to 1 GiB each.
- Switch between photos and videos in Favorites, Local library and the download center. Reveal a video in its folder or remove a single quality while keeping the others.

On Windows, play a video on one or all displays and keep it running in the system tray. Linux desktop playback uses `xwinwrap` and `mpv` on X11, or `mpvpaper` on Wayland compositors with layer-shell support. GNOME Wayland supports static wallpapers. [Playback requirements and sources](desktop/MOTION.md)

## The home gallery

**Light mode.** The latest Bing photo takes the center of the home page. Use the arrows to explore the past two weeks or pick a month in the sidebar. The screenshots show the Windows 0.3.1 app.

[![Light home gallery in English, with the December 2 cover above the photo grid](docs/screenshots/0.3.1/home-en-light.webp)](docs/screenshots/0.3.1/home-en-light.webp)

## Browse and download

- [Windows Spotlight](docs/windows-spotlight.md) features landscape originals at 4K or higher. Save photos from the same day separately. Set `{date}-{title}` in **Settings → Storage → File name** to use the same naming pattern for Bing and Spotlight.
- Search both photo collections with the magnifier in the title bar. Spotlight includes built-in thumbnails and shows loading progress for full-resolution previews. In China, recent Spotlight photos use Microsoft’s Office CDN first.
- Start with the latest photo or jump to any month in the sidebar. The archive opens offline and refreshes every 30 minutes when connected. Use the arrow keys to browse 1080p previews and Escape to return.
- Choose a month, all history, favorites or a date range in the download center, then select **Start download**. Original UHD is the default. You can also choose 4K, 2K or 1K. Pause, retry or clear tasks. Matching photos already on disk are reused.
- Open your download folder in the local gallery to preview photos, set wallpaper or select multiple files for deletion. The confirmation shows how many files you selected.

**Dark mode.** The sidebar, title bar and gallery share a dark background. Dates and photo captions stay visible as you browse.

[![Dark home gallery in English, showing the same cover and dated thumbnails](docs/screenshots/0.3.1/home-en-dark.webp)](docs/screenshots/0.3.1/home-en-dark.webp)

## Automatic wallpaper and preferences

Set a daily time or change wallpaper every 1–1439 minutes after login. The repeating schedule can use the latest image on its first successful run each day and then choose from history or favorites. Windows and Plasma support individual monitors. GNOME sets the whole desktop. Other Linux desktops use the wallpaper portal when available.

Appearance and language follow the system by default. Choose light or dark mode, adjust the font size, and change the download folder, login startup or tray behavior in Settings. The interface supports Chinese, English, Japanese, Korean, Russian and French.

The palette and language buttons in the title bar work while the gallery stays open. This recording switches from light to dark and from Chinese to English, then back.

![The running app switching theme and interface language from the title bar](docs/screenshots/0.3.1/theme-language.webp)

## Upgrading from 0.2.37

Save `BingWallpaperLib.exe` in a separate folder, quit the classic app from the system tray and open the new file. You can reopen the classic app at any time. The new version reads your favorites, archive and download path from `%LOCALAPPDATA%\BingWallpaperLib`. Your first settings edit saves the original file as `settings.pre-nsh.json`. Unfinished downloads with an `.aria2` file stay on disk.

Version 0.3.0 introduced the Rust + NSH interface and the built-in gosh-dl download engine. Updates come from GitCode in mainland China and GitHub elsewhere. The update region and interface language can be chosen independently. Gitee hosts the final 0.3.0 transition release. [Classic Windows version 0.2.37](https://github.com/pandaligx/bing-wallpaper-lib/releases/tag/v0.2.37) · [Migration notes](docs/releases/0.3.0.md#english)

## Development and credits

The desktop application uses NSH and Rust. The root Rust project preserves the old Windows implementation for migration tests. [Desktop build guide](desktop/README.md) · [Validation records](desktop/VALIDATION.md) · [Maintenance guide](AGENTS.md)

The bundled archive syncs every four hours and incorporates verified corrections. The app loads live wallpapers from [MotionBGS](https://motionbgs.com/) on demand. Photos and videos belong to their respective rights holders. [Upstream archive](https://github.com/zxyongyo/bing-daily-wallpaper) · [Corrections](assets/data/zxyongyo-bing-wallpaper-corrections.json)

© 2023–2026 小南瓜 · [GPL-3.0](LICENSE)
