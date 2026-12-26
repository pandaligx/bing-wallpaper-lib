# Windows 聚焦图库

从 0.3.5 开始，在「主页 → 聚焦壁纸」浏览的每张照片都来自至少 3840 × 2160 的横向原图。相同日期可以有多张照片。收录、收藏、预览、搜索和批量下载都按原图的 SHA-256 区分。年月导航按最早可核验的收录日期分组。

## 下载与迁移

在「设置 → 下载与存储 → 文件名」中填入 `{date}-{title}`，可以得到 `2026-12-11-Get your steppes in.jpg`。加号可插入日期、标题、来源、分辨率。还原默认后，必应继续保留标题、地点和原图后缀，聚焦使用相同的日期前缀和标题格式。没有正式标题时使用 Windows Spotlight。同名照片自动添加 ` (2)`、` (3)` 等序号。

选择「原图」会保留原始字节。较小的导出档位仍可从 4K 图片按比例生成 JPEG。下载位置中的旧图、旧文件名和收藏记录全部保留。低于 4K 的历史收录不再出现在在线图库，之前下载的图片仍可在本地图库打开。旧版缓存里的低分辨率条目不能重新进入搜索与下载队列。

## 来源与核验

| 来源 | 日期与核验 |
| --- | --- |
| [微软 Windows 聚焦](https://learn.microsoft.com/windows/configuration/windows-spotlight/) | [每四小时同步](https://github.com/pandaligx/bing-wallpaper-lib/actions/workflows/sync-windows-spotlight.yml)。每轮检查中国、美国和轮换市场，读取桌面横图原件，完整解码并计算摘要。收录日以 UTC 记录。历史接口回放保留可核验的最早日期和来源。 |
| [WinWall-Archiver](https://github.com/GYGKHD/WinWall-Archiver) | [每日检查历史库](https://github.com/pandaligx/bing-wallpaper-lib/actions/workflows/sync-spotlight-history.yml)。只接收带确切日期的 JPEG，核对 Git 对象、首次出现该路径和字节的提交、实际像素及 SHA-256。文件日期来自原作者标注。 |

只接收宽度至少 3840、高度至少 2160、宽大于高且不超过 6400 万像素的 JPEG。低分辨率、占位、截断或摘要不匹配的文件无法进入新索引。网络完全失败时保留上轮记录。GitHub 和 GitCode 分发元数据和浏览用缩略图。原图从对应来源获取，图片权利归各自权利人。

中国区优先使用微软 Office CDN 读取同一路径的聚焦原图，历史 GitHub 原图通过固定提交的镜像和 Git 对象读取。原图下载与预览校验字节摘要和像素，缩略图仅用于浏览。切换地区不会改变图片标识或收藏。

## 维护

在仓库根目录使用安装 Pillow 的 Python。历史重建还需要 Git。日期标注是收录证据，不能据此推断微软全球首发日期。

```sh
python -m unittest discover -s scripts -p "test_sync_spotlight*.py"
python scripts/sync_spotlight.py
python scripts/sync_spotlight_github.py --checkouts target/spotlight-history
python scripts/spotlight_cards.py --lengths desktop/ext/wallpaper-native/spotlight-bytes.tsv
```

旧版接口回放可用 `scripts/import_spotlight_history.py --replay URL --index 临时文件` 单独核实。提交前核查两个索引的原图来源、日期、尺寸，以及每个缩略图页和长度表的对应关系。不要提交原图、临时下载和本地用户数据。
