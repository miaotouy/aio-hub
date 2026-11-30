# 会话区域 UI 架构 (ChatArea)

`ChatArea` 是用户与 LLM 进行交互的核心界面，它集成了消息展示、输入管理、树状导航和多窗口同步等复杂功能。本节对应 [`src/tools/llm-chat/components/ChatArea.vue`](../../components/ChatArea.vue) 及其子组件的架构设计。

## 1. 布局概览 (Layout Overview)

`ChatArea` 采用 **Flex Column** 布局（[`ChatArea.vue:584`](../../components/ChatArea.vue:584) `.chat-area-container { display: flex; flex-direction: column; height: 100% }`），**不使用 CSS Grid**。容器内有三个并列子结构：

- **CSS 实现**: 容器 `.chat-area-container` 是垂直 Flex 容器，并附加 `contain: size layout style` + `overscroll-behavior: none` 实现渲染隔离与滚动链阻断。`tabindex="0"` 用于接收键盘导航事件（如 `ArrowUp` / `ArrowDown` 触发消息滚动）。
- **头部 (`.chat-header`)**: 由 [`ChatAreaHeader.vue`](../../components/ChatAreaHeader.vue) 渲染，**使用 `position: absolute; top: 0; z-index: 10`**——头部是悬浮在容器最顶部的层，**不参与 Flex 文档流的高度分配**。`min-height: 64px`，并通过 `mask-image: linear-gradient(to bottom, black 60%, transparent 100%)` 让底部 40% 高度向下虚化淡出（[`ChatAreaHeader.vue:268`](../../components/ChatAreaHeader.vue:268)），与下方消息列表形成"消息从头部下方淡入"的视觉效果。
- **主内容区 (`.main-content` → `.chat-content`)**: 占据剩余空间（`flex: 1; min-height: 0`），内部又是 `flex-direction: column`，按顺序排列三个子元素：
  - **消息列表容器 (`.message-list-wrapper`)**: `flex: 1 1 0%; height: 0; overflow: hidden`，关键是同时使用 `flex-basis: 0%` 和 `height: 0` 强制让浏览器把剩余空间分配给它，同时不会因内容增长撑大父容器（这是 Flex 滚动容器的标准做法）。内部根据 `viewMode` 渲染 `MessageList` 或 `FlowTreeGraph`。顶部还通过 `::before` 伪元素叠加一道 60px 高度的渐变遮罩（避免 mask 与 backdrop-filter 冲突，[`ChatArea.vue:656`](../../components/ChatArea.vue:656)）。
  - **工具调用确认栏 (`ToolCallingApprovalBar`)**: 当前会话的后台待审任务与窗口请求共用确认栏、逐项和批量操作；画布写入可按文件展开差异。批量决定只覆盖当时列出的请求。
  - **输入框 (`.chat-message-input`)**: 显式 `flex-shrink: 0`（[`ChatArea.vue:676`](../../components/ChatArea.vue:676)），**关键防止被消息列表挤压消失**——这是处理"输入框区域不能被压缩"这一硬约束的核心方式。
- **工作区外壳**：`ChatWorkspace` 在正文外承载多功能区，负责分离根元素、壁纸、圆角、阴影与右下角缩放手柄。标题手柄的几何配置向外传递，测量范围覆盖正文及功能区。`ChatArea` 内保留输入框分离判断与正文交互。
  +- **多功能区**：`ChatSidePane` 提供唯一功能起始页和可关闭标签，参数页跟随当前 Agent，子会话以显式身份独立观察。标签切换保留已挂载内容，关闭时释放内容观察。小于 840px 的工作区自动收起，主动展开采用内部覆盖层，恢复宽度继续并排布局。

*

+### 1.1 聊天入口与首次发送

聊天页加载已有模型、智能体与会话后直接展示工作区。已有可用配置时恢复智能体，并按需进入新会话草稿。缺少模型时保留输入区；用户发送消息后，由 [useChatEntryPreparation](../../composables/ui/useChatEntryPreparation.ts) 请求选择模型，补齐智能体与会话后继续发送原消息。取消选择保留当前输入；有效的临时模型可直接用于本次发送。

## 2. 头部区域 (Header)

头部是信息展示与交互的混合入口，**实现见 [`ChatAreaHeader.vue`](../../components/ChatAreaHeader.vue)**；与弹窗/实体解析共享的状态由 [`useChatAreaContext.ts`](../../composables/useChatAreaContext.ts) 通过 `provide` / `inject` 提供：

### 2.1 `ComponentHeader` 在分离/内嵌模式的差异

- **内嵌模式 (`!isDetached`)**: 仅在 `settings.uiPreferences.enableDetachableHandle === true` 时渲染（[`ChatAreaHeader.vue:131`](../../components/ChatAreaHeader.vue:131)）；传入 `drag-mode="detach"`，鼠标按下由 `ChatAreaHeader` emit `drag-start`，外壳 `ChatWorkspace.vue` 的 `handleDragStart` 调用 [`useDetachable.startDetaching(config)`](../../../../composables/useDetachable.ts) 启动"拖拽分离会话"，把 ChatArea 拖出成独立 Tauri 悬浮窗。`config` 中的窗口尺寸与手柄偏移会基于整个 `.chat-workspace` 而非 ComponentHeader 自身重新计算（[`ChatArea.vue:145`](../../components/ChatArea.vue:145)），以确保拖出窗口的初始位置与视觉一致。
- **分离模式 (`isDetached`)**: 始终渲染；传入 `drag-mode="window"`，此时 ComponentHeader 自身不再处理分离逻辑，而是配合头部 `-webkit-app-region: drag` 让整个头部区域作为 OS 原生窗口拖动条；右上角"右键菜单 → 分离"功能通过 `@detach` 上抛给外壳 `ChatWorkspace.handleDetach`，再触发 [`begin_detach_session` + `finalize_detach_session`](../../components/ChatArea.vue:229) 走 Tauri 命令式分离。

### 2.2 左侧 `.agent-model-info`（智能体 + 模型）

