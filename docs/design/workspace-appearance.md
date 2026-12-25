# 从 Chat 到桌面工作区：窗口主题与工具界面梳理

2026-12-25 · 外框配色、模块栏挂件、完整窗口预览和聊天壁纸已落地。下图保留调研时的 Electron 模拟效果，三套预设的实景对照见 [Chat 主题和全局壁纸怎么搭配](chat-wallpaper-composition.md)。实际入口见[聊天外观与立绘](../user-guide/tools/llm-chat/settings/ui-preferences.md#聊天外观与立绘)。

**先把 64px 图标栏做成值得留下的地方。** 收起聊天导航和右侧功能区后，最左侧仍能一键切工具，底部也正好能放一只小雪鸮。标题栏和图标栏共用一片夜蓝，选中项借月光色提亮。雪山、飘雪和积雪留在聊天区，窗口按钮周围保持清爽。

![初雪来信，64px 模块栏，聊天两侧收起，雪鸮停在折叠按钮上方](assets/workspace-appearance/snow-rail.webp)

切到 JSON 格式化，外框该用什么颜色？这取决于谁选了雪夜。**用户给桌面选了雪夜**，工具栏和编辑区继续用这套配色。**只有当前角色选了雪夜**，切走时整个窗口就回到用户的桌面配色。两种用法可以共存。

## 先看布局：隐藏导航能腾出多少空间？

左上是「初雪来信」配桌面深色外框；右上只改外框和挂件。左下是展开导航，右下是抽屉收起。四张图使用同一个窗口、[编辑器示例消息](../../src/appearance/PreviewMessages.vue)和 800px 内容限宽。雪鸮是这次画的占位图，用来比较大小和位置。

![原外框、图标栏、展开栏与抽屉收起的同窗对照](assets/workspace-appearance/snow-layouts.webp)

窗口可用区 1280 × 802 CSS px，标题栏高 36px。以下读数取布局稳定后的 DOM 宽度，四舍五入。`ChatWorkspace` 是扣除会话栏后、尚未分配右侧功能区的宽度。

| 模块导航 | 工具工作区 | 两侧收起时消息列（限宽 800） | 展开 280px 会话栏后 ChatWorkspace | 右侧功能区记为展开时，实际聊天区 |
| --- | ---: | ---: | ---: | --- |
| 常驻展开 220px | 1060 | 800 | 779 | 779，功能区收起，点开后浮在上面 |
| 常驻图标 64px | 1216 | 800 | 935 | 515，功能区并排 |
| 抽屉收起 0px | 1280 | 800 | 999 | 579，功能区并排 |

有两个容易误判的地方：

- 日常从图标栏切成抽屉，宽度只多 64px。上图开启了[内容限宽](../../src/tools/llm-chat/composables/ui/useChatAreaLayout.ts)，多出来的是两边的景色。默认限宽关闭，铺满和限宽值得分别看。
- [ChatWorkspace](../../src/tools/llm-chat/components/ChatWorkspace.vue) 到 840px 就能并排。实测收起模块栏，工作区多了 156px，右侧随即占去约 420px，聊天区反而少了 264px。反向跨过阈值，右侧先收起，手动唤出进入浮层。截图里估算的 42% 只适用于当时的构图。

**布局由用户掌握。** 保留新用户的展开默认值，常用图标栏、抽屉和下拉沿用现有偏好。想给 Chat 单独记布局时，再提供「跟随桌面 / 图标栏 / 抽屉」这类工作区偏好。切角色只换外观，避免导航突然消失或右栏重新分配宽度。预览切换布局也只改画布。

## 第一圈：让窗口外框接住当前页面

**本轮实测。** 隔离 Electron 窗口内测试了展开、图标、抽屉、下拉四种形态。深浅模式和 24% 侧栏不透明度下，外框渐变跟随应用设置，文字与按钮保持原透明度。角色可在雪夜、海岸、电台、桌面及继承之间切换。全局预设副本改成电台外框后，应用并重新加载可读回；将 Chat 从主窗分离后，独立标题栏沿用电台，主窗首页恢复桌面配色。

### 背景、控件和装饰各有落点

[MainLayout](../../src/views/MainLayout.vue) 已经用一个 `.shell-background` 和三块蒙版画出顶边、左边与圆角。常驻侧栏宽度由 `--shell-sidebar-width` 驱动，连同蒙版一起过渡。沿用这块画布就能画连续的渐变或图片。保留现有透明度、模糊和工作区裁切，标题栏与侧栏继续透出同一张底。

| 位置（拟） | 承载者 | 允许主题改变的部分 |
| --- | --- | --- |
| `shell.background` | 现有蒙版内，按整个窗口取景 | 表面色、渐变、背景图；收起导航只裁剪左边 |
| 标题栏 | [TitleBar](../../src/components/TitleBar.vue) 的可见栏和 `.module-slot` | 文字、图标、分隔线、模块操作的颜色；拖动区、窗口键、任务状态仍由窗口管理 |
| 常驻模块导航 | [MainSidebar](../../src/components/MainSidebar.vue) 与 [SidebarMenu](../../src/components/SidebarMenu.vue) | 普通、悬停、选中及焦点；主页、扩展固定，工具标签单独滚动 |
| `shell.rail.bottom` | 标签滚动区之后、底部操作之前 | 共用一个占位框，图层叠放。空间紧张先缩小或隐藏装饰，保住标签与折叠按钮 |
| 抽屉、下拉 | 标题栏唤出的各自菜单根 | 同一套导航色和浮层表面；关闭后常驻栏位置随之缺席 |

初版把标题栏和常驻导航作为一个外框开关。两者共享背景，逐块打勾容易让拐角出现两种底色。外框内部可以用不同前景和选中态。挂件跟随各自图层的可见性。

### 一个窗口只听当前页面

[标题栏操作](../../src/composables/useTitleBarSlot.ts) 已有窗口内的 `provide/inject` 和[页面活动状态](../../src/composables/usePageActivity.ts)。主题沿用这条路径，方向相反：外框提供接收位置，活动页交给它一份临时外观。

```text
桌面亮暗、壁纸、透明度、主题色 → 桌面表面配色 → 各工具按需取用
                                         ↘ 当前窗口外框默认值
Chat 预设 + 角色方案 → 同一份 Appearance IR → Chat 内部样式和图层
                                         ↘ 仅活动页提供的壁纸、外框配色与挂件
```

1. [主窗口和独立工具窗分别提供自己的外框](../../src/composables/useWindowShell.ts)。沿用 [WorkspaceRouteCache](../../src/components/WorkspaceRouteCache.vue) 的 `usePageActivity()`，由 [LlmChat](../../src/tools/llm-chat/LlmChat.vue) 这一层发布。切页、停用或卸载时，旧页只撤下自己那份。后台生成、陪聊、编辑预览继续各自工作。
2. [useChatAppearance](../../src/appearance/useChatAppearance.ts) 已经解析角色、方案和活动状态。[编译器](../../src/appearance/compile.ts)按角色方案 → 基础预设 → 桌面选择 `shell`。「聊天设置 → 聊天外观」的 `allowShell` 为总开关，优先于角色和预设。角色可显式选桌面配色。
3. 外框只接收[已知配色名](../../src/shared/windowShell.ts)。[颜色与渐变](../../src/styles/window-shell.css)分别在背景、标题栏、模块栏与菜单根生效。保留现有变量作回退。把 `--sidebar-bg` 写到整个布局根会连 JSON 表头、素材筛选栏一起染色；作用域就近放可避免这个问题。
4. [样式会话](../../src/appearance/session.ts) 继续把作者 CSS 限定在 Chat。`--snow-paper` 等变量现在定义在 `.chat-shell` 内，外框读不到。「初雪来信」显式指定雪夜外框，雪点留在聊天区，月光由[壁纸组件](../../src/appearance/ChatWallpaper.vue)读取。窗口级手写 CSS 仍走用户的「样式覆盖」。
5. [主窗模块栏](../../src/components/MainSidebar.vue)提供空容器，活动页把 [AppearanceSlot](../../src/appearance/AppearanceSlot.vue) 通过 Teleport 放到这里，保留 Vue 注入链和 `session.resolve`。定位框显式绑定预设参数，运行时让点击穿透。分离整个工具时由 [DetachedWindowContainer](../../src/views/DetachedWindowContainer.vue) 提供自己的标题栏；只分离聊天区或输入框时，各自沿用原有定位点。主窗仍显示会话栏时，主窗外观仍归该页。

### 两个问题的复测结果

**标题栏里的角色和模型。** [ChatAreaHeader](../../src/tools/llm-chat/components/ChatAreaHeader.vue) 在启用标题栏操作、已选角色时，按可用宽度 220 / 380px 依次移入角色和模型。实测槽宽约 681px，给角色按钮加一条局部 CSS 探针：在聊天区能读到探针和 `--opt-moonlight: 85%`，移到标题栏后两项都为空。Vue 的 Teleport 保留组件关系，CSS 继承走实际 DOM。现在两个原生按钮移入时从标题栏继承字色、悬停和焦点值，保留 `data-location` 与原有宽度避让。实测雪夜深色模式下角色名和模型名均为 `#c2d9ec`，点击角色可唤出快捷切换。[预览标题栏](../../src/appearance/PreviewWindowShell.vue) 提供独立的目标，示例角色和模型沿用同样的宽度判断。

**下拉导航的长列表。** 隔离窗口打开 24 个工具。260px 抽屉里能滚到末项；下拉从 y=48 开始，高约 1457px，标签区内容与可视高度同为 1344px，滚动距离为 0，末项底边在 y=1505。修复前 `.dropdown-menu-container` 缺少高度约束。现在设最大宽度 240px、最大高度 `min(560px, 100dvh - var(--titlebar-height) - 32px)` 后，标签区可见 448px，滚动 896px，末项底边回到 y=609。实测两个工具时菜单高 224px；24 个工具时能滚至末项并切到 JSON 格式化，返回 Chat 后外框恢复。滚动仍交给 `.menu-tabs-scroll`。抽屉和下拉分别挂到外部容器，配色直接给菜单根。

## 第二圈：同一张图层，宿主变了怎么办？

[现有变体](../../src/appearance/compile.ts)按定位框实宽判断 `narrow ≤ 600px`。220px 和 64px 都会命中。窗口再宽也无法靠这个条件区分人形与雪鸮。

- `shell.rail.bottom` 的局部条件 `railCollapsed` 取自真实折叠状态。占位比例按展开 180px、折叠 64px 的上限计算；侧栏优先给导航和底部操作留出 260px，剩下的高度供挂件使用。展开用基础构图，折叠覆盖素材、尺寸和偏移。活动、亮暗等条件照旧，折叠最后覆盖同名属性。收起动画期间只切一次图。图中为了比较占位，两态用了同一张雪鸮。
- 先确定位置，再对该位置的层求变体。[AppearanceSlot](../../src/appearance/AppearanceSlot.vue) 当前也按这个顺序筛选。抽屉、下拉模式没有常驻栏，雪鸮自然消失。若希望它落在输入框上，作者在 `input.top` 另放一层并指定显示条件，两个位置分开保存构图。跨位置自动搬运留到有明确需求时再做。
- [外观预览](../../src/appearance/AppearancePreview.vue) 可选 600、900、1280 和 1600px **固定窗口宽度**。扣掉模块栏和会话栏后，使用工作区实宽和[共享分栏规则](../../src/tools/llm-chat/types/workspace.ts)。600px 画布收起会话栏。隔离窗口实测 1280px 画布开启会话栏时，图标栏、展开栏、无常驻栏分别得到 935、779 和 999px，与上表一致。
- [编辑器](../../src/appearance/AppearanceEditor.vue) 与图层共用所选定位框的实测宽度。编辑「模块栏折叠」时切到图标栏，写回该条件的差量；切换预览布局只看效果。预览里的折叠按钮、标题栏、素材选择均留在画布内。

## 备选方向：把 Chat 的整理方法带给其他工具

下图模拟**用户把夜蓝选作桌面配色**。从 Chat 切到 JSON 格式化，保留配色，拿掉角色、山景和雪点。用一段观测记录跑完实际格式化，右侧得到 24 行 JSON。

![JSON 格式化沿用夜蓝桌面配色，编辑器保留语法高亮](assets/workspace-appearance/snow-workbench.webp)

[JSON 格式化](../../src/tools/json-formatter/JsonFormatter.vue)已经有三类表面：工具栏用 `--card-bg`，两块表头用 `--sidebar-bg`，[CodeMirror](../../src/components/common/RichCodeEditor.vue) 用 `--input-bg`。局部换色后分别得到 `#1c314b`、`#1a2b42`、`#152338`，编辑器继续管理语法色。这也解释了为什么按变量名全局替换「侧栏背景」会误伤表头。

项目已有[工作区表面与留白](workspace-surface-layout.md)和[容器语义与装饰](semantic-decoration-style-mapping.md)。若继续研究跨工具配色，可以给现有布局补上稳定的区域名、状态和局部配色入口。保留每个工具已有的滚动、拖动、分栏和业务组件。

| 样本 | 先标出哪些区域 | 真正值得共用的部分 |
| --- | --- | --- |
| [JSON 格式化](../../src/tools/json-formatter/JsonFormatter.vue) | 工具栏、输入和输出表头、编辑面、分隔柄 | 同类表头共用配色；输入/输出身份在横排、竖排间保持稳定。现用窗口 `@media`，可对比容器宽度判断 |
| [素材管理](../../src/tools/asset-manager/AssetManager.vue) | 工具栏、可收起的 220px 筛选栏、素材视口 | 区分窗口模块导航和工具内筛选；缩略图、原图预览保持原色 |
| [Git 提交助手](../../src/tools/git-committer/GitCommitter.vue) | 仓库栏、操作栏、主区、可调宽的历史栏 | 区分导航、辅助面板和编辑面；全景与设置视图只声明实际存在的区域，Diff 保留增删语义色 |
| [首页](../../src/views/HomePage.vue)和[设置](../../src/views/Settings.vue) | 磁贴、目录、设置导航、表单和独立工作区 | 桌面配色的直接使用者，也是从角色主题切回桌面的参照；外观编辑预览保持独立 |

可以从两个工具已有节点上的 `data-surface="toolbar / panel-header / editor"`（每处取一个值）和局部 `--workspace-toolbar-bg`、`--workspace-panel-header-bg` 开始。每个值回退到该处原来的主题变量，保留透明度和模糊语义。某个区域需要放图、参与布局或选中编辑时，再升级成定位点。纯配色的表头只需要一个样式入口。

## 建议施工顺序

1. **外框与导航（已完成）**：活动页配色、标题栏移入操作、三种导航模式与长列表滚动。
2. **挂件与实景预览（已完成）**：折叠按钮上方的挂件、展开与折叠构图、三种模块栏形态和固定窗口预览。
3. **[Chat 与全局外观的配合](chat-wallpaper-composition.md)（已完成）**：预设和角色方案可沿用或替换桌面壁纸，三套内置预设跟随全局面板透明度和消息模糊。
