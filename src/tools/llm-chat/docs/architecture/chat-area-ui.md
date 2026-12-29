# 会话区域 UI 架构 (ChatArea)

`ChatArea` 是用户与 LLM 进行交互的核心界面，它集成了消息展示、输入管理、树状导航和多窗口同步等复杂功能。本节对应 [`src/tools/llm-chat/components/ChatArea.vue`](../../components/ChatArea.vue) 及其子组件的架构设计。

## 1. 布局概览 (Layout Overview)

`ChatArea` 使用垂直 Flex 布局。主内容区依次承载悬浮头部、可选的子会话横幅、消息视图、工具审批栏和输入框；消息区占据剩余高度，输入区保持自身高度。

- **消息区**：`.message-list-wrapper` 根据 `viewMode` 切换 `MessageList` 与 `FlowTreeGraph`。列表管理自身滚动，容器限制滚动链，避免内部定位带动整个工作区。
- **工具审批**：`ToolCallingApprovalBar` 展示当前会话待审请求，提供逐项和批量操作。`ApprovalRequestDetails` 在折叠行展示命令或参数摘要，展开后呈现执行程序、Shell、工作目录和完整脚本，保留完整参数入口；画布写入可展开文件差异。批量决定覆盖当时列出的请求。
- **输入区**：独立分离输入框时隐藏工作区内的输入组件；子会话阅读态保留其只读与输入限制。
- **发送准备提示**：`MessageInputToolbar` 显示当前分支的发送准备进度。对应消息的头部同步显示「等待中」，悬停可查看具体进度。消息已有状态时优先展示原状态。
- **工作区外壳**：[ChatWorkspace.vue](../../components/ChatWorkspace.vue) 承载分离根元素、壁纸、圆角、阴影和缩放手柄，测量范围覆盖正文与功能区。
- **多功能区**：[ChatSidePane.vue](../../components/workspace/ChatSidePane.vue) 提供功能起始页与可关闭标签，参数页跟随当前 Agent，子会话按显式身份观察。窄工作区自动收起，主动展开采用内部覆盖层。

审批、排队与发送准备状态的展示分别复用 `ToolCallingApprovalPanel`、`BranchQueuePanel` 和 `GenerationPreparationPanel`；入口组件负责读取会话状态和执行实际操作。组件测试器的「Chat 浮动面板」页直接使用这三个展示组件，以页面内示例状态提供审批、队列、错误和处理中场景，可切换预览宽度、固定倒计时并重置示例。测试页的审批与队列操作更新本页数据，便于反复调整样式和交互。

### 1.1 聊天入口与首次发送

聊天页加载已有模型、智能体与会话后直接展示工作区。已有可用配置时恢复智能体，并按需进入新会话草稿。缺少模型时保留输入区；用户发送消息后，由 [useChatEntryPreparation](../../composables/ui/useChatEntryPreparation.ts) 请求选择模型，补齐智能体与会话后继续发送原消息。取消选择保留当前输入；有效的临时模型可直接用于本次发送。

## 2. 头部区域 (Header)

头部是信息展示与交互的混合入口，**实现见 [`ChatAreaHeader.vue`](../../components/ChatAreaHeader.vue)**；与弹窗/实体解析共享的状态由 [`useChatAreaContext.ts`](../../composables/useChatAreaContext.ts) 通过 `provide` / `inject` 提供：

### 2.1 `ComponentHeader` 在分离/内嵌模式的差异

- **内嵌模式 (`!isDetached`)**：仅在 `settings.uiPreferences.enableDetachableHandle === true` 时渲染（[`ChatAreaHeader.vue`](../../components/ChatAreaHeader.vue)）；传入 `position="inline"` 和 `drag-mode="detach"`，左键按下六点手柄时由 `ChatAreaHeader` emit `drag-start`，外壳 [ChatWorkspace.vue](../../components/ChatWorkspace.vue) 的 `handleDragStart` 调用 [`useDetachable.startDetaching(config)`](../../../../composables/useDetachable.ts) 启动拖拽分离。窗口大小取整个 `.chat-workspace`，拖动偏移取按下点相对工作区左上角的位置。主题可以移动手柄或重排顶栏。
- **分离模式 (`isDetached`)**：始终渲染，传入 `drag-mode="window"`；`ComponentHeader` 的手柄支持原生窗口拖动，头部通过 `-webkit-app-region: drag` 提供窗口拖动区域，交互控件使用 `no-drag`。手柄菜单提供「回归主窗口」与窗口置顶操作。
- **菜单分离**：内嵌模式下，手柄菜单中的「悬浮窗化」通过 `@detach` 上抛给 [ChatWorkspace.handleDetach](../../components/ChatWorkspace.vue)，由外壳计算工作区尺寸与位置，再调用 `begin_detach_session` 和 `finalize_detach_session` 完成分离。

### 2.2 左侧 `.agent-model-info`（智能体 + 模型）

- **智能体切换与编辑**：轻触或点击头像、名称直接编辑。两个身份按钮共用 [`useIdentityTrigger`](../../components/useIdentityTrigger.ts)，右键、触摸长按或键盘 ↓ / Shift+F10 打开锚定按钮的菜单。智能体菜单的「切换智能体」打开 [`QuickAgentSwitch`](../../../agent-manager/components/selectors/QuickAgentSwitch.vue)，「另开会话」复用 `beginNewSession`。
- **模型点击**：触发 context 中的 [`handleSelectModel`](../../composables/useChatAreaContext.ts) → `useModelSelectDialog().open()` 弹出**全局模型选择器**，由 `@/composables/useModelSelectDialog` 提供独立 Dialog。选择后通过 `useChatParameterActions.updateAgent` 等待后台接受，并更新上游 Agent 投影；分离组件使用同一参数客户端代理。
- **模型失效降级**: 当 `currentModel` 找不到时（profile 被删 / model id 改了），显示 `AlertCircle` 警告图标 + "未选择模型"占位文案 + 黄色虚线边框（`.model-info.model-invalid` 样式 [`ChatAreaHeader.vue`](../../components/ChatAreaHeader.vue)），点击同样进入模型选择器但提示"模型未选择或已失效，点击重新选择"。

### 2.3 用户档案与右侧操作区