- **智能体切换与编辑**：点击头像打开 [`QuickAgentSwitch`](../../../agent-manager/components/selectors/QuickAgentSwitch.vue)，可切换智能体，也可从菜单进入当前智能体的编辑器。
- **模型点击**: 触发 context 中的 [`handleSelectModel`](../../composables/useChatAreaContext.ts:121) → `useModelSelectDialog().open()` 弹出**全局模型选择器**（不是 EditAgentDialog 的"模型"标签页，是 `@/composables/useModelSelectDialog` 提供的独立 Dialog），选择后通过 `useChatParameterActions.updateAgent` 等待后台接受，并更新上游 Agent 投影；分离组件使用同一参数客户端代理。
- **模型失效降级**: 当 `currentModel` 找不到时（profile 被删 / model id 改了），显示 `AlertCircle` 警告图标 + "未选择模型"占位文案 + 黄色虚线边框（`.model-info.model-invalid` 样式 [`ChatAreaHeader.vue:353`](../../components/ChatAreaHeader.vue:353)），点击同样进入模型选择器但提示"模型未选择或已失效，点击重新选择"。

### 2.3 用户档案与右侧操作区

- **用户档案点击**: 触发 context 中的 [`handleEditUserProfile`](../../composables/useChatAreaContext.ts:204) → 打开 [`EditUserProfileDialog`](../../../user-profile-manager/components/user-profile/EditUserProfileDialog.vue)（[`ChatArea.vue:557`](../../components/ChatArea.vue:557)），显示的是 `getEffectiveProfile(agent.userProfileId)` 计算出的"智能体绑定优先于全局默认"的生效档案。
- **视图切换器 (`ViewModeSwitcher`) 的持久化字段**: 状态字段为 [`LlmChatUiState.viewMode: "linear" | "force-graph"`](../../composables/ui/useLlmChatUiState.ts:45)，持久化到 `{appConfigDir}/llm-chat/ui-state.json`，由 [`createConfigManager`](../../../../utils/configManager.ts) 管理，**防抖 300ms** 自动保存（[`useLlmChatUiState.ts:79`](../../composables/ui/useLlmChatUiState.ts:79)），与侧边栏宽度、参数面板折叠态等 17 项 UI 偏好共用同一份 JSON。`viewMode === "linear"` 时渲染 `MessageList`，`"force-graph"` 时渲染 `FlowTreeGraph`。
- **设置按钮**: 打开 [`ChatSettingsDialog`](../../components/settings/ChatSettingsDialog.vue) 全局聊天设置弹窗（[`ChatArea.vue:565`](../../components/ChatArea.vue:565)）。
- **功能区**：打开右侧功能区，从起始页选择「后台任务」可查看列表并进入任务中心。输入框工具栏提供「搜索聊天记录」和「Agent 参数」；搜索也可通过 `Ctrl+F` 开关。

### 2.4 响应式收缩策略

[`ChatArea`](../../components/ChatArea.vue) 测量聊天内容区的实际宽度。头部给视图切换、设置和功能区按钮保留空间，智能体、模型、用户档案共享余下宽度；长名称以省略号收尾，头像和图标保留点击区域。聊天区逐渐变窄时，依次隐藏视图文字（≤700px）、模型名（≤560px）、档案名（≤420px）和智能体名（≤300px）。420px 及以下同时收紧按钮间距；仅余图标且一行放不下时，右侧操作整体换行。

### 2.5 动态毛玻璃样式

头部 `:style="chatHeaderStyle"` 由 [`chatHeaderStyle` computed](../../components/ChatAreaHeader.vue:109) 实时生成，**独立于全局 `--card-bg` 与 `--ui-blur`**——根据 `settings.uiPreferences.headerBackgroundOpacity`（默认 0.7）与 `headerBlurIntensity`（默认 12px）调用 [`getBlendedBackgroundColor("--card-bg-rgb", opacity)`](../../../../composables/useThemeAppearance.ts) 合成包含颜色叠加效果的背景色，再叠加 `backdrop-filter: blur(...)` 形成毛玻璃。这套独立配置允许用户为头部单独调透明度，与主题面板的整体毛玻璃强度解耦。

## 3. 消息列表与渲染 (Message List & Rendering)

消息列表是会话的核心展示组件，集成了高性能渲染和富文本处理能力。

### 3.1 CSS 原生虚拟渲染 (CSS Native Virtual Rendering)

