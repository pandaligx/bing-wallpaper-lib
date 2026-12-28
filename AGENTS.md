# AGENTS.md — 必应每日壁纸库

NSH 开发交付默认落在本地。维护者保管 Windows Authenticode 签名，公开测试版与正式版均需维护者明确授权。发布前核验签名后的最终文件。当前验收顺序见 [桌面开发说明](desktop/README.md)。

## NSH 桌面重写分支

桌面外壳使用 NSH，主界面通过 NSH WebView 加载随程序分发的 React 和 WebGL2 组件。修改前读 `.agents/skills/liquid-glass/SKILL.md` 和 `desktop/DESIGN.md`，原版组件以 `glass/upstream.json` 锁定。顶栏、侧栏和设置入口共享窗口底色。原生兼容界面参考 `.agents/skills/glisse/SKILL.md`，设置 `BING_WALLPAPER_NATIVE_UI=1` 可单独对照。从仓库根目录运行 `pnpm -C glass run build` 和 `pnpm -C glass test`，其余命令见 `desktop/README.md`。

从 0.3.6 起，Windows 对外交付和签名只用 `BingWallpaperLib.exe`，版本与构建号写入文件资源。0.3.0 至 0.3.5 按版本名匹配附件，发布脚本会从已验证的同一份文件生成兼容入口。保留现有用户的实际安装路径。动态视频功能、测试和可选组件见 [动态壁纸开发说明](desktop/MOTION.md)。

新宿主位于 `desktop/`。从 `.agents/skills/nsh/SKILL.md` 和 `.agents/skills/nsh-design-guides/SKILL.md` 开始，开发 CLI、代码生成和原生宿主统一使用 NSH 0.11.1，来源提交 `9b9260cd8ce04e797729e424c6188f79715bce85`。项目内两份技能保留该提交的原始内容。使用 `desktop/DESIGN.md` 核对界面，使用 `desktop/README.md` 的命令运行测试和打包。

迁移基线为 `e6ce419fa63b89cb94ac94b78857e94cbe69b528`。以下 GPUI、aria2 和 Gitee 章节记录现有 0.2.37 的行为，供迁移对照。NSH 端的下载由进程内 gosh-dl 提供，归档和发行源按系统地区或用户选择决定。保留旧程序以进行 Windows 兼容测试，正式切换前分别验收 Windows 和 Linux 产物。

本文件面向后续维护本项目的开发者 / AI Agent，说明项目目标、架构设计、关键实现决策、构建与发布流程，以及已知的注意事项。

## 1. 项目简介

