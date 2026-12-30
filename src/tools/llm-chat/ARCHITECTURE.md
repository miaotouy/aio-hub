# LLM Chat: 架构与开发者指南

> 本次核对：角色配置、后台生成与会话存储（2026-12-09）

会话详情在切换后按访问顺序回收，默认保留 8 个或估算 64 MiB。当前会话、草稿、生成、压缩与待确认发送占用优先保留；只有内容与成功保存基线一致的空闲详情才释放，同时清理撤销管理器。脏编辑及保存失败会保留在内存供重试或导出。

本文档是 `llm-chat` 工具的**架构概览**。每个章节只保留核心理念与定位，详细实现请参考 [`docs/architecture/`](./docs/architecture/) 下的专题文档。

## 目录

- [1. 核心概念](#1-核心概念-core-concepts)
- [2. 统一上下文管道系统](#2-统一上下文管道系统)
- [3. 会话区域 UI 架构 (ChatArea)](#3-会话区域-ui-架构-chatarea)
- [4. 架构概览](#4-架构概览)
- [5. 数据流：发送一条新消息](#5-数据流发送一条新消息)
- [6. 核心逻辑 (Composables)](#6-核心逻辑-composables)
- [7. 数据持久化](#7-数据持久化)
- [8. 关键类型定义](#8-关键类型定义)

---

## 1. 核心概念 (Core Concepts)

`llm-chat` 的核心设计围绕多个关键概念构建，这些概念共同实现了一个功能强大且可扩展的对话系统。

### 1.1. 树状对话历史 (Tree-based Conversation History)

与传统的线性对话列表不同，本模块的对话历史是一个**树形结构**。

- **基本单位**: 每一条消息都是一个 `ChatMessageNode` 对象。
- **树形关系**: 每个节点通过 `parentId` 和 `childrenIds` 属性建立父子关系。
- **核心优势**:
  - **非破坏性操作**: 重新生成 (Regenerate) 或编辑 (Edit) 不会覆盖旧消息，而是会创建新的兄弟节点或子节点，形成新的**分支 (Branch)**。
  - **多路径探索**: 用户可以轻松地在不同的对话分支之间切换，探索和比较模型的不同回答。
  - **完整的上下文追溯**: 保证了任何对话路径的上下文都是完整且可追溯的。
- **分支记忆**: 系统会通过 `lastSelectedChildId` 属性记住用户在每个父节点上的最后选择，当返回父分支时，会自动导航到用户上次查看的路径。

详见 [`conversation-tree-and-branching.md`](./docs/architecture/conversation-tree-and-branching.md) 与 [`branch-operations.md`](./docs/architecture/branch-operations.md)。

```mermaid
graph TD
    Root[根节点 System]

    Root --> U1[用户: 解释量子纠缠]
    U1 --> A1a[助手: 回答版本A<br/>经典物理角度]
    U1 --> A1b[助手: 回答版本B<br/>量子力学角度]

    A1a --> U2a[用户: 继续深入]
    U2a --> A2a[助手: 详细解释A]

    A1b --> U2b[用户: 举个例子]
    U2b --> A2b1[助手: EPR实验]
    U2b --> A2b2[助手: 贝尔不等式]

    style Root fill:#4a6fa5,color:#fff
    style U1 fill:#9a8a5a,color:#fff
    style U2a fill:#9a8a5a,color:#fff
    style U2b fill:#9a8a5a,color:#fff
    style A1a fill:#5a9a7a,color:#fff
    style A1b fill:#5a9a7a,color:#fff
    style A2a fill:#5a9a7a,color:#fff
    style A2b1 fill:#5a9a7a,color:#fff
    style A2b2 fill:#5a9a7a,color:#fff

    classDef activeLeaf stroke:#ff8787,stroke-width:3px
    class A2a activeLeaf
```

### 1.2. 会话与收藏夹 (ChatSessionIndex / ChatSessionDetail / Favorites)

会话由共享 Bun 的 SQLite 仓储接受并持久化，前端采用**索引／详情投影**（详见 [`data-persistence.md`](./docs/architecture/data-persistence.md)），在类型层面由两个独立结构构成：

- **`ChatSessionIndex`（轻量索引）**: 仅包含会话的元信息，用于侧边栏列表的快速渲染，由仓储独立 `session_headers` 表的 `index_json` 返回；索引更新与大正文分行写入。会话列表的相对时间、时间筛选和默认排序采用 `lastUserMessageAt`，尚未发言时使用创建时间；排队中的用户消息按发送时间临时参与排序。运行标识取自后台生成任务，标题生成单独显示扫光效果。
- **`ChatSessionDetail`（完整数据）**: 包含完整的消息树与运行时状态，按需异步加载，由仓储的 `document_json` 按需返回。
- **`ChatSessionDraft`（虚拟新会话）**: 点击新建后在内存中复用索引与详情结构，开场白、输入草稿和跨窗口状态均可正常工作；首条消息进入发送流程时提升为正式会话并提交内容、派生索引及回执的同一事务。历史版本已经持久化的空会话保持原状，由用户通过现有清理入口管理。

索引层内置**收藏夹功能**：

- **高性能索引级操作**: 收藏状态变更（标记收藏、移入收藏夹）走版本化元数据命令，后台保留当前消息树并同步更新内容与索引。`ChatSessionIndex` 包含 `isFavorite` 和 `favoriteFolderId` 字段，收藏夹元数据和独立版本存储在仓储 metadata 中。
- **会话标题**：手动命名向后台提交会话版本和窗口当前分支，随时可用；完整对话轮数仅用于自动命名。回复完成并释放队列后，后台独立请求标题；返回时核对原会话、分支节点和名称，只更新最新索引中的标题。后台与自动命名共用模型、提示词和去重状态；当前分支缺少消息正文、模型返回无效标题等失败会显示具体原因。生成期间会话已被编辑时，保留已保存的改动。
- **分类整理**: 支持创建、重命名、删除收藏夹文件夹，以及将会话在文件夹之间拖拽移动。
- **拖拽排序**: 收藏夹文件夹本身支持通过 `vue-draggable-next` 拖拽排序，排序结果经后台收藏夹命令接受。
- **筛选联动**: `FilterPanel` 提供"收藏状态"筛选器（全部/仅收藏/未收藏），与搜索和排序功能协同工作。
- **跨窗口同步**: 收藏状态变更通过同步机制实时同步到分离窗口，保持多窗口一致性。

#### 1.2.1. 多会话架构与子管理器 (Multi-Session Sub-Managers)

系统采用多会话架构，支持多窗口 UI 并发操作与后台会话独立执行。核心状态管理（`llmChatStore`）采用职责聚合的设计模式，将复杂的会话控制委托给一组专职的子管理器（`sessionAccess`、`sessionRuntime`、`sessionHistory`、`sessionGeneration`、`sessionLifecycle`），并实现了会话级输入草稿隔离、生成状态只读化以及发送链路与 UI 状态的完全解耦。

- **发送与排队**：窗口在点击时固定会话、阅读位置和当前分支的编辑状态。后台从最新会话受理输入，阅读末尾跟随唯一的后续消息，显式选中的历史位置保持原位。同一分支按依赖排队，其他分支可并行生成。历史编辑或分叉导致发送位置需要确认时，窗口同步后台快照并保留草稿和附件。同步复用生成观察流程，文件导入和重置历史仅由各自的显式操作触发。
- **[会话提及与回读](./docs/Plan/session-mentions-investigation.md)**　输入框和历史编辑共用正文标记及来源绑定。发送或排队时由所属工作区解析阅读位置，后台核对来源、固定分支终点。合并输入按整批选择可用工具。智能体的 `branchHistory` 控制当前会话各分支回读，用户提及的外部路径按本轮选择直接查阅。
- **等待反馈与队列编辑**：上下文准备期间，输入区展示当前分支的准备状态；VCP 记忆桥实际调用期间显示召回提示，状态随生成读取投影，结束后清除。排队区展示附件预览；“撤回修改”在后台移出成功后，将原始输入、附件和文本材料合并回所属会话草稿并保留现有输入；“删除”直接移除。新排队项保存宏展开前的输入，旧项沿已保存正文恢复。
- **原生工具参数预览**：每次生成按助手节点和 provider 调用索引合并参数。`chat.readGeneration` 返回从首片段开始的全文，长度按 UTF-16 码元计算。正文版本相同时，窗口也会接收参数变化；后接入的窗口从当前快照开始。Google 路径式预览同时传递原始展示串和解码后的字段。通用预览限制视窗高度，支持回看、选取和逐项复制原始参数。审批、执行、回放使用 provider 的最终参数。
- **原生记录卡**：`shared/chat/tool-display.ts` 按注册的 `toolId + methodName` 识别 DailyNote 的创建、更新和思绪的写入、修改。普通布局由 `ChatMessage` 承载；紧凑布局由 `projectMessageProcesses` 在调用所在的位置插入独立阅读行，源消息定位仍指向工具诊断。两种布局共用 `NativeRecordCards`。助手请求保存 `previewIndex`，与工具子节点一起发布；窗口按这个索引延续原卡，再用 `requestId` 匹配选中分支的回执。编辑后的草稿和旧回执分别展示，保存状态取决于业务结果与 `dryRun`。中断时仅在当前窗口保留本轮已收到的记录片段。[实测与截图](./docs/Plan/record-stream.md#四实施与验收记录)
- **工具与记录展示**：[展示策略](../../shared/chat/tool-display.ts) 只读取稳定的工具 ID 和方法名。`uiPreferences.toolDisplay` 是全局偏好，智能体 `toolDisplay` 只保存覆盖。缺省为普通详情收起、独立记录展开、失败显示错误摘要。旧 `defaultToolCallCollapsed` 仅迁移到 `tool`。工具声明以方法为单位提供展示种类和推荐值，历史显示可离线解析。命中顺序为当前卡手动选择、方法、工具、智能体分类、全局分类、方法推荐、产品缺省；普通方法跳过 `writing`。审批与工具执行仍读取各自配置。
- **阅读状态与截图**：`useMessageReadingState` 以当前消息列表为作用域，保存显式开合、卡内位置和供截图使用的选择快照。批次、调用详情、原始参数、阅读卡各有自己的键；默认展开和阅读记录均不会撑开整轮。`writing` 从落笔持续到待审批、待执行和执行中，正常结束和重开历史默认收起。主动打开或上翻的卡片保持展开，切换会话后按偏好恢复。VCP 日记和旧日记围栏由原富文本区域承载，工具回执依然可以单独收起。分享截图沿用同一分组投影，支持维持现状、跟随配置和强制开合。
- **原生工具历史**：助手请求和回执分别保留函数身份与执行参数。编辑沿用会话树历史，回放逐项核对调用与回执，参数变化时按各自来源投影成文本。在「重新解析工具」中选择调用后，后台沿用当前目录和审批，在新分支执行所选调用。原生补答使用已有回执。过程详情保留原始参数、复制、编辑、重跑和执行结果。[实施记录](./docs/Plan/native-tool-history-edit-reparse.md)
- **观察与停止**：切换窗口后可重新订阅已受理的生成；主动停止走生成取消命令。工具请求、回复和终态由后台写回，窗口据此更新消息树。

详见 [`data-persistence.md`](./docs/architecture/data-persistence.md) 第 3 节与 [`key-types.md`](./docs/architecture/key-types.md)。

### 1.3. 智能体 (ChatAgent)

`ChatAgent` 是带独立 ID 和保存版本的角色配置。大厅负责编辑，Bun 的角色仓储保存，聊天后台读取配置来生成回复。

- **配置集合**: 整合了 LLM Profile、模型 ID、预设消息串和模型参数。
- **与会话解耦**: 会话与智能体松散耦合。会话索引用 `displayAgentId` 记录当前展示智能体；每条助手消息的元数据记录生成它时所使用的智能体信息（含 `modelIcon` 模型图标快照），以便重试、上下文分析和历史回放使用原配置。模型图标读取当前渠道与模型配置的 `model.icon`，配置缺失时回退到 `modelIcon` 快照。
- **分类与标签**: 支持 `category` 分类系统与 `tags` 标签并行，用于多层次的筛选和管理。
- **私有资产绑定**: 智能体可以携带专属的媒体资产（表情包、背景音乐等），生命周期与智能体完全绑定，详见 [`agent-assets.md`](./docs/architecture/agent-assets.md)。
- **预设消息多模态附件**: 预设消息支持引用智能体资产作为多模态附件（图片、音频、视频等），通过 `PresetAttachmentRef` 声明附件引用关系，在发送时由 `preset-attachment-resolver` 解析为管道附件。编辑器由 `agent-manager` 的 [`PresetAttachmentPicker`](../agent-manager/components/editors/PresetAttachmentPicker.vue)、`PresetMessageEditor`、`MacroSelector` / `VariableSelector` / `RecallPlaceholderEditor` 组成；Knowledge 目录通过宏选择器插入 `{{knowledge_list}}`。导入导出会检测悬空附件引用，Token 计算器可按附件类型估算消耗。
- **思考规则、自定义样式、交互偏好**: 通过 `llmThinkRules` / `richTextStyleOptions` / `interactionConfig` 等字段实现高度定制化。

完整字段定义位于 [`shared/agents/types.ts`](../../shared/agents/types.ts)，聊天与 Agent 工作台直接引用共享契约。

#### 1.3.1. 跨工具职责边界

| 职责                                                                | 所属模块                                 | 说明                                                                                                                   |
| ------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 角色类型与持久化 | [共享类型](../../shared/agents/types.ts)与 [AgentRepository](../../backend/agents/repository.ts) | 后台持有版本和完整配置；大厅与侧栏共用窗口编辑投影，提交保存命令。 |
| 从大厅开聊、切换角色 | `agent-manager` 与 `llm-chat` 窗口 | 大厅设置当前角色并打开聊天；会话界面处理阅读选择和可替换的开场白。 |
| 执行角色配置 | [聊天生成后台](../../backend/chat/generation-runtime.ts) | 发送时解析会话与保存态角色；模型调用、工具循环与回复写回由后台执行。复制、导入导出和私有资源的执行入口见[角色架构](../agent-manager/ARCHITECTURE.md)。 |

### 1.4. 用户档案 (UserProfile)

用户档案是一个可复用的用户身份描述，用于在对话中插入用户的背景信息、角色设定等。管理界面位于平级工具 [`user-profile-manager`](../user-profile-manager/)，`llm-chat` 只负责解析并消费当前对话的有效档案。

- **全局与智能体级别**: 后台用户档案仓储保存 `globalProfileId`；智能体可通过 `userProfileId` 绑定专属档案。有效档案优先级固定为 **Agent 绑定档案 > 全局默认档案**。
- **灵活插入**: 通过预设消息中的 `user_profile` 占位符，可以精确控制档案内容的插入位置。
- **扩展配置**: 档案除身份正文和头像外，还可携带富文本样式、正则规则、世界书和快捷操作集关联。
- **历史稳定性**: 创建用户消息时会把有效档案的 ID、名称、显示名和头像写入消息元数据快照，避免后续切换或修改档案导致历史消息身份展示漂移。

#### 1.4.1. 跨工具职责边界

| 职责                                                       | 所属模块                                      | 说明                                                                                                                                              |
| ---------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 档案编辑与保存 | `user-profile-manager` 窗口与 [UserProfileRepository](../../backend/user-profiles/repository.ts) | 表单编辑配置、选择头像，后台仓储接受档案及全局选择。 |
| 有效档案解析 | 窗口预览与后台请求分别读取 | 编辑界面用 `getEffectiveProfile`；后台通过 `userProfiles.resolve` 读取已保存的角色绑定，无有效绑定时回退到全局档案。 |
| 上下文注入和关联能力                                       | `llm-chat`                                    | 有效档案进入 `PipelineContext`，参与宏、预设锚点、正则、世界书、快捷操作和开场白处理。                                                            |
| 历史展示与跨窗口同步                                       | `llm-chat`                                    | 用户消息保存档案元数据快照；`useLlmChatSync` 同步档案列表和 `globalProfileId` 给聊天分离窗口。                                                    |
| 聊天内就地编辑                                             | `user-profile-manager` 组件 + `llm-chat` 入口 | `ChatArea` 复用 [`EditUserProfileDialog`](../user-profile-manager/components/user-profile/EditUserProfileDialog.vue)，保存仍通过档案 Store 完成。 |

完整字段定义位于 [`shared/user-profiles/types.ts`](../../shared/user-profiles/types.ts)。聊天和档案工作台共用该定义，界面编辑仍通过档案客户端提交。

### 1.5. 附件系统与管道附件抽象层 (Attachments & PipelineAttachment)

附件系统允许用户在消息中添加文件，实现多模态对话。真实文件基于统一的 Asset 管理系统进行存储和去重，支持图片、视频、音频、文本和文档。消息内文本附件通过 `virtualAttachments` 保存可编辑的标题与全文，草稿和会话消息分别持有独立快照。

跨工具通过 `addContentToInput()` 发送内容时，与粘贴入口共用 `useChatInputSettings()` 的长文本转换开关和字符阈值（默认 3000 字符）。转换以格式化后的完整内容为准，保留原有正文，附件按 append / prepend 顺序加入当前草稿；超过单份 16 MiB 或已达 100 份附件时回到正文并提示。粘贴入口沿用原有的大体积确认交互，跨工具入口保持同步返回。

为保持管道内部逻辑的清晰与独立，系统使用**管道附件抽象层**：

- **`PipelineAttachment` 类型**: 管道内部使用轻量级 `PipelineAttachment` 类型表示附件，独立于全局 `Asset` 类型，管道逻辑不直接依赖资产管理系统。
- **统一二进制读取**: 生产后台上下文、Token 统计、消息字数和 Markdown 导出的附件读取使用 `NodeContextAttachments`，按作用域保存字节快照并复检路径规则。字数／导出通过 `chat.readAttachmentText` 提交资产 ID，后台查询元数据并读取文本、Office 与已保存转写；字数只返回 Unicode 字符数，正文及虚拟材料在窗口即时计数。
- **多源转换**: 提供 `fromAsset` / `toPipelineAttachment` 转换函数，实现 Asset 与 PipelineAttachment 之间的双向转换。

详见 [`attachment-system.md`](./docs/architecture/attachment-system.md)

### 1.6. 上下文分析器 (Context Analyzer)

上下文分析器是一个强大的调试和优化工具，用于可视化和分析任意消息节点的完整 LLM 请求上下文。

- **完整上下文预览**: 重建指定消息节点实际发送给 LLM 时的完整请求上下文。
- **分析进度**：后台按实际执行顺序通过 `chat-context://progress` 发送当前步骤，逐条统计时显示消息序号和总数。分析器按 `requestId` 接收进度，关闭弹窗或切换目标时取消旧请求。输入框的自动 Token 统计独立运行。
- **智能体推断**：查看用户消息时，从当前分支紧随其后的助手回复读取智能体、渠道和模型，历史仍截止到所选用户消息。输入框预览的草稿和附件只用于本次查看，关闭分析器时清除预览副本。
- **多维度展示**: 提供结构化视图、原始请求视图和内容分析图表。结构化视图按管道来源元数据展示预设、历史、记忆召回与运行环境等注入来源；合并消息保留各组成来源，来源信息与预览详情匹配独立。消息头从展开前模板标记时间、随机值、会话变量等动态宏，并兼容 VCP 的时间占位符；合并消息汇总各原始模板，诊断扫描保持只读。
- **结构化视图**：顶部展示智能体、用户档案、模型与配置文件，输入概览列出总用量、消息小计、文本与附件估算、分词器。来源占比条与内容分析共用分组和配色，以正值之和计算比例，后处理减少量单列；悬停可看精确用量，点击进入内容分析。消息标签和正文按 `finalMessages` 从 1 开始编号，筛选多个角色时保留原序号。搜索在当前筛选范围内标记匹配消息，保留前后文。每组原生工具交互占一个 TOOL 位置，调用与各条回执在请求预览中展开。按用户角色发送的工具结果同时匹配用户和工具筛选，合并消息只显示一次。
- **实发变化归因**：轨迹摘要和详细对比按实际消息顺序定位第一处差异，再按来源身份、出现次序和宏输出对照。VCP 纯文本含单个可唯一定位的本地时间宏时，快照额外保存宏前后两段正文的联合摘要。即使预览已截断，仍能区分仅时间变化和正文同时变化。缺少摘要时只报告已知的宏变化。本轮指令随工具续轮移入消息列表时，用来源与正文摘要核对位置，和单纯追加区分。服务端缓存读取量取自上游用量。
- **内容占比**: 内容分析使用 DOM 矩形树图，按预设、世界书、原生工具声明、历史和后处理分组，支持 Token／字符切换、键盘聚焦与折叠精确统计。各类来源仅在逐项计数完整且与分组总量一致时细分，历史按单条消息展示，工具按方法展示；详细统计独立保留全部明细，可展开分类与单项正文、参数及附件计数。小明细按可用面积合并成“其他 N 项”，提示保留成员数值。布局以 64×40 为最小尺寸目标调整显示权重，并在图下注明小项放大；数值和占比保留真实统计。后处理负增量在统计表与图下注明减少量，面积按正向构成计算。布局跟随容器尺寸和当前预览数据更新，配色使用主题变量。
- **工具投递**: 结构化视图的本轮工具区默认整体收起，标题汇总工具数、方法数与用量；展开后按工具身份分组，各组独立折叠方法列表并汇总计数，支持搜索、批量展开／收起和逐项说明、参数与计数。原生声明按与发送预算相同的标准化 JSON 单独估算 Token，计入输入框统计与分析器总数、字符数和占比。完整预览额外计算各方法 JSON 的本地分词量，通过最大余数法将整体估算分配至方法，包含声明封装与分词边界差额；字符数将逗号与方括号计入方法明细。`nativeToolDetails` 额外携带工具 ID、工具名和方法名，按函数名称关联声明；这些展示元数据独立于发送给供应商的声明 JSON。旧预览按声明首行的工具标签分组。各项相加等于工具总数；轻量统计预览沿用单次整体计数。文本协议说明继续随消息计数，协议转换开销以服务端实际用量为准。智能体工具配置页使用共用声明构建器预览当前草稿，显示已启用方法，并直接提供模块与方法说明编辑。
- **图片尺寸**: 附件分析展示原图与本次携带图片的像素尺寸、文件大小；携带尺寸读取模型约束缩放和用户压缩后的实际输出，长图切片按发送顺序逐张列出。处理结果保存在管道附件的 `imageAnalysis`，资产库原始元数据保持原样。

新会话在首次发送前保留为本地草稿。上下文预览与 Token 统计显式携带当前草稿快照，后台校验后沿用同一上下文管道；预览保持草稿状态，历史列表在实际发送后再收录会话。已保存会话继续按 ID 和版本读取后台记录，同 ID 的已保存记录优先。

上下文预览与 Token 统计的窗口观察可及时取消；请求身份和执行资源保留到实际工作收尾。管道作用域持有宏、Recall、附件、图片与 PDF 的排空回执，后台关闭先排空作用域，再释放共享图像／PDF 服务和 Token 引擎。分词器注册表读取、资产解压和冷加载归应用级 Token 所有者，同一快照的其他请求可继续共享加载；配置恢复同时检查该所有者的在途工作。宏的工具上下文提供者沿用工具注册表租约，服务停用及退出由原所有者排空。

### 1.7. 宏系统 (Macro System)

宏系统是一个强大的动态内容生成引擎，它允许在智能体的预设消息、用户输入等任何地方嵌入可执行的占位符。详细的宏定义与用法请参考 [`MACRO.md`](./macro-engine/MACRO.md)。

- **三阶段执行管道**: `PRE_PROCESS` → `SUBSTITUTE` → `POST_PROCESS`。
- **9 大类内置宏**: `core` / `datetime` / `variables` / `functions` / `system` / `assets` / `tools` / `knowledge` / `cssVariables`。

### 1.8. 撤销/重做系统 (Undo/Redo System)

为了提供类似文本编辑器的流畅体验，系统实现了会话级别的撤销/重做功能，采用**快照 + 增量**的混合存储策略，由 Bun 仓储接受编辑、删除、复制分支、节点移动和分支嫁接等命令。窗口内的阅读分支独立保存。

- **UI 呈现限制**: 撤销/重做操作面板仅在**节点视图（树状对话图）**中提供，线性视图中不展示该操作面板。

详见 [`undo-redo-system.md`](./docs/architecture/undo-redo-system.md)。

### 1.9. SillyTavern 兼容性

为了利用社区丰富的角色资源，系统实现了对部分 SillyTavern 格式配置的导入兼容，支持解析 V2/V3 格式的角色卡（.json/.png）和预设文件（`prompt_order` → `injectionStrategy` 映射）。

详见 [`sillytavern-compatibility.md`](./docs/architecture/sillytavern-compatibility.md)。

### 1.10. 虚拟时间线 (Virtual Timeline)

为沉浸式角色扮演（RP）提供独立于现实世界的时间维度。

- **双时钟系统**: 每个智能体可以拥有独立的虚拟时钟。
- **流速控制**: 支持设定虚拟时间相对于现实时间的流速（例如：现实1小时 = 游戏内1天）。
- **宏集成**: 系统的时间宏（如 `{{date}}`, `{{time}}`）会自动感知当前的虚拟时间配置，输出虚拟世界的时间。

### 1.11. 模型参数配置系统 (Model Parameter System)

为了应对日益复杂的模型能力差异，系统构建了一套分层、动态且高度可扩展的参数配置引擎，实现了从基础采样、结构化输出、原生工具调用到多模态输出、思考能力、上下文后处理等全方位控制。

详见 [`model-parameter-system.md`](./docs/architecture/model-parameter-system.md)。

#### 1.11.1. 推理状态精确回放与空回复诊断 (Reasoning Artifacts & Diagnostics)

系统支持针对 DeepSeek、Gemini 和 OpenAI Responses 等提供商专属推理状态的精确回放机制（`LlmReasoningArtifact`），实现数据与展示的分离。同时，针对 API 响应成功但无可见文本的异常场景，集成空回复诊断系统（`emptyResponseDiagnostics`），通过启发式扫描检测隐藏文本并在消息元数据中进行友好展示。

工具结果之后的空白或只有思考回复由后台编排器有限重试，复用 `requestSettings.maxRetries` 和等待策略，与网络重试共用按工具批次归属的额度。新的完整 VCP 批次计入工具轮次上限，达到上限后保存回执与手动补答入口。VCP 按协议观察完整回执，展示拆分开关只影响气泡；补答通过来源节点与正文截止位置重建历史，保留托管调用 ID 与回执。`metadata.toolReplyRecovery` 保存行内状态和手动补答来源，`retryToolReply` 命令由后台解析来源并建立回复分支。回复节点的 `metadata.toolReplySource` 保存该分支的回执边界，后续聊天、重新生成与上下文预览共用此边界；原始回复继续保留。部分正文、输出额度耗尽、过滤与状态不明保留现场，VCP 主动交接按原语义结束。设置提供“自动重试／仅提醒”。

行内“重新回复”和“继续回复”沿用输入框当前临时模型，与消息工具栏共用临时模型载荷解析；“更换模型”使用本次弹窗确认的模型，取消选择保留当前状态。

详见[工具后回复恢复方案](./docs/Plan/tool-followup-recovery-investigation.md)与 [`model-parameter-system.md`](./docs/architecture/model-parameter-system.md) 第 4、5 节。

### 1.12. Recall 思绪召回

系统集成了一套面向完整语义条目的 Recall 能力（非文档分片），运行实现位于 `src/tools/recall/` 与 `src-tauri/src/recall/`。Agent 通过 `recallConfig` / `recallSettings` 配置 binding 与召回默认值，旧结构化字段只在版本化迁移时读取。

- **占位符语法**: `【recall::collection=<collection-id>::preset=comprehensive::limit=8::min-score=0.35::when=always】`；参数使用严格命名协议，目标只接受 Agent 已启用 binding 的稳定 ID。`profile` 仅作为 legacy 输入映射到预设。
- **扫描范围**: 仅扫描 `sourceType !== 'session_history'` 的消息（预设、深度/锚点注入等），**对话历史不参与被动召回**——历史中的主动检索请走工具调用，定位则交给深度注入的预设。
- **激活模式**:
  - `always`：每个用户回合都激活。
  - `gate` 以本轮用户输入为终点，扫描最近 `gateScanDepth` 条历史，命中任一关键词才激活。标签为空时暂停。
  - `turn` 按有效历史中的真实用户输入计数取模。新绑定的间隔为 1，缺失或无效的旧间隔也按 1 处理。
  - `static` 按 `entries` 加载指定的已启用条目，`when=static::entries=all` 加载目标集合全部已启用条目。空范围暂停。静态加载跳过检索预设、条数、分数和召回字数限制。
- 手动宏与自动召回通过 `buildRecallBindingPlaceholder` 解析绑定。切换模式后，只有匹配当前模式的参数参与生成。关闭思绪时清除预设中的有效占位符，保留历史消息原文。
- **回合复用**：桌面端 Recall 和本地桥接的 VCP 记忆共用[回合识别和缓存规则](docs/architecture/context-pipeline.md#44-recall-处理器与-knowledge-目录宏)。同一用户输入下的工具续轮、补答和助手分支优先复用召回结果。新消息和已生效的插话开启下一回合。
- **自动注入 (Auto Inject)**: 启用思绪后，处理器按本轮生效的占位符补齐尚未引用的已启用集合，沿用各自的触发条件和检索配置。默认位置由 `autoInjectPosition` 指定（`context_head` 或 `before_last_user`）。无名 `【recall】` 接管全部集合，`{{recall_list}}` 只展示目录。开启自动上下文动静分离后，自动召回块固定在本轮真实用户消息之前。
- **召回预设**: 产品配置使用 `algorithmic` / `comprehensive`。前者离线可用且不生成查询向量；后者融合关键词、内容向量、标签和关联信号。底层 engine ID 仅保留给迁移和 Playground 调试。
- **向量空间融合查询**: 主查询取最后一条会话 user 消息，次查询取该消息之前最近的非空 assistant 回复。`comprehensive` 由检索 Runner 分别 embed 两者并按默认 `0.7 / 0.3` 融合成一个请求级 bundle；无 AI 历史时退化为单查询。`algorithmic` 不解析模型或生成向量。user 侧文本先经查询预处理管线（Markdown/HTML/占位符清洗 → `Intl.Segmenter` 分词 → 停用词过滤 → Tag 池 n-gram 匹配）。
- **后端 LRU 检索缓存**: 检索结果缓存位于 Rust Recall 后端（`src-tauri/src/recall/commands/retrieval_cache.rs` 的 `recall_retrieval_cache_*` 系列命令），**全局共享**；缓存键由规范化后的主/次查询、`recallIds`、标签、融合权重、数量、阈值、预设、编译配置哈希、Embedding 身份和算法版本计算 SHA-256，任一参数变化都会形成不同缓存项。Embedding 向量缓存由 `vectorCacheManager` 独立管理。
- **结果约束**: 召回后按 `maxRecallChars` 累加截断（超出则丢弃后续），按 `resultTemplate` 渲染为最终注入文本，空结果回退到 `emptyText`。

### 1.13. 搜索系统 (Search System)

`useLlmSearch` 通过 `chat.search` 消费 Bun 权威仓储搜索，Tauri 与 Electron 共用匹配和高亮规则。后台渐进发布结果与进度，直接 RPC 回应提供最终结果快照。支持 `agent` / `session` / `all` 三种范围和 `exact` / `and` / `or` 三种匹配模式。

- **请求作用域**：`chat.cancelSearch` 按独立请求身份取消并等待读取收尾；窗口按请求及运行序号过滤事件，多个窗口与消费者互相隔离。后台限制并发与时长，宿主退出时排空搜索。
- **结果控制**：达到配置数量或 24 MiB 结果体积上限后停止扫描，最终快照对账渐进事件；组合预设按当前选择检索，两端高亮区间统一为 UTF-16。

详见 [`search-system.md`](./docs/architecture/search-system.md)。

### 1.14. 翻译系统 (Translation System)

为了打破语言障碍，系统集成了原生的多语言翻译能力，支持消息内容和用户输入的一键翻译。

- **双向翻译**: 输入翻译 + 消息翻译。
- **智能保护**: 翻译过程中会自动识别并保护 XML 标签（如 `<think>...</think>`）。
- **显示模式**: 原文 / 译文 / 双语对照。
- **独立配置**: 翻译功能拥有独立的模型配置、提示词模板和目标语言设置。

### 1.15. 上下文压缩 (Context Compression)

随着对话长度的增加，上下文窗口限制和 Token 成本成为主要瓶颈。上下文压缩系统通过智能摘要技术解决这一问题。

- **非破坏性压缩**: 压缩操作会生成一个新的**压缩节点**，包含 LLM 生成的摘要，并隐藏被压缩的原始消息节点。
- **触发机制**: 由 `triggerMode`（`token` / `count` / `both`）与 `autoTrigger` 两个维度共同决定。
- **范围计数**: 支持按消息条数或用户回合计数；用户回合包含该用户消息后的助手回复与工具结果，统一适用于原生工具调用和 VCP 拆分消息。保护区与单次压缩量使用所选单位，两种方式分别记忆数量设置。
- **消息边界压缩**: 消息菜单可将当前分支中截至所选消息的可见普通消息合并为摘要，作为手动范围压缩使用。
- **Agent 主动交接**: AIO 本地原生与文本工具循环在启用压缩后提供 `context_compact(handoff)`；交接直接由当前生成所有者保存，覆盖到独占控制调用结束，再用摘要继续任务。自动提醒与容量交接通过 `autoTrigger` 控制。
- **可逆性**: 原始消息节点并未被删除，用户可以随时展开查看或回滚。

详见 [`context-compression.md`](./docs/architecture/context-compression.md)。

### 1.16. 消息数据编辑器 (Message Data Editor)

为高级用户和开发者提供了一个强大的调试工具，允许直接查看和修改任意消息节点的底层 JSON 数据结构。基于 Monaco 引擎，支持 JSON 语法校验、核心字段保护、专属撤销标签等。

详见 [`message-data-editor.md`](./docs/architecture/message-data-editor.md)。

### 1.17. 智能体资产 (Agent Assets)

为了增强智能体的表现力和沉浸感，系统支持智能体携带专属的私有媒体资产。

- **私有化存储**: 资产存储在智能体的专属目录下（`assets/`），确保数据的自包含性。
- **引用协议**：`agent-asset://self/{group}/{id}` 支持 HTML / Markdown 行内渲染。`metadata.assetBindings` 记录正文地址对应的作者和 `entryId`，分支、编辑历史和导出共用。回放与阅读版导出优先查绑定，未命中时按[正文地址与名称](./docs/architecture/agent-assets.md#32-路径解析流程)在同一角色的可读素材中查找。
- **资产分组**: 支持自定义分组（如 `stickers`, `bgm`, `scenes`）。
- **宏集成**: 通过 `{{assets}}` 宏向 LLM 注入可用资产列表及引用格式说明。

详见 [`agent-assets.md`](./docs/architecture/agent-assets.md) 与 [`asset-macro-examples.md`](./docs/architecture/asset-macro-examples.md)。

### 1.18. 快捷操作与斜杠指令系统 (Quick Actions & Slash Commands)

快捷操作与斜杠指令系统允许用户在输入框中高效唤起动作模板、宏以及系统控制指令。

- **类世界书管理**: 采用多级关联机制（全局、智能体、用户档案），支持按组管理。
- **模板化注入**: 支持 `{{input}}` 占位符，可将输入框选中的内容（或全文）包装进特定的 HTML 标签或指令中。
- **自动发送**: 支持配置点击后立即发送，提升操作效率。
- **共享保存态**: 快捷操作组、顺序和版本由后台快捷操作仓储持有，窗口通过 `quickActions.read/mutate` 与无载荷变更通知维护投影，编辑草稿固定自身版本。
- **导入导出任务**: `quick-action-transfers` 持有 AIO／酒馆 JSON 导入、保存态 JSON／ZIP 导出；窗口只适配输入和选择路径。导出提交组标识及预期版本，复用原子文件发布与恢复日志；接受后的工作跨窗口刷新继续，可在工具任务查看进度和取消。导入限制 8 MiB，导出限制 64 MiB，ZIP 同名成员自动分配后缀。
- **斜杠指令引擎 (`Slash Commands`)**:
  - 输入框键入 `/` 触发命令自动补全面板（支持 CodeMirror 6 与原生 textarea 双编辑器）。
  - 内置命令（`/clear` 清空会话、`/export` 导出会话、`/compact` 压缩上下文、`/settings` 打开设置等）与快捷操作（Quick Actions）动态聚合。
  - 支持快捷指令执行与参数分发，与现有宏引擎（Macro System）无缝协同。

#### 输入工具栏布局

- 用户偏好保存于 `ChatSettings.uiPreferences.inputToolbar`，统一记录底部系统操作的常驻 ID 顺序、右侧状态项的显示顺序和快捷按钮按组分行偏好。
- `inputToolbarActions.ts` 统一操作描述与可用条件，常驻按钮和更多菜单使用同一执行入口。发送、停止和更多入口保持直接可达；宽度不足时按顺序临时收纳末尾操作。
- `src/shared/chat/input-toolbar.ts` 提供简洁、均衡和完整三档预设、旧配置兼容及分区解析。全新配置采用简洁布局；旧配置缺失布局字段时沿用原入口与快捷操作平铺。未知 ID 保留配置并跳过渲染。
- 快捷操作栏独立展示全局、Agent 和 User Profile 关联的操作组，单项 `isEnabled !== false` 控制“操作区可见”，`groupQuickActionsBySet` 控制按组分行。显式关联的组沿用原显示语义，执行复用现有模板处理逻辑。旧布局中的 `quickActions` 字段在规范化时清理。
- 自定义工具栏排序复用 `VueDraggableNext` 的模拟拖拽，使用独立手柄，兼容开启原生文件拖放的 Tauri 窗口；筛选排序保留隐藏项和未知 ID 的位置。
- 自定义工具栏分为左侧操作、右侧状态和快捷操作。右侧支持续写模型、临时模型、画布状态、上下文 Token 和输入 Token 的独立显隐与排序；状态内容按运行条件出现，窄窗口中已开启的 Token 统计移入更多菜单。发送与停止固定在最右端。显示 Token 和快捷按钮分组从输入设置迁入布局编辑器，旧 `chat-input-settings` 偏好仅在新字段缺失时用于迁移。
- 编辑器挂载在 `LlmChat.vue`。分离输入窗通过 `open-toolbar-customizer` 动作在主窗口打开；布局通过 `saveInputToolbarLayout` 先持久化再发布，状态沿既有 ChatSettings 通道以完整快照同步，保证分离窗口初始同步后的数组显隐与排序更新一致。

#### 输入区上方面板插槽

- `MessageInput.vue` 在编辑器上方通过 `src/components/common/input-panel/InputPanelHost.vue` 承载当前功能面板。容器统一提供标题、摘要、标题操作插槽及放大、折叠、关闭控件。各面板通过 InputPanelHeader 将搜索与操作投放到标题区，窄时按容器宽度换行。公共 `InputPanelLayout.vue` 提供顶部常驻 `controls`、默认滚动内容与底部常驻 `footer` 插槽；Host 与动态业务组件复用该布局，折叠隐藏整块内容并保留状态。
- `src/composables/useInputPanel.ts` 通过组件树注入提供窗口内单面板状态：新功能替换当前组件，折叠保留当前组件状态，关闭清空插槽。再次点击已展开面板的入口时，按输入设置的 `panelRepeatClickAction` 折叠或关闭，默认关闭；点击已折叠面板始终展开。标题控件保持独立操作。偏好沿输入设置持久化，面板 UI 状态局限于当前输入容器，业务数据沿原存储和同步通道保存。
- 已接入输入设置、表情、宏变量、会话列表、工具设置、Knowledge 引用和画布管理。工具栏组件映射与画布胶囊共用控制器，常驻按钮和更多菜单使用同一执行入口；原气泡锚点及分散的面板可见性状态已移除。
- [表情目录](./components/materials/useStickerCatalog.ts)由当前输入工具栏持有，首次打开面板时读取。再次打开复用分组、图片路径和进行中的请求，最近使用按档案重新读取。切换角色、档案或固定分组时清除旧目录。收到素材库变更通知时，已打开的面板原位刷新，已关闭的面板等下次打开再读取。
- 内容组件复用既有业务更新及跨窗口动作。宏插入和会话选择完成后关闭并返回编辑器；全局输入设置保持，会话/Agent 切换关闭其他上下文相关面板。响应式 props 保持输入可用性和 VCP 渠道状态同步。
- 默认由容器滚动；虚拟会话列表与宏选择器通过 `scroll: "content"` 接管内部滚动，虚拟列表按总行高与可用空间的较小值分配视口。工具和 Knowledge 使用 `scroll: "layout"` 接管正文滚动，工具与资料库列表按可用宽度排列为多列。Knowledge 异步请求按实例和上下文隔离；会话面板释放搜索任务，清除操作同时使待执行的防抖查询失效。
- 常规正文上限为 360px，表情和命令沿用各自的限高。放大提高上限至 560px。主窗按视口、独立窗按当前位置下方的工作区限制高度，扣除标题、附件、工具栏及一行输入空间。编辑器沿用原来的拖拽高度设置。按钮关联内容区域并反映展开状态；关闭与 Escape 返回触发入口，窄窗口收纳后回到更多按钮。
- 六组内联面板根据实际内容参与分离窗口扩缩；短菜单和独立管理界面保留既有尺寸处理。面板限高使用屏幕可用空间，尺寸更新受屏幕工作区高度约束，更新期间的内容变化合并处理。

分离输入窗的面板替换、列表滚动和窗口扩缩仍待补界面验收记录，见[计划索引](./docs/Plan/README.md)。

### 1.19. 续写与补全功能 (Continue & Completion)

利用 LLM 的预测能力，系统提供了多场景的内容延续功能。

- **助手续写 (Assistant Continue)**: 按实际物理模型能力选择原生 Prefix / Prefill 或带末尾锚点的提示词接力。以已有正文作为跨模型接续依据，流式、完成和中断使用统一的接缝处理。「聊天设置 → 续写设置」支持续写方式、DeepSeek 思考覆盖、自定义提示词、末尾定位长度和开头去重，设置在请求开始时固定。
- **输入框补全 (Input Copilot)**: 在输入框内一键触发 AI 协助补全后续句子。
- **灵感接力**: 允许 AI 站在用户视角继续书写 User 消息的内容。

详见 [`continue-feature.md`](./docs/architecture/continue-feature.md)。

### 1.20. 导入、导出与迁移系统

确保用户数据的可流动性和系统的可维护性。

- **多格式支持**: 支持将会话、智能体、世界书、快捷操作导出为 JSON、Markdown 或 Zip 压缩包。
- **单会话完整备份 JSON**: 会话导出提供 `backup` 格式（`exportSessionAsBackupJson`，信封 `format: "aiohub-chat-session"` / `version` / `session.index` + `session.detail`），与阅读型 JSON 区分；完整打包节点树、关联附件引用、上下文参数快照及分支记忆；导入时严格校验信封版本与 `nodes` / `rootNodeId` / `activeLeafId` 的数据结构完整性，支持无损还原单会话。详见 [`composables-reference.md`](./docs/architecture/composables-reference.md) 第 9 节。
- **单会话导出**: `ExportSessionDialog` 提供 Markdown、TXT、JSON、备份 JSON 和 Raw 五种格式，由 `session-exports/preview` 按会话保存版本生成，最终保存交 `session-exports/save` 持久任务。后台冻结预览正文，保存时按预览标识和摘要发布同一份内容。复用原子文件发布及恢复日志，正文上限 64 MiB；完整备份始终保留整树和撤销历史，阅读型角色筛选重接保留节点。
- **窗口内容保存**: 截图在窗口渲染并编码 PNG，虚拟附件及正则预设在点击另存时固定编辑草稿。`backend-chat-output-client` 将字节写入专用同机暂存，`chat-outputs/save` 持久受理后持有输入并复用轻量原子文件发布；关闭或刷新窗口后任务继续，失败、取消和物理排空后释放输入。受理查询失败时保留暂存，确认未受理时由窗口清理，后台启动清扫遗留输入。`chat-outputs/diagnostics` 从会话仓储生成原有版本／条目结构，任务结果只保留路径与字节数。
- **分支导出**: `ExportBranchDialog` 只提交会话版本、目标消息、所选已保存 Agent 与导出选项，`branch-exports/preview` 生成 Markdown、TXT、JSON 或 Raw。共享排版位于 `shared/chat/branch-reading.ts`，保留压缩隐藏、角色与消息 ID 筛选、预设合并／独立、消息来源及附件文字替换。真实 Payload 在后台执行上下文管道，按角色筛选后的空结果保持为空。后台冻结预览正文，`branch-exports/save` 持久任务接管该正文；保存校验会话及所选 Agent 版本，复用原子发布与恢复日志。关闭预览取消旧请求，已接受保存保留内容；进程重启后通过任务回执读取结果，尚待导出的预览需刷新。
- **Markdown 导出预览**：会话和分支都把会话 ID、所选节点交给 `useMessageResources`。预览按聊天正文的方式展示 `workspace:` 图片，附件从所选节点和祖先解析。复制和保存保留原始引用。
- **消息选区**: 会话、分支和截图共用 `MessageRangePanel` 与 `useMessageSelection`。候选消息先按格式、内容和角色筛选，再从 1 编号。手选或调整范围后，导出通过 `options.nodeIds` 传递选中的消息 ID，后台沿原树或路径顺序取交集。旧调用的 `range` 仍按原路径截取。分支转长图时传递候选消息、角色与已选 ID；直接截图沿用当前消息及前一组的选区。
- **对话正文导出**: 会话和分支共用 `ExportOptionsPanel` 与 `shared/chat/reading-content.ts`。阅读导出用 `shared/chat/reading-steps.ts` 在原始范围内分组，与消息列表、树图共用 `message-steps.ts` 的静默判定、产物保护和工具摘要。会话以先序遍历分组，跨分叉、隐藏段、正文和异常切断，过滤后重接后继。`stepMode` 可逐条、折叠、仅摘要、整组省略；Markdown 窗口默认折叠，TXT 将折叠映射为摘要，未传参数仍逐条。折叠按原选项写入明细，摘要不序列化明细；上下文管道与结构化格式不应用分组。「仅对话正文」直接读取保存态的用户与助手发言，按需标注说话人，跳过预设、上下文管道、工具回执与附件转写。VCP 请求沿用 `scanVcpToolRequests` 识别完整调用，保留前后正文和代码示例。会话重接保留节点后给分叉编号。
- **共享阅读转换**: `shared/content-transform` 复用富文本同步解析器，供阅读导出、导航与节点卡片摘要、上下文及蒸馏序列化使用。Markdown 导出默认启用 `convertHtmlToMarkdown`；TXT 将混合内容提取为有段落、列表、表格和链接的文字。`shared/chat/reading-content.ts` 保持 reasoning 与正文顺序，附件说明在转换后加入。转换后的管道结果标为“处理后内容的阅读版”。导航及节点摘要先提取文字再截断，并复用各自的内容缓存。
- **会话批量备份任务**: `BatchManagerDialog` 只选择文件／路径、提交保存态会话引用与冲突策略并刷新投影，`session-transfers` 私有持久任务负责路径读取、解析、压缩和文件发布。导出固定全部所选会话的预期版本；导入整批校验后同事务保存，覆盖要求与窗口观察版本一致，保留／跳过策略由仓储处理。原生失效通知刷新其他窗口，已加载会话通过基线读取器保留本地编辑稿；接受后的工作跨窗口刷新继续，可在工具任务查看进度与取消。
- **共享备份编解码**: `shared/chat/session-backup.ts` 支持完整单会话信封、旧平铺 JSON 及带元数据 ZIP，保留未知字段、附件引用和撤销／重做历史。输入、输出与 ZIP 展开总量上限 64 MiB，最多 4096 个会话；ZIP 成员名按大小写不敏感规则避让。后台传输任务直接使用共享编解码器，负责预览、冲突处理和保存。
- **智能迁移**: [共享迁移逻辑](../../shared/agents/migration.ts) 负责处理不同版本间的配置结构差异，确保旧版 Agent 能够平滑升级到新架构。
- **资产打包**: 导出智能体时，会自动扫描并包含其引用的所有私有资产。

### 1.21. 工具调用系统 (Tool Calling System)

为了增强智能体的交互能力，系统实现了一套完整的工具调用流程。

- **审批模式**为手动、规则自动或不审批。三档都检查工具授权和底层禁止规则，具体见[审批仲裁](../../../docs/architecture/tool-approval-arbitration.md)。
- **执行控制**: 同轮普通请求一起送审，按请求顺序执行。`maxIterations` 限制工具调用轮数。
- **状态追踪**: 消息节点通过 `toolCallsRequested` 和 `toolCall` 元数据记录调用的参数、状态、耗时及结果。
- **VCP 协议支持**: 纯文本结构适用于所有能输出文本的模型，不挑 API 支持度。
- **角色兼容性**: 提供 `convertToolRoleToUser` 选项，将 `tool` 角色消息转换为 `user` 角色，以适配不支持原生工具角色的模型。

### 1.22. 技能系统集成 (Skill System Integration)

系统通过 `skill-manager` 模块提供对 Agent Skills 规范的支持，将外部 Skill 包作为一种特殊的工具能力注入到对话中。

- **渐进式披露 (Progressive Disclosure)**: 初始仅向 LLM 展示 Skill 的摘要，只有当模型决定调用该 Skill 时才返回完整指令。
- **工具桥接**: 共享后台的 `skill:system` 服务向工具循环提供通用技能操作，与管理工作台共用文件、配置和进程所有者。
- **`skill_read_file` 资源感知工具**: 模型可以通过通用工具按需读取 Skill 目录内的具体文档或代码。

详见 [`skill-integration.md`](./docs/architecture/skill-integration.md)。

### 1.23. 性能监控、Token 预估与重试控制

系统实时收集并展示 LLM 请求的关键性能指标，并在发送前提供精准的 Token 消耗预估与稳健的重试策略。

- **TTFT (Time to First Token)**: 从提交模型请求到收到首个输出 Token。消息中的 TTFT 和总耗时均在附件转写、上下文压缩与组装结束后起算。
- **TPS (Tokens Per Second)**: 计算生成过程中的平均速度。
- **Token 统计与输入预估**: 区分 `promptTokens` 和 `completionTokens`。输入框通过 `backendChatTokenClient` 调用共享 Bun 的 `ChatTokenRuntime`，提交原始草稿和资产身份；后台读取保存态 Agent、渠道、设置和资产元数据，复用 `prepareTokenInput` 装配文本／Office／转写及虚拟附件，再通过执行作用域的 Tokenizer 统计。返回值仅含数量和估算状态。请求有独立取消、并发上限和期限，草稿变化及作用域释放会停止旧观察，迟到结果按版本丢弃。新会话草稿省略临时会话身份，保持草稿编辑边界。
  - **切换模型**: 输入预估优先使用临时模型，其次使用当前智能体绑定，再从历史消息回退。普通草稿按注册表实际命中的分词器和估算状态复用计数；含宏或实体附件的草稿随模型或渠道更新，重新评估展开内容、转写与媒体成本。
  - **后台只读统计**: 当前文本、已保存转写和媒体元数据进入统计；长图尚待执行期分析时保留估算标记。消息节点重算与缺失元数据补齐通过 `chat.updateTokenMetadata` 读取已保存会话，按消息绑定渠道和活动路径回退选择模型，复用该统计作用域。普通资产读取最新元数据，历史内联附件沿会话快照解析；历史正文保持原文。仓储在同一事务中复检会话版本、取消和生成状态，仅更新 `contentTokens`，保留 API usage 和历史，补齐时沿用已有计数。窗口先排空保存队列，再同步后台投影；有新编辑时保留编辑并提示重新加载。
  - **图片 Token 压缩对齐**: 预估时计入客户端图片缩放与压缩配置（`imageCompression.maxDimension`），等比缩小尺寸后再进行 Token 预算核算，消除预估虚高。
  - **思考模型 Token 预留**: 针对开启思考推理的大模型（如 DeepSeek R1、Gemini 2.0 Flash Thinking 等），支持配置 `thinkingTokenReserve`（默认 4096），在 `maxTokens` 之外为长链推理额外预留充足的思考生成空间。
- **自适应重试 HTTP 状态码白名单**: 支持会话/全局请求层配置可重试状态码（`retryStatusCodes`，如 `429,500,502,503,504`）。单节点执行器在遭遇网络抖动或上游临时限流时按指数退避自动重试，遇到非白名单致命错误（如 `400 Bad Request`、`401 Unauthorized`）立即终止并报错。

### 1.24. 插件化设置系统

为了保持核心逻辑的简洁并支持功能扩展，系统实现了一套声明式的设置注入机制，外部模块可以动态向聊天设置对话框中注入新的配置分区或配置项。

详见 [`plugin-settings-system.md`](./docs/architecture/plugin-settings-system.md)。

### 1.25. 世界书系统 (Worldbook System)

世界书是一个基于关键词触发的动态背景知识库，专门用于增强角色扮演的连贯性。

- **多级关联**: 支持全局世界书和智能体私有世界书。
- **精准触发**: 采用高性能的关键词扫描算法，在构建上下文时实时匹配消息内容并注入关联条目。
- **管理界面**: 提供独立的世界书管理器，支持条目的分类、批量编辑和多格式导入。

### 1.26. 文件路径转附件 (File Path to Attachment Conversion)

为了方便用户处理包含本地资源的外部内容（如从 QQ、微信等聊天软件粘贴的消息记录），系统提供了一套智能的路径转换与渲染映射机制。

- **一键转换**: 输入框工具栏提供"路径转附件"功能，同时扫描正文和文本附件，自动识别 `file://` 协议或本地绝对路径，并在原位置替换为 `【file::assetId】` 占位符。
- **渲染映射**: 消息渲染阶段自动将 `file://` 链接转换为安全资源 URL，绕过浏览器沙箱限制。

详见 [`qq-record-workflow.md`](./docs/architecture/qq-record-workflow.md) 与 [`llm-chat-placeholder-feature.md`](./docs/architecture/llm-chat-placeholder-feature.md)。

### 1.27. 会话变量系统 (Session Variable System)

会话变量系统是一套与宏引擎并行、面向"剧情数值/状态机"场景设计的轻量级状态管理机制。它允许在普通消息正文中通过 `<svar>` 自闭合 XML 标签直接声明状态变更，并支持沿对话历史**确定性回溯**变量状态。

详见 [`session-variable-system.md`](./docs/architecture/session-variable-system.md)。

### 1.28. 上下文后处理管道 (Context Post-Processing Pipeline)

上下文后处理管道是消息送达 LLM 之前的**最后一道格式适配层**，负责把统一上下文管道前段输出的线性消息列表整理成各家 Provider 都能接受的形态。内置 4 条子规则：合并 System 到头部、合并连续相同角色、转换 System → User、确保角色交替。

详见 [`context-post-processing.md`](./docs/architecture/context-post-processing.md)。

### 1.29. 图片压缩 (Image Compression)

图片压缩是发送图片附件给 LLM 之前的**用户侧可选优化层**，由 `LlmParameters.imageCompression` 配置驱动，在上下文管道末端的 `asset-resolver` 内执行。

聊天设置的「通用设置」提供长图自动切分，默认关闭。原图空白横带切点与 Smart OCR 共享，配置独立；切片逐张进入模型安全缩放与 Agent 压缩，预算和完整预览按切片尺寸计数，聊天记录保留原附件。

详见 [`image-compression.md`](./docs/architecture/image-compression.md)。

---

## 2. 统一上下文管道系统

统一上下文管道是 `llm-chat` 处理 LLM 请求的核心引擎。它是一个单一、可配置、按优先级执行的处理器流水线，负责将复杂的会话树结构转换为 LLM API 可接受的线性消息列表。

### 2.1. 系统概述

- **单一数据流**: 所有处理步骤（加载、正则、注入、转写、截断、格式化、附件转换）都在同一个管道中按顺序执行，消除了以往分散处理带来的逻辑冲突。
- **元数据保留**: 在管道执行的大部分阶段，消息保持包含附件引用的"中间格式" (Intermediate Format)，直到资源解析阶段才由资源解析器转换为最终的 Base64 或 URL 格式。
- **灵活配置**: 所有处理器都实现了统一的 `ContextProcessor` 接口，支持独立的启用/禁用、优先级排序和错误处理。

### 2.2. 管道默认执行顺序（12 个内置处理器）

| #   | Priority | 处理器           | 主要职责                                                                                         |
| --- | -------- | ---------------- | ------------------------------------------------------------------------------------------------ |
| 1   | 100      | 会话加载器       | 从会话树提取活跃路径，转换为线性中间消息列表                                                     |
| 2   | 110      | 异步任务处理器   | 扫描 `tool` 角色消息中的 `taskId`，按 ID 从后台工具任务仓储异步读取最新状态（含冷归档）          |
| 3   | 200      | 正则处理器       | 按 Global → Agent → User 三层配置执行替换                                                        |
| 4   | 250      | 转写与文本提取器 | 处理音视频/文档附件，解析 `【file::assetId】` 占位符                                             |
| 5   | 300      | 世界书处理器     | SillyTavern 风格的关键词扫描与条目注入                                                           |
| 6   | 400      | 注入组装器       | 处理预设消息：宏 → 分类 → 深度/锚点注入 → 预设附件解析 → 与历史消息组装                          |
| 7   | 450      | 思绪处理器       | 处理 `【recall::key=value】` 占位符与 `recallConfig` 的自动注入                                  |
| 8   | 500      | 会话变量处理器   | 解析 `<svar>` 标签并替换 `$[path]` / `$[svars::format]`                                          |
| 9   | 600      | Token 限制器     | 智能预算分配，预设保底，历史从最旧开始截断                                                       |
| 10  | 800      | 消息格式化       | 统一调度 4 个子格式化规则（合并 System / 合并连续角色 / 转换 System / 确保交替）                 |
| 11  | 10000    | 资源解析器       | 基于 `PipelineAttachment`，通过 `getAttachmentBuffer()` 统一读取附件二进制数据并转为 API content |
| 12 | 10100 | VCP 记忆上下文 | 在匹配记忆指令等条件时，将组装后的消息交给 VCP 处理 |

完整的管道架构、各处理器细节、Token 截断算法、配置合并策略等详见 [`context-pipeline.md`](./docs/architecture/context-pipeline.md)。

管道目录与开关／顺序由后台 `ChatPipelineSettingsRepository` 管理，沿用原配置文件并在首次后台保存前备份原文。窗口 `contextPipelineStore` 通过命令读取目录、提交版本保存、处理重试和通知重读。新执行作用域读取保存态，运行中的作用域保留原快照。插件处理器等待后台插件宿主接线，旧窗口注册入口明确提示运行支持要求。

### 2.3. 正则管道系统

正则管道为消息内容提供了强大的动态清洗和增强能力，采用 **Global → Agent → User** 三层配置体系，支持 `render`（渲染）/ `request`（请求）双管道集成，以及按角色、深度、应用阶段的精细过滤。

详见 [`chat-regex-pipeline.md`](./docs/architecture/chat-regex-pipeline.md)。

### 2.4. 转写与文本提取系统

转写系统旨在弥合多模态资产与纯文本模型之间的鸿沟。该系统作为独立工具运行，`llm-chat` 通过 `transcriptionRegistry` 与外部转写工具交互。

- **智能策略**: 根据当前对话模型的模态能力自动决定是否触发转写。
- **强制转写阈值**: 支持配置 `forceTranscriptionAfter`，在长对话中强制对旧消息的附件进行转写。
- **多模态转写模式**: 支持在 LLM 智能解析与 OCR 纯文字提取之间切换（如 PDF 转图片后调用 Smart OCR），并支持图片转写切换为本地 OCR 引擎模式（如 Tesseract/Native/Cloud/Plugin）作为视觉大模型（VLM）的平替方案。
- **附件卡片操作**: `AttachmentCard` 支持查看/编辑、重新生成、删除、取消转写，并根据"将作为文本发送 / 当前模型可直接处理"区分视觉状态；输入区附件列表提供一键转写未转写、智能转写未转写、强制重新转写所有（无视当前转写状态重新发起任务）和停止所有任务。
- **总开关与重试边界**: 转写总开关 `transcription.enabled` 为最高优先级，关闭时处理器短路，既不创建/等待任务，也不注入既有转写文本，并在消息侧统一按"不需要转写"呈现。[后台发送准备器](../../backend/chat/transcription-preparation.ts)仅为 `none` 状态自动补建任务，`error` 视为终态。模型依赖转写时，[后台附件解析器](../../backend/chat/context-utils/attachment-resolution.ts)将失败附件降级为文本占位。

详见 [`attachment-system.md`](./docs/architecture/attachment-system.md) 第 3、5 节。

- **文本提取**: 对于 `.txt`, `.md`, `.js` 等纯文本附件，系统会自动读取其内容并拼接到消息中。

### 2.5. 高级上下文注入策略

为了提供类似 SillyTavern 的高级角色扮演体验，注入组装器实现了一套声明式的消息注入机制。

- **深度注入 (Depth)**: 将消息插入到距离对话历史末尾 N 层的位置。
- **锚点注入 (Anchor)**: 支持预设占位锚点（`chat_history`、`user_profile`）和动态历史目标（`last_user`、`last_assistant`、`last_message`）的前后注入。动态目标与深度共用原始历史边界、排序及工具区段保护，见[组装器规则](docs/architecture/context-processors/injection-assembler.md)。
- **顺序控制 (Order)**: 通过优先级数字，决定在同一点注入多条消息时的最终顺序。

### 2.6. 上下文截断与管理

Token 限制器位于注入组装器之后（priority 600）、消息格式化之前运行，能感知到所有将被发送的消息（包括刚刚注入的预设、档案、知识库片段、会话变量替换结果）。

- **「必须保留」判定**: 按 `sourceType` 区分，所有 `!== 'session_history'` 的消息均视为必须保留。
- **预算分配**: 预设消息全部保留 → 剩余空间分配给历史 → 从最新到最旧倒序遍历。
- **部分保留**: 通过 `retainedCharacters > 0` 支持长消息的「摘要式」保留。
- **统计输出**: 写入 `tokenLimiterStats` 供「上下文分析器」预览面板使用。

详见 [`context-pipeline.md`](./docs/architecture/context-pipeline.md) 第 4.5 节。

---

## 3. 会话区域 UI 架构 (ChatArea)

`ChatArea` 是用户与 LLM 进行交互的核心界面，它集成了消息展示、输入管理、树状导航和多窗口同步等复杂功能。

核心要素：

- **布局**: 采用 **Flex Column** 布局，头部悬浮（`position: absolute`），主内容区与输入框靠 Flex 自然分配空间。
- **消息列表**: 整行排版与正文恢复共用阅读范围，使用消息级 `content-visibility: visible / hidden` 跳过屏外渲染，由 `useMessageHeights` 使用 Pretext 普通段落预估与有界的整行实测缓存管理占位高度；内容、宽度、字体与布局变化时重新计算。阅读历史时启用浏览器滚动锚定，补偿首次渲染的高度修正；`useMessageScrollAnchor` 独立维护底部跟随意图，输出增高和占位缩短时均对齐底部，用户上翻后保留阅读位置。消息容器重建与 keep-alive 切换时维护观察器和跟随状态。详见 [聊天区域 UI 架构](./docs/architecture/chat-area-ui.md#31-css-原生虚拟渲染-css-native-virtual-rendering)。
- **过程折叠**：紧凑模式通过 `messageProcesses.ts` 将身份组投影为消息、连续步骤与整轮入口槽位，DOM 与毛玻璃背景网格共用物理行数。`generationSnapshots` 提供运行归属，当前分支上重叠的续写/重新解析记录合并展示；历史无记录时按连续静默节点聚合。正常完成后收起中间过程，最终回复、产物卡片与异常入口留在外层。步骤组限高并独立跟随，外层负责开合锚定和搜索展开。详见[实施记录](./docs/Plan/turn-process-collapse-investigation.md#8-首期实现与验证记录)。
- **对话树图**: 基于 Vue Flow + D3.js 实现的可视化工具，支持三种布局模式（树状/物理/静态）与子树拖拽嫁接。性能设计要点：
  - **密度与成组**：视图设置分别控制舒适／紧凑密度和同链过程成组。树图投影复用消息身份与静默步骤规则，已有后续回复的历史工具失败并入过程并显示异常计数，末端失败与消息级诊断单独展示；以分叉、根节点、特殊消息与具体压缩归属作为边界。源消息与画布组各自维护索引；流式更新、组尾追加和活动路径变化定点更新组卡，身份变化及结构调整进入投影对账。选中分段贯穿消息操作与搜索，连线使用源组尾和目标组首；D3 层级与碰撞只消费展示拓扑。见[实施计划](./docs/Plan/tree-graph-compact-grouping-20261205.md)。
  - **O(1) 路径判定**: 通过显式字段投影与预计算的 `activePathSet` 和 `nodeDepthMap`，路径判定和深度计算均为 O(1)。
  - **响应式瘦身**: 缓存节点正则扫描结果，移除 `data._node` 死负载，缩小响应式遍历范围。
  - **按需挂载与图级反缩放**: Menubar 和重对话框（`ExportBranchDialog`、`MessageDataEditor`）采用 `v-if` 条件渲染，仅在悬停或打开时挂载；反缩放计算由 `FlowTreeGraph` 图容器统一维护 CSS 变量 `--graph-menubar-scale`，各节点无需独立更新 inline style。
  - **节点生成操作**：消息列表和树节点仅在本次运行的当前消息仍处于排队、等待或生成状态时提供停止操作。主窗口和分离窗口的输入框均按当前阅读分支定位生成任务，按节点发起停止。工具审批随所属生成任务结束，同会话的其他运行可继续。
  - **D3 热路径**: Tick 回调及热路径使用 `Map` 索引，子树拖拽使用 `Set` 判定；HUD 关闭或页面停用时暂停 FPS 统计 RAF 循环；页面停用同时停止 D3 模拟与尺寸等待，返回时按待处理布局和剩余模拟热度恢复，已冷却布局保持稳定；主题调色板变更前做等值比较，防止无效触发。
- **输入编辑**: 支持 **CodeMirror 6** 与**原生 textarea** 双引擎驱动。原生 `ChatTextareaEditor` 组件绕过 Chromium 149+ 在 contenteditable 元素上首次 IME 合成事件被静默抑制的问题，与 CodeMirror 接口完全对齐，用户可在设置中自由切换。详见 [`chromium-149-ime-bug.md`](../../../docs/architecture/chromium-149-ime-bug.md)。
- **输入草稿与拖放增强**: 支持跨会话的草稿剪切与粘贴（全局草稿剪贴板同步），以及 H5 原生文件拖放（`useFileDrop` 双信号融合去重，支持直接导入 File 对象）。
- **面板尺寸调整**: 采用通用的 `useResizable` 组合函数，支持四个方向的尺寸调整，自动管理鼠标事件、光标样式与面板宽度配置的持久化，统一各工具面板的拖拽行为。
- **富文本渲染**: 消息内容由 `src/tools/rich-text-renderer/` 负责，代码块展示固定使用 CodeMirror + `IntersectionObserver` 延迟初始化，旧的 Monaco/CodeMirror 双引擎代码块设置已移除。
- **悬浮与外置操作栏**: 消息操作栏（`MessageMenubar`）采用外置独立渲染（外层通过 `display: flow-root` 触发独立 BFC），不再作为气泡内部 DOM 元素。彻底消除了气泡模式下的常驻空位占位，并杜绝了因圆角剪切（`overflow: hidden`）导致的操作菜单边框裁切问题。
- **工作区与导航**：`LlmChat` 左侧为 `ChatNavigationSidebar`，承接会话列表与智能体管理；右侧 `ChatWorkspace` 包含聊天正文和 `ChatSidePane` 多功能标签区。起始页可打开参数、后台任务、工作区和子会话，内容定义统一登记在 `components/workspace/panelDefinitions.ts`。
  +- **布局与分离**：`ChatWorkspace` 使用实际可用宽度为聊天保留至少 380px、功能区保留至少 360px，其拖动上限随工作区宽度变化。缩窗仅收窄实际显示宽度，放大后恢复用户设定的宽度。窄窗主动展开时使用同一个内容宿主覆盖显示。`llm-chat:chat-area` 注册完整工作区，拖拽测量、外框、壁纸和缩放手柄都由外壳管理。输入框继续支持单独分离。
  +- **工作区状态与参数保存**：窗口根 `SyncServiceProvider` 持有唯一 Chat 同步服务。上游持有 `WORKSPACE_UI`，分离组件经 `llm-chat:workspace-ui` 提交语义动作；参数页在会话间共享并跟随当前 Agent，子会话标签按来源主会话分组，只保存布局偏好到 Chat UI 配置 2.0。参数及嵌套编辑器通过 `useChatParameterActions` 等待后台保存回执，模型参数侧栏提交变动字段和开关差量，同一字段发生并发冲突时提示重新编辑；单条预设保留修订合并语义，模型保存携带目标与渠道基线。子会话内容按显式子会话/任务身份读取，PiP 与标签间移交阅读位置。
  +- **气泡布局模式**: 支持在**卡片模式**和**气泡模式**之间无缝切换，通过 `BubbleLayoutConfig` 配置驱动。

详见 [`chat-area-ui.md`](./docs/architecture/chat-area-ui.md)。

---

## 4. 架构概览

大厅、聊天和用户档案中心可以独立打开。窗口共享后台仓储，模型执行也从这些仓储读取配置。

```mermaid
graph LR
    AM[大厅与聊天侧栏] -->|提交角色草稿| AR[Bun 角色仓储]
    UP[用户档案中心] -->|提交档案与全局选择| PR[Bun 用户档案仓储]
    UI[聊天窗口] -->|提交生成| GEN[Bun 聊天生成]
    AR -->|保存态角色| GEN
    PR -->|有效用户档案| GEN
    GEN -->|消息与进度| UI
```

- **State (Pinia Stores & Singletons)**:
  - `useLlmChatStore`: 核心业务状态 Facade，内部挂载并展开多个子管理器：
    - `sessionAccess`: 会话标识解析与 active path 计算。
    - `sessionRuntime`: 窗口运行态及停止路由；后台节点的停止交给生成客户端。
    - `sessionGeneration`: 命令准备、持久发送箱和草稿确认。
    - `backendGenerations`: 后台所有权、重连观察与生成投影。
    - `sessionHistory`: 会话级撤销/重做历史栈。
    - `sessionLifecycle`: 会话创建、删除、切换、收藏等生命周期管理。
  - `isCurrentSessionGenerating`: 确保生成状态指示器仅对当前会话生效，不受后台其他会话生成任务干扰。
  - `useAgentStore`（来自 `agent-manager`）: 智能体配置的外部数据源。`loadAgents()` 统一全量加载，调用方不应把索引项当成可安全持久化的半完整对象；需要时`loadAgentDetails()` 优先复用已加载详情；普通外部文件修改由后台监听同步，右键菜单和参数面板通过 `refreshAgentFromFile()` 手动刷新或确认权限变化。
  - `useUserProfileStore`（来自 `user-profile-manager`）: 用户档案和 `globalProfileId` 的外部数据源。`loadProfiles()` 使用防重复请求的全量加载，`getEffectiveProfile()` 统一封装 Agent 绑定优先、全局默认回退的解析规则。
  - `useChatInputManager`: 会话级输入框草稿与附件状态管理。
  - `useLlmChatUiState`: UI 状态（侧边栏折叠、`currentAgentId` 等）。选择变化会更新最近使用时间，并在聊天上下文中将当前会话绑定到对应 `displayAgentId`。
- **Logic (Composables)**:
  - `composables/` 目录下封装了通用的核心业务逻辑。
  - 遵循**逻辑物理聚合**原则，特定组件的复杂逻辑（如树图）封装在组件目录下的 `composables/` 中。
  - **[`useStreamingMessageSources`](./composables/chat/useStreamingMessageSources.ts)**：管理窗口流式消息源。后台观察器按流中已有正文补发增量，保留从首段快照开始订阅的渲染器。正文改写时切换流，生成结束后由原渲染器接收完整快照。内嵌作品后的活动正文片段单独接入平滑显示，已完成的片段和作品保持挂载。
- **View (Vue Components)**:
  - `components/` 目录下负责 UI 渲染。
  - `src/tools/rich-text-renderer/` 负责消息内容的富文本渲染。
- **Sync (Engine)**:
  - `useLlmChatSync`: 负责跨窗口的状态同步和操作代理。

---

## 5. 数据流：发送一条新消息

主聊天 Store 负责输入和命令提交，Bun 后台持有已接受生成的树、队列、模型请求、工具与持久化。

```mermaid
graph TD
    A[用户输入文本与附件] --> B[sessionGenerationManager 捕获目标与草稿]
    B --> C[保存编辑基线与窗口持久发送箱]
    C --> D[chat.submitGeneration]
    D --> E[后台读取保存态 Agent 与权限]
    E --> F[受理输入、绑定和持久任务]
    F --> G[分支依赖与手动排队调度，轮到时写入消息树]
    G --> H[Knowledge 与附件准备、上下文管道]
    H --> I[模型请求、工具循环与审批]
    I --> J[持久快照、事件和流式正文]
    F --> K[回执确认并按原快照清理草稿]
    J --> L[backendGenerationObserver 重连与投影]
    L --> M[会话树及流式消息渲染]
    C --> N[刷新后重放同一操作身份]
    N --> D
```

- 命令包含显式会话、上下文末节点、Agent 引用及会话版本；后台解析保存配置并冻结执行绑定。生成回执确认前保留草稿，期间的新输入按快照比较后继续保留。
- 同一窗口的受理按发送箱串行，已接受生成按后台分支依赖并行。自动接续关闭时，依赖活动祖先的任务持久停放；chat.startGeneration 按原任务身份启动。
- 桌面输入框发送时固定会话和分支。同一条消息的并行回复各有自己的追问队列。分支忙时，后台把输入保存在生成记录的 `pendingBranch` 中，回执预留用户和助手节点 ID，输入框上方可以查看和逐条撤回。批次启动时写入用户消息及其知识引用工具，模型请求开始时再写入助手回复。同一分支内，模型和执行配置匹配的输入可以合并，回复接在最后一条输入或其知识引用工具之后。逐条回复按前序依赖启动。
- 本地工具整批结果保存后，队首可以请求提前接续。后台在创建下一段助手回复前检查同一祖先的等待任务；有其他分支依赖该祖先时，继续原轮。直连 VCP 的 Chat Completions 流声明支持交接时，后台按本次物理请求预约；收到完整批次及批后分隔帧再请求停止。停止回执和原流收尾后才放行后继，停止未获确认时留给用户手动启动。见[工具执行中插话](./docs/Plan/tool-boundary-interjection-investigation.md)。
- 续写、重新生成及工具重新解析使用同一后台命令链。重新生成助手时以真实父节点为上下文末尾，保留工具证据。续写或重新生成的回复出现时，如果发起窗口仍停在提交时的阅读位置，就切换到新回复。
- 普通续写读取当前有效 Agent 的渠道和模型，临时指定模型时使用显式覆盖。历史回复中的模型信息用于展示来源。手动重新解析先把历史文本交给本地解析与审批，后续模型请求恢复当前渠道的工具投递方式。
- 已观察的生成由 `chat-generation://changed` 通知窗口按游标读取，通知仅携带生成 ID。Bun 在 24 ms 内合并通知；无通知时窗口约每 1.2 秒补读，订阅失败沿用短轮询。新任务发现与终态、缺口重放继续以仓储为准。
- 聊天发送、上下文预览与输入 Token 统计在请求中携带发起窗口可用的主题变量，宏作用域保存这份快照。主题变化后重放已受理命令沿用原回执。
- 窗口重连先发现后台所有权，再应用权威树与流式投影；阅读状态和未确认编辑沿用各自保护。已接受任务持续到完成、取消或宿主退出。

---

## 6. 核心逻辑 (Composables)

`llm-chat` 把核心业务逻辑封装在多个 Composables 中，遵循单一职责原则。主要职责域：

- **树形对话管理**: `useGraphActions`（命令提交）/ `shared/chat/treeMutations.ts`（共享纯操作）/ Bun 会话仓储（权威接受）；`useBranchManager` 维护窗口阅读分支；后台生成仓储发布生产生成的树变化。
- **对话处理核心**: `sessionGenerationManager` 和 `GenerationSubmissionQueue` 提交并恢复命令；`src/backend/chat/` 装配单节点执行、完整工具编排、生成持久任务及分支调度；`backendGenerationObserver` / `backendGenerationManager` 管理窗口观察与流式投影。
- **智能体消费与切换**: `useLlmChatUiState` 维护选择及会话绑定；后台按 Agent 引用读取保存配置并冻结执行快照；`sessionLifecycleManager` 在会话切换或展示智能体切换时按需加载配置、刷新 live greeting。
- **用户档案消费**: 后台在接受用户消息时保存有效档案快照，管道执行读取冻结的档案并更新使用时间；`useChatAreaContext` 负责聊天区域的有效档案展示和对外部编辑器的就地调用。
- **上下文构建**: 后台装配共享管道与宏服务；`createChatContextPreview` 向后台提交独立预览，统计、分析及导出共用保存态预览契约。
- **附件与输入**: `useAttachmentManager` / `useChatInputManager` / `useTranscriptionManager`。
- **会话、工具与同步**: `useSessionManager` / `useLlmChatSync` / `useTopicNamer` / `useModelSelectDialog` / `useAnchorRegistry`。
- **宏处理引擎**: `MacroProcessor` / `MacroRegistry` / `initializeMacroEngine` / `createMacroContext` / `extractContextFromSession`（**注意：宏引擎以纯类形式提供，不存在 `useMacroProcessor` composable**）。
- **历史记录**: `useSessionNodeHistory`（只读投影与命令门面），后台仓储接受 Undo/Redo 并使用 `shared/chat/history.ts` 回放。
- **导出与翻译**: 完整会话及分支排版由后台生成，窗口展示可重试的预览并提交持久保存任务；预览冻结后由持久任务直接发布，旧窗口排版转发链已退出，附件材料通过后台命令获取。翻译入口为 `useTranslation`。
- **渲染引擎集成**: `RichTextRenderer`（外部模块，详见 [`rich-text-renderer/ARCHITECTURE.md`](../rich-text-renderer/ARCHITECTURE.md)）。
- **树图逻辑**: `useFlowTreeGraph` / `useGraphD3Simulation` / `useGraphConnectionPreview` / `useGraphSubtreeDrag` / `graphContentUtils`。

每个模块的职责与实现细节详见 [`composables-reference.md`](./docs/architecture/composables-reference.md)。

窗口刷新或重启前端时，先将加载的会话放入窗口缓存，再连接后台生成并核对残留节点。任务结束后，观察器等待最终会话状态应用成功再结束观察；窗口暂未就绪或当前编辑暂时阻止同步时继续重试，避免旧消息一直显示生成中。

---

### 6.1. 共享 Agent 执行核心

[`runChatOrchestration`](../../backend/chat/execution/chat-orchestrator.ts) 负责多轮执行逻辑。Bun 后台负责注入生产模型执行、工具协议与审批服务、会话树更新及持久化；共享核心仅依赖领域类型及可取消的标准计时器。生产入口为后台 [`ChatGenerationRuntime`](../../../src/backend/chat/generation-runtime.ts) 与 [`ChatSingleNodeRuntime`](../../../src/backend/chat/single-node-runtime.ts)，窗口通过命令提交和观察投影交互。请求与单节点执行参数统一位于 [`execution/types.ts`](../../backend/chat/execution/types.ts)；执行契约测试直接覆盖共享核心。

- 一次运行共用一个 `AbortController`，可由执行所有者提供。初始响应、工具节点和后续响应均进入同一运行的清理集合；取消会释放限速计时器，异步调度返回后再次检查信号。取消只标记仍在等待、排队或生成的消息，保留已完成的助手回复和工具结果。
- 发送回执和生成观察器共用正在读取的会话快照，后续版本按需补读。窗口收到生成变更推送时按 48ms 合并读取；空闲时等待推送或兜底轮询。
- 流式文字增量按顺序写入生成日志。开启生成中自动保存时，首段保存会话和首字信息，后续定时保存只合并当前生成日志中的文字块，保持会话版本稳定。节点、工具状态和最终结果仍由各自的会话检查点发布；中断恢复从日志重建正文。
- 助手回复在模型请求准备完成后写入消息树。排队出队、共享上下文压缩、知识引用、附件转写、上下文管道与工具后续轮次的限速等待期间，助手草稿由当前运行持有；用户输入和已有工具状态照常展示，输入框停止操作通过当前分支定位运行。请求开始前先保存助手节点，再接收流式增量；准备阶段取消会保留已接受的输入和工具结果，失败则保留可重试的错误信息。
- 工具请求先挂载并保存等待审批的节点，再进入执行。安全上下文、Agent 权限、派发深度和模型绑定沿现有审批/工具链透传；异步状态保存串行完成后才进入下一轮模型请求。
- 工具输出、本地媒体和会话分支沿既有格式保存。拒绝、静默或轮次耗尽在工具结果处结束；新一轮响应清空上一轮的推理、token 和请求时间元数据。
- 审批栏的静默选择通过 `chat.setGenerationSilent` 保存到所属生成任务，刷新窗口后从后台投影恢复；同屏多个生成按各自身份更新。开关保存期间暂缓审批操作，编排器在本轮工具结果保存后读取该选择并结束循环。
- 核心返回完成、取消或错误结果。审批取消即使以拒绝结果结算，仍按运行信号标记为取消，并保留工具审计。

`executeSingleNode`（[`single-node-executor.ts`](../../backend/chat/execution/single-node-executor.ts)）承接现有单节点请求路径，负责上下文组装、转写回退、续写定位、VCP 分段与分支、快照归因、可取消重试及回复收尾。后台单节点适配器注入管道、世界书/转写、参数过滤和渠道发送、节点树、响应缓冲、快照仓库与压缩服务。流式回调按请求尝试隔离，已结束或取消的请求丢弃迟到正文、推理、图片及 VCP 更新；普通与分段回复统一使用执行 Agent 归属。VCP 展示解析器位于共享 `src/utils/vcpToolBatchDisplay.ts`，原渲染器入口保留重导出。

流式用量沿传输观察器实时写入消息的 `usage` / `providerUsage`，同一请求按累计值合并稀疏字段，重试重新计数；VCP 拆分沿各段的响应身份归属用量。OpenAI 兼容流式请求默认携带 `stream_options.include_usage: true`，显式 `streamOptions.includeUsage: false` 可关闭。生成读取接口从当前所有者返回最新报告，窗口即使用量到达时没有正文变化也会更新统计；常规检查点和请求收尾负责持久化。`usageIncomplete` 在生成期间为 true，正常完成后清除，取消或失败保留最后一次报告和部分用量提示。界面隐藏尚未报告的输入／输出字段；调用消耗与输入栏的上下文统计各自展示。

输入栏等待发送时显示分支预览，自动统计跳过 VCP 检索。发送时复用最终输入预算的逐条结果，包含桥接后记忆与环境、实际保留历史、媒体和工具声明。每轮替换输入基数，输出按流式增量估算，提供方回报后按字段校准。完成后从当前回复的 `contextUsage` 数字快照显示末次请求的输入与输出，悬停另列下次基础上下文。输入构成各项占比以本地组装量为分母，合并消息按来源文本长度分摊；上游额外展开只体现在提供方总量。压缩判定仍使用原有预算策略。输入栏用量、悬浮详情和上下文统计卡统一按输入 Token 与当前生效的输入上限计算占用，输出另列。进度环和用量条按同一上限标出自动压缩线。界面偏好中的「简化上下文用量详情」默认开启，将输入合并为对话记录、记忆与知识、预设与环境、工具说明、工具结果、媒体附件；关闭后展示原始分项。

后台 [ChatPipelineRuntime](../../backend/chat/pipeline-runtime.ts) 为本轮读取保存态配置并注入服务，[执行器](../../backend/chat/pipeline/executeContextPipeline.ts) 按启用状态与优先级运行处理器。窗口读取目录和预览结果；开发入口见[处理器索引](./docs/architecture/context-processors/README.md)。

`macro-engine/runtime/` 复用宏注册、三阶段处理、静态校验和上下文构建。后台按执行作用域装配配置、Recall/Knowledge、资产及所需宿主端口，共享处理器接收显式服务。详见[上下文管道架构](./docs/architecture/context-pipeline.md#23-执行所有者与共享处理器)。

Tauri、Electron 共用 Bun 生产生成运行时及模型执行核心；后台持久保存任务、工具审计与审批，前端通过命令客户端和观察投影交互。输入补全通过独立后台有界作用域执行，窗口按原会话与原文本确认回填；管道配置目录、版本保存及跨窗口通知已交后台；插件生命周期等剩余交接见[后台生成编排](../../backend/README.md#生产单节点与完整生成编排)。

输入 Token 预估与历史消息重算／补齐由后台有界请求作用域处理。已受理发送的用户消息在上下文管道与转写准备后，复用本次执行的附件、长图计划和 Tokenizer 计算 `contentTokens`，随生成检查点保存后再发起模型请求。窗口只投影统计结果。

手动压缩后台入口为 [`ChatCompressionRuntime`](../../../src/backend/chat/compression-runtime.ts)，通过提交、查询和取消命令管理独立于观察窗口的任务。任务回执与摘要提交共用会话仓储事务；压缩期间受理的新问题在摘要发布后重读路径继续执行。工具栏与消息菜单通过后台压缩客户端提交，观察管理器恢复手动及自动任务进度、按身份取消，并以仓储基线保护新编辑后投影摘要。窗口刷新或关闭只结束本地观察，后台任务继续执行；当前迁移记录见整体重构计划第 57 节。

## 7. 数据持久化

实际发送时，后台自动记录请求摘要和正文预览。分析器的「记录管理」展示当前会话的详细快照数量和占用空间，支持清空该会话的请求记录。详见 [请求记录与留存](./docs/architecture/data-persistence.md#4-请求记录与留存)。

- **会话与收藏夹**：[SessionRepository](../../backend/chat/repository.ts) 将消息树、派生索引、收藏夹与回执保存在 `llm-chat/session-repository.sqlite`。旧索引和会话 JSON 用于迁移；窗口各自保留当前会话与阅读位置。外部编辑通过显式导出和重新加载进入仓储，详见[会话持久化](./docs/architecture/data-persistence.md)。
- **智能体**：[AgentRepository](../../backend/agents/repository.ts) 保存 `agent-manager/repository/{agentId}.json`；`agents/{agentId}/agent.json` 供外部编辑。同目录下的头像与私有资源跟随角色。窗口提交带版本的草稿，生成和工具授权从后台读取保存态。
- **用户档案**：[UserProfileRepository](../../backend/user-profiles/repository.ts) 将档案与全局选择保存在 `user-profile-manager/repository.json`；每个档案目录里的 `profile.json` 供外部编辑，头像保存在该目录。详见[用户档案架构](../user-profile-manager/ARCHITECTURE.md)。

---

## 8. 关键类型定义

`llm-chat` 中最常被引用的核心类型：

- **`ChatMessageNode`**: 树的基本构建块（含 `id` / `parentId` / `childrenIds` / `role` / `content` / `status` / `attachments` / `isEnabled` / `injectionStrategy` / `metadata` 等）。
- **`ChatSessionIndex` / `ChatSessionDetail`**: 会话的轻量索引 / 完整数据。
- **`HistoryEntry` & `HistoryDelta`**: 撤销/重做的历史记录类型。
- **`ChatAgent`**: 可复用的智能体配置模板（含预设、参数、知识库、工具、私有资产、世界书、虚拟时间等多达 20+ 个字段），定义于 `agent-manager` 并由本模块重导出。
- **`UserProfile`**: 可复用的用户身份配置（含正文、头像、显示样式、正则、世界书和快捷操作集关联），定义于 `user-profile-manager` 并由本模块重导出。
- **`InjectionStrategy`**: 消息注入策略（depth / advanced_depth / anchor 等）。
- **`PipelineAttachment`**: 管道内部轻量级附件表示，独立于全局 `Asset` 类型，通过 `getAttachmentBuffer()` 统一处理 inline / asset-library / agent-private 三种数据源。
- **`PresetAttachmentRef`**: 预设消息中的多模态附件引用结构，通过 `assetId` 引用 Agent 资产，在管道中由 `preset-attachment-resolver` 解析为 `PipelineAttachment`。
- **`ChatRegexRule` / `ChatRegexPreset` / `ChatRegexConfig`**: 正则管道相关类型。

每个类型的完整字段定义、元数据分组与使用场景详见 [`key-types.md`](./docs/architecture/key-types.md)。

桌面 `ChatMessageNode.content` 保存带稳定 ID 的有序正文和思考块。后端生成日志用块 ID 和块内 UTF-16 偏移追加流事件；会话读写、撤销与备份按同一序列恢复。正文投影由 `getMessageText()` 提供，供应商原始回传状态单独存入 `metadata.reasoningArtifacts`。详见 [聊天消息有序内容改造方案](./docs/Plan/ordered-message-content.md)。

### VCP 上游响应分段

聊天设置中的「VCP 消息拆分」默认关闭；开启后，VCP 文本渠道的流式回复按模型生成与工具结果阶段实时追加消息节点，逐段保存用量，并共享一次请求的取消与错误生命周期。事件契约、历史回传与协议边界见 [VCP 上游响应分段](docs/architecture/vcp-response-segmentation.md)。

> 2026-11-07 施工更新：展示配置、分离视图、设置表单和资产菜单已拆到各工具的 `.presentation.ts`，通过 `src/presentation/tools.ts` 注册。业务默认值独立于表单；工具发现和执行已读后台目录并提交持久任务，Agent 配置及工具调用权限已由后台仓储提供，聊天按当前已保存权限准入；会话仓储与用户树命令已接后台，聊天主生成已接后台持久任务与窗口发送箱，剩余服务继续交接。当前断点见[后台生成编排](../../backend/README.md#生产单节点与完整生成编排)。

### 实发请求轨迹

[会话上下文轨迹](docs/architecture/context-trajectory.md)说明分支对照、会话内摘要及近期快照的保留范围。