- **消息级跳过渲染**: [MessageList.vue](../../components/message/MessageList.vue) 通过 [`useMessageHeights`](../../composables/ui/useMessageHeights.ts) 为普通、工具调用和压缩消息管理整行排版。整行与正文共用 `useMessageReadingArea` 的阅读范围：阅读区及上下 600px 缓冲内使用 `content-visibility: visible`，屏外使用 `hidden` 并保留占位高度；独立使用且未提供共享阅读区时沿用 `auto`。占位高度依次取匹配当前内容与布局的实测缓存、Pretext 普通段落估值、500px 兜底。富文本渲染器内部保持块级跳过渲染关闭。
- **消息操作栏**: 普通消息和工具调用的操作栏随同一阅读范围和键盘焦点挂载，末尾消息始终可用。离开范围后，打开的菜单、对话框和进行中的操作保留到交互结束。选中文本只扩大正文阅读范围；高级数据编辑器在打开时创建。
- **正文首次挂载**: 已完成的普通文本消息首次进入阅读范围或跨行选区时挂载正文，之后保留宿主。生成、编辑、翻译、附件和内嵌媒体继续及时挂载；截图使用完整正文。选区仅唤醒相交的消息行。紧凑布局中，分组字数在正文挂载前即可从静态文本计算。
- **普通段落预估**: [`MessageContent.vue`](../../components/message/MessageContent.vue) 通过 [`useMessageHeightSource`](../../composables/ui/useMessageHeightSource.ts) 提供宏处理后的正文与实际生效的样式标识；静态正文挂载前用原文作临时估算，挂载后以实际渲染配置为准。有渲染正则、附件、翻译或编辑状态时以实测为准。首版覆盖 16,000 字符以内的普通中英文、emoji 与多段文本，结构化 Markdown、HTML、思考内容等采用兜底占位。按消息可用宽度、气泡限宽与头像列估算正文宽度，并从同类已显示消息采样字体、行高和头尾高度；采样只读取正在排版的消息。
- **实测缓存与失效**: [`MessageHeightCache`](../../utils/messageHeightCache.ts) 为每个列表分别缓存最多 256 条整行实测高度与 256 条已准备文本。缓存匹配会话、内容、消息装饰、宽度与渲染配置；内容、宽度、字号、字体加载、DPR 或布局变化后重新估算。宽度变化可复用 Pretext 的准备结果。显式的 `contain-intrinsic-size: none <height>px` 配合共享 `ResizeObserver` 管理高度。共享阅读区内的行直接接受有效实测，屏外行保留上次高度；独立 `auto` 场景通过 `contentvisibilityautostatechange` 判断跳过状态。屏外占位回调、未完成排版、零尺寸和生成态均跳过实测写入；正文子树回收及恢复时保留实测缓存，内容、外观与宽度变化后重新校准。
- **调度与生命周期**: 历史文本准备按约 5ms 的帧预算分批执行；最后一条及生成中的消息实时排版，生成期间跳过逐 token 估高。列表停用时断开尺寸和正文观察器，恢复后重连；卸载时清理观察器、监听、待执行帧与列表缓存。
- **末尾消息**: 运行时显式保持最后一条消息可见；CSS 回退选择器限定最后一个 `.message-slot` 中的消息，避免 `.chat-message:last-child` 匹配到每个独立 wrapper 内的末子元素。
- **阅读锚定**: 阅读历史时使用 `overflow-anchor: auto`，由浏览器补偿视口上方消息的高度修正。底部跟随与显式消息定位期间设为 `none`，滚动交给相应的定位逻辑。
- **跟随意图**: [`useMessageScrollAnchor`](../../composables/ui/useMessageScrollAnchor.ts) 分别维护底部距离与跟随状态。向上滚轮、键盘上翻、滚动条操作、触屏浏览及消息导航暂停跟随；内部查看器消费或取消默认行为的滚轮保留外层跟随状态；滚动链触达列表后，外层实际下滚回到底部附近再恢复，已触底时继续下滚或点击到底部可直接恢复。布局变化触发的 `scroll` 仅更新位置，保留跟随意图。自动滚动设置控制输出跟随，进入会话时仍定位到最新消息。
- **尺寸与生命周期**: `ResizeObserver` 在跟随期间对内容增高、缩短都重新对齐实际底部；阅读期间交由浏览器锚定。空会话进入有消息状态时重新绑定尺寸与可见性观察器；keep-alive 恢复时保留进入后台前的跟随意图。
- **消息导航**: 当前可见序号按外层 `.message-slot` 二分查找，覆盖各类消息，并减少长会话每次滚动的几何测量。切换或新建兄弟版本时，将当前行的视口偏移交给新版本；后续行高变化继续校准，手动滚动后交还控制。

### 3.2 消息导航器 (MessageNavigator)

实现位于 [MessageNavigator.vue](../../components/message/MessageNavigator.vue)，目标由 [messagePresentation.ts](../../utils/messagePresentation.ts) 提供：

- 两种布局共用列表右侧轨道，并在正文预留避让空间。连续紧凑布局按真实用户提问画短线，连续合并的用户节点共用一个点，后续 AI / 工具过程归属该提问；常规布局逐条显示用户实心圆、助手短线和系统空心菱形，工具结果沿用原导航归属。
- 摘要以双横线定位正文压缩卡片，提示条数取卡片的 `originalMessageCount`，停用摘要保留弱化入口。导航折叠按锚点 ID 匹配各启用摘要的 `compressedNodeIds`，向上越过摘要时逐层恢复历史，向下读回时收起；触底时统一收起启用摘要。独立的 `foldMessageNavigation()` 派生刻度与归属，正文分组和行布局保持稳定。
- 平时仅显示刻度，主题色标出当前阅读项；悬停 / 聚焦以独立背景和轮廓预览，显示跳转按钮与计数。所有刻度共用一个按需创建的预览浮层，普通预览默认截取前 60 个字符，两种布局均可在「界面偏好」中调整；常规布局的预览标明消息类型。
- 轨道高度上限为 `min(45vh, 360px)`，区内滚动消费滚轮。正文滚动时仅在当前点接近轨道边缘时调整轨道；鼠标或键盘在导航器内浏览时保持轨道位置，两者离开后回到正文当前项附近。
- 计数与上下条操作统一使用当前展开后的 `navigationPoints`。阅读高亮使用与跳转相同的 120px 对齐线，按源节点归属映射到可见刻度；实际触底时高亮末项。`currentVisibleIndex` 与阅读锚点继续以原节点行测量，搜索 / 分支等通过 `scrollToMessageId` 精确跳转。完整交互与实施记录见 [消息导航器刻度与压缩历史](../Plan/message-navigator-ticks.md)。
- `useScroll` 提供顶部 / 底部按钮状态。新内容标记由 ChatArea 按源消息追加检测，独立于导航点数量；同一提问下继续追加工具 / AI 消息仍可提示，触底清除。

### 3.3 富文本渲染系统 (Rich Text Rendering System)

详见独立的 [`rich-text-renderer/ARCHITECTURE.md`](../../../rich-text-renderer/ARCHITECTURE.md)。本节聚焦集成要点：

- **流式友好**: 采用增量解析和更新策略，实现打字机般的流畅体验。
- **零闪烁**: 通过精细的 Diff 算法和 Patch 系统，仅更新变化的部分，避免全量重绘。
- **架构分层**:
  - **处理层 (Processor)**: 接收文本流，利用自研的 **V2 解析器** (CustomParser) 将其转换为 AST。
  - **状态层 (State)**: 维护 AST 结构，计算变更并生成 Patch 指令。
  - **视图层 (View)**: 基于 Vue 组件树递归渲染 AST。
- **稳定区与待定区策略**:
  - 由 [`StreamProcessorV2`](../../../rich-text-renderer/core/StreamProcessorV2.ts) 的 `splitByBlockBoundary` 按"最近一个安全空行"切出稳定区与待定区；稳定区做增量 diff，待定区每次全量重解析。
  - 通过 `markNodesStatus(nodes, "stable" | "pending")` 递归把状态写入每个节点的 `meta.status`，渲染层据此控制特定节点的动画 / 交互：
    - `llm_think` 节点：`isThinking = (status === "pending")`，控制思考中动画与折叠交互。
    - `vcp_tool` 节点：`isPending = (status === "pending" && !closed)`，控制工具执行中状态条。
  - 从 pending → stable 时由 `finalizePendingNodes` 自动清除 `isThinking` / `isPending`，让节点呈现「已完成」形态。