**必应每日壁纸库** 是一个 Windows 桌面应用，使用 Rust + [GPUI](https://gpui.rs)（Zed 编辑器同款 GPU 加速 UI 框架）+
[gpui-component](https://longbridge.github.io/gpui-component/zh-CN/) 组件库编写。

功能：

1. 自动获取开源项目 [zxyongyo/bing-daily-wallpaper](https://github.com/zxyongyo/bing-daily-wallpaper) 归档的**全部历史必应每日壁纸**，
   并用 Bing 官方 `HPImageArchive.aspx` API 补强最近数据，按"年 / 月"在左侧导航栏中分类展示。
2. 每 30 分钟后台自动检查一次是否有新的一天的壁纸发布，一旦发布立即增量更新本地列表与缓存。
3. 支持将任意一天的壁纸**下载**到本地，或**一键设置为 Windows 桌面壁纸**，下载时有**实时进度条**。
4. 下载引擎基于 [aria2](https://github.com/aria2/aria2) 的 JSON-RPC 接口，并以最高速度（多连接分片）下载。
5. 最终发布物是**单个完全静态链接的 exe**，在全新安装的 Windows 系统上无需安装任何 Visual C++
   运行库、无需联网安装依赖即可直接运行；程序启动时会自动请求管理员权限，且**不会弹出黑色控制台窗口**。
6. 支持**白天 / 夜间（浅色 / 深色）主题**，默认跟随 Windows 系统浅色/深色模式，也可在左下角设置浮层中
   手动固定为白天或夜间模式。
7. **单实例**：重复启动时会自动把已运行的窗口带到前台，而不是打开第二个窗口/第二份 aria2c.exe 进程。
8. 应用图标使用内嵌的多分辨率 `ico/icon.ico`（16~256px），任务栏/标题栏/资源管理器中均显示清晰、无锯齿的
   自定义图标；exe 的"详细信息"属性页中包含版权署名 **© 2023-2026 小南瓜**，界面“关于”弹窗也展示同样的署名。

## 2. 数据源说明（重要）

- 历史归档主数据源：[zxyongyo/bing-daily-wallpaper](https://github.com/zxyongyo/bing-daily-wallpaper) 的 `map.json`。
  该文件是 JSON 格式，字段包含 `date`、`title`（Bing 当日短标题）、`copyright`（地点/版权说明）、
  `url_preview`、`url_1080`、`url_4k` 等。本项目将 `url_4k` 保存为 `WallpaperEntry::url` 作为默认 4K
  地址；实际下载/设置壁纸时通过 `WallpaperEntry::download_url(settings.download_resolution)` 按全局分辨率
  生成最终地址。`title` 保存为 `WallpaperEntry::headline`，用于卡片标题和下载文件名前缀。
- 运行时远程源回退顺序见 `src/fetcher.rs::ZXYONGYO_ARCHIVE_URLS`：
  1. `https://gitee.com/pandaligx/bing-wallpaper-lib/raw/main/assets/data/zxyongyo-bing-wallpaper.json`
     （本项目 Gitee 国内镜像，优先，解决中国大陆不开 VPN 时 GitHub raw 访问慢/失败的问题）
  2. `https://cdn.jsdelivr.net/gh/zxyongyo/bing-daily-wallpaper@master/map.json`
  3. `https://fastly.jsdelivr.net/gh/zxyongyo/bing-daily-wallpaper@master/map.json`
  4. `https://raw.githubusercontent.com/zxyongyo/bing-daily-wallpaper/master/map.json`
- 本项目内置快照为 `assets/data/zxyongyo-bing-wallpaper.json`。启动时会先加载本地缓存；若缓存不存在，
  立即展示内置快照，避免无 VPN 或远程源响应慢时首页长时间空白。后台刷新时会把内置快照中缓存缺失的
  历史日期补回，再写回本地缓存，避免旧缓存永久丢失某一天。
- 自动同步：`.github/workflows/sync-wallpaper-archive.yml` 每 4 小时拉取上游 `map.json`，校验后更新
  `assets/data/zxyongyo-bing-wallpaper.json` 并提交到 GitHub。同步时会合并
  `assets/data/zxyongyo-bing-wallpaper-corrections.json` 中经过交叉核验的缺失记录，以免上游归档缺口在下一次同步时
  覆盖本项目的完整快照；若 GitHub Actions secrets 中配置了
  `GITEE_USERNAME` / `GITEE_TOKEN`，还会同步推送到 Gitee；若 Git 推送到 Gitee 失败或超时，则会用
  Gitee Contents API 兜底更新该 `map.json` 文件。`.github/workflows/mirror-to-gitee.yml`
  会在 GitHub `main` 分支每次 push 后把代码与 tag 同步到 Gitee。Gitee 仓库默认分支应保持为 `main`，
  因为软件优先读取的 raw 地址就是 `raw/main/assets/data/zxyongyo-bing-wallpaper.json`。
- 最新数据补强：Bing 官方 `HPImageArchive.aspx` 只能稳定提供最近一小段历史（`idx=0`、`idx=8`），
  更深的 `idx` 会被服务端折回最近数据。因此 `fetch_all` 会先获取 zxyongyo 历史归档，再用 Bing 官方最近窗口覆盖同日期记录。
- 日期与去重策略：Bing 官方 API 优先使用 `enddate` 作为中国区展示日期；缺少 `enddate` 时将 `startdate`
  后移一天。`merge_entries_prefer_primary` 同时按日期和 OHR 图片标识合并：同一天优先使用官方记录；同一张图片
  在官方 API 与第三方归档中相差一天时，以归档日期为准，避免 7 月 14 日被错误显示为 7 月 13 日。
- 解析实现：`src/fetcher.rs` 中的 `parse_zxyongyo_archive` / `zxyongyo_image_to_entry` /
  `bing_image_to_entry` / `dedup_by_date` / `merge_entries_prefer_primary` / `fetch_all`，并附带单元测试覆盖
  JSON 解析、官方最近数据覆盖、跨日期同图去重、内置快照可解析等情况。
- `2024-01-26` 的北鹰鸮记录曾存在但三条 URL 的 OHR 标识被错误拼接，现已在 corrections 文件中用
  `OHR.HawkOwl_ZH-CN3401920167` 单独覆盖，并由 `bundled_snapshot_is_parseable` 回归测试锁定。
- corrections 文件中的记录会在读取旧缓存和合并远程归档后再次覆盖同日记录；这保证已经存在于缓存或上游中的
  错误 URL（例如 `2026-07-08`）也会被修正，而不只是补回完全缺失的日期。
- `2024-09-17` 与 `2025-11-19` 曾从上游归档中缺失，`2026-07-08` 的阿蒂特兰湖记录则曾把分辨率数字错误拼入
  OHR 标识；三条记录现均由 corrections 文件持续覆盖，并由 `bundled_snapshot_is_parseable` 回归测试锁定日期、
  标题、OHR 标识与 4K 参数，避免后续自动同步重新引入缺口或坏链接。

## 3. 架构与模块划分

```
src/
├── main.rs             程序入口：管理员提权 → 单实例检测 → 初始化 GPUI → 主题同步 → 打开窗口 → 启动后台刷新循环
├── elevate.rs           UAC 管理员权限检测与运行时自我提权（见 §5）
├── single_instance.rs   基于命名互斥体的单实例检测，重复启动时把已运行窗口带到前台（见 §12）
├── paths.rs             应用数据目录、内置 aria2c.exe 的释放逻辑、默认/生效下载目录（见 §6、§12）
├── settings.rs          持久化应用设置（自定义下载路径），JSON 读写（见 §12）
├── model.rs             WallpaperEntry / MonthGroup 数据结构，按年月分组算法，缩略图 URL 转换
├── fetcher.rs           抓取 + 解析 zxyongyo map.json 与 Bing 官方最近窗口、去重、本地 JSON 缓存、"是否有新一天"检测
├── downloader.rs        Aria2Manager：管理内置 aria2c.exe 子进程 + JSON-RPC 客户端（见 §7、§12）
├── local_thumbnails.rs  已下载壁纸磁盘缩略图：指纹、生成、校验、失效与清理
├── wallpaper_setter.rs  调用 Windows IDesktopWallpaper / SystemParametersInfoW 设置桌面壁纸，支持多显示器
├── updater.rs           检查 GitHub Releases 最新版本，下载 + 自我替换重启（见 §14.3）
└── ui/
    └── mod.rs           主界面：左侧导航栏（主页 + 按年/月分组，支持折叠）+ 右侧内容区域
                         （首页网格视图 / 月份列表视图，预览大图弹窗、设置面板、关于弹窗、
                         新版本提醒弹窗、实时进度条）（见 §12、§14）

ico/
├── icon.ico             内嵌的多分辨率应用图标（16/24/32/48/64/72/96/128/256px）
└── icon.rc              Windows 资源脚本：图标（数字 ID `1`）+ VERSIONINFO 版本/版权信息（见 §10）

build.rs                构建脚本：在 Windows 目标上调用 embed-resource 编译 ico/icon.rc 并链接进最终 exe
```

数据流：

```mermaid
flowchart TD
    A[main.rs 启动] --> B[elevate 检测/请求管理员权限]
    B --> B2[single_instance 检测单实例]
    B2 --> C[初始化 GPUI + gpui-component]
    C --> D[打开主窗口 WallpaperLibrary]
    D --> D2[Theme::sync_system_appearance 同步系统主题]
    D --> E[加载本地 JSON 缓存快速展示]
    E --> F[后台拉取 Gitee/jsDelivr/GitHub map.json + Bing 官方最近窗口]
    F --> G[解析 JSON + 日期/OHR 去重 + 按年月分组]
    G --> H[写回本地缓存 + 刷新界面]
    H --> I[每 30 分钟循环回到 F]
    D --> J[用户点击下载/设为壁纸]
    J --> K[Aria2Manager 启动内置 aria2c.exe RPC]
    K --> L[JSON-RPC addUri + 定期轮询 tellStatus 上报进度]
    L --> M[下载完成 -> 写入 Wallpapers 目录]
    M --> N[可选：SystemParametersInfoW 设置壁纸]
    D --> O[应用退出]
    O --> P[on_app_quit 通知 Aria2Manager 优雅关闭]
```

## 4. GPUI / gpui-component 依赖说明

GPUI 目前**没有发布到 crates.io**，只能作为 Git 依赖使用，且与 `gpui-component` 的版本必须匹配（`gpui-component`
自身在其 workspace `Cargo.toml` 中固定了一个兼容的 `gpui` commit）。本项目 `Cargo.toml` 中锁定的版本：

```toml
gpui         = { git = "https://github.com/zed-industries/zed", rev = "1d217ee39d381ac101b7cf49d3d22451ac1093fe" }
gpui_platform = { git = "https://github.com/zed-industries/zed", rev = "1d217ee39d381ac101b7cf49d3d22451ac1093fe", features = ["font-kit"] }
gpui-component = { git = "https://github.com/longbridge/gpui-component", rev = "1505b1487131adbb443f6c69e87847db35bfa2d1" }
reqwest_client = { git = "https://github.com/zed-industries/zed", rev = "1d217ee39d381ac101b7cf49d3d22451ac1093fe" }
http_client    = { git = "https://github.com/zed-industries/zed", rev = "1d217ee39d381ac101b7cf49d3d22451ac1093fe" }
```

**升级注意事项**：如果需要升级 `gpui-component` 到更新的 commit，必须同时查看该 commit 时间点
`gpui-component` 仓库根 `Cargo.toml` 里 `[workspace.dependencies]` 下 `gpui = { git = ..., rev = "..." }`
锁定的具体 rev，并将本项目的 `gpui` / `gpui_platform` rev 同步更新为**完全一致**的值，否则会因为两份
`gpui` 版本不兼容导致大量类型不匹配的编译错误。

**为什么不用 `reqwest`（crates.io 版本）直接发请求？** 早期实现里为 `fetcher.rs` 和 `downloader.rs`
（访问本机 aria2 RPC）各自创建了一个独立的 `reqwest::Client`，但 `reqwest`（无论是 crates.io 版本还是
`zed-reqwest`）在底层使用 `hyper-util` 做 DNS 解析等操作时，需要运行在 **Tokio 1.x 运行时**上下文中；
而 GPUI 使用的是自己的（基于 `smol`）异步执行器，并不存在 Tokio reactor，会直接 panic：
`there is no reactor running, must be called from the context of a Tokio 1.x runtime`。
最终方案是统一改用 GPUI/Zed 生态自带的 `http_client::HttpClient` trait（通过 `cx.http_client()` /
`Entity` 的 `Context: AppContext` 拿到 `Arc<dyn HttpClient>`），它是专门适配 GPUI 执行器设计的，不依赖
Tokio。**因此本项目的 `Cargo.toml` 中特意没有直接依赖 `reqwest`，任何新增的网络请求都应该复用
`http_client::HttpClient`，不要再引入独立的 `reqwest::Client`。**

## 5. 管理员权限自动提权

见 `src/elevate.rs`。

`gpui` 自身在 Windows 上有一个 `windows-manifest` feature（默认开启），会通过 `embed-resource` 在编译期把一份
内嵌的 Windows Manifest（`asInvoker` 执行级别）写进最终的可执行文件里。由于这个清单资源的注入是从 `gpui`
crate 自身的 `build.rs` 里完成的、且 `gpui_platform` 在 Windows target 上会强制打开这个 feature，我们**没有
办法**通过下游 crate 简单地"关闭"它；如果我们自己的 `build.rs` 也尝试内嵌一份 `requireAdministrator` 的清单，
会与 `gpui` 已经内嵌的清单在链接期产生资源冲突。

因此本项目改为**运行时自我提权**方案：

1. `main()` 一开始调用 `elevate::ensure_elevated()`；
2. 内部通过 `OpenProcessToken` + `GetTokenInformation(TokenElevation)` 判断当前进程是否已是管理员；
3. 如果不是，调用 `ShellExecuteW` 并使用 `"runas"` 动词重新拉起自身（触发系统 UAC 弹窗），随后**立即返回
   `false`**，`main()` 直接 `return`，让当前这个未提权的进程退出；
4. 用户在 UAC 弹窗中确认后，新拉起的进程会以管理员身份运行，`ensure_elevated()` 检测到已提权，返回 `true`，
   继续正常初始化 GPUI 界面；
5. 如果用户取消了 UAC 弹窗（`relaunch_as_admin()` 返回 `false`），则退化为"以当前权限继续运行"，不会强制
   退出程序（避免用户彻底无法使用软件）。

## 6. 静态链接与 aria2 打包方式

### 6.1 CRT 静态链接

`.cargo/config.toml` 中为 `x86_64-pc-windows-msvc` target 配置了：

```toml
[target.x86_64-pc-windows-msvc]
rustflags = ["-C", "target-feature=+crt-static"]
```

这会把 MSVC 的 C 运行时（`vcruntime` / `ucrt`）静态链接进最终 exe，而不是依赖系统上安装的
`VCRUNTIME140.dll` / `MSVCP140.dll`（这些 DLL 需要用户手动安装"Visual C++ 可再发行组件包"才会存在）。

**已验证**：release 版本 `bing-wallpaper-lib.exe` 用 `dumpbin /dependents` 检查后，依赖列表中只有
`kernel32.dll`、`user32.dll`、`gdi32.dll`、`d3d11.dll`、`dwrite.dll` 等 **Windows 系统自带的 DLL**，
**不包含任何 VC++ 运行库 DLL**，符合"全新系统直接运行不报缺 DLL"的要求。

> 自 v0.2.36 起，已移除系统 `icu.dll` / `icuuc.dll` 依赖。`vendor/gpui_windows` 保留锁定版本的最小兼容补丁：
> 用 Rust 计算 UTF-16 字符串长度，改用 `IDWriteFactory3` 与自定义内存字体加载器、`IDXGIFactory2`，并为早期
> Windows 10 提供 DPI API 回退。升级 GPUI 时必须保留或重新核对这些修复；可运行
> `scripts/check_windows_imports.ps1` 检查发布 exe，运行 `cargo test -p gpui_windows --lib font_loader::tests`
> 检查字体兼容层。旧系统兼容性仍应在对应 Windows 版本上实际验证。

#### 首帧显示（v0.2.36）

启动前先准备本地壁纸列表；Windows 窗口在隐藏状态下设置最终尺寸，首次 GPU 帧提交成功后再异步显示，避免空白边框闪现。
隐藏窗口通过显式帧请求启动绘制，后台启动模式保持隐藏。相关实现位于 `src/main.rs` 与
`vendor/gpui_windows/src/window.rs`，隐藏尺寸回归测试为 `hidden_window_placement_applies_size_without_showing_a_frame`。

### 6.2 aria2c.exe 的打包

用户明确要求下载引擎使用 aria2 的接口。由于本项目追求"发布物是单个 exe"，**没有采用"额外分发一个
aria2c.exe 文件放在同目录"的方案**，而是：

1. 从 aria2 官方 GitHub Release 下载 Windows 64 位预编译版本（当前使用 `aria2-1.37.0-win-64bit-build1.zip`
   中的 `aria2c.exe`），放置在项目的 `assets/aria2c.exe`；
2. `src/paths.rs` 中通过 `include_bytes!("../assets/aria2c.exe")` 把这个二进制**编译期直接嵌入**进我们自己的
   Rust 可执行文件里；
3. 运行时每次需要下载时（`Aria2Manager::start`），`paths::extract_aria2c()` 会用 `create_new` 把内嵌数据释放为
   `%LOCALAPPDATA%\BingWallpaperLib\bin\aria2c-<随机 UUID>.exe`，避免高权限进程执行可被预先替换的固定路径文件；
4. 之后以子进程方式启动这个临时 `aria2c.exe`，为 RPC 随机分配本机端口和随机 secret，仅监听
   `127.0.0.1`，调用 `aria2.addUri` / `aria2.tellStatus` 等官方接口；退出时等待子进程结束并删除临时 exe。

这样最终交付物依然是**单个 exe 文件**，符合"打包成 exe"的要求，同时严格通过 aria2 官方 RPC 接口完成下载，
没有重新发明下载逻辑。发布物通过 GitHub Release 附件分发，详见 §7.3。

**最高速度配置**（在 `Aria2Manager::start` 中通过命令行参数传给 aria2c）：

```
--max-connection-per-server=16
--split=16
--min-split-size=1M
--max-concurrent-downloads=8
--max-overall-download-limit=0   # 不限速
```

**许可证提示**：aria2 使用 **GPL-2.0** 许可证。本项目以"内嵌未修改的官方预编译二进制、仅通过其公开 RPC 接口
调用"的方式使用它，二进制体积不大（约 5.4MB）。如果后续需要商业分发，请自行核实 GPL-2.0 对"内嵌未修改二进制
+ 通过标准接口调用"这种集成方式的合规要求，必要时在发布物中附带 aria2 的许可证文本与源码获取方式说明。

**进程生命周期管理**：`Aria2Manager` 实现了 `Drop`，在其被销毁时会强制终止内置的 `aria2c.exe` 子进程，避免
产生孤儿进程；同时 `shutdown(&self)` 会在应用退出时通过 `App::on_app_quit`（在 `main.rs` 中注册）主动
通过 RPC 通知 aria2 自行退出，二者互为兜底：若 RPC 调用失败或从未调用过 `shutdown`，`Drop` 仍会在进程
退出时强制终止子进程。由于 `shutdown` 只需要 `&self`（不消耗所有权），因此可以直接通过
`WallpaperLibrary` 内部共享的 `Rc<RefCell<Option<Rc<Aria2Manager>>>>` 句柄调用，无需在应用退出时尝试
回收唯一所有权。

## 7. 构建、检查与发布流程

### 7.1 环境要求

- Rust 稳定版工具链，`x86_64-pc-windows-msvc` target（`.cargo/config.toml` 已将其设为默认 `build.target`）。
- **Visual Studio Build Tools**（或完整 VS），且必须包含：
  - "使用 C++ 的桌面开发" 工作负载 / `Microsoft.VisualStudio.Component.VC.Tools.x86.x64` 组件；
  - 对应的 **Windows 10/11 SDK**（提供 `kernel32.lib` 等导入库）。
  - 不需要把 `cl.exe` / `link.exe` 手动加入 `PATH`：Rust 的 MSVC 链接器探测逻辑会自行通过注册表 /
    `vswhere` 定位已安装的 Visual Studio / Build Tools。

### 7.2 日常开发

```powershell
cargo check                          # 快速类型检查
cargo test                           # 运行 fetcher 的解析单元测试
cargo clippy --all-targets -- -D warnings   # 严格 Clippy 检查（本项目要求保持 0 警告）
```

> 首次 `cargo check` / `cargo build` 会克隆 `zed-industries/zed`（体积较大的仓库）与
> `longbridge/gpui-component`，耗时可能长达数分钟到十几分钟，属于正常现象，后续增量构建会快很多。

### 7.3 发布打包

```powershell
cargo build --release
```

产物位于 `target\x86_64-pc-windows-msvc\release\bing-wallpaper-lib.exe`。

**发布物分发方式**：本项目不再把构建产物提交进 Git 仓库（大体积二进制不适合长期存在于 Git 历史中），
而是把 release 构建出的 exe 重命名为 `bing-wallpaper-lib-vX.Y.Z-x64.exe` 后，先作为 **GitHub Release** 的
附件上传（`gh release create vX.Y.Z <exe路径> --notes ...`），再用 Gitee API 从本机上传同名 exe 到
**Gitee Release**。本机上传 Gitee 附件通常比 GitHub Actions 海外 Runner 上传更快更稳定；
`.github/workflows/mirror-release-to-gitee.yml` 仅保留为 `workflow_dispatch` 手动兜底工具。仓库根目录不再维护
`dist/` 目录；`README.md` 的"下载使用"一节同时指向 Gitee / GitHub Releases。应用内置的"检查更新"功能
（见 §14.3）优先通过 Gitee Releases 判断和下载，失败后回退 GitHub Releases，因此每次发布都必须走
GitHub Release + 打 tag + Gitee Release 附件上传的流程，不能只更新仓库文件，也不再需要手动上传第三方直链镜像。

`Cargo.toml` 中 `[profile.release]` 已配置：

```toml
[profile.release]
opt-level = 3
lto = true
codegen-units = 1
strip = true
panic = "abort"
```

以获得更小体积与更好性能（代价是增加发布构建耗时）。

## 8. 历史遗留问题与解决方案（已全部修复）

以下 4 项曾是早期版本的已知限制，现已全部修复，保留记录供后续回顾设计思路：

1. **缩略图性能**：已在 `WallpaperEntry::thumbnail_url()`（`src/model.rs`）中实现——对带有 `w=3840&h=2160`
   查询参数的现代记录（2023-02-09 起），把壁纸卡片中展示用的 `img()` 源地址替换为 `w=320&h=180` 的小尺寸
   变体，大幅减少列表滑动时的解码/带宽开销；2023-02-09 之前的记录因为 URL 不带查询参数，无法改变
   分辨率，原样返回。下载/设为壁纸时使用 `WallpaperEntry::download_url(...)` 按全局分辨率生成高清地址。
   自 v0.2.29 起，首页网格和
   月份列表的远程缩略图还会经过 `BoundedImageCache` LRU 缓存，最多保留最近使用的 120 张缩略图，旧图片会
   调用 `cx.drop_image(...)` 主动释放，避免长距离滚动后内存持续累积。
2. **单实例限制**：已在 `src/single_instance.rs` 中实现——使用命名为 `Global\BingWallpaperLib_SingleInstance`
   的全局 `Mutex`，重复启动时通过 `GetLastError() == ERROR_ALREADY_EXISTS` 检测到已有实例在运行，尝试通过
   `FindWindowW`（按窗口标题匹配 `paths::APP_NAME`）+ `SetForegroundWindow` 将其带到前台，然后当前（新）进程
   直接退出（见 §12）。
3. **aria2 优雅关闭未接入应用生命周期**：已将 `Aria2Manager::shutdown(&self)` 通过 `cx.on_app_quit`（`main.rs`）
   接入应用退出流程，见 §6.2 末尾“进程生命周期管理”一段。
4. **下载进度 UI**：已在 `src/ui/mod.rs` 中实现——`run_download` 会以 300ms 间隔轮询 `Aria2Manager::tell_status`，
   把 `completedLength` / `totalLength` 计算出的百分比写入 `WallpaperLibrary::progress`（`HashMap<NaiveDate, f32>`），
   并通过 `cx.notify()` 触发重新渲染；卡片中使用 gpui-component 的 `Progress` 组件（`gpui_component::progress::Progress`）
   实时展示进度条与百分比文本，下载中的按钮会自动禁用（避免重复提交）。

## 9. 图标资源与控制台窗口隐藏

### 9.1 为什么任务栏图标会丢失

`gpui` 自身在 Windows 平台层（`gpui_windows::platform::load_icon()`）会通过 `LoadImageW(module,
PCWSTR(1 as _), IMAGE_ICON, ...)` **按固定的数字资源 ID `1`** 去查找应用图标（用于窗口类/任务栏）。
如果 `.rc` 文件中的图标资源使用的是符号名（如 `IDI_ICON1`）而非数字 `1`，`rc.exe` 会将其编译为一个
**名称键控**的资源，导致 `load_icon()` 找不到对应 ID 而静默失败（`unwrap_or_default()` 返回空 `HICON`），
表现为任务栏/窗口左上角完全没有图标。**因此 `ico/icon.rc` 必须使用字面量数字 ID**：

```rc
1 ICON "icon.ico"
```

若以后需要新增其他图标/位图类资源，请勿使用数字 `1`（已被图标占用）与 `1 VERSIONINFO`（已被版本信息
占用，两者资源类型不同所以不会冲突）占用的 ID。

### 9.2 多分辨率图标生成

`ico/icon.ico` 需覆盖 16/24/32/48/64/72/96/128/256px 共 9 个尺寸，才能在 Windows 不同地方（任务栏、
标题栏、资源管理器大/小图标视图、Alt+Tab 切换器等）都显示清晰、无锯齿的图标，而不是由系统
对单一尺寸位图做缩放。本项目使用 `scripts/generate_ico.ps1`（基于 .NET `System.Drawing`，无需安装
任何额外工具如 ImageMagick）从一张高分辨率源图重新采样生成包含全部 9 个尺寸的标准 ICO 容器（每个尺寸都以
支持 alpha 通道的 PNG 内嵌编码，Windows Vista 及以上均支持）。若以后需要更换图标，可运行：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/generate_ico.ps1 -SourcePath <新图标.ico或.png> -OutputPath ico/icon.ico
```

`scripts/check_ico.ps1` 可用于验证一个 `.ico` 文件实际包含哪些尺寸。

### 9.3 隐藏黑色控制台窗口

`src/main.rs` 顶部使用：

```rust
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
```

仅在 **release 构建** 时把二进制的 Windows 子系统标记为 `windows`（GUI 子系统），从而使最终发布的 exe
启动时不会弹出黑色控制台窗口。**注意：故意用 `cfg_attr(not(debug_assertions), ...)` 而不是无条件地写
`#![windows_subsystem = "windows"]`**——因为该属性是 crate 级别的，`cargo test` 会用同一份 `main.rs` 编译测试
二进制；若无条件开启 `windows` 子系统，测试二进制也会变成 GUI 子系统程序，导致 `cargo test` 无法正常
输出测试结果（进程会安静地“挂住”，不返回任何控制台输出）。`debug_assertions` 在 dev/test 构建中默认开启、
在 `--release` 中默认关闭，恰好区分了这两种场景。

### 9.4 VERSIONINFO 版权信息

`ico/icon.rc` 首行使用 `#pragma code_page(65001)` 声明 UTF-8 编码，以便直接在 `VALUE` 字符串字面量中使用
中文与 `©` 符号，包括 `LegalCopyright "© 2023-2026 小南瓜"`、`ProductName "必应每日壁纸库"` 等字段，
最终会展示在 Windows 资源管理器中 exe 文件属性对话框的“详细信息”标签页中。同样的版权文本也以普通
`SharedString` 常量（`COPYRIGHT`）形式在 `src/ui/mod.rs` 的“关于”弹窗中展示。

> 提示：终端/控制台直接打印这些字段时，`©` 有时会因为 PowerShell 控制台代码页显示为 `?`，这只是
> 显示层问题，实际存储的 Unicode 字符（U+00A9）是正确的（可通过 `[System.Diagnostics.FileVersionInfo]`
> 读取并逐字符检查 `[int][char]` 验证）。

## 10. 主题（白天/夜间模式）

`gpui-component` 自带 `Theme::sync_system_appearance(window: Option<&mut Window>, cx: &mut App)`
（`gpui_component::theme` 模块），内部优先读取 `window.appearance()`（若无窗口则回退到 `cx.window_appearance()`），
把结果传给 `Theme::change(mode, window, cx)`。`gpui_component::init(cx)` 内部默认会先把主题设为 `ThemeMode::Light`，
满足“默认白天主题”的要求；本项目在 `main.rs` 的 `open_window` 回调中，在窗口创建后立即调用一次
`Theme::sync_system_appearance`，若系统当前为深色模式则会覆盖为深色，否则保持默认的浅色。

为了实现“运行时跟随系统主题实时切换”（而不仅仅是启动时检测一次），还使用了 `gpui` 自带的
`Window::observe_window_appearance(callback)` 订阅窗口外观（appearance）变化事件（底层在 Windows 上监听
`WM_SETTINGCHANGE`/主题相关消息）。自 v0.2.6 起，`AppSettings::theme_preference` 允许用户在左下角设置浮层中
选择“跟随系统 / 白天 / 夜间”：只有在“跟随系统”模式下，窗口外观变化回调才会再次调用
`Theme::sync_system_appearance`；若用户手动固定白天或夜间，则系统主题变化不会覆盖用户选择。

### 10.1 多语言（i18n）

`src/i18n.rs` 定义 `LanguagePreference` 与内置翻译表，支持跟随 Windows 系统语言、English、简体中文、
日本語、한국어、Русский、Français；不支持的系统语言回退到英文。选择保存在 `AppSettings::language`，
运行时切换会同时调用 `gpui_component::set_locale`，使组件库自带的日期选择器等控件同步更新语言。
左侧栏底部设置按钮右侧的国旗按钮负责打开语言菜单。仓库默认主页 `README.md` 使用英文，
`README.zh-CN.md` 提供简体中文版本，两者顶部互相链接。

## 11. 单实例检测

见 `src/single_instance.rs`。使用 `CreateMutexW(None, false, "Global\\BingWallpaperLib_SingleInstance")`
创建/打开一个全局命名互斥体。第一个启动的进程会成功创建它并一直持有到进程退出（句柄故意不调用
`CloseHandle`，而是用 `std::mem::forget` 让它活到进程结束，由操作系统回收）；后续进程创建同名互斥体时会返回
一个指向已存在对象的句柄，同时 `GetLastError()` 会返回 `ERROR_ALREADY_EXISTS`，据此判断“已有实例在
运行”，此时尝试通过 `FindWindowW(None, APP_NAME)` 找到已运行实例的主窗口并调用 `ShowWindow(SW_RESTORE)` +
`SetForegroundWindow` 将其带到前台，然后新进程直接退出（`main()` 返回，不初始化 GPUI）。

> 注意：`FindWindowW` 按窗口标题精确匹配 `paths::APP_NAME`（即窗口标题栏文字），若以后修改了 `TitlebarOptions`
> 中的 `title`，需同步更新这里的匹配逻辑。

## 12. 首页网格 / 预览弹窗 / 设置面板 / 侧边栏折叠

本节记录本轮新增的四项交互功能的实现方式，以及实现过程中踩到的两个关键坑
（GPUI 对话框渲染时机、内置 aria2c.exe 的黑框闪烁问题），供后续维护参考。

### 12.1 首页网格视图（默认视图）+ 虚拟列表滚动

`src/ui/mod.rs` 中的 `WallpaperLibrary` 现在有一个 `view_mode: ViewMode`
字段（`ViewMode::Home` / `ViewMode::MonthDetail`），默认是 `Home`。

- `set_entries` 在刷新 `groups` 的同时，把全部壁纸摊平成一个按日期倒序的
  `flat_entries: Vec<WallpaperEntry>`，供首页网格直接使用，避免每次
  渲染都要重新遍历/克隆全部分组。
- 首页网格现在基于 `gpui_component::v_virtual_list` 渲染：渲染时会根据
  `window.viewport_size().width` 与侧边栏折叠状态动态计算每行列数（默认窗口约 3 列，窗口拉宽后自动增加列数），
  再把 `flat_entries` 按行切分；每行固定 `HOME_GRID_ROW_HEIGHT`，只渲染当前可见范围内的行。这样即使列表扩展到数千张壁纸，也不会一次性创建所有卡片，也不会在宽窗口下只占左侧 3 列。
- 首页右侧滚动条改由 `VirtualListScrollHandle` 驱动，仍保留右下角“回到顶部”按钮；
  回顶时直接重置虚拟列表滚动偏移。
- 点击左侧导航栏的"主页"菜单项（图标 `IconName::GalleryVerticalEnd`）会把
  `view_mode` 设回 `Home`，但**不会清空** `selected_key`；点击某个年/月条目
  会把 `view_mode` 设为 `MonthDetail` 并更新 `selected_key`。因此"主页 →
  某月 → 再回主页 → 再点回该月"时，月份视图会自动恢复到之前浏览的位置，
  不需要额外的状态保存/恢复逻辑。

### 12.2 悬停预览按钮（纯 CSS group-hover，无状态开销）

首页网格每张卡片的图片区域使用 GPUI 的 *group* 机制实现悬停显效，
不依赖任何 `cx.notify()`/应用状态：

- 卡片外层容器调用 `.group(format!("home-card-{date}"))` 声明一个具名分组
  （分组名必须按日期等唯一标识区分，否则多张卡片会互相干扰彼此的悬停状态）。
- 图片下方叠加一个 `.absolute().bottom_0().left_0().right_0()` 的半透明按钮
  条，默认 `.opacity(0.)`，并用
  `.group_hover("home-card-{date}", |style| style.opacity(1.))` 声明"当同名
  分组被悬停时不透明度变为 1"。这个判定完全在 GPUI 的样式解析/绘制阶段完成，
  不会触发额外的 `Context::notify` 或重新渲染，因此鼠标划过网格时非常流畅。

月份列表视图（旧版）里的卡片则直接在"下载"按钮右侧常驻展示一个"预览图片"
按钮，不使用悬停效果（用户需求里只要求首页网格使用悬停展示）。

### 12.3 预览大图：基于 `gpui_component::dialog` 的弹窗；设置面板为左下角浮层

两个弹窗都通过 `window.open_dialog(cx, move |dialog, _window, cx| { ... })`
（`gpui_component::WindowExt` trait）按需创建，而不是常驻组件：

- **预览弹窗**（`WallpaperLibrary::open_preview_dialog`）：展示原始高清大图
  的 1080p 预览版本（`entry.preview_url()`，不是缩略图；下载/设为桌面壁纸仍使用
  `entry.preview_url()` 的 1080p 预览地址；下载/设为桌面壁纸仍走 `entry.download_url(...)`）+ 标题，底部 `DialogFooter` 提供"下载"/"设为
  桌面壁纸"按钮，点击后复用已有的 `start_download`/`set_as_wallpaper` 方法
  并立即 `window.close_dialog(cx)`。自 v0.2.29 起，预览弹窗内部单独创建
  `RetainAllImageCache`，只包住当前预览图；弹窗关闭后缓存实体释放，触发 GPUI 的
  `observe_release` / `cx.drop_image(...)` 清理图片资源。
- **设置弹窗**（`WallpaperLibrary::open_settings_dialog`）：一个
  `gpui_component::input::InputState` 文本框用于手动输入/编辑下载保存路径，
  配一个"在资源管理器中打开"按钮（`std::process::Command::new("explorer")`）
  和一个"保存"按钮（写入 `AppSettings` 并持久化，见 §12.5）。

> **⚠️ 关键坑：`gpui_component::Root` 不会自动渲染已打开的对话框/通知/
> Sheet。** `Root::render()`（`root.rs`）本身只画 `self.view`（也就是我们的
> `WallpaperLibrary`）+ tooltip/菜单遮罩层，`active_dialogs` / `active_sheet`
> / 通知队列虽然会被 `open_dialog`/`open_sheet`/`push_notification` 正确写入
> `Root` 的状态，但**必须由业务代码自己**在顶层视图的 `render()` 里手动加上：
> ```rust
> .children(Root::render_dialog_layer(window, cx))
> .children(Root::render_notification_layer(window, cx))
> ```
> （参考 gpui-component 仓库自带的 `examples/dialog_overlay/src/main.rs`。）
> 本项目一开始漏掉了这一步，导致点击"预览图片"/设置按钮后 `open_dialog`
> 调用本身没有报错、状态也确实写入了，但界面上完全没有任何反应（因为没人把
> `active_dialogs` 画出来）。修复方式是让 `WallpaperLibrary::render` 的
> `_window` 形参从占位符改为真正使用的 `window`，并在返回的元素树末尾追加
> 上面两行 `.children(...)`。

> **⚠️ 关键坑：对话框 builder 闭包里不能 `.read()`/`.update()` 正在渲染它
> 自己的那个 Entity（会直接 panic 崩溃）。** `render_dialog_layer` 是从
> `WallpaperLibrary::render()` 内部调用的，也就是说对话框的 `build` 闭包是
> **在 `WallpaperLibrary` 自身处于"正在被渲染/更新"状态期间**被执行的。如果
> 这个闭包里又通过 `cx.entity()` 捕获的 `view: Entity<WallpaperLibrary>` 去
> 调用 `view.read(cx)`（哪怕只是读一个字段），GPUI 的 entity 借用检查会立刻
> panic：`cannot read bing_wallpaper_lib::ui::WallpaperLibrary while it is
> already being updated`，表现为点击"预览图片"后应用直接闪退。修复方式是把
> 任何需要从 `self` 读取的数据（例如按钮要不要禁用的 `downloading` 状态）
> **在调用 `window.open_dialog` 之前**、还处于普通的 `&self` 方法体中时就
> 提前计算好并按值捕获进闭包，闭包内部只使用这个快照值，不再对 `view`
> 做任何 `.read()`（`.update()`/触发下载等操作仍然可以在按钮的 `on_click`
> 里对 `view` 调用，因为那是在一次新的、独立的点击事件分发中执行的，不会跟
> 渲染过程重入冲突）。详见 `WallpaperLibrary::open_preview_dialog` 的实现
> 与函数文档注释。

### 12.4 侧边栏折叠

`gpui_component::sidebar` 本身就内置了折叠支持，不需要手写宽度动画：

- `Sidebar::new("main-sidebar").collapsible(SidebarCollapsible::Icon)`
  声明折叠模式为"收起为纯图标窄栏"（另外两种是 `Offcanvas` 整体滑出和
  `None` 禁用折叠）。
- `.collapsed(self.sidebar_collapsed)` 由 `WallpaperLibrary` 自己的
  `sidebar_collapsed: bool` 字段驱动。
- 侧边栏头部内置了现成的 `SidebarToggleButton`（自带
  `IconName::PanelLeftOpen`/`PanelRightOpen` 两种状态图标，不是 emoji），
  点击时切换 `sidebar_collapsed` 并 `cx.notify()`；宽度变化由 `Sidebar`
  内部动画完成。
- 收起状态下，侧边栏头部的软件名称/副标题会通过 `.when(!sidebar_collapsed, |this| ...)` 隐藏，只保留
  图标按钮，避免窄栏下文字挤压换行。侧边栏底部不再展示版权文字，版权信息统一放在“关于”弹窗。

### 12.5 设置系统与自定义下载路径 / 主题偏好 / 清空缓存

新增 `src/settings.rs`：`AppSettings { download_dir: Option<PathBuf>, theme_preference: ThemePreference }`，
以 JSON 形式持久化到 `app_data_dir()/settings.json`（复用 `paths::app_data_dir`）。

- `paths::wallpapers_dir()` 现在委托给
  `AppSettings::load().effective_download_dir()`：若用户设置了自定义路径则
  使用并确保目录存在，否则回退到原来的默认路径（现拆分为新函数
  `paths::default_wallpapers_dir()`）。
- 保存设置时（`WallpaperLibrary::apply_download_dir`），若 aria2 常驻进程
  已经启动，会额外调用新增的 `Aria2Manager::change_download_dir`（基于
  `aria2.changeGlobalOption` RPC，见 `src/downloader.rs`）让新目录立即对
  **之后新提交**的下载任务生效（已经在进行中的任务不受影响，这是
  aria2 自身该 RPC 方法的行为限制，不是本项目的簡化）。
- 自 v0.2.9 起，“选择并保存”会调用 `src/folder_picker.rs` 中基于 Windows `IFileOpenDialog` +
  `FOS_PICKFOLDERS` 的系统文件夹选择窗口，让用户直接选择壁纸下载目录；选择成功后会同步更新输入框、写入
  `settings.json`，并通过 `Aria2Manager::change_download_dir` 让后续下载立即使用新目录。文本输入框仍保留，
  用于展示当前路径和兼容手动粘贴。
- 自 v0.2.6 起，设置入口不再打开居中对话框，而是在主界面左下角（侧边栏设置按钮上方）渲染一个类似抖音的
  侧边栏浮层；浮层中包含下载路径、主题偏好（跟随系统/白天/夜间）、清空壁纸缓存、检查更新、关于软件。
- “清空壁纸缓存”只删除 `paths::cache_file()` 对应的本地 JSON 缓存文件，不清除当前内存中已展示的列表；下次后台
  刷新或重启后会重新从远端数据源拉取并写回缓存。
- 自 v0.2.12 起，收藏列表保存到 `paths::favorites_file()`（`favorites.json`），内部只记录 `NaiveDate` 日期集合；
  左侧导航栏“我的收藏”按日期倒序展示收藏壁纸。设置浮层的批量下载支持“全部历史 / 当前月份 / 收藏”，会跳过已存在的
  `WallpaperEntry::file_name()` 目标文件。
- 自 v0.2.13 起，设置浮层的批量下载增加“日期范围”输入，支持只填开始日期、只填结束日期或填写完整闭区间；同版本新增
  `AppSettings::wallpaper_target`，可选择“同步全部显示器”或某个 `IDesktopWallpaper` 枚举到的显示器，之后所有“设为桌面壁纸”按钮
  都会按该目标生效。
- 自 v0.2.14 起，设置浮层改为“左侧项目列表 + 鼠标悬停右侧展开详情面板”的二级浮层结构，不再点击后向下展开/收起，避免设置项变多后
  左下角浮层占用过高或显示不全。

### 12.6 内置 aria2c.exe 的黑色控制台窗口闪烁

即使 `Aria2Manager::start` 已经把子进程的 `stdin`/`stdout`/`stderr` 全部
重定向到 `Stdio::null()`，Windows 仍然会在**没有父进程控制台可继承**的
情况下（本项目 release 构建是 `windows_subsystem = "windows"`，没有任何
控制台）为这个控制台子系统程序（`aria2c.exe`）短暂新建一个黑色控制台
窗口再立即被我们的重定向掩盖内容——但窗口本身仍然会闪烁可见。修复方式是在
`Command::spawn` 之前，通过 `std::os::windows::process::CommandExt::
creation_flags` 传入 `CREATE_NO_WINDOW`（`0x08000000`）标志，让系统压根
不为该子进程创建控制台，从根源上消除闪烁（而不是设法把已创建的窗口隐藏）。

### 12.7 侧边栏底部悬停动画范围过大 / 折叠后子项无法点击 / 原生标题栏与内容区颜色不一致

本轮修复的三个体验问题，记录实现方式与根因供后续参考：

**① 设置按钮悬停时出现两层叠加动画。** 根因是 `gpui_component::sidebar::SidebarFooter`
这个组件本身的 `RenderOnce::render`（`crates/ui/src/sidebar/footer.rs`）内部把整个
footer 包了一层 `h_flex().hover(|this| this.bg(...))`——也就是说只要鼠标移动到
"整个 footer 区域"（哪怕是空白处），就会触发一次背景高亮动画；而 footer 里的
设置按钮自身（`Button::new(...).ghost()`）又有一层自己的 hover 高亮，两者叠加导致
"先出现一大块高亮，再出现按钮自身高亮"的观感。**修复方式**：不再使用
`SidebarFooter::new()` 包装内容，而是直接把一个普通的 `v_flex()`（自己控制
`gap_2()`/`p_2()`/`w_full()` 排版）传给 `Sidebar::footer(...)`——`footer()` 方法
签名是 `fn footer(mut self, footer: impl IntoElement) -> Self`，本来就不要求
必须传 `SidebarFooter`，所以这样替换是安全的。这样 footer 区域不再有整体 hover
背景，只保留设置按钮自身的悬停反馈。

**② 侧边栏折叠为纯图标模式后，年份日历图标点击没有任何反应。** 这不是
 bug，而是这些图标本身代表的是"年份分组"（`SidebarMenuItem` 的
`children(month_children)`），点击后的默认行为是展开/收起子级月份列表，但
折叠模式下子级本来就不可见/不可展开，所以看起来像是"点了没反应"。由于
"年份"本来就不是一个可以直接跳转的目标页面（真正可导航的是它的子级
"月份"），修复方式采用用户建议的第二种方案：**折叠状态下直接隐藏整个
"归档"分组**（`SidebarGroup::new("归档").child(sidebar_menu)`），只保留
"导航"分组下的"主页"和 footer 里的"设置"两个始终可点击、语义明确的图标按钮。
实现为 `Sidebar` 链式调用上的 `.when(!sidebar_collapsed, |this| this.child(...))`
（`FluentBuilder::when`，`Sidebar` 本身满足 `Sized` 约束，可以直接链式使用）。

**③ 原生 Windows 标题栏颜色与下方内容区背景色不协调（白天/夜间两套主题
下都存在）。** 根因是 `main.rs` 中最初的 `TitlebarOptions { appears_transparent:
false, .. }` 会让 Windows 绘制**系统原生的标题栏**，其颜色由 Windows 自身的
非客户区主题决定，与我们应用内部 `cx.theme().background` 的配色**是两套完全
独立的颜色系统**，因此无法做到"沉浸色"一致。**修复方式**：
1. `main.rs` 中把 `appears_transparent` 改为 `true`（不再让 Windows 绘制原生
   标题栏，转为"客户区标题栏"模式），但**仍然保留 `title: Some(APP_NAME)`
   不变**——`title` 字段同时也是任务栏/Alt+Tab 显示的窗口名，也是
   `src/single_instance.rs` 里 `FindWindowW` 精确匹配已运行实例的依据，如果
   连带把它设为 `None`（`gpui_component::TitleBar::title_bar_options()` 默认
   给的值）会导致窗口标题变成空字符串，进而破坏单实例检测；这两个字段
   在 `gpui_windows` 的窗口创建逻辑（`WindowsWindow::new`）里是完全独立读取的，
   可以只改 `appears_transparent` 而不改 `title`。
2. `src/ui/mod.rs` 的 `WallpaperLibrary::render` 顶层改为
   `v_flex().size_full().bg(cx.theme().background)
   .child(title_bar).child(main_row)`（`main_row` 就是原来的
   "侧边栏 + 右侧内容" 那个 `h_flex`，现在改为 `flex_1().min_h_0().w_full()`），
   其中 `title_bar` 是 `gpui_component::TitleBar::new().child(...)`
   （`TitleBar` 已通过本文件顶部的 `use gpui_component::*;` 引入，无需额外
   `use`）。`TitleBar` 自己的 `RenderOnce` 实现（`crates/ui/src/title_bar.rs`）
   默认背景色是 `cx.theme().tokens.title_bar`，其 schema 定义
   （`crates/ui/src/theme/schema.rs`）里明确写着
   `apply_background_color!(title_bar, fallback = tokens.background)`——也就是说
   只要主题没有单独覆盖 `title_bar.background`，它就会自动回退成和内容区
   完全相同的 `background` 颜色，天然满足"沉浸色"一致的要求，白天/夜间两套
   主题都无需手工设置颜色即可自动生效。`TitleBar` 同时自带了 Windows 下的
   最小化/最大化/关闭按钮绘制（`WindowControls`，内部通过
   `window_control_area(...)` 让 Windows 按系统标准处理这些区域的点击，
   不需要我们自己写点击逻辑）。

## 14. 首页回顶按钮/右侧滚动条、关于弹窗、自动检测更新

本轮新增三项功能的实现方式，供后续维护参考。

### 14.1 首页右侧滚动条 + 回到顶部按钮

`gpui_component::scroll::ScrollableElement`给 `Div`/`Stateful<E>` 提供了 `.vertical_scrollbar(&handle)`
方法，内部实现为向 `self` 追加一个绝对定位的滚动条子元素，因此调用它的容器自身（或祖先）
必须处于 `.relative()` 定位上下文中。

`render_home_view` 现在把原来单一的 `#home-scroll` div 包了一层新的 `#home-scroll-wrap`
（`.relative().flex_1().min_h_0()`），内层仍是原来的滚动容器（改为 `.size_full()`，因为 `.flex_1()`
现由外层 wrap div 提供），外层 wrap div 再追加两个兄弟元素：

1. `.vertical_scrollbar(&self.home_scroll_handle)` —— 右侧可拖动的滚动条，`ScrollHandle` 本身
   就实现了 `ScrollbarHandle` trait，无需额外包装。
2. 一个绝对定位在右下角（`.absolute().bottom_6().right_6()`）的半透明“回到顶部”按钮
   （`IconName::ArrowUp` + `.ghost().opacity(0.6)`），点击时调用
   `self.home_scroll_handle.set_offset(point(px(0.), px(0.)))` 将滚动偏移重置为零。

### 14.2 设置面板中的“关于”弹窗

`render_settings_panel` 的左下角浮层中包含“检查更新”、“关于软件”等按钮。点击“关于软件”会调用自由函数
`open_about_dialog(window, cx)`（不需要 `&self`，因此放在 `impl WallpaperLibrary` 块外面），内部再调用
`window.open_dialog` 弹出独立对话框，展示：

- 软件名称（`paths::APP_NAME`）+ 当前版本号（`updater::CURRENT_VERSION`）；
- 一句简介 + 一个版本/版权信息卡片；
- 致谢开源项目一句话 + 两个短标签 `.outline()` 按钮（“数据源项目”/“项目主页”），点击通过
  `cx.open_url(...)` 打开对应 GitHub 页面，避免在界面中直接展示过长 URL；
- 底部 `DialogFooter` 只有一个“关闭”按钮，调用 `window.close_dialog(cx)`。

因为 `Root.active_dialogs` 是 `Vec`（堆栈），从设置浮层里的按钮再弹出关于对话框完全安全，会盖在主界面之上，
不需要额外处理堆栈关系。

> **⚠️ 关键坑（自 v0.2.2 修复）：不要为了拿到 `&mut Window` 而先 `window.update(cx, |_, window,
> app_cx| { view.update(app_cx, ...) })` 包一层。** `WindowHandle<Root>::update` 内部会先对
> `Root` 这个 Entity 加锁（lease），如果在它的闭包里面又间接调用了任何会再次对 `Root`
> 加锁的函数（最典型的就是 `window.open_dialog(...)` / `window.push_notification(...)` /
> `window.close_dialog(...)` 等 `gpui_component::WindowExt` 方法，它们内部都是通过 `Root::update`
> 实现的），就会触发 GPUI 的同一 Entity 重入锁定 panic（`cannot update
> gpui_component::root::Root while it is already being updated`），而 release 构建下
> `panic = "abort"` 会让进程直接静默退出（表现为“卡死闪退”，不会有任何弹窗/日志）。
>
> 这个 bug 实际发生在 `main.rs` 的 `check_update_once`（启动 3 秒后自动静默检查更新的那个后台
> 任务）中：它先用 `window.update(cx, |_, window, app_cx| { view.update(app_cx, |this, cx| {
> this.open_update_dialog(...) }) })` 拿到 `window`，结果 `open_update_dialog` 内部又调用了
> `window.open_dialog(...)`，两次嵌套对 `Root` 加锁，只要本地版本号比 GitHub 最新 Release 旧（从而
> 真的会命中 `Ok(Some(release))` 分支）就必现，与用户是否点击设置按钮无关。**修复方式**：
> 改为直接对 `view.downgrade()` 得到的 `WeakEntity<WallpaperLibrary>` 调用 `update_in(cx, |this,
> window, cx| { this.open_update_dialog(...) })`——`WeakEntity::update_in` 内部通过
> `cx.with_window(entity.entity_id(), ...)` 自行定位 entity 所在的窗口并取得 `&mut Window`，
> 只会对 `WallpaperLibrary` 自身加锁，不会碰 `Root`，与 `open_dialog` 内部的加锁不会冲突。
> 这也是 `ui/mod.rs` 里 `check_for_updates`（设置面板里“检查更新”按钮触发的那个，一直没有
> 这个 bug）已经在用的正确模式：通过 `cx.spawn_in(window, async move |this, cx| { ...;
> this.update_in(cx, |this, window, cx| ...) })` 拿到的 `this` 本来就是 `WeakEntity<Self>`，从没
> 先经过 `Root` 就直接更新自己。**经验教训**：任何需要在异步任务中同时拿到 `&mut Window` 与
> `&mut Context<Self>` 的地方，都应该优先用 `Entity`/`WeakEntity` 自身的 `update_in`，而不是先
> `WindowHandle<Root>::update`/`Root::update` 拿到 `window` 再嵌套调用另一个会碰 `Root` 的方法。

### 14.3 自动检测 Gitee / GitHub 新版本 + 一键下载升级

新增 `src/updater.rs`，不引入任何新的 crates.io 依赖（手写了一个极简的 `parse_version` 解析
`major.minor.patch` 元组并比较大小，不引入 `semver` crate）：

- `CURRENT_VERSION = env!("CARGO_PKG_VERSION")`，在编译时从 `Cargo.toml` 的 `package.version` 取值。
- `check_for_update(http)` 优先请求 Gitee 公开 REST API
  `GET https://gitee.com/api/v5/repos/pandaligx/bing-wallpaper-lib/releases/latest`，解析 `tag_name`
  （如 `v0.2.0`）与当前版本比较，并通过
  `GET /v5/repos/{owner}/{repo}/releases/{release_id}/attach_files` 找到第一个 `.exe` 结尾的附件作为
  下载目标；若 Gitee Release 不可用，则回退 GitHub 公开 REST API
  `GET https://api.github.com/repos/pandaligx/bing-wallpaper-lib/releases/latest`。返回 `Ok(None)` 表示
  已是最新。
- **下载新版本改走 aria2（自 v0.2.3）**：之前的 `download_asset(http, release)` 直接用 `http_client` 发 GET
  的写法已经删除。GitHub 的 release asset URL 会 302 重定向到一个带签名参数的
  `release-assets.githubusercontent.com` 地址，reqwest 处理这个重定向链经常直接返回
  400 Bad Request（开不开 VPN 都一样）。现在都交给 UI 层的 `ui/mod.rs::run_update_download`
  通过 `Aria2Manager::add_uri_to_dir(url, dir, filename)` 提交给内置的 `aria2c.exe`，后者处理重定向
  链的健壮性高很多。`downloader.rs` 为此新增了 `add_uri_to_dir` 方法（相对 `add_uri` 额外
  接受 `dir` 参数），避免把非壁纸文件下载到用户配置的壁纸目录。`updater::update_dir()`
  目录则变成 `pub`（仍为 `%LOCALAPPDATA%\BingWallpaperLib\update`），供 UI 层拼 `--dir` 参数使用。
- **更新包国内/国外双 Release 源（自 v0.2.28 起正式发布）**：不再使用 `lgxng.cn` 等手动上传的直链镜像。
  发布流程以 GitHub Release 为源头，随后通过 Gitee API 在本机创建/复用同 tag 的 Gitee Release、上传同名
  `.exe` 附件；`.github/workflows/mirror-release-to-gitee.yml` 仅作为手动兜底工具。软件检查更新时优先使用
  Gitee Release 附件下载，失败时再尝试 GitHub 官方 Release asset 地址。
- **下载进度弹窗（自 v0.2.3）**：`ui/mod.rs::open_update_progress_dialog` 在点击“立即更新”后
  弹出一个新的对话框，展示 `Progress` 进度条 + 已下/总字节（`format_bytes` 二进制前缀） +
  百分比 + 实时速度 + 剩余时间（`format_duration`）。后台任务 `run_update_download` 每 300ms 拉
  aria2 的 `tellStatus`，把 `completedLength`/`totalLength`/`downloadSpeed` 写入共享的
  `WallpaperLibrary::update_progress: Rc<RefCell<Option<UpdateProgress>>>`，并 `cx.notify()`
  触发重新渲染；弹窗 builder 闭包每次重渲染从同一份 `Rc<RefCell<_>>` 引用里读取最新值。
  弹窗内部**切勿**直接 `.read()` `WallpaperLibrary` 自身（会触发 GPUI entity 重入锁定 panic），
  这也是为什么进度状态采用一个 **独立于 `WallpaperLibrary` 之外**的共享句柄来传递。
- `spawn_relaunch(new_exe)` 是整个机制的核心：**Windows 下进程无法覆盖正在运行的自身 exe
  文件**，因此必须借助一个独立的辅助进程来完成替换。具体做法是写出一个 `apply_update.bat`
  脚本（与下载到的新 exe 同目录），内容依次为：`ping -n 4` 延迟 ≈ 3 秒（等待旧进程退出）
  → `copy /Y` 重试循环（最多 15 次，每次间隔 `ping -n 2`）把新 exe 复制到当前程序所在目录，文件名使用
  Release asset 的新版文件名（如 `bing-wallpaper-lib-v0.2.25-x64.exe`，即使旧文件叫旧版本名或用户自定义名）
  → `start "" final` 重新启动新版 exe → 删除旧 exe、更新缓存中的临时 exe 与脚本本身。启动这个脚本时复用了
  `downloader.rs` 中已验证过的 `CREATE_NO_WINDOW`（`0x0800_0000`）方法避免闪现黑色控制台窗口。调用方在
  `spawn_relaunch` 成功后立即调用 `cx.quit()` 优雅退出，由脚本接管完成实际替换与重启。

集成到 UI 与启动流程：

- `main.rs` 在首屏壁纸列表后台刷新循环启动后，另外 `cx.spawn` 一个**一次性**任务：延迟 3 秒
  后调用 `check_update_once`，静默检查一次更新，发现新版本时弹出对话框，未发现或失败时只
  记一条 `log::warn!`，不打扰用户。
- 设置面板中的“检查更新”按钮调用 `WallpaperLibrary::check_for_updates(manual: true, ...)`，
  `manual` 为 `true` 时会用 `window.push_notification(...)` 提示“已是最新版本”/“检查失败”，
  而启动时的自动检查（`manual = false`）不会。
- 发现新版本后弹出的 `open_update_dialog` 提供“查看更新内容”（跳转到 Release 页面）、
  “稍后再说”/“立即更新”两个按钮，点击“立即更新”后调用 `start_update` 开始下载，下载完成
  后自动退出并重启。

> **国内更新可访问性说明**：Gitee Release 需要真实存在并带有同名 `.exe` 附件。若只打了 tag 或只创建
> GitHub Release，但没有上传 Gitee Release 附件，国内优先下载地址会缺失，软件会回退 GitHub。
> 因此发布后应检查 Gitee Release 附件是否存在；若本机上传不可用，再手动触发 `mirror-release-to-gitee.yml`
> 并传入对应 tag 作为兜底。

**版本号约定**：每次发布新 GitHub Release 时，必须同步带上 `Cargo.toml` 中 `package.version`
的提升（否则内置的检查更新就会因为“当前编译版本号 = 最新 Release 版本号”而报告为“已是最新
版本”），且 Release 附件中必须包含一个 `.exe` 文件供 `check_for_update` 自动识别下载。

## 13. 关键文件速查

| 文件 | 作用 |
| --- | --- |
| `Cargo.toml` | 依赖与 release profile 配置 |
| `.cargo/config.toml` | 强制 `x86_64-pc-windows-msvc` + CRT 静态链接 |
| `build.rs` | 构建时嵌入 `ico/icon.rc`（图标 + 版本信息） |
| `assets/aria2c.exe` | 内嵌的 aria2 官方预编译二进制（GPL-2.0） |
| `assets/data/zxyongyo-bing-wallpaper.json` | 内置 zxyongyo 壁纸归档快照，远程数据源全部失败时用于离线兜底 |
| `ico/icon.ico` | 多分辨率（16~256px）应用图标 |
| `ico/icon.rc` | Windows 资源脚本：图标（数字 ID `1`）+ VERSIONINFO |
| `scripts/generate_ico.ps1` | 从源图重新生成多分辨率 `icon.ico` 的工具脚本 |
| `scripts/check_ico.ps1` | 检查 `.ico` 文件实际包含的尺寸列表 |
| `src/main.rs` | 程序入口（提权 + 单实例 + 主题同步 + 优雅关闭） |
| `src/elevate.rs` | 运行时 UAC 自我提权 |
| `src/single_instance.rs` | 基于命名互斥体的单实例检测 |
| `src/paths.rs` | 应用数据目录 + 内置 aria2c.exe 释放逻辑 |
| `src/assets.rs` | GPUI/gpui-component 按需 SVG 图标资源注册 |
| `src/favorites.rs` | 收藏壁纸日期集合的 JSON 持久化 |
| `src/folder_picker.rs` | Windows 系统文件夹选择窗口（选择壁纸下载目录） |
| `src/model.rs` | 数据模型与按年月分组，缩略图 URL 转换、下载文件名生成 |
| `src/fetcher.rs` | 抓取/解析/缓存/增量检测 |
| `src/downloader.rs` | aria2 子进程管理 + JSON-RPC 客户端 |
| `src/wallpaper_setter.rs` | Windows 设置桌面壁纸，支持全部显示器/指定显示器 |
| `src/updater.rs` | 检查 GitHub Releases 最新版本 + 下载 + 自我替换重启（见 §14.3） |
| `src/window_sizing.rs` | 主窗口默认尺寸/位置计算，按 Windows 工作区适配小分辨率 |
| `src/ui/mod.rs` | 主界面（侧边栏 + 壁纸网格 + 进度条 + 版权署名） |

## 15. 设置面板改为有边界的双栏布局 + 新增下载中心（v0.2.15）

### 15.1 根因：v0.2.14 多层 `.absolute()` 悬浮层导致点击穿透 + 重入面板闪退

v0.2.14“悬停右侧展开”的设置面板实现，为每个设置分组（下载路径/外观模式/多显示器壁纸/批量下载/维护）
都单独写了一个 `v_flex().absolute().left(px(232.)).top_0()...` 的悬浮详情块，堆叠在左侧列表右侧。用户实际使用后反馈了三个问题：

1. 设置浮层位置跑到了左上角（预期应该在左下角）；
2. 点击展开后详情面板里的按钮会直接关闭整个设置面板（而不是执行对应操作并保持打开）；
3. 点击那些按钮时，如果下方恰好有壁纸卡片，还会意外弹出那张卡片的预览大图弹窗。

根因是 GPUI 对这种多层独立 `.absolute()` 元素堆叠的命中测试（hit-testing）并不会可靠地阻止点击穿透到同一棵元素树中位于下方/后方的其他元素（比如关闭整个面板的全屏透明捕获层，以及首页网格卡片上那个隐藏的全卡片预览按钮）；多个悬浮块都各自独立调用 `.on_mouse_down(..., stop_propagation)` 或根本没有调用，而且绝对定位的层次关系与预期不符，最终表现为上述三种不同形式的“穿透”。

### 15.2 修复：单个有边界的双栏布局，不再堆叠多个 `.absolute()` 悬浮层

`WallpaperLibrary::render_settings_panel`（`src/ui/mod.rs`）重写为一个**普通（非 `.absolute()`）的 `h_flex()`**，内部只有两个子元素：

- 左侧固定宽度（`w(px(200.))`）的 `v_flex()` 列表，逐个渲染 `render_settings_section_header`（完全不变，via `.on_hover()` 设置 `settings_section`）；
- 右侧 `.flex_1()` 的详情区，内容通过 `match self.settings_section.unwrap_or(SettingsSection::DownloadDir) { ... }` 选择单一一个 `AnyElement`，而不是为每个分组各自弹一个独立的悬浮块。

`.on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())` 现在**只写在最外层的 `h_flex()` 上一次**，不再有任何子元素重复设置，也不再有子元素处于 `.absolute()` 定位。整个面板外层包裹 div 从 `.left_3().top_3().bottom_3().w(px(760.))`（拉伸到满屏高度）改回最初设计的 `.left_3().bottom_3()`（不指定宽/高，尺寸由 `render_settings_panel` 自己的 `.w(px(620.)).max_h(px(420.))` 决定），重新回到左下角锚点。

**经验教训**：当一个浮层/面板需要多个内部可切换的“页面”时，优先用 **一个有边界的容器 + `match` 选择内容**，而不是把每个页面都写成独立的 `.absolute()` 悬浮块堆叠在同一个父容器里面。后者不仅代码更复杂，而且 GPUI 的命中测试/事件传播语义对多个并列的绝对定位元素支持得并不好（本次修复前的三个 bug 皆根源于此）。

### 15.3 新增“下载中心”：批量下载从设置面板移出，独立成为一个顶级导航项

为了避免设置面板因功能过多而膨胀，批量下载功能从设置面板中完全移除，改为左侧导航栏中“我的收藏”下方的独立一级项“下载中心”（`IconName::FolderClosed`，与年份展开/收起的子项用同一个 `SidebarMenuItem.children(...)` 模式），包含两个子项：

- **批量下载**（`ViewMode::DownloadBatch` → `WallpaperLibrary::render_batch_download_view`）：全页面展示快速下载（全部历史/当前月份/收藏）+ 日期范围输入框 + 下载进度，逻辑完全复用原来已有的 `start_batch_download` / `start_date_range_batch_download`，只是将 UI 从设置面板搬到了一个独立页面。
- **已下载的图**（`ViewMode::Downloaded` → `WallpaperLibrary::render_downloaded_view`）：新增 `downloaded_files()` 扫描 `paths::wallpapers_dir()` 下的 `.jpg/.jpeg/.png/.webp` 文件并按文件名倒序（文件名以日期开头，因此倒序即最新在前），页面展示本地缩略图画廊 + 打开下载目录/刷新按钮。

设置面板自身只保留下载路径 / 外观模式 / 多显示器壁纸 / 维护四个分组，`SettingsSection::BatchDownload` 变体已删除。

## 16. 已下载壁纸画廊增强 + 日历式日期范围选择（v0.2.16）

### 16.1 “已下载的图”更名为“已下载的壁纸”

纯文案改动：`ViewMode::Downloaded` 对应的侧边栏 `SidebarMenuItem` 标签、`render_downloaded_view` 标题、空状态提示文案统一从“已下载的图”改为“已下载的壁纸”，与首页/归档等其他位置的措辞保持一致。

### 16.2 已下载壁纸画廊：点击预览 + 单个/批量删除

`render_downloaded_view` 新增 `downloaded_selected: HashSet<PathBuf>` 字段驱动的批量选择状态，画廊头部增加“全选/取消全选”与“删除选中 (N)”按钮；每张卡片改由新方法 `render_downloaded_card` 渲染，完全复用 `render_home_card` 已验证过的三层叠加结构（同一份 `.group(name)` 分组名）：

1. 底层 `img()` 缩略图；
2. 一个 `.absolute()` 铺满整张图的透明按钮，点击调用新增的 `open_local_preview_dialog`（预览大图弹窗，弹窗内提供“删除”“设为桌面壁纸”两个按钮，因为文件已在本地，不需要“下载”按钮）；
3. 左上角绝对定位的 `Checkbox`（勾选状态绑定 `downloaded_selected.contains(&path)`），以及底部 `.group_hover` 悬浮显现的“设为桌面壁纸”/删除图标按钮。

新增三个业务方法配合：`set_local_file_as_wallpaper`（直接调用 `wallpaper_setter`，因为文件已在本地、无需 aria2 下载，同步执行即可）、`delete_downloaded_file`（单个删除，同时从 `downloaded_selected` 移除）、`delete_selected_downloaded`（清空 `downloaded_selected` 并批量删除，汇总成功/失败数量写入状态栏）。

> **⚠️ 关键坑：`Checkbox::on_click` 的签名是 `Fn(&bool, &mut Window, &mut App)`，比 `cx.listener(...)`
> 产生的四参数 `Fn(&mut T, &Event, &mut Window, &mut Context<T>)` 少一个参数，两者不兼容，`cx.listener(...)`
> 包一层会直接编译失败。** 正确写法是在 `.on_click(...)` 之前手动 `let view = cx.entity();` 拿到一份
> `Entity<Self>` 的克隆，闭包内部直接 `view.update(cx, |this, cx| {...})`，不经过 `cx.listener`。本项目
> 其余所有按钮的点击处理都是 `cx.listener(...)`，`Checkbox` 是目前唯一的例外，后续如果继续使用
> `gpui_component::checkbox::Checkbox` 组件，务必记得这个签名差异。

`open_local_preview_dialog` 的实现严格遵循 §12.3 记录的两条对话框重入坑：弹窗需要的路径/文件名等数据
在调用 `window.open_dialog(...)` 之前就已经是普通值（不是从 `cx.entity()` 读出来的），弹窗 builder 闭包
内部也没有对 `cx.entity()` 调用 `.read()`。

### 16.3 批量下载日期范围：手动输入文本 → 日历选择器

`render_batch_download_view` 中原本要求用户手动输入 `YYYY-MM-DD` 格式文本的两个 `Input`（`batch_start_input`/
`batch_end_input`）已删除，替换为 `gpui_component::date_picker::{DatePicker, DatePickerState}` 提供的现成范围
日历组件：

- `WallpaperLibrary` 新增字段 `batch_range_picker: Entity<DatePickerState>`，构造时用
  `DatePickerState::range(window, cx).date_format("%Y-%m-%d")` 初始化（`range` 而非 `new`，进入双日期选择模式）。
- 渲染时直接 `DatePicker::new(&self.batch_range_picker)`，点击后展开日历 UI（自带“开始日期～结束日期”双月视图），
  用户点选即可，不再需要手动敲数字。
- 读取选中范围时调用 `picker.read(cx).date()` 得到 `gpui_component::calendar::Date::Range(...)`，再用
  `.start()`/`.end()`（均返回 `Option<NaiveDate>`）取值。`start_date_range_batch_download` 的签名同步从
  `(start_text: String, end_text: String)` 改为 `(start: Option<NaiveDate>, end: Option<NaiveDate>)`，
  删除了原来手写的 `NaiveDate::parse_from_str` 文本解析逻辑（不再需要，因为 `DatePickerState` 本身已经
  产出校验过的 `NaiveDate`），只保留“两者皆空”和“起始晚于结束”两条业务校验。

## 17. 更新包下载源演进：手动直链 → Gitee/GitHub Release 双源

历史上 v0.2.10 起曾使用 `updater.rs::UPDATE_MIRROR_URL_TEMPLATE` 指向
`lgxng.cn` 的手动上传直链，用于避开 GitHub Release asset 在国内下载不稳定的问题。v0.2.17 又为该方案补了
`fallback_download_url: Option<String>`，让“直链镜像失败 → GitHub 官方地址”可以自动重试，避免镜像站 504、
超时或文件未同步时直接升级失败。

当前维护方案已经废弃手动直链模板：`fallback_download_url` 仍保留，但它的语义变为“Gitee Release 附件失败
→ GitHub Release 附件”。`check_for_update` 会优先请求 Gitee Releases latest 并读取同 release 的
`attach_files`；若 Gitee Release 缺失、接口不可用或附件不存在，再回退 GitHub Releases。`ui/mod.rs::run_update_download`
仍按顺序尝试 `download_url` 与 `fallback_download_url`，每次重试前会清理更新目录中同名 exe 与 `.aria2`
控制文件，并重置进度条；备用地址重试时状态栏提示“国内发行版下载失败，正在尝试备用下载地址...”。

**重要发布提醒**：对于已经发布的 v0.2.10~v0.2.16，它们仍然会按旧逻辑优先且只访问当时的直链 URL。
当前代码只能保护后续版本；若需要旧版本用户无缝升级到新版本，仍需考虑这些旧版本内置逻辑的限制。

## 18. 批量下载日期选择器限制云端数据范围 + 中文显示

批量下载页的“按日期范围下载”日期选择器需要和当前已加载的壁纸列表保持一致，只允许用户选择云端/缓存中真实存在的日期区间。

实现方式：

1. `WallpaperLibrary` 新增 `batch_date_limits: Arc<Mutex<Option<(NaiveDate, NaiveDate)>>>`，保存当前已加载壁纸的最早/最新日期。
   `DatePickerState::disabled_matcher` 要求闭包满足 `'static + Send + Sync`，因此不能直接捕获 `Rc<RefCell<_>>`，这里使用
   `Arc<Mutex<_>>` 让禁用规则闭包可以随列表刷新读取最新范围。
2. `set_entries` 每次刷新壁纸列表时，遍历 `entries` 计算 `(earliest, latest)` 并写入 `batch_date_limits`；同时调用
   `batch_range_picker.update(... set_year_range((earliest.year(), latest.year() + 1), ...))` 限制年份选择范围。
3. `DatePickerState::range(...).date_format("%Y年%m月%d日")` 让输入框中选中的日期范围显示为中文年月日格式；`main.rs` 在
   `gpui_component::init(cx)` 后调用 `gpui_component::set_locale("zh-CN")`，让 `gpui-component` 自带的 Calendar 月份/星期翻译也使用中文。
4. `start_date_range_batch_download` 保留业务层二次校验：即使 UI 层选择器异常或未来组件行为变化，也不会提交早于最早壁纸日期或晚于最新壁纸日期的批量下载任务。

## 19. 标题版本号、每日自动壁纸、开机自启与系统托盘（v0.2.19）

本轮新增几个需要跨模块协同的功能，维护时需重点关注：

1. **窗口标题带版本号**：`paths::app_window_title()` 返回 `必应每日壁纸库 v{CARGO_PKG_VERSION}`，同时用于
   `main.rs::TitlebarOptions.title`、自绘 `TitleBar` 左上角标题和 `single_instance.rs::FindWindowW` 单实例激活匹配。
   若以后窗口标题再改，必须继续保持这三处使用同一个函数，否则重复启动时可能无法唤起已有窗口。
2. **每日自动壁纸**：`AppSettings` 新增 `auto_wallpaper_enabled`、`auto_wallpaper_source`、`auto_wallpaper_hour`、
   `auto_wallpaper_minute`、`auto_wallpaper_exit_after_done`、`last_auto_wallpaper_date`。`main.rs` 定时调用
   `WallpaperLibrary::check_scheduled_wallpaper`，当天到达设定时间且尚未执行时，按来源选择壁纸：
   - `Latest`：使用当前列表第一张（最新）壁纸，会通过既有 `set_as_wallpaper` 自动下载并设置；
   - `RandomAll`：从全部历史壁纸随机；
   - `RandomFavorites`：从收藏列表随机，若收藏为空会提示用户。
   - `auto_wallpaper_exit_after_done` 只在每日定时自动壁纸下载并成功设置后退出程序，适合开机自启后只自动换壁纸、
     不需要后台常驻的用户；手动“立即按当前方案更换一次”不会退出，下载或设置失败也不会退出，以便后续轮询重试。
3. **开机自启**：新增 `src/startup.rs`，写入 HKCU `Software\\Microsoft\\Windows\\CurrentVersion\\Run` 下的
   `BingWallpaperLib` 值，不需要管理员权限。写入命令会带 `--background` 参数；`main.rs` 检测到该参数且
   `background_resident_enabled` 为 true 时进入后台启动模式。
4. **系统托盘**：新增 `src/tray.rs`，直接使用 Windows `Shell_NotifyIconW` + 独立消息线程实现，不引入额外 UI 框架。
   托盘菜单通过 `std::sync::mpsc` 把命令发回 GPUI 主任务，支持“打开主窗口 / 开机自启 / 后台常驻 /
   每日自动壁纸 / 立即更换一次壁纸 / 退出”。自定义图标仍复用资源 ID `1`，因此 `LoadIconW(module, MAKEINTRESOURCE(1))`
   那一处保留了局部 `#[allow(clippy::manual_dangling_ptr)]`，这是 Windows 资源 ID 访问方式，不是普通悬垂指针。
   `NOTIFYICONDATAW.uFlags` 必须同时包含 `NIF_TIP | NIF_SHOWTIP`：在 `NOTIFYICON_VERSION_4` 下如果只填 `szTip` 而没有
   `NIF_SHOWTIP`，Windows 可能只显示一个空白 tooltip 方框；托盘悬停提示文本使用纯 `paths::APP_NAME`（不带版本号）。

## 20. 开机自启静默启动与托盘恢复窗口（v0.2.20）

开机自启通过注册表 Run 项带 `--background` 参数启动。为了避免用户进入桌面时看到主窗口边框一闪而过，后台启动模式不能先创建可见窗口再调用 `cx.hide()` 或 `ShowWindow(SW_HIDE)`，而是必须在创建窗口前设置：

```rust
WindowOptions {
    show: !start_in_background,
    focus: !start_in_background,
    ..Default::default()
}
```

这样 GPUI/Windows 从窗口创建阶段就不会显示或聚焦主窗口，程序只在系统托盘后台常驻。

由于隐藏创建的窗口第一次从托盘显示时，Windows 可能不会按原始窗口 bounds 正常还原，`ui::show_window_from_tray` 会在 `SW_SHOW` 前调用 `SetWindowPos`，把窗口恢复到 `src/window_sizing.rs` 计算出的默认位置，再置前显示。初始窗口与托盘恢复窗口都使用同一套 `window_sizing::default_window_placement()` / `default_window_bounds()` 逻辑：目标尺寸仍是 `1200x800`，但会按 Windows 工作区（扣除任务栏）自动缩小并居中；小分辨率（如 800×600）会尽量使用完整工作区，不再额外预留边距，避免右侧操作按钮和设置面板被挤出窗口。以后如果调整默认窗口尺寸，只需要修改 `src/window_sizing.rs` 中的常量。

## 21. 每日自动壁纸定时触发可靠性（v0.2.21）

v0.2.20 的每日自动壁纸存在两个体验/可靠性问题：

1. 后台任务先等待 60 秒再检查，用户把时间设为当前分钟后可能要等接近一分钟才触发，看起来像“到点不执行”。
2. `last_auto_wallpaper_date` 在提交自动壁纸任务时就写入当天日期；如果用户当天测试过、切换来源或重新设置时间，后续同一天会被防重复逻辑跳过；如果下载/设置失败，也不会自动重试。

v0.2.21 修复方式：

- `main.rs::AUTO_WALLPAPER_CHECK_INTERVAL` 改为 5 秒，并且循环每轮先检查再等待，启动后会立即检查一次。
- 开启每日自动壁纸、修改壁纸来源、修改执行时间时，会通过
  `prepare_auto_wallpaper_after_manual_setting_change` 重置 `auto_wallpaper_running` 并判断当前时间：若刚好是计划分钟，
  会立即调用 `check_scheduled_wallpaper`，方便用户设置当前分钟时立刻测试；若今天的计划时间已经过去，则把
  `last_auto_wallpaper_date` 标记为今天，避免用户在设置面板切换来源/时间时被 5 秒轮询立刻补执行并退出程序。
- `WallpaperLibrary` 新增内存字段 `auto_wallpaper_running`，避免 5 秒轮询在下载/设置过程中重复提交任务。
- 自动壁纸的“今天已执行”标记只在 `set_as_wallpaper_with_auto_mark` 中确认下载并设置成功后写入；失败时会清除 running 状态，让后续轮询可以重试。
- `auto_wallpaper_exit_after_done` 的退出动作也只放在 `set_as_wallpaper_with_auto_mark` 的自动执行成功分支里，确保先保存
  `last_auto_wallpaper_date` 再 `cx.quit()`；手动立即更换、收藏为空、列表未加载、下载失败或设置失败都不会退出。

## 22. 文件夹选择器稳定性 + 下载文件名保留地点 + 顶部状态提示截断（v0.2.22）

### 22.1 文件夹选择器必须在独立 STA 线程运行

设置面板“下载路径 → 选择并保存”使用 Windows Shell 的 `IFileOpenDialog` + `FOS_PICKFOLDERS`。该对话框要求在 STA COM 线程中创建/显示；如果直接在 GPUI 主线程里调用，主线程可能已经被 GPUI/Windows 平台层以其他 COM apartment 模式初始化，表现为文件夹窗口打开后 1~3 秒随机卡死或进程闪退。

`src/folder_picker.rs::pick_folder` 现在会启动独立的 `folder-picker-sta` 线程，在该线程中调用 `CoInitializeEx(None, COINIT_APARTMENTTHREADED)`，并用 RAII 在退出时 `CoUninitialize()`。以后不要把 `IFileOpenDialog` 调回 GPUI 主线程执行。

### 22.2 下载文件名保留 `(©` 之前的标题与地点

`WallpaperEntry::file_name()` 不再只取第一个中英文逗号前的景物标题，而是保留 `(©` / `（©` 之前的完整描述，并将中英文逗号、顿号、分号等地点分隔符统一替换为 `_`。例如：

- `小溪上方的萤火虫，冈山县，日本 (© ...)` → `2026-07-03_小溪上方的萤火虫_冈山县_日本.jpg`
- `埃斯纳神庙穹顶天花板, 埃及 (© ...)` → `2026-07-02_埃斯纳神庙穹顶天花板_埃及.jpg`
- `Dungeon Provincial Park, Newfoundland and Labrador, Canada (© ...)` → `2026-07-01_Dungeon Provincial Park_Newfoundland and Labrador_Canada.jpg`

文件名生成仍会替换 Windows 非法字符 `< > : \" / \\ | ? *` 与控制字符，并折叠连续分隔符，避免上游历史标题中的特殊标点导致 aria2 保存失败。

### 22.3 顶部状态提示必须截断，不能挤压右侧操作区

`WallpaperLibrary::status` 会展示下载完成路径、错误信息、批量下载状态等全局提示。下载文件名在 v0.2.22 变长后，`已下载完成: C:\\Users\\...\\2026-06-29_...jpg` 这类提示可能很长；如果直接放在页面标题行右侧，会把“首页 · 最近壁纸”、“下载中心 · 批量下载”、“下载中心 · 已下载的壁纸”的右侧内容挤出窗口，甚至隐藏“全选 / 删除选中 / 刷新 / 打开下载目录”等按钮。

修复方式：所有直接展示 `status` 的页面标题行（首页、我的收藏、批量下载、已下载的壁纸、月份详情）统一使用“标题 `flex_shrink_0` + 状态 `flex_1().min_w_0().truncate()`”布局；已下载壁纸页的操作按钮额外设置 `flex_shrink_0()`，确保按钮优先显示，状态文本只在剩余空间内省略。后续新增页面如果在标题栏展示全局状态，也应沿用同样的布局模式。

## 23. gpui-component 组件与资源优化

基于 gpui-component 的 `assets` / `components` 文档，本轮做了五类低风险 UI 优化：

1. **Tooltip**：给首页/归档/已下载壁纸/批量下载中的关键按钮补充 `.tooltip(...)`，尤其是图标按钮、删除按钮和批量操作按钮，避免用户需要猜测按钮含义。
2. **Alert**：顶部 `WallpaperLibrary::status` 仍保留单行截断文本；当状态内容包含“失败 / 错误 / 异常”或“请选择 / 不能 / 没有可 / 为空”等需要用户关注的信息时，页面标题下方额外渲染 `gpui_component::alert::Alert`，让重要错误/警告更醒目。
3. **图片占位层**：首页、归档列表、预览弹窗和已下载壁纸画廊的 `img(...)` 外层统一包一层主题化占位容器（`IconName::Frame` + “图片加载中...”），并使用 `ObjectFit::Cover` 保持固定比例；图片加载慢或失败时不会只剩空白区域。
4. **首页 VirtualList**：首页网格由普通 `flex_wrap` + 手动分页改为 `v_virtual_list` 按行虚拟化，且按窗口宽度动态计算每行列数，减少历史壁纸数量增长后的渲染节点数量并适配宽屏窗口。
5. **按需 SVG 资源**：移除 `gpui-component-assets` 依赖，`src/assets.rs` 现在只通过 `include_bytes!` 注册当前 UI 和 gpui-component 内部实际用到的 SVG（标题栏、侧边栏、日期选择器、Alert、Checkbox 等图标）。如果后续新增 `IconName` 或引入新的组件内部图标，必须同步把对应 `assets/icons/*.svg` 文件加入项目并登记到 `ICONS` 列表，否则图标会显示为空。

## 24. 设置面板关闭按钮与 tooltip 穿透修复（v0.2.26）

设置浮层现在在右上角提供一个独立的关闭图标按钮（使用已注册的 `icons/close.svg`），点击后只关闭设置面板，不影响当前页面状态；面板外侧透明遮罩仍保留点击关闭能力。

曾有一个体验问题：设置面板打开后，鼠标移动到左下角原“设置”按钮所在位置时，即使该区域已被设置面板覆盖，底层按钮的 `.tooltip("设置")` 仍可能显示出来，造成类似 tooltip 穿透的观感。修复方式是在 `render` 中根据 `settings_panel_open` 状态条件化设置 tooltip：只有面板关闭时才对左下角设置按钮调用 `.tooltip("设置")`，面板打开期间不注册该 tooltip。

## 25. zxyongyo/Gitee 数据源与国内自动镜像（v0.2.27）

旧的 `assets/data/bing-wallpaper-zh-cn.md` / `assets/data/bing-wallpaper-en.md` Markdown 快照已移除。内置快照改为
`assets/data/zxyongyo-bing-wallpaper.json`，格式与 `zxyongyo/bing-daily-wallpaper` 的 `map.json` 一致。

`fetcher.rs` 运行时优先访问本项目 Gitee raw 镜像，再回退到 jsDelivr、Fastly jsDelivr、GitHub raw。这样中国大陆用户不开 VPN
时也能尽快拿到历史归档；所有远程源失败时仍会立即展示 exe 内置快照。

`main.rs` 启动流程改为“本地缓存优先；缓存不存在则立即展示内置快照；后台再刷新远程数据”，避免首屏出现“0 张 / 正在加载”
并长时间空白。

新增 `.github/workflows/sync-wallpaper-archive.yml`：每 4 小时同步上游 `map.json` 到本仓库快照文件，有变化时自动提交，
并在配置 `GITEE_USERNAME` / `GITEE_TOKEN` 后推送到 Gitee。

新增 `.github/workflows/mirror-to-gitee.yml`：GitHub `main` 分支每次 push 后同步代码与 tag 到
`gitee.com/pandaligx/bing-wallpaper-lib`。Gitee 私人令牌只应配置在 GitHub Actions secrets 中，不得写入仓库文件或命令历史。

下载文件名和卡片标题使用 Bing 短标题：卡片标题形如 `2026-07-04 紫色花海`；下载文件名形如
`2026-07-04_紫色花海_瓦朗索勒高原的薰衣草行_普罗旺斯_法国.jpg`。

## 26. 图片预览与滚动缓存内存优化（v0.2.29）

v0.2.29 针对 GPUI 图片资源缓存做了两层治理：

1. `WallpaperEntry::preview_url()` 将预览弹窗使用的图片地址从 4K (`w=3840&h=2160`) 转为 1080p
   (`w=1920&h=1080`)。下载与设置桌面壁纸使用 `WallpaperEntry::download_url(...)` 按用户选择的全局分辨率生成地址。
2. `WallpaperLibrary::open_preview_dialog` 为每个远程预览弹窗创建独立 `RetainAllImageCache`，只包住当前大图预览。
   弹窗关闭后该缓存实体释放，GPUI 会通过 `observe_release` 调用 `cx.drop_image(...)` 清理图片资源。
3. 首页网格和月份列表的远程缩略图统一走 `BoundedImageCache`。该缓存实现了 `gpui::ImageCache`，按 LRU 策略最多
   保留 `THUMBNAIL_IMAGE_CACHE_ITEMS`（当前 120）张缩略图；超过上限时会移除最久未使用的图片并调用
   `cx.drop_image(image, Some(window))` 主动释放纹理。
4. `WallpaperLibrary::should_close_window` 以及“退出选择”弹窗中的“最小化到托盘”路径都会先调用
   `clear_thumbnail_cache`，再隐藏/最小化窗口。这样长距离滚动后进入后台常驻时，不会继续保留主页/月份列表积累的
   远程缩略图缓存。

自 v0.2.31 起，本地“已下载的壁纸”画廊已改为磁盘小尺寸缩略图 + 独立小容量 `BoundedImageCache`；实现细节见 §28.2。

## 27. 全局分辨率与已下载信息展示（v0.2.30）

v0.2.30 新增 `settings.rs::DownloadResolution`，并作为 `AppSettings::download_resolution` 持久化到
`settings.json`，默认值为 `FourK`。左侧导航栏的“全局分辨率”菜单由 `ui/mod.rs` 渲染，当前提供：

- `Original`：显示为“原图 UHD”，通过 `WallpaperEntry::download_url(Original)` 截取无查询参数的 `_UHD.jpg`
  原始地址，例如 `https://cn.bing.com/th?id=OHR.X_UHD.jpg`。
- `FourK`：显示为“4K 3840×2160”，保持 `WallpaperEntry::url` 中归档提供的默认 4K 地址。
- `TwoK`：显示为“2K 2560×1440”，优先把 URL 查询参数改为 `w=2560&h=1440`。
- `OneK`：显示为“1K 1920×1080”，优先把 URL 查询参数改为 `w=1920&h=1080`。

单张下载、批量下载、每日自动壁纸和“一键设置桌面壁纸”都必须走 `WallpaperEntry::download_url(...)`，
不要再直接把 `entry.url` 传给 aria2，否则会绕过全局分辨率设置。预览弹窗仍使用 `preview_url()` 的 1080p
地址，以控制 GPUI 图片缓存占用。

“下载中心 · 已下载的壁纸”卡片通过 `downloaded_image_info_text(...)` 读取本地图片文件头并展示
`宽×高 · 文件大小`。当前支持 JPG / PNG / WebP 的尺寸解析；解析失败时仍显示文件大小。该逻辑只读取文件前
128 KiB，避免为了展示元信息而把整张大图读入内存。

## 28. 历史日期修复、本地缩略图与下载链路加固（v0.2.31）

### 28.1 历史日期完整性

`local_entries()` 不再在“缓存非空”时完全忽略内置快照，而是以快照为历史基线、用缓存覆盖同日期记录并补充
快照之后的新日期。这样旧版本缓存即使漏掉 `2020-04-04`，后台刷新也会自动补回并写入新缓存。

Bing 官方 `HPImageArchive.aspx` 的 `startdate` 在中国区实际展示边界上可能早一天。`BingArchiveImage` 现在解析
`enddate` 并优先作为 `WallpaperEntry::date`；缺少该字段时使用 `startdate + 1 天`。合并官方近期窗口与归档时：

- 同日期记录优先采用官方标题、版权信息和 URL；
- 同 OHR 图片跨日期冲突时保留归档日期，不允许官方较早日期删除归档中的正确日期；
- 内置快照测试明确要求 2020 年 4 月有 30 条并包含 `2020-04-04`。

### 28.2 本地画廊磁盘缩略图

`src/local_thumbnails.rs` 为已下载壁纸生成 440×248 JPEG 缩略图。缓存键包含版本、完整源路径、文件长度和修改时间，
源文件改变后旧缩略图自然失效。解码设置最大尺寸与内存限制，先写 `.tmp.jpg` 再原子改名；损坏源图、损坏缓存及
中途失败都会清理残留文件。UI 通过独立的小容量 `BoundedImageCache` 保留已缩小纹理，并在后台串行生成，避免
并发解码多张 4K 原图造成内存峰值。

测试必须调用 `ensure_in_dir` / `cached_for_in_dir` 并为每个用例创建唯一临时缓存目录，不能写入真实
`%LOCALAPPDATA%\BingWallpaperLib`，否则并行测试或受限构建环境会互相干扰。

### 28.3 aria2 与自更新安全边界

- `paths::extract_aria2c()` 使用 `create_new` 创建每进程随机 exe；`Aria2Manager` 使用随机空闲端口与随机 RPC
  secret，所有 JSON-RPC 调用携带 `token:<secret>`，并限制响应体为 1 MiB。
- 远程归档 JSON 限制为 32 MiB，Gitee/GitHub Release API 响应限制为 2 MiB。
- Release 附件名必须匹配 `bing-wallpaper-lib-vX.Y.Z-x64.exe` 的安全字符集合；下载后必须是普通文件、至少
  1 MiB 且以 `MZ` 开头。
- 自 v0.2.37 起，自更新保留原目录并使用新版发行文件名；清理旧 exe 前先迁移开机自启注册表和计划任务路径。用户自建且指向旧文件名的快捷方式需自行更新；
  批处理路径中的 `%` 必须转义为 `%%`。

## 29. 2025 年 4–5 月归档补全与缓存保护（v0.2.32）

上游 `map.json` 缺少 `2025-04-09`、`2025-04-16` 至 `2025-04-30`、`2025-05-01` 至
`2025-05-05` 共 21 条中国区壁纸。本项目通过两份独立中国区历史归档交叉核对日期、中文标题、OHR 图片标识和
版权信息后，将记录维护在 `assets/data/zxyongyo-bing-wallpaper-corrections.json`。自动同步工作流每次下载上游
数据后都会按日期合并该修正表，再生成 `assets/data/zxyongyo-bing-wallpaper.json`，因此上游持续缺失也不会把
本项目快照重新还原为 4 月 14 张、5 月 26 张。

运行时必须同时保护旧缓存和内置数据：

- 启动首屏调用 `fetcher::local_entries()`，先合并缓存与内置快照，不再直接展示非空旧缓存；
- 后台获取远程归档后，无论完整性检查是否通过，都以远程记录为主、以内置快照和本地缓存为回退进行合并；
- 远程源缺失任意历史日期时不能删除本地已有日期，合并结果会写回 `wallpapers_cache.json`；
- 内置快照测试要求 2025 年 4 月为 30 条、5 月为 31 条，并有回归测试保证不完整远程归档不能删除本地日期。

## 30. 2024-01-26 归档纠错与多语言界面（v0.2.33）

`2024-01-26` 北鹰鸮记录虽然存在于上游数据中，但 OHR 标识和分辨率参数被错误拼接。该日期现在通过
`assets/data/zxyongyo-bing-wallpaper-corrections.json` 独立覆盖为
`OHR.HawkOwl_ZH-CN3401920167`，自动同步不得删除或还原此修复。

`src/i18n.rs` 维护界面语言偏好、Windows 系统语言识别和应用内翻译表。语言选择通过
`AppSettings::language` 持久化，左侧栏底部设置按钮右侧的国旗按钮负责切换语言。支持跟随系统、简体中文、
English、日本語、한국어、Русский、Français；无法识别的系统语言回退到英文。默认项目主页为英文
`README.md`，简体中文主页为 `README.zh-CN.md`。

## 31. 多语言完整性、首页描述布局与 Windows 周期壁纸任务（v0.2.34）

### 31.1 多语言与首页卡片布局

托盘菜单、退出选择、更新通知、动态状态提示和设置面板中的文字现在统一跟随
`AppSettings::language`，避免切换到日语等非中文语言后仍混入英文或中文。运行时包含动态日期、路径和错误详情的旧中文状态由
`LanguagePreference::localize_status` 归一为当前语言的状态文案；新增静态界面文字必须继续登记到六种非系统语言目录并补充回归测试。

多显示器设置中的按钮使用可换行布局，避免英文和俄文长文本溢出按钮范围。首页卡片标题与描述均允许两行显示，虚拟列表行高同步增加为
`HOME_GRID_ROW_HEIGHT = 273`，避免 `2019-01-19` 等较长描述只显示一半或与下一行卡片重叠。

### 31.2 Windows 周期壁纸任务

`src/task_scheduler.rs` 通过 Windows Task Scheduler COM API 注册
`BingWallpaperLibPeriodicWallpaper`，不依赖 `schtasks.exe`。任务包含当前用户登录触发器和周期时间触发器，周期范围为 1～1439
分钟；设置 `StartWhenAvailable = true`、`WakeToRun = false`、`MultipleInstances = IgnoreNew`，因此错过任务后会补执行一次、不会唤醒电脑，也不会重叠启动多个下载进程。

任务操作指向当前 exe 并传入 `--scheduled-wallpaper`。`main.rs` 在普通单实例检测之前识别该参数，进入
`src/scheduled_wallpaper.rs::run_once` 的无界面一次性模式：获取并合并壁纸列表、按全局分辨率下载、应用到当前显示器目标，成功后立即退出。该模式即使主窗口已经运行也可独立执行。

`AppSettings` 新增周期任务开关、总分钟数、每天首次最新壁纸开关、后续随机来源和
`last_periodic_latest_date`。每天首次成功执行可使用 Bing 最新壁纸；当天后续任务从全部历史或收藏中随机选择，收藏为空时回退到全部历史。只有下载并成功设置最新壁纸后才写入当天标记，失败时下次任务仍可重试。

新计划任务与旧 `HKCU\\...\\Run` 开机自启互斥：启用计划任务时先注册任务，再关闭旧开机自启；任一步骤或设置持久化失败都会回滚。每次周期任务设置完成后进程都会退出，适合无需后台常驻的自动换壁纸场景。原有每天固定时间执行一次的自动壁纸功能保持不变。

## v0.2.37 维护要点

- `src/window_sizing.rs` 区分 Win32 物理像素与 GPUI 逻辑像素，根据主屏有效 DPI 缩放目标尺寸、预留边框空间并在工作区居中；托盘恢复继续使用物理像素。回归测试覆盖 100%～300% 和小屏工作区。
- 设置和语言浮层的面板及全屏遮罩使用 `.occlude()` 阻断下层鼠标命中；仅停止点击传播无法阻止导航高亮或 tooltip。组件库自带 Dialog/Popover 已提供相应遮挡。
- 更新采用新版发行文件名；新程序以 `--repair-update-paths` 迁移已启用的开机自启及计划任务后，再启动界面并清理旧 exe。迁移失败保留旧文件，并带 `--skip-update-filename-migration` 回退，避免循环重启。
- `finish_legacy_update` 兼容旧更新器把新版覆盖到旧版文件名的情况；普通启动时不改动用户自定义文件名。发布时需同步 Cargo 与资源版本，检查成功更新和迁移失败回退两条路径。
