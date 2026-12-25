# CSS 样式覆盖

> AIO Hub 提供强大的 **CSS 样式覆盖** 功能，允许你通过编写自定义 CSS 代码来深度定制应用界面。无论是个性化配色、调整布局间距，还是隐藏不常用的元素，都可以通过此功能实现。

---

## 聊天外观与图层

打开聊天顶栏的「聊天设置 → 聊天外观」，选择「初雪来信」，点击「管理预设与壁纸」。拖动积雪厚度、雪点强度或月光亮度，系统会创建可编辑副本。要直接改内置代码，先点击「复制」，再打开「预设 CSS」。完成后点「应用」，聊天设置会自动保存。

要保留积雪和雪人，背景换成照片，可以直接在「聊天壁纸」里选图。月光亮度只在「初雪 · 月下雪山」下显示。旧副本会保留创建时的 CSS。如果换图后仍有整片雪山盖住照片，试试从新版「初雪来信」重新创建副本，或移除旧 CSS 中铺满聊天区的背景。

右键聊天顶栏的角色名，选择「编辑聊天外观…」。**方案 CSS** 只用于当前方案，**通用 CSS** 在这个角色的所有已启用方案中生效。三段样式按预设、方案、角色通用的顺序加载。选择器权重也会影响结果。预览沿用你的消息布局、工具栏顺序和用量显示方式。会话、消息和用量是示例数据。可以直接拖动图层调整位置，用滚轮缩放。