- **更新节流**: 由 `useMarkdownAst` 的混合 `setTimeout` + `requestAnimationFrame` 批处理策略实现，默认 `throttleMs = 80`，可与 `StreamController` 的流式平滑化协同降低 CPU 负载。
- **特色功能**: 代码块沙箱（CodeMirror + IntersectionObserver 延迟初始化）、Mermaid 图表渲染、动态 CSS 样式与作用域隔离（`StyleNode` + `cssUtils`）、CDN 资源本地化、可交互按钮等。
- **可交互按钮安全策略 (`<button>` 白名单)**: 由 [`ActionButtonNode.vue`](../../../rich-text-renderer/components/nodes/ActionButtonNode.vue) 实现，对 LLM 输出的 `<button>` 标签做严格收敛：
  - **操作白名单**: 仅允许 `action="send" | "input" | "copy"` 三种，其它取值不会触发任何行为（类型层面已收窄为这三种）。
  - **内容长度限制**: 单次操作内容硬上限 5000 字符，超出自动截断并弹出 `customMessage.warning` 提示。
  - **控制字符过滤**: 通过正则 `/[\x00-\x08\x0b\x0c\x0e-\x1f]/g` 移除不可见控制字符，仅保留换行（`\n` / `\r`）与制表符（`\t`）。
  - **内联样式安全过滤**: `style` 属性按分号切分后，禁止 `position` / `z-index` / `top` / `left` / `right` / `bottom` 等可能脱离文档流的属性，最后强制追加 `position: relative; z-index: 1;` 兜底，杜绝按钮覆盖主应用 UI 的可能。
  - **send 操作分支策略**: 当 Agent 配置 `interactionConfig.sendButtonCreateBranch = true` 且当前消息节点存在时，自动以当前消息为父节点创建新分支发送，否则走默认续接流程。
  - **服务解耦**: 通过 `toolRegistryManager.getRegistry<LlmChatRegistry>("llm-chat")` 间接获取聊天服务，避免按钮组件直接依赖 store 内部实现。

## 4. 对话树图视图 (Tree Graph View)

对话树图视图是一个高度交互的可视化工具，旨在将对话的非线性树状结构直观地呈现给用户。核心组件为 [`FlowTreeGraph.vue`](../../components/conversation-tree-graph/flow/FlowTreeGraph.vue)。

### 4.1 Vue Flow 与 D3 的集成边界

- **Vue Flow** 完全负责**节点与边的 DOM 渲染**（通过 `<VueFlow :nodes :edges>` 接收响应式数据）、视口缩放/平移控制、`@connect` / `@node-drag-*` / `@node-context-menu` 等交互事件分发；自定义节点通过 `#node-custom` 插槽绑定 [`GraphNode`](../../components/conversation-tree-graph/flow/components/GraphNode.vue)，自定义连接线通过 `#connection-line` 插槽绑定 [`CustomConnectionLine`](../../components/conversation-tree-graph/flow/components/CustomConnectionLine.vue)。
- **D3** 在 [`useGraphD3Simulation`](../../components/conversation-tree-graph/flow/composables/useGraphD3Simulation.ts) 内充当**纯布局引擎**：`tree` 模式调用 `d3-hierarchy.tree()` 计算确定性坐标；`physics` 模式由 `d3-force` 持续运行（`forceManyBody` / `forceCenter` / `forceLink` / `forceCollide`），通过 `simulation.on("tick")` 把 D3 节点的 `(x, y)` 映射回 Vue Flow 的 `node.position`，**D3 不接触 DOM**，仅负责坐标计算。

### 4.2 三种布局模式与切换 UI 入口

由 [`useFlowTreeGraph`](../../components/conversation-tree-graph/flow/composables/useFlowTreeGraph.ts) 管理 `layoutMode: "tree" | "physics" | "static"`，配合 HUD 角标（`TREE` / `PHYSICS` / `STATIC`）展示当前模式：

- **`tree`**: 动态树状布局，每次节点变化都重新跑 `d3-hierarchy.tree()` 重新计算所有节点位置。
- **`physics`**: 实时力导向仿真，节点持续受力，用户拖动后会重新平衡。
- **`static`**: 静态固定布局，节点位置完全由用户拖拽决定，不会自动重排。
- **切换入口**: ① 浮动控制栏左上角的"布局模式"按钮，三态循环（tree → physics → static → tree）；② 视图设置弹窗中的 `defaultLayoutMode` 下拉，控制初始模式。

### 4.3 子树拖拽嫁接的预览交互

由 [`useGraphConnectionPreview`](../../components/conversation-tree-graph/flow/composables/useGraphConnectionPreview.ts) 与 [`useGraphSubtreeDrag`](../../components/conversation-tree-graph/flow/composables/useGraphSubtreeDrag.ts) 协同实现：

- **连线预览**: 用户从源节点拖出连线时，`ConnectionPreviewState` 记录 `isConnecting / sourceNodeId / targetNodeId / isTargetValid / isGrafting`；`CustomConnectionLine` 根据 `isTargetValid` 染色（合法绿色 / 非法红色 / 嫁接虚线），目标节点通过 `is-target` + `is-target-valid` props 显示高亮边框。
- **五条连接有效性规则**: ① 不能连到自己；② 不能连到子孙节点（避免循环）；③ 不能连到当前父节点（无意义操作）；④ 不能连到 root 节点（无法嫁接到根）；⑤ 修饰键决定操作模式 —— 默认连接 = 嫁接整棵子树（`graftBranch`），按住 `Shift` = 仅移动单节点（`moveNode`）。

### 4.4 节点内"思考块剥离"

由 [`graphContentUtils`](../../components/conversation-tree-graph/flow/composables/graphContentUtils.ts) 提供三个工具函数：

- **`THINK_TAG_NAMES = ["think", "guguthink", "thinking"]`**：识别三种思考块标签。
- **`stripThinkingBlocks(content)`**: 用正则 `/<(think|guguthink|thinking)[^>]*>[\s\S]*?<\/\1>/gi` 移除所有思考块，让节点卡片显示纯净的回复内容。
- **`extractThinkingPreview(content, maxLength)`**: 提取第一个思考块的前 N 个字符作为悬停预览。
- **`hasThinkingContent(content)`**: 检测是否包含思考块，用于决定是否在节点卡片上显示"🧠 思考"角标。