- **用户档案点击**: 触发 context 中的 [`handleEditUserProfile`](../../composables/useChatAreaContext.ts) → 打开 [`EditUserProfileDialog`](../../../user-profile-manager/components/user-profile/EditUserProfileDialog.vue)（[`ChatArea.vue`](../../components/ChatArea.vue)），显示的是 `getEffectiveProfile(agent.userProfileId)` 计算出的"智能体绑定优先于全局默认"的生效档案。右键或长按打开 [`ChatProfileMenu`](../../components/ChatProfileMenu.vue)，可直接进「我的资产」。绑定与跟随全局通过 `useChatParameterActions.updateAgent` 修改该智能体的 `userProfileId`；全局选择单独走 `selectGlobalProfile`。
- **视图切换器 (`ViewModeSwitcher`) 的持久化字段**: 状态字段为 [`LlmChatUiState.viewMode: "linear" | "force-graph"`](../../composables/ui/useLlmChatUiState.ts)，持久化到 `{appConfigDir}/llm-chat/ui-state.json`，由 [`createConfigManager`](../../../../utils/configManager.ts) 管理，**防抖 300ms** 自动保存（[`useLlmChatUiState.ts`](../../composables/ui/useLlmChatUiState.ts)），与侧边栏宽度、功能区宽度和展开状态、参数面板折叠态等 UI 偏好共用同一份 JSON。`viewMode === "linear"` 时渲染 `MessageList`，`"force-graph"` 时渲染 `FlowTreeGraph`。
- **设置按钮**: 打开 [`ChatSettingsDialog`](../../components/settings/ChatSettingsDialog.vue) 全局聊天设置弹窗（[`ChatArea.vue`](../../components/ChatArea.vue)）。
- **功能区**：打开右侧功能区，从起始页选择「后台任务」可查看列表并进入任务中心。输入框工具栏提供「搜索聊天记录」和「Agent 参数」；搜索也可通过 `Ctrl+F` 开关。

### 2.4 响应式收缩策略

[`ChatArea`](../../components/ChatArea.vue) 在 `.chat-content` 上声明 `container: chat-content / inline-size`，顶栏与视图切换器按容器内容宽度响应。头部给视图切换、设置和功能区按钮保留空间，智能体、模型、用户档案共享余下宽度；长名称以省略号收尾，头像和图标保留点击区域。聊天区逐渐变窄时，依次隐藏视图文字（≤700px）、模型名（≤560px）、档案名（≤420px）和智能体名（≤300px）。420px 及以下同时收紧按钮间距；仅余图标且一行放不下时，右侧操作整体换行。

名称节点保留在 DOM 内，`--chat-topbar-{view,model,profile,agent}-label` 可分别覆盖 `display`。开启标题栏操作后，智能体与模型通过 Teleport 移到标题栏（可用宽度分别达到 220px、380px 时），位置由 `data-location` 标记。

### 2.5 动态毛玻璃样式

头部 `:style="chatHeaderStyle"` 由 [聊天窗口和外观预览共用的 `useChatTopbarLayout`](../../composables/ui/useChatAreaLayout.ts) 实时生成：以主题 `--card-bg-rgb` 为底色，根据 `settings.uiPreferences.headerBackgroundOpacity` 调用 [`getBlendedBackgroundColor`](../../../../composables/useThemeAppearance.ts) 合成包含颜色叠加效果的背景色，再按 `headerBlurIntensity` 设置 `backdrop-filter: blur(...)`。[默认设置](../../../../shared/chat/default-settings.ts)中的不透明度为 `0.3`、模糊强度为 `12px`；组件对缺失值分别回退到 `0.7` 和 `12px`。头部透明度与模糊强度可单独调整。内置预设通过 `--_topbar-opacity` 和 `--_topbar-blur` 读取这两个值。「初雪来信」只将 `.chat-topbar-background` 向左右各延伸一个 `--chat-gutter`，按钮仍按内容边距排列。

### 2.6 主题布局与浮层

[夜航电台](../../../../config/css-presets/chat-radio.css) 使用 `--chat-topbar-groups: contents` 把两个分组展开到同一网格。顶栏切到正常文档流时，同步调整 `--chat-message-top-space` 和 `--chat-transcript-fade`。主界面用 `.chat-root`，独立聊天窗从 `.chat-workspace` 开始，独立输入窗从 `.chat-input` 开始。

左栏的 `.chat-nav-item` 放在虚拟列表测量节点内，缩进步长由 `--chat-nav-session-indent-step` 控制。右栏 `.chat-pane` 通过 `data-mode` 和 `data-view` 区分展开方式与当前面板；立绘预览优先读取 `.chat-pane-body` 实测高度。聊天模型选择器通过 `dialogClass` 标记本次打开来源，其他入口沿用通用样式。自定义样式挂在 `body`，让同优先级的规则排在懒加载组件的 `head` 样式之后。具体选择器见[样式覆盖手册](../../../../../docs/user-guide/settings/custom-css.md)。

## 3. 消息列表与渲染 (Message List & Rendering)

消息列表是会话的核心展示组件，集成了高性能渲染和富文本处理能力。

### 3.1 CSS 原生虚拟渲染 (CSS Native Virtual Rendering)

