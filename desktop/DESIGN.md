# 必应每日壁纸库桌面界面

照片占据画廊的主要面积。标题、日期和地点在照片下方独立排版，深浅主题都保持图片原色。工具栏延伸至标题栏，空白区域可拖动，窗口控制键由系统绘制。侧栏用于切换集合和月份，主区域用于浏览，预览与下载均能返回原位置。

| 角色 | 选择 |
| --- | --- |
| 标题、正文、日期 | 平台系统字体，正文与控件默认 12 个逻辑像素，页面标题 16，随系统文字缩放 |
| 间距、圆角 | 行内间距 4，分组间距 8–12，桌面图标 16，按键热区 28 |
| 导航与工具 | 侧栏使用图标与名称，当前页以背景标记；常用操作使用带悬停提示和读屏名称的图标，确认删除保留动词 |
| 色彩 | 使用 NSH background、card、foreground、muted、accent、primary 与 destructive 语义色 |
| 反馈 | 加载展示状态文字，失败保留标题及重试入口，操作状态同时通过文字和颜色表达 |

## 下载与退出

下载中心上方选择壁纸范围并开始下载，下方按队列、暂停、已结束和失败筛选任务。清除记录作用于当前筛选，确认框列出数量。成功任务按需展开文件位置，失败原因直接显示在任务行。[Motrix](https://github.com/agalwood/Motrix) · [AriaNg](https://github.com/mayswind/AriaNg) · [NSH 虚拟列表](https://nsh.dev/docs/lists/)

退出确认使用应用图标与简短问句。键盘焦点落在取消，可用托盘时提供最小化入口。[Apple Alerts](https://developer.apple.com/design/human-interface-guidelines/alerts)

## 动效与输入

轮播箭头沿用回顶按钮的深色玻璃悬停反馈。主图底边的两像素进度线按四秒匀速填充，交接前淡出，手动切换重新计时。系统减少动态效果时保留这条计时线的连续变化。首图只露出一部分时仍播放，完全滚出、打开预览或隐藏窗口时暂停。主题和语言菜单使用工具栏统一的悬浮提示。

下载日期范围使用居中的原生日历对话框。星期名称随界面语言变化，已选日期即时高亮，选择结束日期后返回下载中心。窗口较矮时日历本身可滚动。

首页轮播与缩略图网格共用左右边线。主图随内容区宽度增长，高度受窗口可视高度约束；左右侧图等分余宽。下方网格始终从最新日期开始，轮播切换只改变首图。

设置采用单列的分组表单，标题与表单在侧栏右侧的内容区水平居中，宽度上限为 820 个逻辑像素。每行左侧为设置名，右侧为控件。窄窗收缩到可用宽度，大字号和较长的翻译可在行内换行。改变窗口尺寸时保留正在编辑的内容。[GNOME 偏好设置分组](https://gnome.pages.gitlab.gnome.org/libadwaita/doc/main/class.PreferencesGroup.html) · [shadcn/ui 表单字段](https://ui.shadcn.com/docs/components/base/field)

侧栏从窗口顶边延伸到底边，品牌图标与名称位于左上，前进、后退和外观工具靠齐右侧内容栏。侧栏折叠时工具栏随分隔线移动。首页从最新归档日期起播，向前取十四个自然日；居中的首图常显标题和日期，两侧较矮的模糊照片可切换到相邻日期。滚动后出现的回顶箭头与预览关闭按钮共用圆形半透明材质，点击后直接回到列表顶部。

| 操作 | 响应 |
| --- | --- |
| 悬停、按下和键盘聚焦按钮 | 改变背景或描边，按下变暗，键盘保留可见焦点 |
| 查看图标含义 | 指针停留或键盘聚焦时由 NSH Tooltip 显示操作名 |
| 操作失败 | 在当前窗口显示原因，用户可关闭；列表内的单项下载可就地重试 |
| 调整窗口宽度 | 虚拟网格更改列数，保留首个可见项目 |
| 打开和关闭预览 | 背景高斯模糊，照片淡入，底部工具保持水平居中，关闭后焦点返回触发位置 |
| 下载进度 | 每 250 毫秒读取最新字节数，明确显示完成或错误 |

在 Windows、GNOME、Plasma 的明暗模式下分别检查。滚轮默认使用 NSH 原生平滑滚动，设置中的“平滑滚轮”可切换为直接响应。Windows 可见窗口按显示器的 DXGI 同步节奏呈现，隐藏及最小化时停止连续提交。首页中心照片每四秒切换，照片完全滚出、窗口隐藏或开启预览时暂停，新图加载完毕后与原图交叠淡化 240 毫秒，系统减少动态效果时使用 120 毫秒的透明度交叠，两种模式都保持照片位置固定。侧图可点击切换。图库缩略图悬停时显示渐暗底上的白色标题，关闭预览的玻璃按钮悬停只略微变暗，预览标题与版权叠在照片底部。成功提示在四秒后消失，错误提示保留十二秒，诊断日志可回看。

图标工具栏参考 NSH Gallery 的 Toolbar 示例，设置分组参考 Tasks 的工具区，窗口和菜单参考 Desktop 的原生示例。交互和密度使用与运行时一致的 0.7.2 版本核对。[Gallery 工具栏](https://github.com/longbridge/nsh/blob/v0.7.2/examples/gallery/demos/ToolbarDemo.tsx) · [Tasks](https://github.com/longbridge/nsh/tree/v0.7.2/examples/tasks) · [Desktop](https://github.com/longbridge/nsh/tree/v0.7.2/examples/desktop) · [NSH 设计指南](https://nsh.dev/docs/design-guides/)

浮动控件的半透明材质参考 [Apple Liquid Glass](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass)。参考 [shadcn/ui Sidebar](https://ui.shadcn.com/docs/components/base/sidebar) 设计可折叠图标栏，按 [Ant Design Upload](https://ant.design/components/upload/) 将暂停、取消和重试放在对应任务行。确认框按内容限定宽度，参照 [Material UI Dialog](https://mui.com/material-ui/react-dialog/)。