## 5. 输入区域 (Input Area)

输入区域 (`MessageInput`) 是用户指令的入口，由全局单例 [`useChatInputManager`](../../composables/input/useChatInputManager.ts) 管理。

- **全局单例的初始化时机**: 通过 [`getOrCreateInstance("ChatInputManager", ...)`](../../composables/input/useChatInputManager.ts:18) 实现**进程级单例**，**首次调用 `useChatInputManager()` 时才懒创建**（不在应用启动时主动初始化），由首个调用方（通常是 `ChatArea` 或 `MessageInput` 组件的 `setup`）触发；后续主窗口、分离窗口、Agent 编辑器等任意调用方都拿到同一个实例，确保跨组件状态一致。
- **草稿持久化的 Key 与作用域**: 使用单一全局 Key [`STORAGE_KEY = "llm-chat-input-draft"`](../../composables/input/useChatInputManager.ts:46)，**作用域为全局而非按会话**——切换会话不会切换草稿，所有会话共用同一份草稿。持久化结构 `ChatInputDraft` 包含 `text` / `attachments` / `temporaryModel` / `continuationModel` / `timestamp`，文本变化通过 `watch` 自动序列化写入 `localStorage`；这与"按会话隔离"的设计是有意取舍——便于跨会话粘贴未完成的草稿，但缺点是切换会话前需要手动清空或发送。
- **跨窗口同步**: 通过 `registerSyncSource` 把 `inputText` / `attachments` / `temporaryModel` / `continuationModel` 注册到 [`useStateSyncEngine`](../../../../composables/useStateSyncEngine.ts)，本地修改自动通过 `useWindowSyncBus` 广播到所有窗口；远端状态变更时设置 `isApplyingSyncState` 标记避免循环回写。
- **QuickActionSelector 在工具栏的位置**: **不在主输入框工具栏内**——`QuickActionSelector` 组件被复用于 ① Agent 编辑器的"快捷操作"绑定项（[`PersonalitySection.vue`](../../../agent-manager/components/agent-editor/sections/PersonalitySection.vue)）、② 全局聊天设置中的"全局关联快捷操作"项（[`settingsConfig.ts`](../../components/settings/settingsConfig.ts)）。在工具栏（[`MessageInputToolbar.vue`](../../components/message-input/MessageInputToolbar.vue)）中的入口是不同的呈现形式：① 顶部 `.quick-actions-bar` 平铺栏，按 Agent / Profile / Global 三层合并的 `activeActionSets` 平铺显示所有已激活的快捷操作按钮（支持按组分行展示，由 `groupQuickActionsBySet` 开关控制）；② "更多工具菜单"下拉中的"管理快捷操作"入口打开 `QuickActionManagerDialog`。**无折叠/收起策略**，全部按钮始终展示，依赖 `flex-wrap` 自然换行适配窄屏。
- **外观服务**: 通过 `llmChat.registry.ts` 提供一个轻量级的外观，为其他工具（如 Agent）提供一个稳定的编程接口来与输入框交互。
- **编辑器卸载竞态防护**: [`ChatCodeMirrorEditor.vue`](../../components/message-input/ChatCodeMirrorEditor.vue) 在 `onBeforeUnmount` 主动 `destroy()` 编辑器实例并置空引用，`isDestroyed` 标记使 `props.value` / `disabled` / 主题 / `placeholder` 等 watch 回调在卸载后短路，不对已销毁的 `EditorView` 执行 `dispatch`。

## 6. 窗口分离与同步 (Detached Window & Sync)

-

+`llm-chat:chat-area` 注册 `ChatWorkspace`。窗口根持有唯一 `useLlmChatSync`，通过 `WORKSPACE_UI` 共享参数标签的打开与选中状态，子会话标签按来源主会话分组，消费者保持 `autoPush: false`。`llm-chat:workspace-ui` 承接打开、关闭、激活、排序、起始页、展开、宽度和 PiP 移交动作；显式回收等待本窗口待受理动作及阅读定位。参数保存经 `llm-chat:parameters` 返回真实回执及已接受 Agent 投影，模型仅传目标、草稿和编辑基线。+

`ChatArea` 支持被"拽出"成为独立的浮动窗口，以适应多任务场景。核心通信层为 [`useWindowSyncBus`](../../../../composables/useWindowSyncBus.ts)（全局单例），LLM Chat 业务侧的同步引擎为 [`useLlmChatSync`](../../composables/chat/useLlmChatSync.ts)。

- **架构模式**: **主从架构 (Master-Slave)**。主窗口是状态的唯一真实来源，分离窗口只负责渲染与用户交互。
- **`useWindowSyncBus` 的事件分类**: Bus 内部注册 **8 种 `WindowMessageType`**（定义在 [`types/window-sync.ts`](../../../../types/window-sync.ts)），严格分为两类：
  - **状态广播类**: `handshake`（握手）/ `state-sync`（单字段状态同步）/ `state-sync-batch`（批量状态同步）/ `request-initial-state`（请求初始状态）/ `heartbeat`（心跳）/ `disconnect`（断开通知）—— 单向通知，不期待响应。
  - **操作请求类**: `action-request`（操作请求）/ `action-response`（操作响应）—— 成对出现，分离窗口的"上行操作"通过这对消息走完整请求/响应链路。
- **操作上行的请求格式与超时**:
  - **请求格式**: [`requestAction<TParams, TResult>(action, params)`](../../../../composables/useWindowSyncBus.ts:592) 自动生成 `requestId`（`${windowLabel}-${timestamp}-${random}`）唯一标识；`ActionRequestPayload = { action, requestId, params }` 包装后通过 `tauriEmit("window-sync-message", ...)` 广播。
  - **超时处理**: 调用方收到 `Promise`，**硬编码 10 秒超时**（[`useWindowSyncBus.ts:610-611`](../../../../composables/useWindowSyncBus.ts:610)）；主窗口收到请求后调用对应 `actionHandler(params)` 处理，结果通过 `action-response` 携带 `requestId` 回传；调用方根据 `requestId` 匹配 Promise 并 `resolve(result)`，超时则 `reject(new Error("操作请求超时: ${action}"))`。
  - **典型上行操作**: `llm-chat:send-message` / `llm-chat:create-branch` / `llm-chat:update-agent` / `llm-chat:open-agent-settings` / `llm-chat:open-quick-action-manager` 等。
