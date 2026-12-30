# Chat 外观：全局预设、Agent 方案与渲染 IR

2026-12-24 · 桌面端首版 · 桌面 Chat、智能体管理、外观设置

给输入框上沿铺一层雪，雪应跟着输入框伸缩、分离。把立绘放进聊天背景，滚动消息时人物应留在原处。右侧栏还可以摆同一角色的另一张图，单独调构图。三个效果都用「选位置 → 放图层 → 调样式」完成。

配套阅读：[外观系统对照调研](chat-appearance-references.md)，含主题自带滑块、图层排序、预设切换与覆盖保留的例子。

[从 Chat 到桌面工作区](workspace-appearance.md)记录窗口外框的实现、实测和跨工具配色提案。

## 首版实现与实测

- `uiPreferences.chatAppearance` 保存全局预设库，`agent.chatAppearance` 保存角色方案。两处都存 `activeId` 和 `profiles`，角色多一份 `commonCss`。`base` 取 `follow`、具体预设 ID 或 `none`。持久化格式见 [appearance.ts](../../src/shared/chat/appearance.ts)。
- [编译器](../../src/appearance/compile.ts) 生成图层身份、来源、覆盖、变量和样式片段。每个窗口在各自定位框内求值，依次应用基础构图、角色覆盖、活动状态、亮暗、分离、窄屏（定位框宽度 ≤ 600px），模块栏底部最后应用「模块栏折叠」。每条条件先用原层，后用角色对该条件的修改。
- [预览](../../src/appearance/AppearancePreview.vue) 和聊天窗口共用消息行、消息导航、顶栏操作、输入工具栏、用量徽标、会话栏和功能区起始页。两边按相同的设置计算布局、固定工具顺序和窄屏收纳。画布用示例会话、消息和用量，控件只读；图层单独接收选取、拖动和缩放。每份预览各自持有样式作用域和定位点。
- 内置「海岸手记」沿用全局壁纸，「夜航电台」用纯色海图，「初雪来信」配有月下雪山、三个选项和雪帽、雪人、雪鸮三层挂件。长门有希模板的「日常」跟随全局，立绘占右侧起始页下方空间；「文艺部」独立，场景与人物分别占一层。示例见 [模板 YAML](../../public/agent-presets/yuki-nagato/config.yaml)。
- 隔离 Electron 实测：保存全局副本 25px，再给角色指定内置初雪并覆盖为 26px。切换电台再切回、整页重新加载，两个值各自保留。立绘移到左栏、按思考状态换图、再移回起始页，图片、拖动偏移和 105% 缩放均能回读。分离输入框单独应用角色 CSS 和 26px 积雪，内置雪人、雪帽在分离模式隐藏以适应窗口上沿。

## 已确定的范围

- **全局预设库和每个 Agent 都支持多套切换**，各自记住当前选择。外观选择到 Agent 为止；同一个角色的各个会话共用其当前方案。会话切换引起角色变化时，读取新角色的选择。
- **每套 Agent 方案自己选基础**：跟随全局当前预设、指定某个全局预设、独立使用应用基础样式。切换角色时，Chat 可替换当前窗口的壁纸和外框配色。桌面设置、亮暗模式和导航布局保留原值。
- **容器按位置命名，图层独立配置**。一个位置可以放多层，同一份素材可以放多处。每处可单独选图、构图、切换状态和写 CSS。
- **侧栏立绘并入图层系统**。保留拖动、滚轮缩放、对齐、渐隐和状态切图的使用体验。给尚无外观方案的角色读取旧侧栏构图，首次编辑外观后写入角色方案。主动清空图层也会保留这一选择。
- **预设与 Agent 均有 CSS 编辑入口**。内置 Agent 也用外观文档和 CSS 描述位置与效果。普通用户能在界面上完成常用调整，熟悉样式的用户和 Agent 可以继续编辑源码。
- **源文档与运行时中间表示（IR）分开**，让创作工具、存储格式和渲染实现分别演进。

早期[角色主题调研](character-theme-system-investigation.md)保留了宿主与资源分析。当前的方案归属和样式范围以本文为准。

## 用户怎样切换和编辑

假设全局从「海岸手记」切到「夜航电台」。同一个 Agent 可以有以下三套方案：

| 方案 | 基础 | 切换全局后的结果 |
| --- | --- | --- |
| 日常 | 跟随全局 | 换成电台布局，保留角色自己的挂件和字体 |
| 雪夜 | 指定「初雪来信」 | 继续用雪景；编辑这套全局预设时，继承部分随之更新 |
| 文艺部 | 独立 | 使用应用基础样式和角色自带的素材、布局、CSS |