标题栏和模块导航使用[窗口外框配色](../tools/llm-chat/settings/ui-preferences.md#让标题栏和模块导航跟随聊天配色)。聊天预设和角色 CSS 的作用范围仍在聊天区；移到窗口标题栏的角色与模型按钮使用外框颜色。要给常驻模块栏添加图片，请在图层中选择[模块栏 · 底部](../tools/llm-chat/settings/ui-preferences.md#展开时显示立绘-折叠时换成雪鸮)，分别调整展开和折叠构图。

例如，把下面的样式放进「方案 CSS」，在输入框上沿铺雪，同时只在角色思考时给消息视口染色：

```css
[data-slot="input.top"]::before {
  content: "";
  position: absolute;
  inset: -12px 6px auto;
  height: 16px;
  background: url("preset://chat-snow/snowbank.svg") center / 100% 100% no-repeat;
}
[data-slot="transcript.background"][data-activity="thinking"] {
  background: linear-gradient(transparent, #829dd32e);
}
```

- 用 `[data-slot="area.background"]` 定位对话背景，`[data-slot="pane.start.bottom"]` 定位右侧起始页下方。每个位置可放多层。选中图层后，CSS 编辑器下方会显示对应的 `[data-layer="…"]` 选择器。
- 角色图片可写成 `url("agent-asset://self/portraits/reading")`，把后两段换成角色已有的分组和图片 ID。导入的外观默认停用，请确认来源后再启用，CSS 可以加载外部图片。
- 聊天区外的标题栏、弹出菜单和其他应用页面用下方的全局「样式覆盖」调整。已经在全局套用了同一套聊天主题时，可先关闭那份全局样式，避免两份规则叠加。

## 快速开始

1. 点击标题栏右侧的 ⚙️ 图标进入设置。
2. 在左侧「外观」分组打开「样式覆盖」。

### 编辑器使用

系统内置了一个双引擎代码编辑器（CodeMirror/Monaco），支持语法高亮和自动补全。

- **实时生效**：编辑器具备 500ms 的防抖自动保存功能，修改后无需手动保存，稍等片刻即可在应用中看到效果。
- **状态指示**：编辑器右上角会显示当前的保存状态（保存中... / 已保存）。

---

## 预设管理

为了方便用户，我们提供了预设管理系统：

| 状态               | 说明                                          |
| :----------------- | :-------------------------------------------- |
| **内置预设**       | 应用自带的 CSS 主题预设，由开发者维护。       |
| **用户自定义预设** | 你自己保存的 CSS 片段，方便在不同风格间切换。 |
| **纯自定义模式**   | 不依赖任何预设，在编辑器中完全自由发挥。      |

**操作流程**：

1. 在左侧「预设模板」列表选择一个预设。
2. 进入**预览模式**：此时编辑器为只读，展示预设内容。
3. 点击「应用选中的预设」，打开右上角的「启用」开关。
4. 在编辑器中根据需要进行二次修改。

---

## 核心变量与类名

AIO Hub 基于现代 CSS 变量（CSS Variables）构建，你可以通过覆盖这些变量来快速改变整体风格。

### 主题变量

详情请参阅 [主题外观系统](../../architecture/theme-system-architecture.md)，以下是常用变量：

```css
:root {
  /* 基础颜色 */
  --primary-color: #409eff;

  /* 界面质感（受外观设置影响） */
  --card-opacity: 0.8;
  --ui-blur: 10px;

  /* 背景色（推荐覆盖这些变量而非直接改 background） */
  --card-bg: rgba(255, 255, 255, var(--card-opacity));
  --sidebar-bg: rgba(245, 247, 250, var(--card-opacity));
}

/* 深色模式覆盖 */
.dark {
  --card-bg: rgba(30, 30, 30, var(--card-opacity));
}
```

### 常用选择器

| 目标元素         | 类名 / 选择器   |
| :--------------- | :-------------- |
| **应用根容器**   | `#app`          |
| **自定义标题栏** | `.title-bar`    |
| **侧边栏**       | `.main-sidebar` |
| **内容主区域**   | `.main-content` |
| **工具卡片**     | `.tool-card`    |

---

## 进阶技巧

### 1. 强制覆盖

如果你的样式没有生效，可能是因为 CSS 优先级不足。可以使用 `!important`，或者增加选择器的权重：

```css
/* 增加权重示例 */
#app .main-sidebar {
  width: 260px !important;
}
```

### 2. 隐藏特定元素

如果你觉得某个按钮或面板碍眼，可以将其隐藏（例如隐藏标题栏的文字）：

```css
/* 隐藏标题栏左侧的 "AIO Hub" 文字 */
.title-bar .brand-title {
  display: none;
}
```

### 3. 重排聊天消息头

想直接试试两列布局？在「内置预设」中选择「海岸手记」并应用。内置头像会占据左侧一列，右侧依次显示名字、来源、正文和统计。连续回复从第二段起保持相同的缩进。切换预设前，建议先把手动修改过的样式另存为自己的预设。

下面这段 CSS 把助手消息的时间放到名字下方，让模型和渠道在右边分两行显示。用户消息保留原样。要查看完整效果，先在聊天设置的「消息外观」里打开时间戳和模型信息。

```css
.chat-message-row[data-role="assistant"] {
  --chat-message-avatar-radius: 50%;
}

.chat-message-header[data-role="assistant"] {
  --chat-header-groups: contents;
  --chat-header-separator: none;
  --chat-header-grid:
    "avatar name badge status tool . model" 1fr
    "avatar time time time time . provider" auto
    / auto minmax(0, max-content) auto auto auto 1fr minmax(0, max-content);
  padding-block: 4px 8px;
  border-bottom: 1px solid color-mix(in srgb, var(--primary-color) 36%, transparent);
}

.chat-message-header[data-role="assistant"] .chat-message-name {
  color: var(--primary-color);
  letter-spacing: 0.08em;
}

.chat-message-header[data-role="assistant"] :is(.chat-message-model, .chat-message-provider) {
  justify-self: end;
  padding-inline-start: 8px;
}

.chat-message-header[data-role="assistant"] .chat-message-time {
  margin: 0;
}

.chat-message-header[data-role="assistant"] .chat-message-avatar {
  margin-inline: 0 10px;
}

.chat-message-header[data-role="assistant"] :is(.chat-message-badge, .chat-message-status) {
  margin-inline-start: 6px;
}
```

`.chat-message-row` 选中整条消息，`.chat-message-header` 选中消息头。按角色用 `[data-role="assistant"]` 或 `[data-role="user"]`，按布局用 `.chat-message-row[data-layout-mode="bubble"]` 或 `.chat-message-row[data-layout-mode="card"]`。

`--chat-header-groups: contents` 让各字段参加同一个网格。`--chat-header-grid` 的写法和 CSS `grid-template` 一致，交换区域名就能换位置。用 `auto` 给可选字段留位，字段隐藏时对应的空列会收起。

| 元素 | 选择器 | 网格区域 |
| :--- | :--- | :--- |
| 头像 | `.chat-message-avatar` | `avatar`（内置头像） |
| 名字 | `.chat-message-name` | `name` |
| 开场白标签 | `.chat-message-badge` | `badge` |
| 消息状态 | `.chat-message-status` | `status` |
| 工具执行状态 | `.chat-message-tool-status` | `tool` |
| 时间 | `.chat-message-time` | `time` |
| 模型 | `.chat-message-model` | `model` |
| 渠道 | `.chat-message-provider` | `provider` |

外置头像跟随消息行，圆角可在整行设置 `--chat-message-avatar-radius`。模型和渠道并排时，`--chat-header-separator: "／"` 可替换中间的圆点，分行时设为 `none`。连续回复共用组首的消息头。

### 4. 调整聊天消息框和正文

下面的示例只修改助手消息。连续回复里的工具结果也会沿用助手的配色，整组共用一圈圆角。

```css
:is(.chat-message-row, .chat-message-group)[data-actor-role="assistant"] {
  --chat-message-bg: color-mix(in srgb, var(--primary-color) 8%, var(--card-bg));
  --chat-message-border-color: color-mix(in srgb, var(--primary-color) 35%, transparent);
  --chat-message-radius: 18px;
  --chat-message-padding: 16px;
  --chat-message-meta-align: flex-start;
}
```

`--chat-message-bg` 用颜色值；圆角和内边距各填一个长度。`--chat-message-meta-align` 控制气泡内的统计与诊断信息靠哪一边显示。`data-role` 表示当前这段消息的角色，`data-actor-role` 表示整组发言人。单条消息的两个值相同。

| 想改哪里 | 选择器 |
| :--- | :--- |
| 消息主体、外框、背景 | `.chat-message-body`、`.chat-message-surface`、`.chat-message-background` |
| 头部和正文共用的布局区域 | `.chat-message-layout` |
| 名字行、来源与时间行 | `.chat-message-identity`、`.chat-message-details` |
| 消息内容、附件 | `.chat-message-content`、`.chat-message-attachments` |
| 文本区域、原文、译文 | `.chat-message-text`、`.chat-message-original`、`.chat-message-translation` |
| 底部信息、统计、整组统计栏 | `.chat-message-meta`、`.chat-message-stats`、`.chat-message-group-footer` |
| 消息操作栏 | `.chat-message-actions` |

给消息框加装饰可以用 `.chat-message-surface::before`。按行上的 `data-group-position` 区分单条 `single`、组首 `first`、中段 `middle` 和组尾 `last`。例如「海岸手记」只在 `single` 和 `first` 画星标。`data-avatar-inline="true"` 表示头像随头部排在框内，后续段可据此为头像列留出空间。

### 5. 重排聊天输入区

「海岸手记」把工具移到编辑器上方，让发送按钮靠近最后一行文字。自己写主题时，可以把下面这段粘到样式覆盖编辑器里试试。它让宽输入框采用上置工具栏，窄输入框沿用默认排法。

```css
.chat-input {
  --chat-input-tool-width: 36px;
  --chat-input-tool-gap: 4px;
  --chat-input-submit-radius: 10px;
}

@container chat-input (min-width: 420px) {
  .chat-input-layout {
    --chat-input-grid:
      "handle tools activity status status" auto
      "quick quick quick quick quick" auto
      "editor editor editor editor submit" auto /
      auto minmax(var(--chat-input-tool-width), 1fr) auto auto auto;
  }
  .chat-input .chat-input-submit {
    align-self: end;
    justify-self: end;
  }
}
```

`.chat-input` 选中整个输入区。`@container chat-input` 按输入区的可用宽度切换布局，在侧栏展开和输入框单独悬浮时也会生效。以下区域都能写进 `--chat-input-grid`，可选区域用 `auto` 随内容收起。

| 区域名 | 选择器 | 用途 |
| --- | --- | --- |
| `editor` | `.chat-input-editor` | CodeMirror 或原生文本框 |
| `handle` | `.chat-input-handle` | 拖动柄和悬浮窗菜单 |
| `quick` | `.chat-input-quick` | 快捷操作 |
| `tools` | `.chat-input-tools` | 常用工具与「更多工具」 |
| `activity` | `.chat-input-activity` | 发送准备、文件处理、压缩进度及连接提醒 |
| `status` | `.chat-input-status` | 模型、画布、思考强度和用量，顺序跟随工具栏设置 |
| `submit` | `.chat-input-submit` | `.chat-input-send` 和 `.chat-input-stop` |

- 单独选中附件按钮用 `.chat-input-tool[data-action-id="attachment"]`，更多按钮用 `.chat-input-more`。弹出菜单挂在页面外层，用 `.chat-input-menu [data-action-id="macro"]` 定位其中的宏变量。
- 常用工具和更多按钮共用 `--chat-input-tool-width`、`--chat-input-tool-height` 和 `--chat-input-tool-gap`。宽度与间距请用统一的长度值，工具栏会按实测尺寸收纳多出的按钮。
- 用 `.chat-input-usage[data-status-id="input-tokens"]` 或 `[data-status-id="context-tokens"]` 选中用量。需要逐项排版时，把 `--chat-input-status-display` 设为 `contents`，再给每个启用的 `[data-status-id]` 指定网格位置。
- 队列、工具面板、知识库引用和附件分别用 `.chat-input-queue`、`.chat-input-panel`、`.chat-input-references`、`.chat-input-attachments` 定位。悬浮窗专用规则可以从 `.chat-input[data-detached="true"]` 开始写。

### 6. 重排顶栏和两侧面板

在「内置预设」里应用「夜航电台」，试试把聊天窗口拉宽、收窄，再展开右侧功能区。聊天内容宽度达到 600px 时，单条卡片的发言人分列左右；空间收窄后，发言人回到正文上方。切到气泡模式可以保留自己的头像和消息头位置。

如果只想把模型放在智能体下方，可以单独使用这段 CSS：

```css
@container chat-content (min-width: 560px) {
  .chat-topbar {
    --chat-topbar-display: grid;
    --chat-topbar-groups: contents;
    --chat-topbar-grid:
      "handle agent profile view settings pane" auto
      "handle model profile view settings pane" auto /
      auto minmax(0, 1fr) minmax(0, max-content) auto auto auto;
    --chat-topbar-gap: 0 6px;
    --chat-topbar-model-label: block;
  }
  .chat-topbar .chat-topbar-model {
    justify-self: start;
    max-width: 100%;
  }
}
```

`handle` 是悬浮窗手柄，`agent`、`model`、`profile` 分别对应智能体、模型、用户档案，`view`、`settings`、`pane` 对应视图、设置和功能区。保留默认分组时，可以直接排列 `handle identity actions`。如果想让顶栏独占一行，在 `.chat-workspace` 里设置 `--chat-topbar-position: relative`、`--chat-topbar-mask: none`、`--chat-message-top-space: 16px` 和 `--chat-transcript-fade: 0px`。

| 目标 | 选择器与用法 |
| --- | --- |
| 工作区 | `.chat-workspace[data-pane="split"]` 选中左右并排的工作区；`overlay` 表示浮层，`closed` 表示收起。用 `--chat-gutter` 调整聊天两侧留白。 |
| 左侧导航 | 在 `.chat-nav` 上设置 `--chat-nav-bg` 可更改整栏底色，`nav.background` 用来放背景图层。`.chat-nav-tab[data-active="true"]` 选中当前标签。`.chat-nav-page[data-page="sessions"]` 和 `[data-page="agents"]` 分别对应会话和智能体，内部可定位 `.chat-nav-toolbar`、`.chat-nav-search` 和 `.chat-nav-list`。 |
| 列表项 | `.chat-nav-item[data-selected="true"]` 选中当前项。会话还可按 `data-depth`、`data-running`、`data-favorite` 区分。标题、统计和操作区分别是 `.chat-nav-title`、`.chat-nav-meta` 和 `.chat-nav-item-actions`。请在列表项内部排版，外层负责滚动定位。 |
| 右侧功能区 | `.chat-pane-toolbar`、`.chat-pane-tab` 和 `.chat-pane-panel` 对应工具栏、标签和面板。用 `.chat-pane-entry[data-view="tasks"]` 定位后台任务入口，`[data-slot="pane.start.bottom"] .chat-layer` 定位起始页下方的立绘。 |
| 消息导航与搜索 | `.chat-navigator-point` 选中导航点，`.chat-scroll-action[data-action="scroll-to-bottom"]` 选中跳到底部的按钮；`.chat-search-result[data-selected="true"]` 选中当前搜索结果。 |
| 思考、工具与审批 | `.chat-message-thinking`、`.chat-message-process[data-state="expanded"]`、`.chat-message-tool-args`、`.chat-message-tool-result` 和 `.chat-approval-item` 分别定位思考、展开的过程、参数、结果与审批项。 |

弹出菜单和标题栏里的按钮有些挂在聊天区外。可以直接用 `.chat-nav-popper`、`.chat-view-menu`、`.chat-agent-switch`、`.chat-model-dialog`，以及 `.chat-topbar-agent[data-location="title"]`、`.chat-topbar-model[data-location="title"]` 定位。

---

## 最佳实践

- **优先使用变量**：修改 `--primary-color` 比修改几十个按钮的 `background-color` 要高效得多。
- **利用审查元素**：即使在正式构建版本中，你也可以通过 `F12` 或右键点击选择“检查”（取决于系统 WebView 环境）来打开开发者工具，实时查找需要修改的类名。
- **备份你的 CSS**：虽然系统会自动保存，但在进行大规模修改前，建议将代码复制到外部文档备份。
- **通透感维持**：修改背景色时，建议使用 `rgba()` 并配合 `var(--card-opacity)`，以保持应用整体的毛玻璃通透感。

---

> **警告**：错误的 CSS 代码可能会导致界面布局错乱。如果发生这种情况，请清空编辑器内容，应用将恢复默认样式。