- **流式同步**：生成期间会话详情暂停深度监听，由正文 / reasoning 绝对偏移增量与 2 秒完整检查点驱动；活跃叶变化和生成结束补完整快照。分离组件的 `useLlmChatStateConsumer` 持有流增量接收器，协调重叠范围、落后快照及尚未收到节点的增量；最终完成态以主窗口快照为准。接收器的展示副本与同步引擎的原始快照分离，工具正文及时写入消费窗口节点。
- **窗口关闭时的资源清理**:
  - **业务层清理**: [`useLlmChatSync`](../../composables/chat/useLlmChatSync.ts) 通过 `onUnmounted` 钩子清理所有注册的同步引擎（`stateEngines.forEach(e => e.cleanup())`）；额外提供 `hasDownstreamWindows` computed，当下游窗口数量归零时自动调用 `cleanup()` 释放未使用的引擎，避免常驻无意义订阅。每轮初始化拥有独立 effect scope，发送状态及窗口数量监听随该轮一起停止；生成中打开分离窗口立即采用流式同步间隔。同步引擎清理会取消防抖任务并关闭后续推送。
  - **总线层清理**: `WindowSyncBus.cleanup()` 停止心跳定时器（`clearInterval(heartbeatInterval)`）、清空所有 `messageHandlers` / `actionHandlers` / `connectionHandlers` / `initialStateRequestHandlers`、调用 `eventUnlisteners.forEach(fn => fn())` 注销所有 Tauri 事件监听器；连接状态映射 `connectedWindows` 重置为空。
  - **会话状态回收**: 由于状态仅在主窗口持久化，分离窗口关闭不会丢失任何对话数据；分离窗口本地仅缓存广播来的 Store 快照，关闭即销毁。
- **UI 适配**: 分离模式下，`ChatWorkspace` 调整整体外壳样式（如圆角、阴影、壁纸背景），并显示窗口调整手柄（详见第 1 节分离层样式描述）。

## 7. 核心交互 (Core Interactions)

为了提升对话的灵活性和探索效率，系统提供了一系列高级交互功能。

### 7.1 临时模型切换 (Temporary Model Switch)

- **覆盖范围**: **仅作用于本次发送 / 本次重新生成 / 本次工具重解析**，**不会**修改 Agent 配置或会话默认模型。底层通过 `useChatInputManager.temporaryModel` (`Ref<ModelIdentifier | null>`) 承载，在 [`useChatHandler`](../../composables/chat/useChatHandler.ts:118)、[`useChatExecutor`](../../composables/chat/useChatExecutor.ts:298)、[`MessageMenubar`](../../components/message/MessageMenubar.vue:169) 等多处统一作为 `options.temporaryModel` 注入，临时覆盖 `agentConfig.profileId` / `agentConfig.modelId`。
- **粘性持续**: `temporaryModel` 一旦设置会**持续保留到用户主动清除**（点击工具栏 X 按钮触发 `clearTemporaryModel`），不会在单次发送后自动重置；这是有意设计——支持"连续多轮用 GPT-4 临时验证"的工作流。同时 `temporaryModel` 也被持久化到 `ChatInputDraft` 并跨窗口同步（详见第 5 节）。
- **UI 反馈**: 工具栏右侧通过 [`temporary-model-indicator`](../../components/message-input/MessageInputToolbar.vue:854) 胶囊标签展示 `@图标 + 模型名 + X 清除按钮`，悬停 Tooltip 显示完整 `渠道名 · 模型名`；标签使用 `rgba(--el-color-primary-rgb, 0.1)` 主题色背景与边框（与续写模型的橙色 `--el-color-warning` 区分）。Token 预览（[`useChatInputTokenPreview`](../../composables/input/useChatInputTokenPreview.ts)）也会优先使用 `temporaryModel.modelId` 计算预览 Token 数。**没有专门的 Toast 提示**——状态由胶囊标签持续可视化，避免重复打扰用户。

### 7.2 从编辑创建分支 (Branch from Edit)

- **入口**: 用户编辑消息后，编辑器底部"保存到新分支"按钮触发 [`save-to-branch`](../../components/message/MessageList.vue:851) 事件，最终调用 `store.createBranchFromEdit(msgId, newContent, attachments)`。
- **实现路径**: **不复用 `useBranchManager.createBranch`**（后者仅创建空白分支节点）。实际由 [`useGraphActions.createBranchFromEdit`](../../composables/visualization/useGraphActions.ts:515) 内部调用 [`useNodeManager.createBranchFromEdit`](../../composables/session/useNodeManager.ts:1075) 完成——后者会**保留源节点角色**（user 编辑得到 user 分支，assistant 编辑得到 assistant 分支）+ **直接附带新内容与附件**（无需事后再调 `editMessage`），等同于 "createBranch + editMessage" 的原子化合并版本。
- **历史与持久化**: 写入历史栈使用专属 `BRANCH_CREATE_FROM_EDIT` 标签，与普通 `BRANCH_CREATE` 区分；新节点写入后调用 `nodeManager.updateActiveLeaf` 切换为活跃叶节点，并自动重算 Token + 持久化。

### 7.3 输入草稿剪切与粘贴 (Draft Cut & Paste)

- **跨会话复用**: 系统支持在不同会话间剪切和粘贴输入草稿。通过全局草稿剪贴板，用户可一键将当前会话的输入框文本、附件及临时模型配置剪切并粘贴到另一个会话中。
- **状态同步与持久化**: 草稿剪贴板状态同步至 `localStorage` 和跨窗口状态，确保存久化与多窗口间的一致性。

### 7.4 面板尺寸调整 (Resizable Panels)

- **统一拖拽行为**: 采用通用的 `useResizable` 组合函数，支持左、右、上、下四个方向的尺寸调整，自动管理鼠标事件、光标样式与面板宽度配置的持久化，移除了各工具本地冗余的拖拽处理代码。

## 8. 消息布局 (Message Layout)