- **物理槽位与过程**：紧凑模式由 [`messageProcesses.ts`](../../utils/messageProcesses.ts) 在身份分组上派生消息、L2 连续步骤组和 L3 整轮入口；每个物理槽位对应一个直接挂载的 `.message-slot`，背景网格使用相同槽位计数。步骤组内的源消息由各自的消息组件渲染，整组共用外层测高与阅读范围。展开的 L2 限高 `min(400px, 50vh)`，运行中跟随最新步骤，上翻暂停、回到底部恢复。正常完成默认收起过程，内容充实的中途正文、最终回复、完整产物卡片和异常入口留在外层。
- **中途正文保留**：先移除有效 VCP 请求，再复用富文本转换取得可见正文，统计 Unicode 字母与数字。达到 360 字符的长正文，或达到 160 字符且至少两段/行各有 32 字符的结构化正文，整条消息保留在原位置。Markdown 与 HTML 共用规则，隐藏思考、样式和链接地址沿用转换器的排除策略；代码正文参与统计。判断按源文本缓存，流式追加和编辑后重新计算。后续工具调用及收尾短句继续按原规则展示，手动收起过程也保留这些正文。
- **过程进度**：展开时由工具行显示执行状态；收起后，组标题优先汇总执行中的调用，其次显示排队中的调用。连续静默调用共用一个限高折叠区，运行时跟随最新步骤，工具返回和准备下一次请求时保持展开。正文隔开多组工具时，运行中只显示正文和各步骤组，结束后再显示整轮入口。自动折叠开启时，正文开始输出后收起前面的步骤组。单条普通工具回执也进入步骤组，手动选择优先。工具返回后等待下一次请求时，末组标题显示“处理中”，历史组保留静态摘要。`active` 用于跟随与停止操作挂载，`spinning` 单独控制标题动效。
- **过程区内部挂载**：[`MessageProcessRows.vue`](../../components/message/MessageProcessRows.vue) 为每个内部步骤保留轻量高度占位；共享的 IntersectionObserver 以 `.process-viewport` 为根，挂载视口上下各 200px 内的消息内容与工具栏，离开后回收，ResizeObserver 保留实测高度。经指针、键盘或右键交互的步骤保留到整组卸载，文字选区和焦点也保留对应内容。活动步骤及运行中组尾及时挂载，收起运行中过程时保留外部停止入口。消息定位可先找到屏外占位，再滚入内部阅读范围。外层阅读区负责整条消息；源码字数统计直接随消息数据更新，附件字数由正文上报。
- **消息级跳过渲染**: [MessageList.vue](../../components/message/MessageList.vue) 通过 [`useMessageHeights`](../../composables/ui/useMessageHeights.ts) 为普通、工具调用和压缩消息管理整行排版。整行与正文共用 `useMessageReadingArea` 的阅读范围：阅读区及上下 600px 缓冲内使用 `content-visibility: visible`，屏外使用 `hidden` 并保留占位高度；独立使用且未提供共享阅读区时沿用 `auto`。占位高度依次取匹配当前内容与布局的实测缓存、Pretext 普通段落估值、500px 兜底。富文本渲染器内部保持块级跳过渲染关闭。
- **消息操作栏**: 普通消息和工具调用的操作栏随同一阅读范围和键盘焦点挂载，末尾消息始终可用。离开范围后，打开的菜单、对话框和进行中的操作保留到交互结束。选中文本只扩大正文阅读范围；高级数据编辑器在打开时创建。
- **正文首次挂载**: 已完成的普通文本消息首次进入阅读范围或跨行选区时挂载正文，之后保留宿主。生成、编辑、翻译、附件和内嵌媒体继续及时挂载；截图使用完整正文。选区仅唤醒相交的消息行。紧凑布局中，分组字数在正文挂载前即可从静态文本计算。
- **普通段落预估**: [`MessageContent.vue`](../../components/message/MessageContent.vue) 通过 [`useMessageHeightSource`](../../composables/ui/useMessageHeightSource.ts) 提供宏处理后的正文与实际生效的样式标识；静态正文挂载前用原文作临时估算，挂载后以实际渲染配置为准。有渲染正则、附件、翻译或编辑状态时以实测为准。预估覆盖 16,000 字符以内的普通中英文、emoji 与多段文本，结构化 Markdown、HTML、思考内容等采用兜底占位。按消息可用宽度、气泡限宽与头像列估算正文宽度，并从同类已显示消息采样字体、行高和头尾高度；采样只读取正在排版的消息。
- **实测缓存与失效**: [`MessageHeightCache`](../../utils/messageHeightCache.ts) 为每个列表分别缓存最多 256 条整行实测高度与 256 条已准备文本。缓存匹配会话、内容、消息装饰、宽度与渲染配置；内容、宽度、字号、字体加载、DPR 或布局变化后重新估算。宽度变化可复用 Pretext 的准备结果。显式的 `contain-intrinsic-size: none <height>px` 配合共享 `ResizeObserver` 管理高度。共享阅读区内的行直接接受有效实测，屏外行保留上次高度；独立 `auto` 场景通过 `contentvisibilityautostatechange` 判断跳过状态。屏外占位回调、未完成排版、零尺寸和生成态均跳过实测写入；正文子树回收及恢复时保留实测缓存，内容、外观与宽度变化后重新校准。
- **调度与生命周期**: 历史文本准备按约 5ms 的帧预算分批执行；最后一条及生成中的消息实时排版，生成期间跳过逐 token 估高。列表停用时断开尺寸和正文观察器，恢复后重连；卸载时清理观察器、监听、待执行帧与列表缓存。
- **末尾消息**: 运行时显式保持最后一条消息可见；CSS 回退选择器限定最后一个 `.message-slot` 中的消息，避免 `.chat-message:last-child` 匹配到每个独立 wrapper 内的末子元素。
- **阅读锚定**: 阅读历史时使用 `overflow-anchor: auto`，由浏览器补偿视口上方消息的高度修正。底部跟随与显式消息定位期间设为 `none`，滚动交给相应的定位逻辑。
- **跟随意图**: [`useMessageScrollAnchor`](../../composables/ui/useMessageScrollAnchor.ts) 分别维护底部距离与跟随状态。向上滚轮、键盘上翻、滚动条操作、触屏浏览及消息导航暂停跟随；内部查看器消费或取消默认行为的滚轮保留外层跟随状态；滚动链触达列表后，外层实际下滚回到底部附近再恢复，已触底时继续下滚或点击到底部可直接恢复。布局变化触发的 `scroll` 仅更新位置，保留跟随意图。自动滚动设置控制输出跟随，进入会话时仍定位到最新消息。
- **尺寸与生命周期**: `ResizeObserver` 在跟随期间对内容增高、缩短都重新对齐实际底部；阅读期间先保留浏览器已完成的锚定，再按原消息 ID 与视口偏移补偿遗漏的高度变化。若实际 scrollTop 已变化而 scroll 回调尚未派发，先等待滚动回调更新阅读快照，避免抵消用户刚完成的滚动。空会话进入有消息状态时重新绑定尺寸与可见性观察器；keep-alive 恢复时保留进入后台前的跟随意图。
- **消息导航**: 当前可见序号按外层 `.message-slot` 二分查找，覆盖各类消息，并减少长会话每次滚动的几何测量。切换或新建兄弟版本时，将当前行的视口偏移交给新版本；后续行高变化继续校准，手动滚动后交还控制。

在[独立 HMR 实例](../../../../../docs/guide/dev-control.md)中运行 `bun run chat:pipeline:tauri -- --instance <实例名>`，可检查长消息回放、思考显示和工具结果。追加 `--sync` 可通过本机模拟模型和真实 Bun 仓储，核对中途分离、暂停续写、重开后继续显示和最终落库内容。详见[消息链路排查记录](../Plan/message-pipeline-review.md)。

