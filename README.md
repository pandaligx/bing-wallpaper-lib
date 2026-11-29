# Bing Daily Wallpaper Library

**English** · [简体中文](README.zh-CN.md)

Browse daily Bing photography by date, collect your favorites and set a photo as your desktop wallpaper.

![Version 0.3.0, NSH 0.7.2, Rust and GPL-3.0](docs/badges/project.svg)

## Download

[![Free download for Windows x64](docs/badges/download-windows-en.svg)](https://github.com/pandaligx/bing-wallpaper-lib/releases/download/v0.3.0/BingWallpaperLib-v0.3.0-windows-x64.exe)
[![Free download for Linux x86_64](docs/badges/download-linux-en.svg)](https://github.com/pandaligx/bing-wallpaper-lib/releases/download/v0.3.0/BingWallpaperLib-v0.3.0-linux-x86_64.AppImage)

| System | Getting started |
| --- | --- |
| Windows x64 | Open the portable executable. The target is Windows 10 1809 or later. Tested on Windows 11. |
| Linux x86_64 | Allow the AppImage to run as a program in its file properties, then open it. Requires GTK 4.14+ and WebKitGTK 6.0. Supports GNOME and KDE Plasma. |

Other download locations include [GitHub Releases](https://github.com/pandaligx/bing-wallpaper-lib/releases/tag/v0.3.0), [GitCode Releases](https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib/releases/v0.3.0) and the [Gitee transition release page](https://gitee.com/pandaligx/bing-wallpaper-lib/releases). For older Windows installations, use [version 0.2.37](https://github.com/pandaligx/bing-wallpaper-lib/releases/tag/v0.2.37).

![Gallery with the latest photo and an archive organized by year and month](docs/nsh-compact/windows-home-en.png)

## Browse and download

- Start with the latest photo or jump to any month in the sidebar. The archive opens offline and refreshes every 30 minutes when connected. Use the arrow keys to browse 1080p previews and Escape to return.
- Choose a month, all history, favorites or a date range in the download center, then select **Start download**. Save the original UHD image or choose 4K, 2K or 1K. Pause, retry or clear tasks. Matching photos already on disk are reused.
- Open your download folder in the local gallery to preview photos, set wallpaper or select multiple files for deletion. The confirmation shows how many files you selected.

## Automatic wallpaper and preferences

Set a daily time or change wallpaper every 1–1439 minutes after login. The repeating schedule can use the latest image on its first successful run each day and then choose from history or favorites. Windows and Plasma support individual monitors. GNOME sets the whole desktop. Other Linux desktops use the wallpaper portal when available.

Appearance and language follow the system by default. Choose light or dark mode, adjust the font size, and change the download folder, login startup or tray behavior in Settings. The interface supports Chinese, English, Japanese, Korean, Russian and French.

## Upgrading from 0.2.37

Quit the old Windows application from its tray icon, then open the new executable manually. The new version reads your favorites, archive and download path from `%LOCALAPPDATA%\BingWallpaperLib`. Your first settings edit saves the original file as `settings.pre-nsh.json`. Unfinished downloads with an `.aria2` file stay on disk.

Subsequent updates come from GitCode in mainland China and GitHub elsewhere. The update region and interface language can be set independently. Gitee carries this transition release.

## Development and credits

The desktop application uses NSH and Rust. The root Rust project preserves the old Windows implementation for migration tests. [Desktop build guide](desktop/README.md) · [Validation records](desktop/VALIDATION.md) · [Maintenance guide](AGENTS.md)

The bundled archive syncs every four hours and incorporates verified corrections. Photographs belong to their photographers and respective rights holders. [Upstream archive](https://github.com/zxyongyo/bing-daily-wallpaper) · [Corrections](assets/data/zxyongyo-bing-wallpaper-corrections.json)

© 2023–2026 小南瓜 · [GPL-3.0](LICENSE)