全局入口在「聊天设置 → 聊天外观」。切换预设沿用聊天设置的自动保存；「管理预设与壁纸」在独立大窗口中编辑副本，点击「应用」后才写回聊天设置草稿。角色入口在「编辑智能体 → 交互与呈现 → 聊天外观」。右键聊天顶栏的角色名可以编辑，也可以在已有方案间切换。每套全局预设的修改会影响引用它的角色。调整内置预设的外框、壁纸、参数或图层时自动生成副本；要编辑内置 CSS，先点击「复制」。

角色添加的图层跟随该方案。来自预设的层会标明「继承」，改动写入 `byPreset[预设 ID].layers[层 ID]`，滑块等选项写入同一预设下的 `values`。切换预设会保留原来的修改。若指定预设被删除，方案继续使用自己的图层和 CSS，编辑器提示重新指定。

「聊天外观」中的 `allowShell` 默认开启，关闭后所有聊天方案都沿用桌面外框。预设与角色方案的 `shell` 可以选择「桌面配色」或[内置配色](../../src/shared/windowShell.ts)。角色省略该字段时继承所选基础预设，预设省略时沿用桌面。内置「初雪来信」默认带雪夜外框，已有自定义副本保留自己的选择。外框配色取自编译后的配色名，挂件由活动页投送到常驻模块栏。总开关同时控制两者。预览在自己的画布内提供标题栏和模块栏，宽度按整个窗口计算。

[聊天壁纸](chat-wallpaper-composition.md)按角色方案、基础预设、全局壁纸的顺序取第一份 `wallpaper`。显式选择 `{ source: "global" }` 可直接使用桌面壁纸。`allowShell` 控制覆盖范围：开启时铺满当前窗口，关闭时裁在 Chat 内。图片的 `opacity` 范围为 0–100，默认 80，下面是实色底。普通背景图层仍可叠在壁纸上方。

从其他素材库选择壁纸时，方案同时保存素材地址和库、条目 ID。改名、移组或更换原图后，壁纸跟随该条目。删除条目后会提示重新选择，恢复原条目即可继续使用。早期只保存地址的壁纸仍按地址读取，重新选图可绑定条目。

## 定位点、图层与资产

Chat 提供定位点（slot），每个位置约定坐标框、裁剪范围和前后关系。位置名只表达区域与方位；`snow-cap`、`character` 等用途由作者给图层命名。

| 定位点 | 相对哪个框定位 | 示例 |
| --- | --- | --- |
| `shell.rail.bottom` | 常驻模块栏下方、折叠按钮上方，多层共用占位框 | 展开显示立绘，折叠换成雪鸮 |
| `root.background / foreground` | 整个 Chat 工作区 | 跨栏底纹、画框 |
| `nav.background / top / bottom / foreground` | 左侧导航可见区 | 列表下方的挂件 |
| `area.background / foreground` | 中央对话区，含顶栏、消息和输入区 | 固定立绘、全景背景 |
| `topbar.background / foreground` | 聊天顶栏 | 角花、标牌 |
| `transcript.background / foreground` | 消息视口，随输入框高度变化，独立于滚动内容 | 雪点、暗角 |
| `input.background / top / foreground` | 输入框自身，`top` 可跨越上边缘 | 积雪、趴在边缘的猫 |
| `pane.background / top / bottom / foreground` | 右侧功能区，叠放在面板上 | 另一张立绘、装饰框 |
| `pane.start.top / bottom` | 右侧起始页，参与操作区上下排版 | 让出操作空间的立绘 |

定位点之间的前后关系由宿主负责，同一位置内部按图层顺序绘制。装饰默认让鼠标、拖放和键盘操作直接到达下方控件。分离输入框时，输入区的定位点随它在新窗口重建；其余位置留在各自的工作区。

图层各自保存稳定 ID、显示名、位置、顺序、可见性、内容、锚点、尺寸、适配方式、变换、透明度、渐隐、状态变体。图片、渐变和 CSS 装饰优先。预设素材归预设，角色素材沿用 [Agent 资产引用](../../src/shared/agents/asset-refs.ts)。两层引用同一张图时，只有文件共用。

**占位还是叠放，由宿主声明。** 例如 `pane.start.bottom` 的定位框参与起始页排版，页面变矮时先让出空间给操作区。框内可以叠一张立绘和几片雪花，整组只占一份高度。`pane.bottom` 则是悬在面板底部的装饰，切换面板内容时仍可见。编辑器要让用户能分清这两个位置。

## 源文档 → IR → 宿主