### 3.2 消息导航器 (MessageNavigator)

实现位于 [MessageNavigator.vue](../../components/message/MessageNavigator.vue)，目标由 [messagePresentation.ts](../../utils/messagePresentation.ts) 提供：

- 两种布局共用列表右侧轨道，并在正文预留避让空间。连续紧凑布局按真实用户提问画短线，连续合并的用户节点共用一个点，后续 AI / 工具过程归属该提问；常规布局逐条显示用户实心圆、助手短线和系统空心菱形，工具结果沿用原导航归属。
- 摘要以双横线定位正文压缩卡片，提示条数取卡片的 `originalMessageCount`，停用摘要保留弱化入口。导航折叠按锚点 ID 匹配各启用摘要的 `compressedNodeIds`，向上越过摘要时逐层恢复历史，向下读回时收起；触底时统一收起启用摘要。独立的 `foldMessageNavigation()` 派生刻度与归属，正文分组和行布局保持稳定。
- 平时仅显示刻度，主题色标出当前阅读项；悬停 / 聚焦以独立背景和轮廓预览，显示跳转按钮与计数。所有刻度共用一个按需创建的预览浮层，普通预览默认截取前 60 个字符，两种布局均可在「界面偏好」中调整；常规布局的预览标明消息类型。
- 轨道高度上限为 `min(45vh, 360px)`，区内滚动消费滚轮。正文滚动时仅在当前点接近轨道边缘时调整轨道；鼠标或键盘在导航器内浏览时保持轨道位置，两者离开后回到正文当前项附近。
- 计数与上下条操作统一使用当前展开后的 `navigationPoints`。阅读高亮使用与跳转相同的 120px 对齐线，按源节点归属映射到可见刻度；实际触底时高亮末项。`currentVisibleIndex` 从物理槽位映射回源节点序号，阅读锚点绑定当前可见行；搜索 / 分支等通过 `scrollToMessageId` 跳转，隐藏的目标会先展开所属整轮与步骤组，再定位到组内消息。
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
    - `llm_think` 节点：仅在 `status === "pending"` 且节点原有 `isThinking` 为真时保留思考动画；已结束的节点保持完成状态。
    - `vcp_tool` 节点：`isPending = (status === "pending" && !closed)`，控制工具执行中状态条。
  - 节点进入 stable 区时，`markNodesStatus` 清除 `isThinking` / `isPending`；完整解析和流结束时还会调用 `forceStopThinking`，结束未闭合节点的运行状态。
- **更新节流**：由 `useMarkdownAst` 的 `requestAnimationFrame` 调度与补丁批处理实现。聊天通过 `rendererThrottleMs` 传入节流间隔，默认 `80ms`；独立调用该 composable 且未传值时回退到 `32ms`。节流可与 `StreamController` 的流式平滑化协同降低 CPU 负载。
- **特色功能**: 代码块沙箱（CodeMirror + IntersectionObserver 延迟初始化）、Mermaid 图表渲染、动态 CSS 样式与作用域隔离（`StyleNode` + `cssUtils`）、CDN 资源本地化、可交互按钮等。
- **可交互按钮 (`<button>` 白名单)**: [`ActionButtonNode.vue`](../../../rich-text-renderer/components/nodes/ActionButtonNode.vue) 与节点选项共用 [`useMessageAction`](../../../rich-text-renderer/composables/useMessageAction.ts)：
  - **操作白名单**: 解析器只识别 `type="send" | "input" | "copy"`；`value` 为动作内容，缺少时使用标签文字。
  - **内容处理**: send / input 限制为 5000 字符，超出截断并提示；移除不可见控制字符，保留换行和制表符。copy 保留原始内容。
  - **内联样式安全过滤**: `style` 属性按分号切分后，禁止 `position` / `z-index` / `top` / `left` / `right` / `bottom` 等可能脱离文档流的属性，最后强制追加 `position: relative; z-index: 1;` 兜底，杜绝按钮覆盖主应用 UI 的可能。
  - **发送上下文**: 绑定来源会话，合并该会话草稿并携带附件和临时模型。来源 Agent 配置 `interactionConfig.sendButtonCreateBranch = true` 且有消息 ID 时，从该消息创建分支，否则沿用目标会话当前发送路径。
  - **共享状态**: `MessageContent` 提供响应式消息上下文。只读场景保留复制，同一消息发送期间锁定写入选项；节点与全文共用状态。动作通过聊天服务执行。
  - **发送提示**: 按来源消息的子节点实时区分发送结果：开启从来源消息发送时，无后续消息提示“在下方创建新消息并发送”，已有后续消息提示“从此处创建分支并发送”。正文按钮与树图选项使用相同规则。

## 4. 对话树图视图 (Tree Graph View)

对话树图视图是一个高度交互的可视化工具，旨在将对话的非线性树状结构直观地呈现给用户。核心组件为 [`FlowTreeGraph.vue`](../../components/conversation-tree-graph/flow/FlowTreeGraph.vue)。

### 4.1 Vue Flow 与 D3 的集成边界

- **Vue Flow** 完全负责**节点与边的 DOM 渲染**（通过 `<VueFlow :nodes :edges>` 接收响应式数据）、视口缩放/平移控制、`@connect` / `@node-drag-*` / `@node-context-menu` 等交互事件分发；自定义节点通过 `#node-custom` 插槽绑定 [`GraphNode`](../../components/conversation-tree-graph/flow/components/GraphNode.vue)，自定义连接线通过 `#connection-line` 插槽绑定 [`CustomConnectionLine`](../../components/conversation-tree-graph/flow/components/CustomConnectionLine.vue)。
- **D3** 在 [`useGraphD3Simulation`](../../components/conversation-tree-graph/flow/composables/useGraphD3Simulation.ts) 内充当**纯布局引擎**：`tree` 模式调用 `d3-hierarchy.tree()` 计算确定性坐标；`physics` 模式由 `d3-force` 持续运行（`forceManyBody` / `forceCenter` / `forceLink` / `forceCollide`），通过 `simulation.on("tick")` 把 D3 节点的 `(x, y)` 映射回 Vue Flow 的 `node.position`，**D3 不接触 DOM**，仅负责坐标计算。

### 4.2 三种布局模式与切换 UI 入口

