# 必应每日壁纸库

[English](README.md) · **简体中文**

在 Windows 和 Linux 上浏览必应每日壁纸与 Windows 聚焦。按标题、地点或日期搜索历年照片，收藏喜欢的风景，批量下载 4K 壁纸，或让桌面每天自动换一张。

[![GitHub Stars](https://img.shields.io/github/stars/pandaligx/bing-wallpaper-lib?style=flat&label=GitHub%20Stars&color=916819)](https://github.com/pandaligx/bing-wallpaper-lib/stargazers)
[![GitHub 发行附件累计下载量](https://img.shields.io/github/downloads/pandaligx/bing-wallpaper-lib/total?style=flat&label=GitHub%20downloads&color=286B78)](https://github.com/pandaligx/bing-wallpaper-lib/releases)
[![支持 Windows x64 与 Linux x86_64](docs/badges/platforms.svg)](#下载)
[![Rust + NSH](docs/badges/project.svg)](desktop/README.md)

## 下载

[![免费下载 Windows x64 便携版](docs/badges/download-windows-zh.svg)](https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib/releases/download/v0.3.5/BingWallpaperLib-v0.3.5-windows-x64.exe)
[![免费下载 Linux x86_64 AppImage](docs/badges/download-linux-zh.svg)](https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib/releases/download/v0.3.5/BingWallpaperLib-v0.3.5-linux-x86_64.AppImage)

| 系统 | 如何运行 |
| --- | --- |
| Windows x64 | 下载单文件 exe 后直接打开。目标系统为 Windows 10 1809 及以上，已实测 Windows 11。 |
| Linux x86_64 | 在文件属性中允许作为程序执行，然后双击 AppImage。包内自带 GTK 运行库，支持 GNOME 和 KDE Plasma。 |

已安装 0.3.4 的 Windows 和 Linux 用户可直接在应用内更新。下载完成后，点标题栏的「请重启完成更新」。

0.3.5 通过 GitCode 和 GitHub 分发。[更新日志](docs/releases/0.3.5.md#简体中文) · [GitCode 发行页](https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib/releases/v0.3.5) · [GitHub 发行页](https://github.com/pandaligx/bing-wallpaper-lib/releases/tag/v0.3.5)

**0.3.5 新功能** · [聚焦图库](docs/windows-spotlight.md)仅收录 4K 及以上原图，同一天的不同照片可以分别收藏和下载。在「设置 → 下载与存储 → 文件名」填入 `{date}-{title}`，可为必应和聚焦统一命名。已下载的文件保留原名。

## 首页图库

**白天模式。** 最新的必应壁纸居中展示。点左右箭头翻看最近两周的照片，也可以从左侧选一个月份，直接回到那段时间。以下画面取自 Windows 0.3.1 正式构建。

[![白天模式的中文首页，12 月 2 日首图下方按日期排列历史壁纸](docs/screenshots/0.3.1/home-zh-light.webp)](docs/screenshots/0.3.1/home-zh-light.webp)

## 浏览与下载

- 点标题栏的放大镜可同时搜索必应与聚焦。聚焦图库内置缩略图，打开照片后可查看高清预览加载进度。中国区优先通过微软 Office CDN 加载近期聚焦原图。
- 首页从最新日期开始，可按年、月跳转。离线时能浏览归档，联网后每 30 分钟刷新。打开 1080p 预览后用方向键切图，按 Esc 返回。
- 在下载中心选择当月、全部历史、收藏或日期范围，再点「开始下载」。默认下载 UHD 原图，也可选择 4K、2K 或 1K，可以暂停、重试或清理任务。符合条件的已有图片会直接复用。
- 本地图库读取你选择的文件夹。可以预览、设为壁纸或批量删除，删除前会显示所选数量。

**夜间模式。** 侧栏、标题栏和图库共用深色背景。照片的日期和标题依然清晰，适合晚上慢慢翻看。

[![夜间模式的中文首页，同一张首图和历史壁纸切换到深色背景](docs/screenshots/0.3.1/home-zh-dark.webp)](docs/screenshots/0.3.1/home-zh-dark.webp)

## 自动壁纸与设置

可在固定时间每日换图，也可在登录后每 1～1439 分钟更换。周期模式支持当天首次成功使用最新图，之后从历史或收藏中随机挑选。Windows 和 Plasma 可指定显示器，GNOME 可设置整个桌面。其他 Linux 桌面使用可用的 Wallpaper Portal。

外观和界面语言默认跟随系统，另支持手动切换明暗模式和中、英、日、韩、俄、法六种语言。可在设置中调整字号、下载位置、自启和托盘。

在标题栏点调色盘切换明暗，再点「文/A」切换语言。下面是从白天切到夜间、从中文切到英文，再切回来的实机画面。

![在打开的图库中切换白天和夜间模式，再从中文切换到英文](docs/screenshots/0.3.1/theme-language.webp)

## 从 0.2.37 升级

下载 `BingWallpaperLib-v0.3.5-windows-x64.exe` 到旧 exe 旁边，从托盘退出旧版，再打开新文件。可以随时重新打开经典版。新版沿用 `%LOCALAPPDATA%\BingWallpaperLib` 中的收藏、归档和下载路径。首次修改设置会生成 `settings.pre-nsh.json`。旧版带 `.aria2` 的未完成文件会保留。

自 0.3.0 起，界面使用 Rust + NSH，下载由内置的 gosh-dl 处理。中国大陆从 GitCode 更新，其他地区从 GitHub 更新。地区和界面语言可分别选择。Gitee 保留最后的 0.3.0 过渡版。[经典版 Windows 0.2.37](https://github.com/pandaligx/bing-wallpaper-lib/releases/tag/v0.2.37) · [迁移说明](docs/releases/0.3.0.md#简体中文)

## 开发与来源

桌面版使用 NSH 和 Rust。仓库根目录保留旧版 Windows 工程用于迁移对照。[桌面开发与构建](desktop/README.md) · [测试记录](desktop/VALIDATION.md) · [维护说明](AGENTS.md)

内置归档每四小时同步，并合并已核实的纠错记录。照片版权归摄影师及相应权利人所有。[上游归档](https://github.com/zxyongyo/bing-daily-wallpaper) · [纠错数据](assets/data/zxyongyo-bing-wallpaper-corrections.json)

© 2023–2026 小南瓜 · [GPL-3.0](LICENSE)