```text
全局预设 + Agent 当前方案 + 角色通用样式
  → 选择基础、合并局部修改、补齐默认值、绑定资产所有者
  → Appearance IR：按位置排序的图层、条件变体、主题变量、样式片段、资源引用
  → 窗口适配：实际尺寸、活动状态、资源 URL、DOM 与 CSS
  → Chat 实景 / 编辑器预览
```

| 层次 | 负责什么 | 例子 |
| --- | --- | --- |
| 源文档 | 持久化作者意图，支持继续编辑 | 引用哪套预设、只改飘雪透明度、手写 CSS 原文 |
| 运行时 IR | 提供完整的绘制描述，保留需要动态求值的条件 | 最终图层顺序、每个属性的有效值、资源归属、窄屏变体 |
| 宿主适配 | 把逻辑位置映射到组件，解析本窗口的资源与交互状态 | `input.top` 对应输入框上沿；悬浮窗按自己的宽度构图 |

保存时保留继承关系和手写源码；IR 随时可以重建。`resolveLayer` 按需给出具体属性最后来自哪个条件，`editablePlacement` 单独读取当前编辑目标的起始值，避免把窄窗偏移写进基础构图。

### 示例：覆盖初雪的参数、隐藏挂件、增加人物层

这是 `agent.chatAppearance.profiles` 中的一项。图片分组和 ID 需对应当前角色资产。

```yaml
id: winter
name: 雪夜
base: chat-snow
byPreset:
  chat-snow:
    values: { snowfall: 40 }
    layers:
      snowman: { visible: false }
      snow-hat: { visible: false }
layers:
  - id: winter-coat
    name: 冬装
    slot: area.background
    source: 'agent-asset://self/portraits/winter'
    align: right
    vertical: bottom
    width: '42%'
    variants:
      thinking: { source: 'agent-asset://self/portraits/thinking' }
      narrow: { opacity: 25 }
css: |
  [data-layer="winter-coat"] { filter: saturate(0.85); }
```

窄窗思考时，人物换图且透明度为 25%。回到宽窗后保留思考图片，透明度恢复到基础值。

### 活动状态和切图时机分开

Chat 提供 `activity`（待机、思考、调用工具、回复、出错）。素材的数量只影响图层选图。即使只有一张图，思考时也可以压暗背景，工具执行时可以点亮输入框边缘。主题作者可以在 `variants` 或宿主公开的 `data-activity` 上消费同一信号。

活动值为 `idle`、`thinking`、`tool`、`reply`、`error`。图层先套用活动、明暗和布局条件，再按下表顺序套用当前窗口命中的交互条件。多个条件能同时生效，同一字段取最后一次覆盖的值。外观编辑器可多选交互状态，局部 CSS 在根节点或插槽上按属性匹配。

| 交互 | variants 键 | 生效时的 CSS 选择器 |
| --- | --- | --- |
| 翻阅历史 | `readingHistory` | `[data-reading-history="true"]` |
| 输入区聚焦 | `inputFocused` | `[data-input-focused="true"]` |
| 有草稿 | `hasDraft` | `[data-has-draft="true"]` |
| 有附件 | `hasAttachments` | `[data-has-attachments="true"]` |
| 拖入文件 | `dragging` | `[data-dragging="true"]` |
| 等待审批 | `waitingApproval` | `[data-waiting-approval="true"]` |

翻阅历史由消息视口报告，关闭导航按钮仍有效。草稿、附件只提供有无状态。方案的 `avatars.topbar` 和 `avatars.message` 用活动或交互名选图，交互优先级同上。顶栏跟随会话，卡片和气泡头像只作用于当前分支正在生成的角色消息组。素材加载成功才替换显示，结束后恢复原头像。角色主头像及历史记录保持原样。

### 保存前试摆

把下面的方案存为工作区 `draft.json`，把示例地址换成角色有权读取的素材。

```json
{
  "activeId": "night",
  "profiles": [{
    "id": "night", "name": "夜读", "base": "none",
    "layers": [{
      "id": "moon", "name": "月", "slot": "input.top",
      "source": "aio-asset:/default/月", "width": "64px", "height": "64px",
      "variants": { "readingHistory": { "visible": false } }
    }],
    "avatars": {
      "topbar": { "tool": "aio-asset:/default/月" },
      "message": { "waitingApproval": "aio-asset:/default/月" }
    }
  }]
}
```

调用 `render_preview({"path":"draft.json","mode":"appearance","width":1280,"activity":"tool","interactions":["readingHistory","waitingApproval"]})`。用 `width: 560`、`activity: "idle"` 和空交互数组对照窄屏。截图采用示例对话，高 800 像素。独立外观用 `base: "none"`，继承内置外观可指定 `chat-snow`、`chat-shore` 或 `chat-radio`。跟随全局时按应用默认外观试摆，自建全局预设需在编辑器里对照。根据回执中的 `unresolved` 和 `warnings` 修正引用后，再把草稿交给 `update_agent.config.chatAppearance`。