由 [`useFlowTreeGraph`](../../components/conversation-tree-graph/flow/composables/useFlowTreeGraph.ts) 管理 `layoutMode: "tree" | "physics" | "static"`，配合 HUD 角标（`TREE` / `PHYSICS` / `STATIC`）展示当前模式：

- **`tree`**: 动态树状布局，以 `d3-hierarchy.tree()` 提供层级目标，结合碰撞约束布局。内容变化按节点更新，结构或实际尺寸变化再进入相应布局处理。
- **`physics`**: 实时力导向仿真，节点持续受力，用户拖动后会重新平衡。
- **`static`**: 静态树状布局，横向使用树布局目标，纵向按各层实际最大节点高度计算间距。
- **切换入口**: ① 浮动控制栏左上角的"布局模式"按钮，三态循环（tree → physics → static → tree）；② 视图设置弹窗中的 `defaultLayoutMode` 下拉，控制初始模式。

### 4.3 子树拖拽嫁接的预览交互

由 [`useGraphConnectionPreview`](../../components/conversation-tree-graph/flow/composables/useGraphConnectionPreview.ts) 与 [`useGraphSubtreeDrag`](../../components/conversation-tree-graph/flow/composables/useGraphSubtreeDrag.ts) 协同实现：

- **连线预览**: 用户从源节点拖出连线时，`ConnectionPreviewState` 记录 `isConnecting / sourceNodeId / targetNodeId / isTargetValid / isGrafting`；`CustomConnectionLine` 根据 `isTargetValid` 染色（合法绿色 / 非法红色 / 嫁接虚线），目标节点通过 `is-target` + `is-target-valid` props 显示高亮边框。
- **连接有效性**: 校验源与目标存在、待移动节点为普通消息、目标既非自身与子孙也非当前父节点，并保护根节点。连线从新父节点指向待移动节点；默认移动单节点（`moveNode`），按住配置的修饰键（默认 `Shift`）嫁接整棵子树（`graftBranch`）。

### 4.4 节点内容投影

共享 `projectMessageContent(content, limit)` 从同一棵 AST 生成正文预览、完整交互按钮、思考标识及最多 60 字符的思考摘要。思考标签支持 `think/guguthink/thinking`；代码中的字面标签保持原样，嵌套思考按结构提取。有序消息的独立推理字段优先显示；仅推理字段更新时复用正文投影缓存。

共享 `projectMessageMedia` 统一消息行、工具卡片与过程折叠的媒体来源判断：本地文件读取随步骤折叠，资产和 VCP 交付卡片保持可见；连续布局展示图片查看结果，普通工具卡片展示工具摘要。模型回放资格由发送管道决定。工具名称计数和前三类摘要格式由 `shared/chat/tool-summary.ts` 提供，过程投影负责合并请求与结果计数。

工具卡片和紧凑步骤组从发起调用的助手消息读取活动标题。`toolActivityHeading.ts` 取最后一个非空推理块首行的 Markdown 标题或整行加粗短语，最长 96 个字符。同一批并行调用共用标题。运行时显示当前批次，完成后跨多个批次的分组沿用整体统计，展开后可查看各批标题。模型省略标题时沿用工具名、次数或用时。

### 4.5 消息展示与操作

画布拓扑和预览由 `useFlowTreeGraph` 按节点维护。`GraphNodeContent` 同时接收对应的消息引用，通过共享 `getMessageStatusPresentation` 和 `MessageStatistics` 响应状态、诊断、缓存用量与性能字段变化；这些字段的读取局限于各自卡片。头像与状态遵循聊天显示偏好，错误详情可展开和复制。

消息中的完整交互按钮通过 `projectMessageContent()` 与摘要一次解析后分离。视图设置 `graphView.messageActions` 提供「底部选项」（默认 `inline`）和「选中浮条」（`floating`）；底部为两列、最多四格，超过四项使用前三项与全部入口。低于 0.8 缩放时统一使用固定屏幕尺寸浮层。`GraphMessageActions` 复用正文按钮执行逻辑，合并卡片按成员绑定消息，统一浮层在画布容器内跟随所选节点。

`GraphNodeDetailPopup` 复用 `ChatMessage` 的工具栏与正文，并接通续写、模型重选、上下文分析、工具重解析、翻译、压缩和截图事件。写操作显式携带所读会话 ID，重新生成与续写保留模型选项，只读透视在组件边界阻断写入。详情样式合并全局 Markdown 与角色／用户档案配置。树图通过 `locateNode` 暴露视口定位，`ChatArea` 将搜索结果交给当前视图。

## 5. 输入区域 (Input Area)

输入区域由 [MessageInput.vue](../../components/message-input/MessageInput.vue) 承载，正文默认使用 [ChatCodeMirrorEditor.vue](../../components/message-input/ChatCodeMirrorEditor.vue)，也可通过 `useNativeTextarea` 切换为 [ChatTextareaEditor.vue](../../components/message-input/ChatTextareaEditor.vue)。

- **状态与作用域**：[useChatInputManager](../../composables/input/useChatInputManager.ts) 在每个窗口进程内懒创建单例，按会话保存独立草稿。切换会话时保存当前草稿并加载目标草稿；各窗口通过同步通道交换状态。
- **持久化**：[useChatInputDraftStorage](../../composables/storage/useChatInputDraftStorage.ts) 通过配置管理器保存 `{appConfigDir}/llm-chat/input-drafts.json`。草稿包含正文、真实附件、文本材料、Knowledge 引用、临时模型、续写模型和时间；剪贴板随同保存。读取 localStorage 草稿时，先保存到配置文件，再清理来源数据。
- **发送清理**：发送携带当前草稿快照，后台受理后仅清理已提交且随后未继续编辑的内容；保存失败时输入区显示重试入口。
- **工具栏与面板**：[MessageInputToolbar.vue](../../components/message-input/MessageInputToolbar.vue) 提供输入设置、宏变量、会话、工具、Knowledge 和画布等操作，复用公共输入面板容器。快捷操作按 Agent、用户档案与全局绑定合并显示；管理入口打开快捷操作管理器。
- **跨工具调用**：[llmChatService](../../services/llmChatService.ts) 提供读写输入、附件与草稿的接口。
- **编辑器生命周期**：CodeMirror 卸载时销毁实例并清理引用，后续 watch 跳过已销毁的编辑器。

### 输入区布局与主题覆盖

