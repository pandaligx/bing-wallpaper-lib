# Windows 聚焦图库

在左侧「主页」下选择「聚焦壁纸」，即可按年月浏览、收藏或设置桌面与锁屏。聚焦原图以 SHA-256 标识，同一天可以收录多张。必应收藏继续使用原日期。

选择「原图」会保留下载文件的原始字节。选择较小的档位会按比例生成 JPEG，已有原图可以离线使用。同一原图的不同尺寸各自保存。鼠标停在照片上时，角标显示当前档位与原图实际像素所能提供的画质。

## 最新图片

GitHub Actions 每四小时请求微软 Windows 聚焦 v4 接口。每轮固定检查中国区和美国区，另外轮换 22 个市场。采集器下载并解码横、竖 JPEG，校验分辨率，以横图的字节摘要去重。重复响应保留首次收录日期。空响应、网络错误或不合格的原图不会覆盖现有索引。GitHub 与 GitCode 提供图片索引，图片仍由对应来源托管。[同步记录](https://github.com/pandaligx/bing-wallpaper-lib/actions/workflows/sync-windows-spotlight.yml) · [微软聚焦说明](https://learn.microsoft.com/windows/configuration/windows-spotlight/) · [v4 接口记录](https://github.com/ORelio/Spotlight-Downloader/blob/master/SpotlightAPI.md)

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

三个 GitHub 历史库每天 01:17 UTC 检查一次。修订号未变的来源无需重新克隆。单个站点暂时不可用时保留其已验证记录并发出警告，所有来源不可用时任务失败。归档更新时，采集器核对固定提交中的 Git 对象、下载字节、JPEG 解码结果和尺寸，生成独立的 `assets/data/windows-spotlight-history.json`。原图链接固定到完整提交哈希。图库按横图 SHA-256 合并新旧索引，重复图片保留最早可核实的日期。旧客户端仍能读取原有的微软索引。[历史同步记录](https://github.com/pandaligx/bing-wallpaper-lib/actions/workflows/sync-spotlight-history.yml)

本地重建历史索引使用 `python scripts/sync_spotlight_github.py --checkouts <临时目录>`，需要 Git、Python 和 Pillow。首次会下载候选原图；上游修订号均相同时保持索引字节不变。

日常任务运行 `scripts/sync_spotlight.py`。历史整理使用临时索引，先运行 `scripts/import_spotlight_history.py --collection … --index …`，再用 `scripts/date_spotlight_history.py` 对照固定提交的文件清单、字节长度和 Git 对象。导入微软历史接口使用 `--replay`。通过 `--promote <临时索引> --index assets/data/windows-spotlight.json` 合并有来源证据的记录。导入、去重和失败恢复测试使用 `python -m unittest discover -s scripts -p "test_sync*.py"`。

### 自动归档与检查

| 工作流 | 北京时间 | 检查内容 |
| --- | --- | --- |
| [必应](https://github.com/pandaligx/bing-wallpaper-lib/actions/workflows/sync-wallpaper-archive.yml) | 02:20 起每四小时 | 合并历史日期与纠错表 |
| [微软聚焦](https://github.com/pandaligx/bing-wallpaper-lib/actions/workflows/sync-windows-spotlight.yml) | 02:43 起每四小时 | 校验原图，更新图集及预览 |
| [聚焦历史](https://github.com/pandaligx/bing-wallpaper-lib/actions/workflows/sync-spotlight-history.yml) | 每日 09:17 | 比对三个来源的公开提交，复用已核验的 Git 对象 |
| [聚焦缩略图](https://github.com/pandaligx/bing-wallpaper-lib/actions/workflows/sync-spotlight-cards.yml) | 每日 12:08 | 扫描全部图集，修复缺失或损坏的预览和原图长度记录 |
| [GitCode 镜像](https://github.com/pandaligx/bing-wallpaper-lib/actions/workflows/mirror-to-gitcode.yml) | 03:13 起每四小时 | 比较公开 main 和版本标签 |

前四项按分支排队。手动选择开发分支可以演练采集和校验，只有默认分支会写回。任务启动后读取最新快照，只有内容变化时才提交。原图只在任务的临时目录中短暂保存。

三项聚焦任务共用 `.github/workflows/spotlight-index.yml`。每轮一起检查四份 JSON、每张照片的原图字节数、JPEG 缩略图和 WebP 离线预览。全部通过才能提交。手工导入后，在项目根目录运行以下命令执行同样的完整性检查并补齐缺项。

```sh
python scripts/spotlight_cards.py --limit 5000 --lengths desktop/ext/wallpaper-native/spotlight-bytes.tsv
```

GitCode 采用 Pull 镜像。定时巡检允许已知祖先提交短暂落后，任务摘要会列出两端哈希、待同步数量和最早等待时间。最早的待同步提交满 24 小时、分支分叉、标签不一致或重试后仍无法读取时，巡检会报错。此时请检查 GitCode 项目设置中的仓库镜像。主分支推送、版本标签推送和手动镜像检查仍要求两站完全一致，最长等待 135 分钟。归档任务独立报告采集结果。
