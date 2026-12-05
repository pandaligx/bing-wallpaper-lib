# Windows 聚焦图库

在左侧「主页」下选择「聚焦壁纸」，即可按年月浏览、收藏或设置桌面与锁屏。聚焦原图以 SHA-256 标识，同一天可以收录多张。必应收藏继续使用原日期。

选择「原图」会保留下载文件的原始字节。选择较小的档位会按比例生成 JPEG，已有原图可以离线使用。同一原图的不同尺寸各自保存。鼠标停在照片上时，角标显示当前档位与原图实际像素所能提供的画质。

## 最新图片

GitHub Actions 每四小时请求微软 Windows 聚焦 v4 接口的中国区和美国区。采集器下载并解码横、竖 JPEG，校验分辨率，以横图的字节摘要去重。重复响应保留首次收录日期。空响应、网络错误或不合格的原图不会覆盖现有索引。GitHub 与 GitCode 提供图片索引，图片仍由对应来源托管。[同步记录](https://github.com/pandaligx/bing-wallpaper-lib/actions/workflows/sync-windows-spotlight.yml) · [微软聚焦说明](https://learn.microsoft.com/windows/configuration/windows-spotlight/) · [v4 接口记录](https://github.com/ORelio/Spotlight-Downloader/blob/master/SpotlightAPI.md)

## 历史照片和日期

历史索引由本项目独立生成。每条记录保留原文件地址、实际尺寸和 SHA-256。带来源的照片可在预览中打开原始记录。图片权利归各自权利人。

| 来源 | 纳入条件 | 日期含义 |
| --- | --- | --- |
| 微软聚焦接口的公开网页存档 | 核实微软域名、聚焦投放位、横竖原图和实际尺寸。旧接口提供摘要时，还须与原文件相符 | 保存该响应的日期 |
| 2016 年 Windows Spotlight 合集 | 从公开原始文件列表读取横图。下载时核对字节数、档案馆 SHA-1 并完整解码，独立计算 SHA-256 | 合集标注的日期，逐张首发日期未知。[合集原页](https://archive.org/details/153-dcjoz-uw) |
| 公开分享的 Windows 壁纸合集 | 只收入与独立 Windows 聚焦快照的 Git 对象及所下载文件 SHA-256 相符的照片。普通桌面壁纸、尺寸相同但字节不同的图片均排除 | 取能够核实的较早观察日期。[分享来源](https://archive.org/details/z-save-windows-spotlight-images-as-wallpapers-windows-central) · [逐日采集记录](https://github.com/liuyal/SpotLightSaver) |
| SpotLightSaver | 读取按年月日归档的横图，只收录完整解码且至少有 1920×1080 像素的原文件 | 原采集目录标注的日期，覆盖 2020 至 2023 年。[来源](https://github.com/liuyal/SpotLightSaver) |
| SpotlightWallpapers 与 leijiancd/spotlight | 检查聚焦目录中保留的原始文件，排除竖图和低分辨率图片 | Git 中首次能证明同一路径下存在相同字节的提交日期，覆盖 2016 至 2018 年。[SpotlightWallpapers](https://github.com/OsaPL/SpotlightWallpapers) · [leijiancd/spotlight](https://github.com/leijiancd/spotlight) |

历史照片保留来源文件的尺寸。1920×1080 原文件按 1080p 展示。部分旧微软链接如今会返回 100×125 的占位 JPEG，这些文件会被排除。年月导航仅显示实际收录的月份。

## 维护

三个 GitHub 历史库每天 01:17 UTC 检查一次。归档更新时，采集器核对固定提交中的 Git 对象、下载字节、JPEG 解码结果和尺寸，生成独立的 `assets/data/windows-spotlight-history.json`。原图链接固定到完整提交哈希。图库按横图 SHA-256 合并新旧索引，重复图片保留最早可核实的日期。旧客户端仍能读取原有的微软索引。[历史同步记录](https://github.com/pandaligx/bing-wallpaper-lib/actions/workflows/sync-spotlight-history.yml)

本地重建历史索引使用 `python scripts/sync_spotlight_github.py --checkouts <临时目录>`，需要 Git、Python 和 Pillow。首次会下载候选原图；上游修订号均相同时保持索引字节不变。

日常任务运行 `scripts/sync_spotlight.py`。历史整理使用临时索引，先运行 `scripts/import_spotlight_history.py --collection … --index …`，再用 `scripts/date_spotlight_history.py` 对照固定提交的文件清单、字节长度和 Git 对象。导入微软历史接口使用 `--replay`。通过 `--promote <临时索引> --index assets/data/windows-spotlight.json` 合并有来源证据的记录。导入、去重和失败恢复测试使用 `python -m unittest discover -s scripts -p test_sync_spotlight.py`。