卡片与气泡外观由 `BubbleLayoutConfig.mode` 配置，`continuous` 单独控制连续紧凑，消息行由 [MessageRow.vue](../../components/message/MessageRow.vue) 统一渲染，气泡样式集中在 [messageRowLayout.css](../../components/message/messageRowLayout.css)。主列表与截图共用该入口，每个源节点维持独立行壳。

### 8.1 消息外观与连续分组

- **卡片 (card)**：独立全宽消息。
- **气泡 (bubble)**：按角色对齐、限制宽度，并支持内外头像与头栏。

开启**连续紧凑**后，同一身份的连续消息在一张卡片或一个气泡中按原顺序显示。组首显示头像和名称，组尾显示统计。悬停或用键盘聚焦组尾时，显示最后一条消息的工具栏，菜单打开期间保持可见。卡片工具栏位于卡片内右下角，气泡工具栏位于气泡下方，与气泡同侧的外边缘对齐。右侧导航按用户提问定位。气泡中设为独立居中的工具仍单独显示。旧版 `mode: "compact"` 读取为卡片并开启连续紧凑。

消息头独占一行，卡片中的时间统一右对齐。悬停消息、选中分段或拖选文字时，整组外框高亮。分段交互从头部下方的正文开始。悬停正文时显示该段上下边界，单击选中后，段下方按显示偏好列出该条消息已有的字数、Token 和性能数据。通过省略号或右键可打开该条消息的操作菜单，分支切换和停止生成在消息处直接操作。截图可分别覆盖外观和连续紧凑，选区重新分组并在首段补全身份。

紧凑模式下，卡片和气泡的外框统一管理四周 16px 的内边距。连续消息逐行测高，组首留出顶距，组尾留出底距，相邻两段间隔 8px。折叠思考与工具摘要的最小行高为 26px。正文里的 VCP 工具与日记沿用同一摘要行高，展开后缩进显示详情。在可交互的消息组中，末段直接显示错误或空回复诊断；前面各段在选中时显示详情与复制按钮，切换分段或按 Esc 后收起。

助手回合缺少思考、正文及附件时，保留原消息行并显示淡色占位：带工具请求的回合显示“（调用了工具）”，其余显示“（回复内容为空）”，沿用分段选中与菜单操作。生成期间显示流式状态；已有上游工具调用详情、错误或恢复提示时由相应内容承载该回合。

同组消息共用一层壁纸模糊，从首段覆盖到组尾统计。展开统计明细时卡片或气泡随内容增高。聊天窗口滚动长消息组时，模糊层跟随视口；独立消息仍按 2000px 分块绘制背景。

连续紧凑下，工具调用收成一行摘要，显示工具名、图片或附件数量，以及执行中、待确认或失败等状态。点击摘要或用键盘展开，可查看参数、结果与任务操作。图片结果优先展示缩略图，点击可看原图，「调用详情」可展开原始返回。组内工具摘要支持右键打开该段的消息菜单，独立居中的工具也使用同款摘要。批量调用结束后，部分成功以黄色标出成功数和调用总数。

共享身份依据角色作者、模型渠道、来源和相邻父链；工具还需匹配请求归属。分组表达展示连续性，执行与持久化继续以原消息节点工作。组首按“显示消息状态”设置展示活动成员的状态，身份取自组首消息。`MessageContent` 的错误与空回复诊断、工具审批继续保留在原消息处。

`MessageStatistics` 提供普通统计展示；组尾汇总字数，默认显示最近一次有请求用量或性能记录的消息；没有请求统计时显示最后一段可用数据。展开后可查看逐段明细。跨请求用量累计需要额外的请求归属与覆盖率证据。组首尾、活动状态与组尾显示统计参与高度缓存失效，正文实例在布局切换时保持稳定。完整设计及首版取舍见[消息列表 UI 架构方案](../Plan/message-list-ui-architecture-proposal.md)。

### 8.2 多维度对齐策略

- **用户 / 助手对齐**: `userAlign` 与 `assistantAlign` 可独立配置 (`left` / `right`)，自由组合出 ChatGPT 经典布局、镜像布局或同侧布局。
- **系统 / 压缩消息**: `systemAlign` 支持 `center`（旁白式）或 `left`，作为剧情/系统提示的统一锚点。
- **工具消息粘附**: `toolAttachment` 提供 `follow-prev`（智能跟随上一条同链消息对齐）或 `center`（独立旁白）两种策略，让工具链调用既能视觉聚合又能突显。

### 8.3 宽度双兜底机制

- **百分比 (`maxWidthPercent`)**: 相对消息列表容器，适配不同窗口尺寸。
- **像素上限 (`maxWidthPx`)**: 作为大屏幕下的硬上限，避免气泡过宽影响阅读节奏。
- 系统消息独立的 `systemMaxWidthPercent` 支持居中场景下的差异化宽度。

### 8.4 头像显示与位置 (`uiPreferences.showAvatar` + `avatarPlacement`)

- **全局开关**: 顶层 `uiPreferences.showAvatar` 控制是否显示头像（卡片模式和气泡模式都生效），关闭后所有消息均隐藏头像。
- **`inside`**: 头像在气泡内部（沿用 `MessageHeader` 行为）。
- **`outside`**: 经典 IM 风格，头像独立于气泡渲染在左右两侧，由 `MessageExternalAvatar` 组件承载。该模式下会自动扣除头像列宽度，避免气泡压到头像横坐标。
- 外置模式下，`avatarSize` 与 `avatarGap` 提供精细的尺寸与间距控制；粘附消息和居中消息会渲染透明占位以保持气泡对齐基线。

### 8.5 头部信息分离 (`headerPlacement`)

- **`inside`**: 名字、模型信息、时间戳在气泡内部（默认）。
- **`outside`**: IM 经典布局，头部信息抽离到气泡上方，气泡内只剩纯净的消息内容，通过 `headerGap` 控制垂直间距。
- 仅对 user / assistant 普通消息生效，工具调用与压缩节点保留各自装饰条。
- 外置头部容器按内容收缩并承担气泡宽度上限，内部消息限制在容器宽度内。所有消息类型都位于稳定的 message-body 内，限宽和对齐由共享布局样式负责。

### 8.6 双侧信息错位布局（CSS 实现）