`.chat-input-content` 是名为 `chat-input` 的宽度容器。队列、面板和附件使用整行。`.chat-input-layout` 通过 `--chat-input-grid` 排列编辑器、悬浮手柄和工具栏，各区域名见[输入区选择器](../../../../../docs/user-guide/settings/custom-css.md#_5-重排聊天输入区)。两种编辑器共用动态组件入口，切换时同步更新附件占位符替换所用的编辑器引用。

`MessageInputToolbar` 的根节点用 `display: contents` 让快捷操作、工具、处理进度、状态和发送组直接参加网格布局。原来按 `.input-bottom-bar` 定位的规则可改用对应区域。`ToolbarStatusCapsules` 按 `statusIds` 顺序渲染思考控件与其他状态。固定工具与更多按钮共用尺寸，`visibleToolbarActionCount` 按工具区内容宽度、更多按钮边框盒宽度和间距计算可见数量。间距由独立测量元素跟随主题变化。

`ComponentHeader` 的 `inline` 布局把拖动柄和菜单并排放在 `handle` 区，菜单浮在工具上方。内嵌时以鼠标按下位置计算分离偏移，悬浮时手柄和输入区空白分别由 `ComponentHeader` 和 `MessageInput` 处理窗口移动。

## 6. 窗口分离与同步 (Detached Window & Sync)

`llm-chat:chat-area` 注册整个 `ChatWorkspace`，输入区可单独分离。工作区外壳处理窗口拖动、分离和回收，正文保留消息交互与输入可见性判断。

- **后台内容**：会话仓储、生成、分支调度、取消和工具审批由共享 Bun 后台持有。窗口观察后台快照及增量，关闭观察窗口后已受理生成继续执行。内容、角色与档案的保存边界见[数据持久化](./data-persistence.md)。
- **窗口投影**：[useLlmChatSync](../../composables/chat/useLlmChatSync.ts) 与 [useLlmChatStateConsumer](../../composables/ui/useLlmChatStateConsumer.ts) 交换会话索引、当前选择、待发会话草稿、角色、设置和工作区 UI 投影。[useWindowSyncBus](../../../../composables/useWindowSyncBus.ts) 提供握手、状态广播和操作请求／响应。窗口操作代理与后台命令分别沿各自通道取得结果。
- **功能区**：`WORKSPACE_UI` 同步标签状态，`llm-chat:workspace-ui` 代理打开、关闭、选中、排序、宽度和 PiP 移交等操作。参数和工作区标签在会话间共享。[工作区页](../../components/workspace/WorkspaceFoldersPanel.vue) 用 `workspace(id, false)` 解析当前会话或全局目录，通过平台文件接口逐层列出内容，复用文档、图片和音视频查看器。草稿保存前展示全局目录，点击在文件管理器中打开根目录时才按需创建。会话或目录切换后丢弃旧查询结果。参数保存经 `llm-chat:parameters` 返回接受回执和 Agent 投影。
- **流式投影**：主窗、独立工具窗、分离聊天区和独立输入框均从 Bun 按生成游标续读。分离组件由 [detachedSessionReader](../../stores/session/detachedSessionReader.ts) 只观察当前会话，按仓储版本合并详情读取。首次挂载恢复历次生成，随后用 `sessions.observeHead` 查询版本、删除状态、生成总数和活动 ID。发现漏过的终态任务时恢复过程分组。单段正文使用本窗的回放流，结束后以已保存正文为准。
- **阅读与草稿**：主窗和独立工具窗各自保存阅读位置。分离组件跟随上游指定的会话和分支，树编辑与历史操作交由上游提交。待发会话由上游提供草稿，首次保存后沿用原 ID 切换到仓储读取。输入草稿按会话隔离并跨窗同步。
- **清理**：同步引擎、effect scope、事件监听和待推送任务随所属窗口或观察者释放；后台任务的主动停止使用取消命令。

## 7. 核心交互 (Core Interactions)

为了提升对话的灵活性和探索效率，系统提供了一系列高级交互功能。

### 7.1 临时模型切换 (Temporary Model Switch)

- **覆盖范围**：输入管理器保存 `temporaryModel`，发送与消息重试入口将其作为显式选项提交给 [`sessionGenerationManager`](../../stores/session/sessionGenerationManager.ts)。后台按本次请求解析模型覆盖，Agent 保存配置保持原值。
- **持续生效**: `temporaryModel` 设置后跨轮次保留，直到用户点击工具栏 X 按钮触发 `clearTemporaryModel` 清除。该值持久化到 `ChatInputDraft` 并跨窗口同步（详见第 5 节）。
- **UI 反馈**: 工具栏右侧通过 [`temporary-model-indicator`](../../components/message-input/MessageInputToolbar.vue) 胶囊标签展示 `@图标 + 模型名 + X 清除按钮`，悬停 Tooltip 显示完整 `渠道名 · 模型名`；标签使用 `rgba(--el-color-primary-rgb, 0.1)` 主题色背景与边框（与续写模型的橙色 `--el-color-warning` 区分）。Token 预览（[`useChatInputTokenPreview`](../../composables/input/useChatInputTokenPreview.ts)）也会优先使用 `temporaryModel.modelId` 计算预览 Token 数。

### 7.2 从编辑创建分支 (Branch from Edit)

- **入口**: 用户编辑消息后，编辑器底部"保存到新分支"按钮触发 [`save-to-branch`](../../components/message/MessageList.vue) 事件，最终调用 `store.createBranchFromEdit(msgId, newContent, attachments)`。
- **实现路径**：[`useGraphActions.createBranchFromEdit`](../../composables/visualization/useGraphActions.ts) 提交 `branchFromEdit` 树命令，后台建立新兄弟节点并保留源节点及子树。窗口收到接受结果后选择新分支；新节点角色默认沿用源消息。
- **历史与持久化**: 写入历史栈使用专属 `BRANCH_CREATE_FROM_EDIT` 标签，与普通 `BRANCH_CREATE` 区分；内容与历史由后台事务保存，发起窗口按接受结果选择新分支，内容变更后的 Token 缓存重新计算。

### 7.3 输入草稿剪切与粘贴 (Draft Cut & Paste)

- **跨会话复用**: 系统支持在不同会话间剪切和粘贴输入草稿。通过全局草稿剪贴板，用户可一键将当前会话的输入框文本、附件及临时模型配置剪切并粘贴到另一个会话中。
- **状态同步与持久化**: 草稿剪贴板随 `input-drafts.json` 保存，并通过输入同步通道更新其他窗口。

### 7.4 面板尺寸调整 (Resizable Panels)

- **统一拖拽行为**：[useResizable](../../../../composables/useResizable.ts) 支持左、右、上、下四个方向的尺寸调整，更新调用方传入的尺寸 Ref，并管理鼠标监听与光标样式。尺寸持久化由调用方负责：右侧功能区在拖拽结束后由 [ChatSidePane.vue](../../components/workspace/ChatSidePane.vue) 提交宽度操作，[useChatWorkspace](../../composables/ui/useChatWorkspace.ts) 更新 `sidePaneWidth`，再由 `useLlmChatUiState` 防抖保存。

## 8. 消息布局 (Message Layout)

卡片与气泡外观由 `BubbleLayoutConfig.mode` 配置，`continuous` 单独控制连续紧凑，消息行由 [MessageRow.vue](../../components/message/MessageRow.vue) 统一渲染，气泡样式集中在 [messageRowLayout.css](../../components/message/messageRowLayout.css)。主列表与截图共用该入口，每个源节点维持独立行壳。

### 8.1 消息外观与连续分组

- **卡片 (card)**：独立全宽消息。
- **气泡 (bubble)**：按角色对齐、限制宽度，并支持内外头像与头栏。

开启**连续紧凑**后，同一身份的连续消息在一张卡片或一个气泡中按原顺序显示。组首显示头像和名称，组尾显示统计。切回会话时，运行中的助手组直接加载组首头像，即使活动节点为工具或正处于回执间隔；历史组仍按可见性懒加载。悬停或用键盘聚焦组尾时，显示最后一条消息的工具栏，菜单打开期间保持可见。卡片工具栏位于卡片内右下角，气泡工具栏位于气泡下方，与气泡同侧的外边缘对齐。右侧导航按用户提问定位。气泡中设为独立居中的工具仍单独显示。配置读取兼容 `mode: "compact"`，归一化为卡片并开启连续紧凑。

「消息布局」中的**自动折叠整轮过程**对应 `uiPreferences.autoCollapseTurnProcess`，默认开启，并在连续紧凑布局下显示。运行中随正文出现收起前面的步骤组，回复完成后自动收起符合条件的整轮过程，内容充实的中途正文、最终回复、产物与异常入口仍保留在外层；关闭后默认保持展开，用户仍可手动切换。过程投影与定位见第 3.1 节。

紧凑列表的三点指示由最外层组尾统一绘制，工具执行、回执与下次请求之间跟随当前运行状态，普通布局仍使用单条消息状态。无正文原生调用从参数预览起就进入步骤区；后续空白等待沿用当前入口，保留停止操作，不占明细行高度。活动区在限高内随内容增长，交接时保留已显示高度，手动切换明细、收组或退出活动状态时释放。

消息头独占一行，卡片中的时间统一右对齐。悬停消息、选中分段或拖选文字时，整组外框高亮。悬停中间消息或折叠区内的步骤时显示该段上下边界，单击选中后，段下方按显示偏好列出字数、Token 和性能数据。组尾正文始终沿用组底部的统计，点击正文可清除之前的分段选中。通过省略号或右键可打开该条消息的操作菜单，分支切换和停止生成在消息处直接操作。截图可分别覆盖外观和连续紧凑，选区重新分组并在首段补全身份。

紧凑模式下，卡片和气泡的外框统一管理内边距，默认 16px。连续消息逐行测高，组首留出顶距，组尾留出底距，相邻两段间隔 8px。折叠思考与工具摘要的最小行高为 26px。正文里的 VCP 工具与日记沿用同一摘要行高，展开后缩进显示详情。在可交互的消息组中，末段直接显示错误或空回复诊断；前面各段在选中时显示详情与复制按钮，切换分段或按 Esc 后收起。

助手回合缺少思考、正文及附件时，保留原消息行并显示淡色占位：带工具请求的回合显示“（调用了工具）”，其余显示“（回复内容为空）”，沿用分段选中与菜单操作。生成期间显示流式状态；已有上游工具调用详情、错误或恢复提示时由相应内容承载该回合。

同组消息共用一层壁纸模糊，从首段覆盖到组尾统计。展开统计明细时卡片或气泡随内容增高。聊天窗口滚动长消息组时，模糊层跟随视口；独立消息仍按 2000px 分块绘制背景。

连续紧凑下，工具调用收成一行摘要，显示具体方法名、调用次数、耗时、图片或附件数量，以及执行中、待确认或失败等状态。完整工具名保留在展开详情；仅有工具名的调用沿用原名。点击摘要或用键盘展开，可查看参数、结果与任务操作。图片结果优先展示缩略图，点击可看原图，「调用详情」可展开原始返回。组内工具摘要支持右键打开该段的消息菜单，独立居中的工具也使用同款摘要。批量调用结束后，部分成功以黄色标出成功数和调用总数。

共享身份依据角色作者、模型渠道、来源和相邻父链；工具还需匹配请求归属。分组表达展示连续性，执行与持久化继续以原消息节点工作。组首按“显示消息状态”设置展示活动成员的状态，身份取自组首消息。`MessageContent` 的错误与空回复诊断、工具审批继续保留在原消息处。

`MessageStatistics` 使用图标与紧凑数值展示字数、输入／输出 Token 和性能数据。首字延迟收到时间记录后即展示，每轮请求结束后展示该轮速度和耗时；错误或中止时保留已有性能数据。纯工具调用轮次以首个工具参数片段记录首次输出时间。缓存读取与缓存创建紧跟输入，各项用量大于零时显示。悬停和键盘聚焦可查看精确数值、Token 总量以及缓存创建的 5 分钟／1 小时明细，每项提供完整的无障碍名称。组尾以“统计段号/总段数”与箭头作为展开入口，收起时后接最近一次有请求用量或性能记录的消息统计；没有请求统计时显示最后一段可用数据，末段已选中并单独显示统计时避让重复。展开后显示总段数、合计字数和逐段统计，截图导出直接展示这些明细。组首尾、活动状态与组尾显示统计参与高度缓存失效，正文实例在布局切换时保持稳定。

实时用量与流式正文都由窗口作为后台投影展示，计算本地编辑基线时恢复对应的已保存值，后续快照沿用现有会话同步入口。显式编辑继续参与本地变更检测。调用日志列表仅展示大于零的缓存读取与写入，调用详情保留上游报告的零值及缺失状态。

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
- 独立消息的操作栏外层高度为零；隐藏、显示和按钮数量变化均保持消息间距稳定。
- 连续紧凑模式下，组内最后一条消息提供操作，最后一行负责放置工具栏。工具步骤后面还有独立记录卡时，工具栏位于记录卡下方，收起执行过程后仍可停止生成。组尾操作栏按实际高度吸附在列表底部，滚到末段结尾时回到原位。气泡模式下操作栏位于气泡下方，卡片模式下与组尾统计并排，空间不足时换行。
- 消息行间距统一由列表 `gap` 控制，列表内工具卡片清除自身上下 margin。
- 气泡操作栏使用 inline-size containment，按钮宽度与短消息的气泡尺寸独立。

### 8.7 消息头布局与镜像

[MessageHeader.vue](../../components/message/MessageHeader.vue) 为卡片、气泡和外置头部共用一份字段模板。卡片用 Grid 把时间和状态放到行尾，气泡把状态与名字编成一行，模型、渠道和时间在下一行自动换行。右对齐时由消息头交换头像和信息列，外置头像继续由 [MessageRow.vue](../../components/message/MessageRow.vue) 定位。连续分组的身份取自组首，运行状态可来自组内的活动消息。

主题以 `.chat-message-row` 和 `.chat-message-header` 为入口。`--chat-header-groups: contents` 展开名字行、详情行与来源分组，`--chat-header-grid` 指定各字段的位置。旧主题中依赖 `.header-left`、`.header-right`、`.message-info` 层级的规则可迁移到[消息头字段选择器](../../../../../docs/user-guide/settings/custom-css.md#_3-重排聊天消息头)。`.message-header` 仍供消息列表识别头部交互。

[messageRowLayout.css](../../components/message/messageRowLayout.css) 负责行级对齐。右侧气泡的外置头像、工具调用装饰条和错误提示沿用 `row-reverse` 镜像。

#### 正文与主题覆盖

普通消息由 `ChatMessage` 的 `.message-surface` 与 `.message-inner` 分别承担 `.chat-message-surface` 和 `.chat-message-layout`。连续模式由 `MessageRow` 的 `.compact-frame` 同时承担这两个职责，内部消息沿用自己的编辑、渲染和测高逻辑。外框的 `::after` 用于边框或悬停反馈，`::before` 留给主题装饰。

[海岸手记](../../../../config/css-presets/chat-shore.css) 是可直接编辑的 CSS 示例。它把内置消息头设为 `display: contents`，让头像、名字行、来源行和正文参加同一个 Grid。后续段根据 `data-avatar-inline` 与 `data-group-position` 预留头像列。主列表和截图按组内发言人确定头部位置，工具段也沿用组首的缩进。

`.chat-message-row` 的 `data-role` 沿用布局角色，`data-actor-role` 供整组着色。背景分片与连续段都读取 `--chat-message-bg`。独立的 `.chat-message-group` 负责连续组的模糊与高亮，和行节点共享 `data-actor-role`，按角色设置圆角时应同时选中这两类节点。

### 8.8 样式驱动架构（`bubbleLayoutVars` 字段映射表）

[useMessageLayout.ts](../../composables/ui/useMessageLayout.ts) 的 `bubbleLayoutVars` computed 把 `BubbleLayoutConfig` 的 7 个字段一一映射为 CSS 自定义属性。下表默认值来自 [default-settings.ts](../../../../shared/chat/default-settings.ts)：

| CSS 变量                     | 来自配置字段            | 默认值  | 作用域                                     |
| ---------------------------- | ----------------------- | ------- | ------------------------------------------ |
| `--bubble-max-width-percent` | `maxWidthPercent`       | `75%`   | 普通气泡的百分比宽度上限                   |
| `--bubble-max-width-px`      | `maxWidthPx`            | `720px` | 普通气泡的像素宽度上限（与百分比取 `min`） |
| `--system-max-width-percent` | `systemMaxWidthPercent` | `60%`   | System / Compression 消息独立的居中宽度    |
| `--avatar-outside-size`      | `avatarSize`            | `48px`  | 外置头像尺寸，同时用于扣减气泡最大宽度     |
| `--avatar-outside-gap`       | `avatarGap`             | `8px`   | 外置头像与气泡的水平间距                   |
| `--header-outside-gap`       | `headerGap`             | `4px`   | 外置 header 与气泡的垂直间距               |
| `--bubble-radius`            | `borderRadius`          | `12px`  | 气泡圆角，覆盖消息组件内置的 `8px`         |

通过 `mode-card` / `mode-bubble` / `avatar-outside` / `header-outside` 等 class 与 `data-align` / `data-role` / `data-avatar-placement` 等 data 属性组合，**纯 CSS 即可驱动所有变体**，无需 JS 侵入消息组件内部。

### 8.9 信息密度搭配（5 个独立开关的真实生效路径）

气泡模式可与「界面偏好」中的信息显示开关组合使用。字段定义于 [`ChatSettings.uiPreferences`](../../../../shared/chat/types/settings.ts)，默认值来自 [default-settings.ts](../../../../shared/chat/default-settings.ts)，由 `useChatSettings` 提供响应式读取：

| 开关                      | 默认 | 控制范围                                                 |
| ------------------------- | ---- | -------------------------------------------------------- |
| `showTimestamp`           | ❌   | 消息头部时间戳显示                                       |
| `showTokenCount`          | ✅   | 消息级 Token 统计（位于 `message-meta` 底部信息区）      |
| `showTokenCountForBlocks` | ✅   | 块级 Token 统计（代码块、工具调用展开后的子项 Token 数） |
| `showModelInfo`           | ✅   | 助手消息头部的模型来源标识（`模型名 · 渠道名`）          |
| `showPerformanceMetrics`  | ✅   | TTFT（首字延迟）与 TPS（生成速度）等性能指标             |

以上 5 个开关可独立组合；`showAvatar` 控制头像显示，`showCharCount` 控制字数统计。希望减少消息信息时，可关闭时间戳、模型来源及各项统计，配合气泡模式和外置头像保留名称与正文。`headerPlacement: outside` 将头部信息移到气泡上方，名称等信息继续显示，具体位置见第 8.5 节。
