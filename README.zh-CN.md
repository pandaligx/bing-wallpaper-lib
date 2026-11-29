# 必应每日壁纸库

[English](README.md) · **简体中文**

浏览必应每日摄影，按年月找回喜欢的照片，下载原图或设为桌面壁纸。

![版本 0.3.0、NSH 0.7.2、Rust、GPL-3.0](docs/badges/project.svg)

## 下载

[![免费下载 Windows x64 便携版](docs/badges/download-windows-zh.svg)](https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib/releases/download/v0.3.0/BingWallpaperLib-v0.3.0-windows-x64.exe)
[![免费下载 Linux x86_64 AppImage](docs/badges/download-linux-zh.svg)](https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib/releases/download/v0.3.0/BingWallpaperLib-v0.3.0-linux-x86_64.AppImage)

| 系统 | 如何运行 |
| --- | --- |
| Windows x64 | 下载单文件 exe 后直接打开。目标系统为 Windows 10 1809 及以上，已实测 Windows 11。 |
| Linux x86_64 | 在文件属性中允许作为程序执行，双击 AppImage。系统需有 GTK 4.14+ 和 WebKitGTK 6.0。支持 GNOME 和 KDE Plasma。 |

其他下载入口：[GitHub 发行页](https://github.com/pandaligx/bing-wallpaper-lib/releases/tag/v0.3.0) · [GitCode 发行页](https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib/releases/v0.3.0) · [Gitee 过渡发行页](https://gitee.com/pandaligx/bing-wallpaper-lib/releases)。旧系统可继续使用 [Windows 0.2.37](https://github.com/pandaligx/bing-wallpaper-lib/releases/tag/v0.2.37)。

![壁纸库首页，左侧按年月导航，右侧展示最新摄影及历史图库](docs/nsh-compact/windows-home-light.png)

## 浏览与下载

- 首页从最新日期开始，可按年、月跳转。离线时能浏览归档，联网后每 30 分钟刷新。打开 1080p 预览后用方向键切图，按 Esc 返回。
- 在下载中心选择当月、全部历史、收藏或日期范围，再点「开始下载」。支持原图 UHD、4K、2K 和 1K，可以暂停、重试或清理任务。符合条件的已有图片会直接复用。
- 本地图库读取你选择的文件夹。可以预览、设为壁纸或批量删除，删除前会显示所选数量。

## 自动壁纸与设置

可在固定时间每日换图，也可在登录后每 1～1439 分钟更换。周期模式支持当天首次成功使用最新图，之后从历史或收藏中随机挑选。Windows 和 Plasma 可指定显示器，GNOME 可设置整个桌面。其他 Linux 桌面使用可用的 Wallpaper Portal。

外观和界面语言默认跟随系统，另支持手动切换明暗模式和中、英、日、韩、俄、法六种语言。可在设置中调整字号、下载位置、自启和托盘。

## 从 0.2.37 升级

先从托盘退出旧版，再手动打开新版 exe。新版沿用 `%LOCALAPPDATA%\BingWallpaperLib` 中的收藏、归档和下载路径。首次修改设置会生成 `settings.pre-nsh.json`。旧版带 `.aria2` 的未完成文件会保留。

后续更新由中国大陆的 GitCode 或其他地区的 GitHub 提供。地区可在设置中单独选择，界面语言可独立切换。Gitee 仅用于本次过渡。

## 开发与来源

桌面版使用 NSH 和 Rust。仓库根目录保留旧版 Windows 工程用于迁移对照。[桌面开发与构建](desktop/README.md) · [测试记录](desktop/VALIDATION.md) · [维护说明](AGENTS.md)

内置归档每四小时同步，并合并已核实的纠错记录。照片版权归摄影师及相应权利人所有。[上游归档](https://github.com/zxyongyo/bing-daily-wallpaper) · [纠错数据](assets/data/zxyongyo-bing-wallpaper-corrections.json)

© 2023–2026 小南瓜 · [GPL-3.0](LICENSE)
