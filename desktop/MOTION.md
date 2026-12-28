# 动态壁纸开发与验收

打开 **主页 → 动态壁纸**。首屏为 [MotionBGS](https://motionbgs.com/) 推荐内容。第一个选择器包含推荐、4K、全部视频和站点主分类，第二个选择器提供子分类和可搜索的扩展标签。标题栏搜索支持作品名、原站链接和常用本地化关键词。侧栏显示桌面视频目录的数量。离线时沿用上次索引或打包快照。进入动态壁纸页后再刷新总数。

「我的收藏」和「本地图库」都有图片与视频两栏。「下载中心」可查看全部任务，也可只看图片或视频。切到视频后可以批量暂停、继续和移除记录，完成的任务可以直接定位到文件。Windows 会打开资源管理器并选中对应文件。Linux 会打开所在目录。

## 导入自己的视频

在「本地图库」点「导入视频」，也可把文件拖进图库。支持不超过 1 GiB 的横向 MP4、M4V、MOV 文件，实际播放能力取决于编码与本机解码器。单个文件导入后会进入预览。多选时按顺序导入，成功项目保留，错误提示中显示失败数量和文件名。

- 导入过程只读源文件。库外文件复制到下载目录，已在目录内且文件名安全的原片直接登记。按内容摘要去重，遇到同名不同内容时自动加序号。
- 本地视频使用 `video:<SHA-256>` 标识。导入与离线收藏不会向站点提交文件名或文件内容。缓存可重建，原片保留在下载目录。移动下载目录时请一起迁移隐藏目录 `.bing-downloads` 以保留关联。
- 点击本地视频时，后台线程按 256 KiB 分块校验并写入播放器的私有缓存。中途关闭可停止后续读取。缓存命中仍核验原文件，防止旧缓存掩盖文件变动。

点击封面后静音循环预览。下方清晰度选择器决定保存和设置桌面所用的原文件。在线预览使用网站的小视频，本地预览直接读取已校验的下载。选择清晰度不会把在线预览换成更大的文件。桌面播放和弹窗预览可以分别暂停。停止桌面播放后原静态壁纸重新可见。完整退出会关闭进程内播放器，下一次启动会尝试恢复保存的选择。

## 数据边界

- `src/ui/MotionGallery.tsx` 使用 NSH 虚拟列表。划出可见范围时取消未完成的封面任务。关闭预览、快速切图和播放器重试都有独立的请求序号。
- `ext/wallpaper-native/src/motion/site.rs` 只解析 [桌面列表](https://motionbgs.com/)、公开 [站点地图](https://motionbgs.com/sitemap.xml) 和单个作品详情。页面结构可能随站点更新。页面脚本不会执行。分类标识、作品标识、媒体路径和下载格式分开校验。排除手机路径、GIF、竖屏及非视频下载。导出前按 MP4 视频轨再次核实横向尺寸。
- 保留原站作品名。应用按需从原站读取，站点地址不在标题栏和预览工具栏展示。仓库、组件包和发布附件均不收录视频库。作品使用受各自授权与原站条款约束。
- 同一封面的列表尺寸和详情尺寸按媒体编号及完整文件名复用同一张缩略图。不同编号、不同文件名、竖版及无效图片不会互用。兼容先前按地址保存的常用封面尺寸。
- 影片、收藏和断点分别使用用户的下载目录、应用数据目录和下载目录下的 `.bing-downloads/motion`。原有收藏文件及标识保持不变，界面合并入口、分栏计数。下载历史保留原尺寸、格式和作品 ID。下载名称沿用全局模板，已有同名文件会保留。移除下载任务会清理断点，已保存的原文件留在原处。

## 连接和断点

`network.rs` 使用当前网络的系统 DNS 和代理规则。候选来自 `motionbgs.com` 的公开 A、AAAA 记录，每族至多两条。检测到代理或本地映射时遵循系统路径。域名、SNI 与 TLS 证书校验保持一致。每 45 秒重新检查解析和出口变化，线路评分最多保留 5 分钟。封面与大文件独立计分。选择线路不需要上报用户 IP、所在国家或运营商名称。[Cloudflare 的地址路由说明](https://developers.cloudflare.com/fundamentals/concepts/cloudflare-ip-addresses/)

`probe.rs` 使用首尾各 64 KiB 的真实 Range 响应。下载采用 gosh-dl 0.6.4 的分段引擎，每段至少 1 MiB，单文件和下载线程池都以 16 路为上限。页面、封面和探测各有独立并发限制。服务器忽略 Range 时重新写入完整响应。限流时遵循冷却策略，不通过更换地址绕过限流。

`checkpoint.rs` 保存长度、实体标签、修改时间、首尾样本摘要与分段摘要。暂停时等待写入器结束后保存进度。恢复时重新探测，来源变化则从头下载，单段校验失败只重下该段。原站没有提供全文件摘要时，首尾样本与本地分段摘要不能证明服务器中间区域从未改变。最终文件会检查容器、尺寸与长度，并计算本地 SHA-256。校验、摘要计算和正式入库在阻塞工作线程完成。

## Windows 播放

1. 内嵌页面从本次预览授权的只读地址播放视频。浏览器不支持该格式时，转交 NSH 原生 Video。桌面播放器独立使用 Media Foundation。桌面播放器按 UTF-16 路径打开文件，再将字节流交给媒体引擎，支持带中文、空格和符号的本地路径。应用只创建和移除自己的子窗口。可选单个显示器或所有显示器。当前只保存一组视频与输出选择。新文件通过解码检查后才替换旧层。
2. 缺少媒体功能或当前视频解码失败时，出现“一键安装并播放”。用户选择后 Rust 从既定地区的发行站获取固定版本的组件。若地区未知，则让用户选择来源。校验 ZIP 和 DLL 的长度、SHA-256，再提交到 `%LOCALAPPDATA%\BingWallpaperLib\components\ef5ad4b3816f9bd8`。仅安装库和许可文件。不会执行安装脚本、安装系统 AppX 或更改文件关联。取消后仍可下载 MP4。
3. 首次安装完成后自动重试当前预览或桌面操作。已安装且仍然解码失败时，保留原文件并提示换清晰度。重启后失联的显示器或移动盘可以重试，也可以停止恢复该项选择。
4. 兼容播放器仅接受应用授权的本地视频。库使用 FFmpeg 9.1，支持 H.264、HEVC 和 VP9。解码优先使用适合当前任务的 D3D11VA 或软件路径。该组件仅供 Windows x64 版使用。系统不支持某种编解码格式时仍可能播放失败。

组件锚定在 v0.3.5 的 [GitCode 附件](https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib/releases/download/v0.3.5/BingWallpaper-MotionCodec-1-ef5ad4b3816f-win64.zip) 和 [GitHub 附件](https://github.com/pandaligx/bing-wallpaper-lib/releases/download/v0.3.5/BingWallpaper-MotionCodec-1-ef5ad4b3816f-win64.zip)。应用发布版本与组件版本独立。请保留此固定文件。组件升级需要新文件名和新校验值。仓库的 `signed-release.json` 仍只描述软件安装包。

构建方法见 [BUILD.txt](codec/BUILD.txt) 和 [build-libraries.sh](codec/build-libraries.sh)。使用 [FFmpeg 官方源码及分离签名](https://ffmpeg.org/download.html)，核验后在空目录编译。准备好 DLL、封装源文件、构建配置、FFmpeg 源码和签名后，从项目根目录运行 `python desktop/codec/package.py <构建目录> --out <包目录>`。它会生成 ZIP 和校验常量。分发前核对许可、来源、两站匿名下载结果及 [FFmpeg 许可说明](https://ffmpeg.org/legal.html)。

### 长时间桌面播放

- `composition.rs` 为 Media Engine 和合成层提供同一台 D3D11 设备。窗口临时遮挡或播放器暂停时保留已有画面。检测设备状态、渲染资源、窗口所属线程、Explorer 宿主和屏幕位置。合成不可用时保留 HWND 播放和用户已安装的兼容解码路径。
- `watch.rs` 根据实际渲染帧计数和播放时间判断进度，允许循环时计数归零。主动暂停、睡眠造成的长时间间隔不计入停滞。播放时约每 850 毫秒观察一次，停滞 3 秒后尝试恢复，持续 8 秒后重建。重复失败逐步延长重试间隔，最长 30 秒。用户主动停止或另选文件会使先前的重试失效。
- 验收时使用实际下载的 4K 视频，记录循环次数、渲染帧、丢弃帧、窗口层是否存在、进程树私有工作集。预览和桌面播放器分开计量。计数器可用于定位停播，显示器是否闪黑还要在相应机器上观察。
- 实现参考 [Microsoft Media Engine 合成示例](https://github.com/microsoft/media-foundation/blob/3939189dd0d02df746f9011d8ec0380ba343083b/samples/MediaEngineDCompWin32Sample/src/media/MediaEngineWrapper.cpp)、[Lively 桌面宿主](https://github.com/lively-community/lively/blob/bbffe033a85e5b4b6f65e127bd01efef72ffa703/src/Lively/Lively/Core/WinDesktopCore.cs)和[循环播放管理](https://github.com/lively-community/lively/blob/bbffe033a85e5b4b6f65e127bd01efef72ffa703/src/Lively/Lively/Core/Wallpapers/VideoMpvPlayer.cs)。

## Linux

预览依赖可用的 GTK 媒体后端与视频解码器。Wayland 桌面层需要兼容 layer-shell 的合成器与 mpvpaper。GNOME Wayland 不开放桌面视频操作。X11 需要 xwinwrap 和 mpv。当前只支持全屏输出。原静态壁纸、收藏及下载独立可用。Windows 播放组件不会安装到 Linux。运行时检测不能替代 GNOME、KDE 及显卡驱动组合的实机测试。

## 常驻与资源回收

退出对话框选择「最小化到托盘」时，应用先保存常驻设置。没有可用托盘或保存失败时保留主窗口。窗口隐藏或最小化后停止轮播、预览和播放器状态轮询，保留桌面播放。快速切回沿用已解码资源。隐藏超过 1.2 秒就卸载内嵌页面，撤销媒体地址。重新打开时恢复导航、筛选和浏览位置。持续隐藏时清理图库图片、缩略图和索引缓存。Windows 宿主等待 NSH 回收已卸载节点，再执行一次内存回收。还原窗口或再次双击应用时会刷新播放状态。

## 复测入口

在仓库根目录运行以下命令。NSH 版本和编译环境见 [开发说明](README.md)。

```powershell
nsh check desktop
node scripts/test-nsh-ui.mjs
node --test scripts/sign-desktop-release.test.mjs
python scripts/test-motion-mutations.py
cargo test --locked --manifest-path desktop/ext/wallpaper-native/Cargo.toml --all-targets
cargo clippy --locked --manifest-path desktop/ext/wallpaper-native/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path desktop/codec/runtime/Cargo.toml
cargo clippy --locked --manifest-path desktop/codec/runtime/Cargo.toml --all-targets -- -D warnings
```

原站访问、真实桌面和发行组件测试使用显式忽略用例，以免普通单测修改桌面。使用全新的 `BING_WALLPAPER_TEST_PROFILE`，依次运行 `motion::media::official_preview`、`motion::tests::official_originals`、`motion::component::tests::public_install` 和 `real_desktop_layer`。在上面的 cargo test 命令中将 `--all-targets` 换为 `--lib <用例> -- --ignored --nocapture --test-threads=1`。真实桌面用例会短暂显示无声风景样片，结束后移除桌面层。模拟缺少系统媒体功能时，还需要在该测试配置中先安装已校验的组件，并在调试构建设置 `BWL_TEST_DISABLE_MEDIA=1`。正式构建忽略这两个测试开关。

在新版 Explorer 中，承载壁纸的分层子窗口需要 [Windows 兼容清单](https://learn.microsoft.com/en-us/windows/win32/winmsg/using-windows)。本项目发布宿主与 Rust 单测已嵌入 `desktop/windows/compatibility.manifest`。NSH 0.11.1 的开发宿主由 CLI 临时生成。首次在开发宿主测试真实桌面之前，请在本次 PowerShell 会话给它传入相同清单。若已有旧测试宿主，使用新的临时 `CARGO_TARGET_DIR` 以便重新链接。

```powershell
$manifest = (Resolve-Path -LiteralPath 'desktop/windows/compatibility.manifest').Path
$env:_LINK_ = '/MANIFEST:EMBED /MANIFESTINPUT:"' + $manifest + '"'
```

退出该测试终端即可还原。创建窗口时出现 `motion.surface` 应先核对宿主清单和系统桌面，不触发解码器安装。测试用例 `An Explorer surface failure` 覆盖了带嵌套错误信息的情况。

Windows 发布构建经过 `check_windows_imports.ps1 -MinimumWindows1809 -SilentVideo` 检查，单独复制 EXE 后再验证作品预览和本地播放。正式发布仍须维护者签名和授权。