### 拖动后写回什么

假设作者按窗口宽度摆放角色，用户又向左拖了 20 个定位框内的 CSS 像素。编辑器将这次微调单独保存：

```yaml
align: right
insetX: calc(-5% - 12px)
width: clamp(180px, 35%, 460px)
dx: -20
dy: 0
```

窗口变宽时，先按原表达式算出位置，再向左偏移 20px。微调沿定位框的坐标轴，向右、向下为正；角色镜像后向左拖仍然向左移。预览缩放时先换算回定位框坐标。外层负责平移，内层保留素材的旋转、镜像和作者动画。清除微调即可回到原构图。

拖动过程中只更新预览，松手后产生一次可撤销的修改。操作开始时锁定编辑目标（方案、图层、基础构图或指定变体）。若目标被移除、切换方案或更换锚点，取消当前手势。覆盖大面积的背景先选中再移动，方便用户直接拖上面的小挂件。

### 生效值和编辑目标分开

合并时可以按需提供属性来源记录（`provenance`），供编辑器和 Agent 查询。编译阶段追踪预设与角色覆盖，运行时补上当前匹配的变体。以透明度为例：

```text
默认 1.00 → 雪夜预设 0.85 → 角色覆盖 0.70 → 深色变体 0.55 → 窄屏变体 0.35
```

当前显示 0.35，但用户可能正在编辑「角色覆盖」。此时点「恢复不透明度」只删除角色的 0.70，窄屏仍显示 0.35，回到浅色宽窗才看到 0.85。编辑器显示当前不透明度和来源，用户可以在状态下拉框选择「窄屏」。实际 CSS 计算值单独查看。来源记录随预览生成，保存方案时只写源文档。

### CSS 与可视化编辑的分工

[正文排版](markdown-style-editor.md)沿用同一套外观预设。主题保存 `markdownStyle`，角色基于某个预设的改动保存到对应的 `byPreset`，独立方案直接保存自己的排版。编译得到的变量以 `:where(.chat-message-content)` 规则进入当前工作区，手写 CSS 可以继续细调。

结构化属性由控件读写，可编译为 `--layer-width`、`--layer-opacity` 等变量。手写 CSS 原样保存，可用稳定的 `data-slot`、`data-layer`、状态属性和现有 [Chat 选择器](../user-guide/settings/custom-css.md) 细调。主题还可在源文档的 `options` 中声明专属参数，例如「冬日氛围」同时控制雪点密度和窗边灯光。多个图层可以引用同一个参数，各层自己的构图仍然独立。详见[参数示例](chat-appearance-references.md)。

[样式宿主](../../src/appearance/session.ts) 按基础预设 → 角色方案 → 角色通用 CSS 的顺序，逐段解析后放进当前工作区或预览的 `@scope`。应用「样式覆盖」仍独立加载。选择器权重、作用域接近程度、内联样式和 `!important` 都会影响最终值。外部角色包导入后默认停用其外观，保留源码，用户可在编辑器启用。`@scope` 管理匹配范围，外部图片仍可能产生网络请求。

## 后续问题

- 独立发布预设时，如何把 `preset://local/` 的本机图片随包带走，并管理失去引用的副本？当前全局图片复制到应用数据目录，角色图片沿用角色资产。
- 若将来增加真实控件布局设计器，顶栏、消息头和工具栏的分区应怎样描述？

## 仓库入口

- [全局主题与壁纸](../architecture/theme-system-architecture.md)、[CSS 覆盖](../../src/composables/useCssOverrides.ts)、[内置 CSS 预设](../../src/config/css-presets.ts)
- [工作区](../../src/tools/llm-chat/components/ChatWorkspace.vue)、[中央对话区](../../src/tools/llm-chat/components/ChatArea.vue)、[输入框](../../src/tools/llm-chat/components/message-input/MessageInput.vue)
- [外观编辑器](../../src/appearance/AppearanceEditor.vue)、[内置预设](../../src/appearance/presets.ts)、[起始页布局](../../src/tools/llm-chat/components/workspace/ChatSidePaneStartPage.vue)
- [Agent 与预设类型](../../src/shared/agents/types.ts)、[Agent 编辑器](../../src/tools/agent-manager/components/agent-editor/AgentEditor.vue)、[模板更新](../../src/tools/agent-manager/services/presetUpdates.ts)
