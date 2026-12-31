# NSH desktop development

The desktop app uses Native Shell 0.11.1 (commit `9b9260cd8ce04e797729e424c6188f79715bce85`) with a TSX interface and an in-process Rust module. Install the matching CLI from [the official release](https://github.com/longbridge/nsh/releases/tag/v0.11.1). The source for gosh-dl 0.6.4 is locked at `9f6ff470a854be7ff49dadc609207eb53da4bdbc`. Its HTTP and storage features run on the application's Tokio runtime.

The download database keeps its existing schema and uses the [SQLite 3.51.3 amalgamation](https://sqlite.org/releaselog/3_51_3.html) from [rusqlite 93085d8a](https://github.com/rusqlite/rusqlite/commit/93085d8ac3fc5375ce17f1b01c22d229485abd51). This revision resolves the [Unix WAL close lock-order problem](https://sqlite.org/forum/info/7497f8f6052ed70a763672edffb414ec6c6834037cf2d7d4e5b486284fcc6b7a). Update the `libsqlite3-sys` revision together in `ext/wallpaper-native/Cargo.toml`, `windows/Cargo.toml`, and `.cargo/config.toml` under this directory. The generated Linux host has its own Cargo workspace. Both packaging scripts verify the SQLite source ID in the built executables with `scripts/check-desktop-sqlite.mjs`.

The Windows launcher enables the image loader, SVG, video and the shader adapter used by the gallery. Its release build uses full LTO and static CRT. The Linux AppImage includes an optimized headless task and the CJK font used for wallpaper titles. The GTK backend still dispatches decoded images ahead of redraw and can collect frame counts with its profiler panel hidden. The font-size control uses the native Slider thumb slot introduced in 0.8.0. [NSH 0.11.1 changes](https://github.com/longbridge/nsh/releases/tag/v0.11.1)

The Windows release profile uses NSH's size settings on cold dependencies and keeps the gallery, JPEG decoder, JSON handling, hashing, animation and render path at full optimization. The Windows launcher embeds CLI-built bytecode and statically links the CRT. Linux uses the packaged runner profile. Both clients still validate the signed whole-file update manifest. A package-only delta cannot update the native code in this app.

`desktop/src/ui/Settings.tsx` uses `FileDialog.openFolder` for the system picker, `linkedSignal` for the filename draft and the same Rust formatter as the download service. The `download_filename` setting is empty by default. Users can enter `{date}-{title}` or combine `{date}`, `{title}`, `{source}` and `{resolution}`. This preference only affects newly saved files. Existing files and partial transfers stay intact. Private receipts in `.bing-downloads` associate verified file content with a source and export size. Identical templates or multiple originals from the same day receive a numeric suffix when needed.

The [Spotlight gallery](../docs/windows-spotlight.md) accepts verified landscape originals from 3840 × 2160 up to 64 megapixels. The native loader applies the same rule to old caches and remote records before building the shared gallery, search and download lists. The local folder remains independent. The smaller export settings still create reduced copies of a high-resolution source.

The gallery budgets 40 MiB for NSH decoded images at the default window size. Larger windows allow 48 MiB per megapixel of logical area, rounded up to whole megapixels and capped by NSH’s host limit. Visible images retain their leases even when a 4K preview takes it over budget. The window grows its allowance immediately and delays trimming during a resize. The carousel uses the most recent 14 calendar days, including all distinct photos on the same date.

### Hiding and restoring the native gallery

| Transition | Pause gallery images | Cap idle decoded and encoded bytes | Release unused images and motion metadata |
| --- | ---: | ---: | ---: |
| Minimize | 420 ms | 12 + 4 MiB at 600 ms | 1,300 ms |
| Hide to tray | 160 ms | 6 + 2 MiB at 320 ms | 1,000 ms |

The interim limits never exceed the original host limits. The caps apply to cache entries without a lease. They exclude the desktop video, graphics surfaces, application state and on-disk files. If available RAM falls below one sixteenth of installed RAM, capped at 1 GiB, skip straight to the last step at the interim check. Restore the viewport budget before remounting images. Cancel every outstanding timer on a change of visibility. Keep the final trim ahead of the Windows working-set pass at 1.8 seconds. On GNU/Linux, release the idle motion index and connection pools before clearing the image budget. NSH 0.11.1 already asks glibc to return free pages when it clears that budget. Reuse this pass so that a restored window never competes with a second scheduled trim.

Hidden views stop polling progress. Existing workers continue serving the queue and persisting results. On wake, the visible list resumes at a stable photo ID and row offset even if a new archive page has arrived. The archive keys each year by its label so a new day or year preserves keyboard focus. On Windows the hero and preview release an original only when the last visible owner leaves it. Reopening the same image cancels pending eviction. Other hosts drop idle decoded entries after a short delay that a subsequent preview cancels. A carousel transition or a single thumbnail aging out must never clear the entire gallery.


Spotlight uses the same virtual gallery as Bing. The Rust build indexes the verified gallery JPEGs from each `.bin` page by image ID, with one copy of each card in the executable. At 384 × 216 the usual card is at least as large as Bing’s 320 × 180 thumbnail. The Windows host reads `asset:/spotlight-cards/<id>.jpg` through NSH’s image loader. Other shells use the same JPEG bytes in a data URI. No network access or settling delay is needed for bundled cards. Only later arrivals request pages from the selected mirror. An old low-resolution placeholder is never accepted as a gallery card. The `.tiny` pages remain for previous clients. Run `python scripts/spotlight_cards.py` with Pillow to rebuild a missing or damaged index.

Run `scripts/measure-windows-scroll.ps1` again with `-Spotlight` and a fresh output directory to repeat the same pixel-based scroll workload in the Spotlight gallery. The script invokes the native selector and checks for a Spotlight hero before recording. See [the video guide](MOTION.md) for cache release, media measurements and deletion tests.

The viewer shows a centered activity ring after 120 ms. The number inside stays level while the arc spins. It shows the percentage received, or the amount received when the size is unavailable. The last percent is reserved for a decoded image. Failed loads offer a retry. Resolution badges appear only over gallery photos on hover.

Bing reports progress through NSH `Image.onProgress`. While a Spotlight preview is waiting, the viewer samples its leading live response every 80 ms. Competing HTTP requests never add their counts together. `ext/wallpaper-native/spotlight-bytes.tsv` contains only the verified JPEG SHA-256 and byte length, one pair per line. The build stores four extra bytes per indexed poster. This lets the viewer use the exact length even for chunked delivery. New images without a known length can use the HTTP response headers. The length is a display hint, independent of integrity checks.

Thumbnails never satisfy an original request. Microsoft creative assets keep their canonical URL and path. For CN, the first two hosts are `res.cdn.office.net` and `res-2.cdn.office.net`. Other regions try the canonical OneCDN endpoint first. These host substitutions apply only to validated Microsoft JPEG paths. No alternate URL comes from a feed. A verified winner is preferred for five minutes, and stalled connections yield to other Microsoft hosts. For historical GitHub images the CN route reads commit-pinned files through jsDelivr or the GitHub blob API without requesting raw.githubusercontent.com. The updater and catalogue use their selected provider independently. Each original must match its recorded SHA-256 and dimensions. A second source can start after 400 ms for Microsoft images or 600 ms for historical images. At most two sources compete per preview by default. If two static mirrors stall for two more seconds, the third can compete without losing progress. A range-capable source can use up to four requests with exact Content-Range checks, one interrupted-slice recovery and a shared seven-request limit. Streamed images keep loading while bytes arrive, with a seven-second Microsoft idle timeout and a three-minute request ceiling. Moving on cancels the stale image. The download centre uses gosh-dl for both Microsoft and historical transfers. If the engine has no bytes for 750 ms at the start or stalls for 2 seconds after receiving data, a verified secondary endpoint can compete. A complete SHA-256 and dimension match is required before cancelling the first transfer. Neither reader appends to the other's partial file. The download centre tracks the leading stream once, including after a failed probe. Pausing or cancelling stops both readers. Test these cases with the loopback tests in `spotlight_origin/tests.rs`.

For fully offline use, a user can place an optional `Spotlight-Originals.zip` beside the exe or AppImage, or in the app data directory. Its root holds stored (uncompressed) JPEG entries named `spotlight-<lowercase SHA-256>.jpg`. Only one entry is read at a time, without extracting paths. Never add an originals pack to Git, CI, or release artifacts. A missing or mismatched entry falls back to the verified online sources. The ordinary app does not need or automatically download this pack.

The unit tests in `spotlight_origin/tests.rs` cover regional routes and interrupted or invalid responses. To repeat the live checks, run the debug crate tests individually with `-- --ignored --nocapture`. Use a fresh `BING_WALLPAPER_TEST_PROFILE` with `BingWallpaperLib/update-region` set to `cn` for `live_domestic_preview_and_save` and `live_microsoft_ranges_and_save`, and an isolated profile containing the matching ZIP for `read_every_original_offline`. The `live_microsoft_without_static_microsoft` test verifies the newest Microsoft batch with both static.microsoft endpoints excluded. The loopback test `slow_steady_body_survives_the_old_deadline` compares the old 16-second timeout with a steady 18-second response.

The frame counter is off by default and can be enabled in Settings. Use the magnifier beside the language picker or Ctrl+F to search offline. The current gallery, archive month, favorites or download folder defines the scope. The layers button searches both galleries from Home. Titles, descriptions, credits, dates and local file names are matched case-insensitively. Separate terms with spaces. Escape restores the previous view. The index exists only while the field is open.

## Native desktop UI

The Windows, Linux and macOS entry points load the same compiled NSH TSX bundle. Use NSH window controls, virtual lists, image and video nodes, dialogs and the Rust extension directly. Keep the GUI independent of browser processes and local HTTP servers. During a media preview, the in-app close action owns the upper right corner. On return, the native window controls resume.

From the `desktop` directory:

```sh
nsh check
node ../scripts/test-nsh-ui.mjs
nsh run --target windows
cargo test --locked --manifest-path ext/wallpaper-native/Cargo.toml
cargo clippy --locked --manifest-path ext/wallpaper-native/Cargo.toml --all-targets -- -D warnings
```

Use `nsh run --target linux` on Linux. Windows release builds use the repository's `scripts/build-nsh-windows.ps1` and embed the compiled bytecode in a portable executable. On Linux install GTK 4.14+, WebKitGTK 6.0 and appimagetool, then run `bash ../scripts/package-nsh-unix.sh linux`. The desktop workflow builds test artifacts without publishing releases.

Linux packaging uses Ubuntu 24.04. The build collects the shared libraries of the packaged GTK application and its scheduled worker, the matching ELF loader, GTK schemas and library copyright notices. The launcher passes its library path directly to the loader so desktop utilities such as `gsettings` and `kwriteconfig` use their system libraries. The `offline-appimage` workflow job opens the package on Ubuntu 22.04 without system GTK 4 in a network namespace containing only loopback. Existing Linux updaters match the published `-linux-x86_64.AppImage` suffix exactly.

The GTK backend under `linux/nsh-platform-linux` comes from the pinned `nsh-platform-linux` 0.11.1 crate (SHA-256 `7bb86716ab993e9cfe562cfe9b3fcf135b80d16f7a0d7db8304ed9dda071d9b6`). Its `src/image.rs` dispatches decoded images and progress before GTK's next redraw so a busy carousel can display the incoming photograph. The project Cargo configuration selects it for native tests and packaging. The package script checks the release compiler's dependency records for this source.

Windows reads the existing user archive, favourites and download settings from `%LOCALAPPDATA%/BingWallpaperLib`. The project archive provider is GitCode for mainland China and GitHub elsewhere. Images and recent records are supplied by Bing. Verify both mirrors anonymously before opening the update channel.

The project archive is refreshed every four hours after a successful cache write. Bing's recent entries are checked every 30 minutes. Between full archive updates, a matching provider, recent response and on-disk SHA-256 let the process skip reloading and rewriting thousands of unchanged rows. A damaged, missing or externally edited cache goes through the regular merge and backup path. Spotlight checks run independently.

A GitCode API 429 puts both archive and release checks on hold until `Retry-After`, or for 30 minutes when that header is missing. This deadline survives a restart. The local archive stays available throughout.

The migration baseline is the repository commit `e6ce419`. The root Cargo project builds the previous Windows implementation for side-by-side testing. Do not promote the prototype to the existing release channel before desktop, migration and update acceptance tests are complete.

## Live wallpapers in the development build

[MotionBGS integration and acceptance tests](MOTION.md) covers the desktop-only catalogue, native video, local imports, shared favorites, optional playback package and per-segment resume checks. Windows uses the system player first. A user who needs additional video support can opt in to an app-local FFmpeg library. Its archive contains matching source and license notices. It is a separate release asset and must stay available at its pinned v0.3.5 URLs. The already published 0.3.5 application has no MotionBGS tab.

## Data and native tasks

The daily schedule uses local time. Its clock picker saves both hour and minute on confirmation. A successful system wallpaper change records a completion timestamp that the open window can observe when the scheduled worker finishes. The lock-screen action is separate from desktop scheduling. Windows uses the current user's lock-screen API. KDE Plasma uses the screen locker configuration when the KDE configuration utilities are available.

Windows 0.2.37 用户首次切换 NSH 版时退出旧版（含托盘），手动打开维护者签名的新 exe。两个版本使用同一用户数据目录，升级时保留旧 exe、收藏和原图。Gitee 只承载过渡发行，后续由 GitCode 和 GitHub 分发。在 `main` 手动运行 **Windows 0.2.37 profile upgrade** 可单独复测迁移。工作流在一次性 Windows 用户目录连续启动两份程序，产物仅供验收。

### Windows 经典版迁移附件

0.2.36 和 0.2.37 都先从 Gitee 的 `releases/latest` 和 `attach_files` 查找附件，失败后查询 GitHub。它们都识别 `bing-wallpaper-lib-v0.3.0-migration-x64.exe`，但启动方式不同。

- 0.2.37 把附件复制到原 exe 旁，以 `--repair-update-paths` 启动。这个入口在提权和读写设置之前显示迁移说明，关闭后返回 1。旧更新脚本据此重新启动原 exe。
- 0.2.36 将附件复制到原来的程序路径，然后无参数启动。此时打开完整经典图库，沿用原来的设置、收藏、下载目录及经典版 aria2 引擎。在设置中点检查更新可再次查看手动迁移说明。
- 新版程序为 `BingWallpaperLib-v0.3.0-windows-x64.exe`，使用进程内 gosh-dl。迁移附件独立于其签名更新清单。

在仓库根目录运行以下命令，将输出的 `bing-wallpaper-lib.exe` 复制为上述迁移附件名。维护者签名后核验 Authenticode、静态 CRT 和两站公开下载的 SHA-256，再用 **Classic Windows update compatibility** 工作流的 `Published` 模式从原版程序点更新，分别核对两个旧版本的行为。

```powershell
cargo build --locked --release --bin bing-wallpaper-lib --features legacy-manual-migration --target x86_64-pc-windows-msvc
```

后续 GitHub 正式发行沿用 v0.3.0 已签名的迁移附件。发布流程在开放草稿前按固定 SHA-256 校验，确保只访问 GitHub 的经典版仍能匹配 `releases/latest` 的文件名。Gitee 停留在 v0.3.0。

Changing a legacy setting preserves unknown keys and saves the original bytes once in `settings.pre-nsh.json`. The gallery reads the configured download directory. A matching intact image can be reused. A legacy `.aria2` file keeps its partial download out of the gallery. Generated thumbnails live in the application cache.

The Windows executable accepts `--daily-wallpaper` and `--scheduled-wallpaper`. The AppImage dispatches the same flags to its bundled helper. Each job takes a cross-process lock and records success after applying the image. Registration uses Windows Task Scheduler or the user's systemd instance.

## 当前验收和交付顺序

在 GitHub Actions 选择 [NSH native desktop acceptance](../.github/workflows/nsh-desktop.yml) → **Run workflow**，分支选 `main`，保留默认输入。普通推送和定时归档不触发完整验收。验收包只保存在 Actions，不会发布或改写更新清单。

全量运行应通过 10 个任务。Windows 和 Linux 分别打包并测试原生窗口，随后用同一批产物验收离线 AppImage、Windows 日常设置、GNOME 和 Plasma、经典版迁移及双端图库，最后运行 Linux ThreadSanitizer。检查每个任务的结果，特别是 `native-race` 的前置任务清单和竞态报告。

单独复测时，`race_only` 只运行竞态诊断，`offline_recheck` 只复测未改变的 AppImage，两者互斥。单独运行 [Verify the packaged Linux desktops](../.github/workflows/gnome-session-rehearsal.yml) 时，填入同一 `main` 提交已成功的完整验收运行 ID。`distribution` 仅用于匹配版本标签的构建。

| 顺序 | 验收内容 | 交付条件 |
| --- | --- | --- |
| 1 | 固定 NSH CLI、运行时和项目内两份技能。用 Windows 单 exe 与 AppImage 走通离线首页 → 1080p 预览 → Rust 下载 → 设置桌面 | 对照 0.2.37 的归档、纠错、收藏、分辨率与定时规则。用旧用户目录副本重复迁移，保留原图并排除 aria2 半成品 |
| 2 | 用官方 Gallery、Desktop、Tasks 的导航与工具栏模式复核五个页面 | 12 号正文、图标提示、键盘焦点、删除数量、失败重试、六种语言和窄屏 |
| 3 | Windows 以同一显示器和归档测试可见静止窗口、普通滚轮、精细滚动、最小化和恢复 | 分别测默认平滑滚动和关闭插值，分开报告界面更新、像素变化与 PresentMon 显示帧，记录显示器 Hz 和间隔 P50/P95/P99，保存前后记录。另验 1809、混合 DPI 双屏和实际睡眠恢复 |
| 4 | 比较单连接、进程内下载和旧 aria2；覆盖忽略 Range、断线续传、磁盘写入失败和文件校验 | 每组跑五轮取中位数并验哈希。受控的大文件要求达到旧引擎吞吐的 90%；真实 Bing 整月样本单列，复查已记录的约 53% 差距 |
| 5 | 重新打包当前界面并在 GNOME 和 KDE 运行 | 检查同一 AppImage 的首页/预览/设置、菜单、托盘、定时与真实桌面；按平台存明暗截图 |
| 6 | 交付本地未签名 Windows 文件给维护者，保留签名前副本 | 维护者签名后核验 Authenticode，Linux 复核 AppImage 摘要 |
| 7 | 在本地用临时密钥演练失败回滚。维护者明确批准公开发布后，使用最终签名文件计算长度和 SHA-256 | 两站上传同一批文件，匿名回读并验证，再发布更新清单。分别验证大陆只访问 GitCode、海外只访问 GitHub 的发行链路 |

仓库手动发布工作流接受维护者提供的已签 Windows 附件 SHA-256，使用 Windows 验证 Authenticode 后才继续。签名之前的测试摘要仅用于本地比对。普通构建与界面验收使用本地输出目录或 CI 构建产物。

交签前先核对两站正式版的三段版本号。自动更新只接受更高的 `X.Y.Z`。只增加 Windows 的第四段构建号，现有用户将收不到更新。先同步修改 `desktop/nsh.json`、NSH 锁文件、两个 Rust 包和对应锁文件，再用同一次验收生成两个平台的文件。交签前读取 Windows 文件版本和 AppImage 内的版本，不能靠改名升级。

通过 Actions 网页发布时，多行说明可分别填入 `json:` 和 `JSON.stringify(说明文本)` 的拼接结果。发布工作流会先还原 Markdown，普通文本仍可直接使用。发布后先核对两站匿名下载及签名清单，再切换 README。更新 `verify-public-upgrade.yml` 中的上版与新版摘要后，在 `main` 手动运行 **Verify published desktop upgrades**。四组任务分别用 GitHub、GitCode 的上版正式程序验证 Windows 和 Linux 的自动下载、取消、安装及重启。

在仓库根目录执行以下命令可构建独立的本地 Windows 测试版，并测量正常启动后的画廊滚动。屏幕采样需要可见的原生窗口。指定 `-InputMode precision` 可改测细粒度滚动输入。使用独立 Windows 测试账号并关闭计划任务。`nominalRefreshHz` 记录窗口所在显示器的标称刷新率。`visibleFps` 由 DXGI 观察窗口内的图库像素，`firstVisibleFps` 记录开始滚动的第一秒，`minimumIncludingStartAndEnd` 包含首尾。比较稳定阶段时只取完整的中间秒，并同时列出 `observerSkippedFrames`，避免把页面回调率、显示器设置和真实画面混为一谈。

加 `-TraceTimeline` 后，`observations.csv` 记录每次桌面合成的计时值、合并帧数和像素是否改变，`wheel.csv` 记录同一高精度时钟下的滚轮事件。原始图片不写入文件。用 `scroll.json` 中的 `observerStartQpc` 和 `qpcFrequency` 对齐两条时间线。首秒保留输入前的准备时间 `beforeInputMs`。`longVisibleIntervals` 按显示器刷新周期的 1.5 倍判断长帧，获取不到刷新率时才用实测中位数作为基准。

```powershell
./scripts/build-nsh-windows.ps1 -OutputDirectory target/nsh-local/windows
./scripts/measure-windows-scroll.ps1 -Exe target/nsh-local/windows/BingWallpaperLib.exe -NoFrameMonitor -OutputDir target/nsh-validation/scroll
```

## Release integrity

The maintainer supplies Chinese and English release notes through the release workflow. Standalone signing reads the same two strings from `release-notes.json` (fields `zh` and `en`) next to the artifacts. The signed manifest carries the notes displayed by the verified replacement on restart.

GitCode clients select the highest stable release from the public API. GitHub clients use the [official latest asset link](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases) for `signed-release.json`, independent of the anonymous GitHub REST quota. The authenticated version pins the binary URL even if another release goes live. Before staging a newer package, it authenticates `signed-release.json`, checks the platform filename, and verifies the downloaded size and SHA-256. On installation a supervisor from the running version verifies a second copy on the installation volume. It keeps the previous executable or bundle until the new process opens its offline library. A startup failure restores the old installation. Real distribution-channel upgrade and rollback results belong in the validation record.

Configure the release verification key through the build variable `BING_WALLPAPER_UPDATE_PUBLIC_KEY` (the unpadded base64url Ed25519 public key, JWK field `x`). The signer stays on the publishing machine. After uploading the same two final packages to both test releases, run the following from the repository root. The script anonymously reads every attachment from each provider before creating the identical signed manifest to upload last.

```sh
node --test scripts/sign-desktop-release.test.mjs
node scripts/sign-desktop-release.mjs target/nsh-release 0.3.0 /path/to/test-ed25519-private.pem v0.3.0-rc.1
```

For a production release, omit the final tag argument and use the matching production key. The verifier requires the exact public release channel on both sites and rejects redirects outside the selected provider.

After publishing the test envelope, run `node scripts/test-public-update.mjs v0.3.0-rc.1 /path/to/test-public-key.txt`. The same command accepts a stable tag and its production public key. Append `--latest` for the currently public stable tag to exercise the moving GitHub manifest link and validate its version before fetching any binary. It creates an isolated predecessor test from the committed HEAD, selects only that tag, downloads from each site using the native updater, and authenticates a second copy. It never launches the downloaded program.

To reproduce the download performance comparison, build the `download_bench` example in release mode and run `node scripts/bench-download.mjs <benchmark-binary> <aria2c> [https-url]`. Omitting the URL starts the local per-connection-limited Range server. Each mode runs five times and all three modes must produce identical hashes.

On Windows, `pwsh ./scripts/bench-month.ps1 -Engine <benchmark-binary> -Aria <aria2c> -Month 2026-02` measures a full month, including peak working set and each file's digest. The migration test runs with copies of settings, favorites, unfinished transfers and images under a temporary profile. From the repository root, run `node scripts/test-nsh-migration.mjs` with NSH on PATH or its absolute path in `NSH_BIN`.

`pwsh ./scripts/test-windows-task-registration.ps1` registers two uniquely named Task Scheduler entries, checks their triggers, moves the test executable, runs both actions and removes the entries. `node scripts/rehearse-windows-update.mjs` uses PowerShell 7 (`pwsh.exe`) and private Windows builds to verify both regional release notes, startup confirmation and rollback with a throwaway signing key. Use the resulting executable with `scripts/test-windows-resident.ps1 -RehearsalExe <path>` to exercise background launch, close to tray and single-instance activation. The AppImage upgrade rehearsal runs in a disposable XDG desktop session in CI.



Linux packaging also needs the Ubuntu/Debian `fonts-noto-cjk` package or an extracted package tree in `BING_NOTO_CJK_ROOT`. The AppImage carries the regular font collection and its license so Chinese archive titles, Japanese and Korean work on a minimal desktop.

On a graphical host, run `node scripts/test-preview-memory.mjs` to measure decoded image memory while closing three real previews. It instruments a disposable copy of the native module and saves the native counters under `target/nsh-validation`.

On Windows the daily switch updates immediately and saves the last selection in order. Daily registration uses Task Scheduler COM with the current user's normal privileges. The separate periodic task keeps its existing elevated run level. From the repository root, run `pwsh -File scripts/test-windows-task-registration.ps1 -DailyLatency` to measure registration and removal using temporary task names and an isolated profile. Windows retries transient sharing and access errors when replacing settings, using the same flushed temporary file for up to six retries with 315 ms of total backoff. The packaged daily completion test holds the settings file open briefly, then exercises the switch through Windows UI Automation while the scheduler lock is occupied.

On Linux the periodic job uses wall-clock calendar events. A short headless check compares the configured interval with the start of the last successful run. Missed minutes produce one wallpaper change after wake. The hosted-runner test in `scripts/test-unix-task-registration.sh` registers daily and periodic jobs with the operating system, triggers their packaged entry points, and removes the test registrations.

For CI distribution builds, dispatch **NSH native desktop acceptance** on the matching version tag with **distribution** enabled. Configure the repository variable `BING_WALLPAPER_UPDATE_PUBLIC_KEY` for both platforms. The publishing workflow takes the resulting acceptance run ID and redistributes those tested artifacts.

### GitCode source synchronization

GitHub is the source of truth. Keep GitCode’s native Pull disabled and leave **覆盖分叉分支** unchecked. The [source mirror workflow](../.github/workflows/mirror-to-gitcode.yml) checks both public repositories after pushes and after each of the four archive workflows succeeds on `main`. It checks again at minute 13 of every hour. The completion trigger covers commits made by the archive jobs’ own GitHub token.

The read-only check compares all branches and tags. If changes are pending, a separate job with Actions dispatch permission starts the [versioned writer](../.github/workflows/gitcode-forward.yml). The writer uses the existing `GITCODE_TOKEN` in the tag-restricted `desktop-release` environment. It accepts no remote, ref or repository inputs. The only executable source it checks out is the reviewed tool revision. It fetches the public Git objects into a temporary bare repository, verifies ancestry and pushes explicit refspecs. It never deletes refs, forces updates, moves tags or publishes binaries. A diverged development branch is retained with a warning. A diverged `main` or conflicting tag stops the push. Transient failures retry from a fresh snapshot. The final check reads both repositories anonymously.

Before a release, check that the public `main` and release tag match. From the repository root, run `python3 scripts/check_gitcode_mirror.py` for a read-only check. The latest **Sync GitCode source mirror** run links to the writer when needed. Diagnose a conflict before changing branches. For a service outage, the next hourly check retries automatically. A manual check on `main` is also available through GitHub Actions.

When maintaining this workflow, test with `python3 -B -m unittest discover -s scripts -p test_sync_mirror.py`. To update the writer, review its three files, assign a fresh tool tag matching its exact ref guard and pin the tag and commit in the coordinator. Keep earlier tags intact. The tool tag is not an application release.

Once the maintainer has approved both release pages, `node scripts/publish-desktop-assets.mjs ARTIFACT_DIR VERSION PRIVATE_KEY_FILE` verifies the Windows signature before its first network request. Local runs use Authenticode on Windows or `osslsigncode verify` on Linux. The protected workflow uses the digest from its Windows verification job. Both sites receive identical Windows and Linux binaries. Public downloads must pass length and digest checks before the signed manifest can go live. It reads `GH_TOKEN` and `GITCODE_TOKEN` on the publishing machine.

## Stable Windows program name from 0.3.6

1. Build into a new directory. The only Windows signing input is `BingWallpaperLib.exe`. Check its version resource against `nsh.json`. Keep the unsigned copy separate. The build refuses to replace an already signed file.
2. After maintainer approval, validate the timestamped Authenticode signature and the approved SHA-256. Upload only that file as the Windows input. Keep Linux's versioned AppImage name and existing catalog alias.
3. Clients through 0.3.5 match `BingWallpaperLib-vX.Y.Z-windows-x64.exe` exactly. The publisher uses the verified file for this compatibility attachment on both providers. Never sign or build that second name separately. The signed manifest keeps one Windows record, with the versioned `filename` and stable `downloadName`. New clients use the latter. Existing portable files, including user-renamed files, keep their installed paths.
4. Check both public names on each site before signing the manifest. Run `node --test scripts/sign-desktop-release.test.mjs` and the Windows rehearsal before publication. After the approved release goes live, point each README's Windows button at its provider's `releases/download/vX.Y.Z/BingWallpaperLib.exe`. Keep published download links usable until the new release is public.
5. The launcher confirms a successful startup before disposing of the previous file. On Windows, the new process waits for the old mapped executable to exit. It checks the previous file's identity and only removes the empty staging directory. A failed rollback, a replaced file or unexpected contents must remain available for recovery. Never sweep historical directories by a name pattern.