气泡模式下，底部 Token 信息 (`message-meta`) 和操作栏 (`menubar-wrapper`) 跟随消息方向对齐。普通消息和展开工具的操作栏使用位于气泡下方的零高度 sticky 浮层，悬停或键盘聚焦时显现，长消息滚动时保持可访问。消息行使用 `overflow-clip-margin` 为浮层扩展绘制边界，扩展范围通过 ResizeObserver 跟随工具栏实际高度，覆盖展开换行的全部按钮；当前交互行提高层级。折叠工具保留头部绝对定位操作栏。

消息悬停工具栏默认常驻复制、编辑和重新生成，其余可用操作收纳到“更多”。展开按钮可显示全部操作，再次点击恢复常驻布局；分支切换与终止生成独立保留。“更多”底部提供自定义入口，支持搜索、常驻/收纳、拖动或箭头排序与恢复默认。布局及展开状态保存在 `uiPreferences.messageToolbar`，通过聊天设置同步到分离窗口，保存成功后生效。

操作定义与状态限制集中在 `messageToolbarActions.ts`；常驻区和更多菜单共用 `MessageToolbarAction.vue`，保持翻译和变量弹层的交互一致。工具栏按消息行可用宽度换行，弹层打开期间保持可见；自定义面板按需加载。

- 左对齐消息的信息与操作栏靠左，右对齐消息的信息与操作栏靠右。
- 操作栏高度参与自身排版，外层高度为零；隐藏、显示和按钮数量变化均保持消息间距稳定。
- 消息行间距统一由列表 `gap` 控制，列表内工具卡片清除自身上下 margin。
- 气泡操作栏使用 inline-size containment，按钮宽度与短消息的气泡尺寸独立。

### 8.7 镜像化适配（`row-reverse` 应用范围）

右对齐场景下，系统对以下三个具体位置自动应用 `row-reverse`，确保所有元素都贴向气泡右侧边界：

- **消息头部** (`.message-header:not(.external-header)`): `flex-direction: row-reverse` + `.header-left` 也 `row-reverse`；同时反转 `.header-right` 的 `margin-left: auto` 为 `margin-right: auto`，并把 `.message-info` 改为 `align-items: flex-end; text-align: right`，保证名字行右对齐（[`MessageList.vue:1166-1197`](../../components/message/MessageList.vue:1166)）。
- **工具调用** (`.tool-call-message`): 整条 `flex-direction: row-reverse` 让装饰条 `.tool-bar` 贴到气泡右侧；内部 `.tool-header` + `.tool-header .header-left` 也跟随 `row-reverse`（[`MessageList.vue:1199-1216`](../../components/message/MessageList.vue:1199)）。
- **错误提示** (`.message-meta .error-info`): 内部按钮与文本通过 `flex-direction: row-reverse` + `text-align: right` 镜像（[`MessageList.vue:1243-1248`](../../components/message/MessageList.vue:1243)）。
- **特例**: 外置 header (`.external-header`) 使用 column 布局（名字在上、操作在下），**不应用 row-reverse**——否则会被错误翻转为 column-reverse；改为通过 `align-self: flex-end` 控制对齐。

### 8.8 样式驱动架构（`bubbleLayoutVars` 字段映射表）

[useMessageLayout.ts](../../composables/ui/useMessageLayout.ts) 的 `bubbleLayoutVars` computed 把 `BubbleLayoutConfig` 的 7 个字段一一映射为 CSS 自定义属性：

| CSS 变量                     | 来自配置字段            | 默认值  | 作用域                                     |
| ---------------------------- | ----------------------- | ------- | ------------------------------------------ |
| `--bubble-max-width-percent` | `maxWidthPercent`       | `75%`   | 普通气泡的百分比宽度上限                   |
| `--bubble-max-width-px`      | `maxWidthPx`            | `720px` | 普通气泡的像素宽度上限（与百分比取 `min`） |
| `--system-max-width-percent` | `systemMaxWidthPercent` | `60%`   | System / Compression 消息独立的居中宽度    |
| `--avatar-outside-size`      | `avatarSize`            | `36px`  | 外置头像尺寸，同时用于扣减气泡最大宽度     |
| `--avatar-outside-gap`       | `avatarGap`             | `8px`   | 外置头像与气泡的水平间距                   |
| `--header-outside-gap`       | `headerGap`             | `4px`   | 外置 header 与气泡的垂直间距               |
| `--bubble-radius`            | `borderRadius`          | `12px`  | 气泡圆角，覆盖消息组件内置的 `8px`         |

通过 `mode-card` / `mode-bubble` / `avatar-outside` / `header-outside` 等 class 与 `data-align` / `data-role` / `data-avatar-placement` 等 data 属性组合，**纯 CSS 即可驱动所有变体**，无需 JS 侵入消息组件内部。

### 8.9 信息密度搭配（5 个独立开关的真实生效路径）

气泡模式可与"界面偏好"中的多个独立信息显示开关组合使用，构建出从 **"工程态"** 到 **"纯净聊天态"** 的连续光谱。所有开关定义于 [`ChatSettings.uiPreferences`](../../../../shared/chat/types/settings.ts)，由 `useChatSettings` 提供响应式读取：

| 开关                      | 默认 | 控制范围                                                 |
| ------------------------- | ---- | -------------------------------------------------------- |
| `showTimestamp`           | ✅   | 消息头部时间戳显示                                       |
| `showTokenCount`          | ✅   | 消息级 Token 统计（位于 `message-meta` 底部信息区）      |
| `showTokenCountForBlocks` | ✅   | 块级 Token 统计（代码块、工具调用展开后的子项 Token 数） |
| `showModelInfo`           | ✅   | 助手消息头部的模型来源标识（`渠道名 · 模型名`）          |
| `showPerformanceMetrics`  | ❌   | TTFT（首字延迟）与 TPS（生成速度）等性能指标             |

以上 5 个开关**互相独立**，可任意组合；额外还有 `showAvatar`（全局头像开关，参见前述"头像显示与位置"）配合使用。**典型配置**: 关闭上述全部开关 + 启用气泡模式 + 外置头像 + 隐藏头部（`headerPlacement: outside` 或缩小 header）→ 得到接近原生 IM 软件的极简聊天界面，适合沉浸式角色扮演场景。
