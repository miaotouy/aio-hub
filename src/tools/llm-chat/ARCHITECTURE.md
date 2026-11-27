# LLM Chat: 架构与开发者指南

> 最后更新：2026-11-19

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

- **`ChatSessionIndex`（轻量索引）**: 仅包含会话的元信息，用于侧边栏列表的快速渲染，由仓储的 `index_json` 投影返回。
- **`ChatSessionDetail`（完整数据）**: 包含完整的消息树与运行时状态，按需异步加载，由仓储的 `document_json` 按需返回。
- **`ChatSessionDraft`（虚拟新会话）**: 点击新建后在内存中复用索引与详情结构，开场白、输入草稿和跨窗口状态均可正常工作；首条消息进入发送流程时提升为正式会话并提交内容、派生索引及回执的同一事务。历史版本已经持久化的空会话保持原状，由用户通过现有清理入口管理。

索引层内置**收藏夹功能**：

- **高性能索引级操作**: 收藏状态变更（标记收藏、移入收藏夹）走版本化元数据命令，后台保留当前消息树并同步更新内容与索引。`ChatSessionIndex` 包含 `isFavorite` 和 `favoriteFolderId` 字段，收藏夹元数据和独立版本存储在仓储 metadata 中。
- **分类整理**: 支持创建、重命名、删除收藏夹文件夹，以及将会话在文件夹之间拖拽移动。
- **拖拽排序**: 收藏夹文件夹本身支持通过 `vue-draggable-next` 拖拽排序，排序结果经后台收藏夹命令接受。
- **筛选联动**: `FilterPanel` 提供"收藏状态"筛选器（全部/仅收藏/未收藏），与搜索和排序功能协同工作。
- **跨窗口同步**: 收藏状态变更通过同步机制实时同步到分离窗口，保持多窗口一致性。

#### 1.2.1. 多会话架构与子管理器 (Multi-Session Sub-Managers)

系统采用多会话架构，支持多窗口 UI 并发操作与后台会话独立执行。核心状态管理（`llmChatStore`）采用职责聚合的设计模式，将复杂的会话控制委托给一组专职的子管理器（`sessionAccess`、`sessionRuntime`、`sessionHistory`、`sessionGeneration`、`sessionLifecycle`），并实现了会话级输入草稿隔离、生成状态只读化以及发送链路与 UI 状态的完全解耦。

- **消息生命周期与排队控制**：引入规范的节点生命周期状态（`waiting` / `generating` / `queued` / `complete` / `error`）。请求发出后未收到流式首字前呈现为「等待中 (`waiting`)」，收到有效内容后平滑切换为「生成中 (`generating`)」；消息排队以**目标父节点到根节点的路径**为粒度：同一路径上的后续消息按顺序恢复生成；切换到树的其它分支后，新分支可与已有分支并行执行。调度器同时扫描会话节点上的持久化排队标记，避免切换会话或运行时集合清理后遗留的 `queued` 节点无法恢复。
- **持久化自愈机制**：在应用重启、异常退出或崩溃恢复时，`sessionLifecycleManager` 在会话载入阶段会自动扫描详情树，将残存的非正常 `generating` / `waiting` 异常节点自愈修复为 `complete` 或包含中断说明的 `error` 终态（`metadata.error = "生成已中断"`），避免由于进程中止导致节点永远挂起在加载骨架态。
- **排队恢复与停止语义**：排队恢复时按占位节点内容区分：内容为空的 Assistant 占位节点直接复用（`reuseNode`）；已有部分内容的节点创建续写分支。用户主动停止生成时，会话内所有仍处于排队态的节点被标记为 `error` 并写入 `metadata.error = "队列已停止"`，同时清除 `isQueued`，UI 以「已停止」呈现。

详见 [`data-persistence.md`](./docs/architecture/data-persistence.md) 第 3 节与 [`key-types.md`](./docs/architecture/key-types.md)。

### 1.3. 智能体 (ChatAgent)

`ChatAgent` 是一个可复用的、封装了特定配置的"对话角色"配置预设，而非一个独立的实体。智能体的定义和管理已从 `llm-chat` 拆分至平级工具 [`agent-manager`](../agent-manager/)，`llm-chat` 只消费其配置来驱动聊天运行时。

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
| 类型、索引和完整配置、创建/编辑/复制/删除、导入导出、资产和配置迁移 | `agent-manager`                          | `useAgentStore` 与 `useAgentStorage` 是智能体数据的唯一所有者；大厅和编辑器也在该模块。                                |
| 当前选择、侧边栏和聊天内快速切换                                    | `llm-chat`                               | `currentAgentId` 位于 `useLlmChatUiState`，属于聊天 UI 偏好，不写入智能体索引。                                        |
| 会话展示绑定、开场白、消息生成、历史回放                            | `llm-chat`                               | 会话生命周期管理器在切换 `displayAgentId` 时处理 live greeting；执行器按需读取智能体完整配置并生成本次请求的执行快照。 |
| 从大厅开始聊天                                                      | `agent-manager` 到 `llm-chat` 的导航协作 | `AgentManager` 设置聊天当前智能体后打开 `/llm-chat`；这是一层门户交互，不属于智能体数据层的状态职责。                  |

### 1.4. 用户档案 (UserProfile)

用户档案是一个可复用的用户身份描述，用于在对话中插入用户的背景信息、角色设定等。其类型、状态、存储和管理界面已拆分至平级工具 [`user-profile-manager`](../user-profile-manager/)，`llm-chat` 只负责解析并消费当前对话的有效档案。

- **全局与智能体级别**: `user-profile-manager` 持有 `globalProfileId`；智能体可通过 `userProfileId` 绑定专属档案。有效档案优先级固定为 **Agent 绑定档案 > 全局默认档案**。
- **灵活插入**: 通过预设消息中的 `user_profile` 占位符，可以精确控制档案内容的插入位置。
- **扩展配置**: 档案除身份正文和头像外，还可携带富文本样式、正则规则、世界书和快捷操作集关联。
- **历史稳定性**: 创建用户消息时会把有效档案的 ID、名称、显示名和头像写入消息元数据快照，避免后续切换或修改档案导致历史消息身份展示漂移。

#### 1.4.1. 跨工具职责边界

| 职责                                                       | 所属模块                                      | 说明                                                                                                                                              |
| ---------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 类型、完整档案、全局默认选择、创建/编辑/删除、头像和持久化 | `user-profile-manager`                        | `useUserProfileStore` 与 `useUserProfileStorage` 是用户档案数据的所有者，管理中心和编辑组件也在该模块。                                           |
| 有效档案解析                                               | `llm-chat` 消费 `user-profile-manager`        | 请求前调用 `getEffectiveProfile(agent.userProfileId)`，没有 Agent 专属档案时回退到全局默认档案。                                                  |
| 上下文注入和关联能力                                       | `llm-chat`                                    | 有效档案进入 `PipelineContext`，参与宏、预设锚点、正则、世界书、快捷操作和开场白处理。                                                            |
| 历史展示与跨窗口同步                                       | `llm-chat`                                    | 用户消息保存档案元数据快照；`useLlmChatSync` 同步档案列表和 `globalProfileId` 给聊天分离窗口。                                                    |
| 聊天内就地编辑                                             | `user-profile-manager` 组件 + `llm-chat` 入口 | `ChatArea` 复用 [`EditUserProfileDialog`](../user-profile-manager/components/user-profile/EditUserProfileDialog.vue)，保存仍通过档案 Store 完成。 |

完整字段定义位于 [`shared/user-profiles/types.ts`](../../shared/user-profiles/types.ts)。聊天和档案工作台共用该定义，界面编辑仍通过档案客户端提交。

### 1.5. 附件系统与管道附件抽象层 (Attachments & PipelineAttachment)

附件系统允许用户在消息中添加文件，实现多模态对话。真实文件基于统一的 Asset 管理系统进行存储和去重，支持图片、视频、音频、文本和文档。消息内文本附件通过 `virtualAttachments` 保存可编辑的标题与全文，草稿和会话消息分别持有独立快照。

跨工具通过 `addContentToInput()` 发送内容时，与粘贴入口共用 `useChatInputSettings()` 的长文本转换开关和字符阈值（默认 3000 字符）。转换以格式化后的完整内容为准，保留原有正文，附件按 append / prepend 顺序加入当前草稿；超过单份 16 MiB 或已达 100 份附件时回到正文并提示。粘贴入口沿用原有的大体积确认交互，跨工具入口保持同步返回。

为保持管道内部逻辑的清晰与独立，系统使用**管道附件抽象层**：

- **`PipelineAttachment` 类型**: 管道内部使用轻量级 `PipelineAttachment` 类型表示附件，独立于全局 `Asset` 类型，管道逻辑不直接依赖资产管理系统。
- **统一二进制读取**: 生产后台上下文、Token 统计、消息字数和 Markdown 导出的附件读取使用 `NodeContextAttachments`，按作用域保存字节快照并复检路径规则。字数／导出通过 `chat.readAttachmentText` 提交资产 ID，后台查询元数据并读取文本、Office 与已保存转写；字数只返回 Unicode 字符数，正文及虚拟材料在窗口即时计数。前端 [`getAttachmentBuffer()`](./core/context-utils/attachment-binary.ts) 保留于旧处理器适配与合成性能对比。
- **多源转换**: 提供 `fromAsset` / `toPipelineAttachment` 转换函数，实现 Asset 与 PipelineAttachment 之间的双向转换。

详见 [`attachment-system.md`](./docs/architecture/attachment-system.md)

### 1.6. 上下文分析器 (Context Analyzer)

上下文分析器是一个强大的调试和优化工具，用于可视化和分析任意消息节点的完整 LLM 请求上下文。

- **完整上下文预览**: 重建指定消息节点实际发送给 LLM 时的完整请求上下文。
- **智能体推断**: 自动从消息节点的元数据推断该消息使用的智能体配置。
- **多维度展示**: 提供结构化视图、原始请求视图和内容分析图表。结构化视图按管道来源元数据展示预设、历史、记忆召回与运行环境等注入来源；合并消息保留各组成来源，来源信息与预览详情匹配独立。消息头从展开前模板标记时间、随机值、会话变量等动态宏，并兼容 VCP 的时间占位符；合并消息汇总各原始模板，诊断扫描保持只读。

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

详见 [`model-parameter-system.md`](./docs/architecture/model-parameter-system.md) 第 4、5 节。

### 1.12. Recall 思绪召回

系统集成了一套面向完整语义条目的 Recall 能力（非文档分片），运行实现位于 `src/tools/recall/` 与 `src-tauri/src/recall/`。Agent 通过 `recallConfig` / `recallSettings` 配置 binding 与召回默认值，旧结构化字段只在版本化迁移时读取。

- **占位符语法**: `【recall::collection=<collection-id>::preset=comprehensive::limit=8::min-score=0.35::when=always】`；参数使用严格命名协议，目标只接受 Agent 已启用 binding 的稳定 ID。`profile` 仅作为 legacy 输入映射到预设。
- **扫描范围**: 仅扫描 `sourceType !== 'session_history'` 的消息（预设、深度/锚点注入等），**对话历史不参与被动召回**——历史中的主动检索请走工具调用，定位则交给深度注入的预设。
- **激活模式**:
  - `always`：每次构建都激活。
  - `gate`：扫描最近 `gateScanDepth` 条历史，命中任一关键词才激活。
  - `turn`：按已发出的 user 消息计数取模，控制召回频率。
  - `static`：直接加载指定条目；`static::all` 可加载某个库（或全部库）的全部已启用条目，绕过检索器。
- **自动注入 (Auto Inject)**: 当 Agent 开启 `recallConfig.autoInjectIfMacroMissing` 时，未被手动占位符引用的 binding 会按 binding 粒度自动注入到 `context_head` 或 `before_last_user`；无名 `【recall】` 视为调用方接管全部已启用 binding。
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
- **可逆性**: 原始消息节点并未被删除，用户可以随时展开查看或回滚。

详见 [`context-compression.md`](./docs/architecture/context-compression.md)。

### 1.16. 消息数据编辑器 (Message Data Editor)

为高级用户和开发者提供了一个强大的调试工具，允许直接查看和修改任意消息节点的底层 JSON 数据结构。基于 Monaco 引擎，支持 JSON 语法校验、核心字段保护、专属撤销标签等。

详见 [`message-data-editor.md`](./docs/architecture/message-data-editor.md)。

### 1.17. 智能体资产 (Agent Assets)

为了增强智能体的表现力和沉浸感，系统支持智能体携带专属的私有媒体资产。

- **私有化存储**: 资产存储在智能体的专属目录下（`assets/`），确保数据的自包含性。
- **引用协议 (`agent-asset://`)**: 自定义协议，格式为 `agent-asset://{group}/{id}.{ext}`，支持 HTML / Markdown 行内渲染。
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
- `config/inputToolbar.ts` 提供简洁/完整预设、旧配置兼容及分区解析。全新配置采用简洁布局；旧配置缺失布局字段时沿用原入口与快捷操作平铺。未知 ID 保留配置并跳过渲染。
- 快捷操作栏独立展示全局、Agent 和 User Profile 关联的操作组，单项 `isEnabled !== false` 控制“操作区可见”，`groupQuickActionsBySet` 控制按组分行。显式关联的组沿用原显示语义，执行复用现有模板处理逻辑。旧布局中的 `quickActions` 字段在规范化时清理。
- 自定义工具栏排序复用 `VueDraggableNext` 的模拟拖拽，使用独立手柄，兼容开启原生文件拖放的 Tauri 窗口；筛选排序保留隐藏项和未知 ID 的位置。
- 自定义工具栏分为左侧操作、右侧状态和快捷操作。右侧支持续写模型、临时模型、画布状态、上下文 Token 和输入 Token 的独立显隐与排序；状态内容按运行条件出现，窄窗口中已开启的 Token 统计移入更多菜单。发送与停止固定在最右端。显示 Token 和快捷按钮分组从输入设置迁入布局编辑器，旧 `chat-input-settings` 偏好仅在新字段缺失时用于迁移。
- 编辑器挂载在 `LlmChat.vue`。分离输入窗通过 `open-toolbar-customizer` 动作在主窗口打开；布局通过 `saveInputToolbarLayout` 先持久化再发布，状态沿既有 ChatSettings 通道以完整快照同步，保证分离窗口初始同步后的数组显隐与排序更新一致。

#### 输入区上方面板插槽

- `MessageInput.vue` 在编辑器上方通过 `src/components/common/input-panel/InputPanelHost.vue` 承载当前功能面板。容器统一提供标题、可选摘要、标题操作插槽和折叠/关闭控件。公共 `InputPanelLayout.vue` 提供顶部常驻 `controls`、默认滚动内容与底部常驻 `footer` 插槽；Host 与动态业务组件复用该布局，折叠隐藏整块内容并保留状态。
- `src/composables/useInputPanel.ts` 通过组件树注入提供窗口内单面板状态：新功能替换当前组件，折叠保留当前组件状态，关闭清空插槽。再次点击已展开面板的入口时，按输入设置的 `panelRepeatClickAction` 折叠或关闭，默认关闭；点击已折叠面板始终展开。标题控件保持独立操作。偏好沿输入设置持久化，面板 UI 状态局限于当前输入容器，业务数据沿原存储和同步通道保存。
- 已接入输入设置、宏变量、会话列表、工具设置、Knowledge 引用和画布管理。工具栏组件映射与画布胶囊共用控制器，常驻按钮和更多菜单使用同一执行入口；原气泡锚点及分散的面板可见性状态已移除。
- 内容组件复用既有业务更新及跨窗口动作。宏插入和会话选择完成后关闭并返回编辑器；全局输入设置保持，会话/Agent 切换关闭其他上下文相关面板。响应式 props 保持输入可用性和 VCP 渠道状态同步。
- 默认由容器滚动；虚拟会话列表与宏选择器通过 `scroll: "content"` 接管内部滚动，容器提供确定高度。工具和 Knowledge 使用 `scroll: "layout"` 接入公共布局，顶部控件与底部操作常驻，按宽矮面板组织为可换行的横向工具栏，列表在剩余高度预算内滚动；工具与资料库列表按可用宽度排列为多列。Knowledge 异步请求按实例和上下文隔离；会话面板释放搜索任务，清除操作同时使待执行的防抖查询失效。
- 面板实测高度纳入编辑器空间预算，按钮关联内容区域并反映展开状态；关闭与 Escape 返回触发入口，窄窗口收纳后回到更多按钮。
- 六组内联面板根据实际内容参与分离窗口扩缩；短菜单和独立管理界面保留既有尺寸处理。面板限高使用屏幕可用空间，尺寸更新受屏幕工作区高度约束，更新期间的内容变化合并处理。

接入契约与实施状态见 [输入区上方功能面板插槽计划](./docs/Plan/input-composer-panel-slot-plan.md)。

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
- **完整单会话导出**: `ExportSessionDialog` 的四格式预览由 `session-exports/preview` 按会话保存版本生成，最终保存交 `session-exports/save` 持久任务。窗口只保留格式选择、固定时区／时间、阅读位置和预览投影；保存重新生成并校验预览摘要，过期会话或模型显示信息变化时保留旧目标并提示重试。复用原子文件发布及恢复日志，正文上限 64 MiB；完整备份始终保留整树和撤销历史，阅读型角色筛选重接保留节点。
- **窗口内容保存**: 截图在窗口渲染并编码 PNG，虚拟附件及正则预设在点击另存时固定编辑草稿。`backend-chat-output-client` 将字节写入专用同机暂存，`chat-outputs/save` 持久受理后持有输入并复用轻量原子文件发布；关闭或刷新窗口后任务继续，失败、取消和物理排空后释放输入。受理查询失败时保留暂存，确认未受理时由窗口清理，后台启动清扫遗留输入。`chat-outputs/diagnostics` 从会话仓储生成原有版本／条目结构，任务结果只保留路径与字节数。
- **分支导出**: `ExportBranchDialog` 只提交会话版本、目标消息、所选已保存 Agent 与导出选项，`branch-exports/preview` 生成 Markdown、JSON 或 Raw。共享排版位于 `shared/chat/branch-reading.ts`，保留压缩隐藏、范围后角色筛选、预设合并／独立、消息来源及附件文字替换。真实 Payload 在后台执行上下文管道，按角色筛选后的空结果保持为空。后台冻结预览正文，`branch-exports/save` 持久任务接管该正文；保存校验会话及所选 Agent 版本，复用原子发布与恢复日志。关闭预览取消旧请求，已接受保存保留内容；进程重启后通过任务回执读取结果，尚待导出的预览需刷新。
- **会话批量备份任务**: `BatchManagerDialog` 只选择文件／路径、提交保存态会话引用与冲突策略并刷新投影，`session-transfers` 私有持久任务负责路径读取、解析、压缩和文件发布。导出固定全部所选会话的预期版本；导入整批校验后同事务保存，覆盖要求与窗口观察版本一致，保留／跳过策略由仓储处理。原生失效通知刷新其他窗口，已加载会话通过基线读取器保留本地编辑稿；接受后的工作跨窗口刷新继续，可在工具任务查看进度与取消。
- **共享备份编解码**: `shared/chat/session-backup.ts` 支持完整单会话信封、旧平铺 JSON 及带元数据 ZIP，保留未知字段、附件引用和撤销／重做历史。输入、输出与 ZIP 展开总量上限 64 MiB，最多 4096 个会话；ZIP 成员名按大小写不敏感规则避让。`sessionImportExportService` 保留共享编解码入口；完整单会话及分支预览和保存已交后台，活动路径导出的其余入口继续迁移。
- **智能迁移**: `agent-manager/services/agentMigrationService` 负责处理不同版本间的配置结构差异，确保旧版 Agent 能够平滑升级到新架构。
- **资产打包**: 导出智能体时，会自动扫描并包含其引用的所有私有资产。

### 1.21. 工具调用系统 (Tool Calling System)

为了增强智能体的交互能力，系统实现了一套完整的工具调用流程。

- **分层审批策略**: `Auto`（自动批准已批准工具）/ `Manual`（所有调用均需手动批准）。
- **执行控制**: 支持 `parallelExecution` 和 `maxIterations` 防止模型陷入无限工具调用循环。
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
- **元数据保留**: 在管道执行的大部分阶段，消息保持包含附件引用的"中间格式" (Intermediate Format)，直到最后一步才由资源解析器转换为最终的 Base64 或 URL 格式。
- **灵活配置**: 所有处理器都实现了统一的 `ContextProcessor` 接口，支持独立的启用/禁用、优先级排序和错误处理。

### 2.2. 管道默认执行顺序（11 个内置处理器）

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
- **总开关与重试边界**: 转写总开关 `transcription.enabled` 为最高优先级，关闭时处理器短路，既不创建/等待任务，也不注入既有转写文本，并在消息侧统一按"不需要转写"呈现。自动重试与降级策略集中在 [`utils/transcriptionRetryPolicy.ts`](../../shared/chat/transcription-retry-policy.ts)：发送前的自动补建任务只针对 `none` 状态，`error` 视为终态；当模型本就依赖转写时，失败附件降级为文本占位。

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
- **对话树图**: 基于 Vue Flow + D3.js 实现的可视化工具，支持三种布局模式（树状/物理/静态）与子树拖拽嫁接。性能设计要点：
  - **O(1) 路径判定**: 通过显式字段投影与预计算的 `activePathSet` 和 `nodeDepthMap`，路径判定和深度计算均为 O(1)。
  - **响应式瘦身**: 缓存节点正则扫描结果，移除 `data._node` 死负载，缩小响应式遍历范围。
  - **按需挂载与图级反缩放**: Menubar 和重对话框（`ExportBranchDialog`、`MessageDataEditor`）采用 `v-if` 条件渲染，仅在悬停或打开时挂载；反缩放计算由 `FlowTreeGraph` 图容器统一维护 CSS 变量 `--graph-menubar-scale`，各节点无需独立更新 inline style。
  - **节点生成操作**: 节点操作栏读取统一运行时 `isNodeGenerating(messageId)`，生成中提供停止入口，并收起续写、创建分支与重生成操作；停止复用 `abortNodeGeneration(messageId)`，与消息列表保持相同的请求和工具调用收尾路径。
  - **D3 热路径**: Tick 回调及热路径使用 `Map` 索引，子树拖拽使用 `Set` 判定；HUD 关闭或页面停用时暂停 FPS 统计 RAF 循环；页面停用同时停止 D3 模拟与尺寸等待，返回时按待处理布局和剩余模拟热度恢复，已冷却布局保持稳定；主题调色板变更前做等值比较，防止无效触发。
- **输入编辑**: 支持 **CodeMirror 6** 与**原生 textarea** 双引擎驱动。原生 `ChatTextareaEditor` 组件绕过 Chromium 149+ 在 contenteditable 元素上首次 IME 合成事件被静默抑制的问题，与 CodeMirror 接口完全对齐，用户可在设置中自由切换。详见 [`chromium-149-ime-bug.md`](../../../docs/architecture/chromium-149-ime-bug.md)。
- **输入草稿与拖放增强**: 支持跨会话的草稿剪切与粘贴（全局草稿剪贴板同步），以及 H5 原生文件拖放（`useFileDrop` 双信号融合去重，支持直接导入 File 对象）。
- **面板尺寸调整**: 采用通用的 `useResizable` 组合函数，支持四个方向的尺寸调整，自动管理鼠标事件、光标样式与面板宽度配置的持久化，统一各工具面板的拖拽行为。
- **富文本渲染**: 消息内容由 `src/tools/rich-text-renderer/` 负责，代码块展示固定使用 CodeMirror + `IntersectionObserver` 延迟初始化，旧的 Monaco/CodeMirror 双引擎代码块设置已移除。
- **悬浮与外置操作栏**: 消息操作栏（`MessageMenubar`）采用外置独立渲染（外层通过 `display: flow-root` 触发独立 BFC），不再作为气泡内部 DOM 元素。彻底消除了气泡模式下的常驻空位占位，并杜绝了因圆角剪切（`overflow: hidden`）导致的操作菜单边框裁切问题。
- **工作区与导航**：`LlmChat` 左侧为 `ChatNavigationSidebar`，承接会话列表与智能体管理；右侧 `ChatWorkspace` 包含聊天正文和 `ChatSidePane` 多功能标签区。标签区提供固定起始页、参数页与多个子会话实例，内容定义统一登记在 `components/workspace/panelDefinitions.ts`。
  +- **布局与分离**：`ChatWorkspace` 使用实际可用宽度为聊天保留至少 380px、功能区保留至少 360px，其拖动上限随工作区宽度变化。缩窗仅收窄实际显示宽度，放大后恢复用户设定的宽度。窄窗主动展开时使用同一个内容宿主覆盖显示。`llm-chat:chat-area` 注册完整工作区，拖拽测量、外框、壁纸和缩放手柄都由外壳管理。输入框继续支持单独分离。
  +- **工作区状态与参数保存**：窗口根 `SyncServiceProvider` 持有唯一 Chat 同步服务。上游持有 `WORKSPACE_UI`，分离组件经 `llm-chat:workspace-ui` 提交语义动作；参数页在会话间共享并跟随当前 Agent，子会话标签按来源主会话分组，只保存布局偏好到 Chat UI 配置 2.0。参数及嵌套编辑器通过 `useChatParameterActions` 等待后台保存回执，模型参数侧栏提交变动字段和开关差量，同一字段发生并发冲突时提示重新编辑；单条预设保留修订合并语义，模型保存携带目标与渠道基线。子会话内容按显式子会话/任务身份读取，PiP 与标签间移交阅读位置。
  +- **气泡布局模式**: 支持在**卡片模式**和**气泡模式**之间无缝切换，通过 `BubbleLayoutConfig` 配置驱动。

详见 [`chat-area-ui.md`](./docs/architecture/chat-area-ui.md)。

---

## 4. 架构概览

本模块遵循关注点分离的原则，将状态、逻辑和视图清晰地分开。智能体配置与用户档案都是跨工具依赖：聊天运行时分别依赖 `agent-manager` 和 `user-profile-manager` 提供数据，但不拥有它们。

```mermaid
graph LR
    AM[agent-manager 数据层<br/>类型、Store、Storage、编辑器、资产] --> LC[llm-chat 运行时]
    UPM[user-profile-manager 数据层<br/>档案、全局默认、Storage、编辑器、头像] --> LC
    LC --> UI[聊天 UI 状态<br/>currentAgentId]
    LC --> SL[会话生命周期<br/>displayAgentId / greetings]
    LC --> EX[请求执行器<br/>执行快照]
    LC --> EP[有效用户档案<br/>Agent 绑定优先于全局默认]
    PORTAL[agent-manager 大厅] -->|设置当前智能体并导航| UI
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
  - `useAgentStore`（来自 `agent-manager`）: 智能体配置的外部数据源。`loadAgents()` 统一全量加载，调用方不应把索引项当成可安全持久化的半完整对象；需要时可通过 `loadAgentDetails()` 显式刷新指定智能体。
  - `useUserProfileStore`（来自 `user-profile-manager`）: 用户档案和 `globalProfileId` 的外部数据源。`loadProfiles()` 使用防重复请求的全量加载，`getEffectiveProfile()` 统一封装 Agent 绑定优先、全局默认回退的解析规则。
  - `useChatInputManager`: 会话级输入框草稿与附件状态管理。
  - `useLlmChatUiState`: UI 状态（侧边栏折叠、`currentAgentId` 等）。选择变化会更新最近使用时间，并在聊天上下文中将当前会话绑定到对应 `displayAgentId`。
- **Logic (Composables)**:
  - `composables/` 目录下封装了通用的核心业务逻辑。
  - 遵循**逻辑物理聚合**原则，特定组件的复杂逻辑（如树图）封装在组件目录下的 `composables/` 中。
  - **[`useStreamingMessageSources`](./composables/chat/useStreamingMessageSources.ts)**：管理窗口流式消息源；后台观察器将快照与流式正文投影到消息渲染。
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
    E --> F[原子接受用户节点、准备工具、助手和持久任务]
    F --> G[分支依赖与手动排队调度]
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
- 续写、重新生成及工具重新解析使用同一后台命令链。重新生成助手时以真实父节点为上下文末尾，保留工具证据。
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

---

### 6.1. 共享 Agent 执行核心

[`runChatOrchestration`](../../backend/chat/execution/chat-orchestrator.ts) 负责多轮执行逻辑。Bun 后台负责注入生产模型执行、工具协议与审批服务、会话树更新及持久化；共享核心仅依赖领域类型及可取消的标准计时器。生产入口为后台 [`ChatGenerationRuntime`](../../../src/backend/chat/generation-runtime.ts) 与 [`ChatSingleNodeRuntime`](../../../src/backend/chat/single-node-runtime.ts)，窗口通过命令提交和观察投影交互。请求与单节点执行参数统一位于 [`core/execution/types.ts`](../../backend/chat/execution/types.ts)；执行契约测试直接覆盖共享核心。

- 一次运行共用一个 `AbortController`，可由执行所有者提供。初始响应、工具节点和后续响应均进入同一运行的清理集合；取消会释放限速计时器，异步调度返回后再次检查信号。取消只标记仍在等待、排队或生成的消息，保留已完成的助手回复和工具结果。
- 工具请求先挂载并保存等待审批的节点，再进入执行。安全上下文、Agent 权限、派发深度和模型绑定沿现有审批/工具链透传；异步状态保存串行完成后才进入下一轮模型请求。
- 工具输出、本地媒体和会话分支沿既有格式保存。拒绝、静默或轮次耗尽在工具结果处结束；新一轮响应清空上一轮的推理、token 和请求时间元数据。
- 核心返回完成、取消或错误结果。审批取消即使以拒绝结果结算，仍按运行信号标记为取消，并保留工具审计。

`executeSingleNode`（[`core/execution/singleNodeExecutor.ts`](../../backend/chat/execution/single-node-executor.ts)）承接现有单节点请求路径，负责上下文组装、转写回退、续写定位、VCP 分段与分支、快照归因、可取消重试及回复收尾。后台单节点适配器注入管道、世界书/转写、参数过滤和渠道发送、节点树、响应缓冲、快照仓库与压缩服务。流式回调按请求尝试隔离，已结束或取消的请求丢弃迟到正文、推理、图片及 VCP 更新；普通与分段回复统一使用执行 Agent 归属。VCP 展示解析器位于共享 `src/utils/vcpToolBatchDisplay.ts`，原渲染器入口保留重导出。

`core/pipeline/executeContextPipeline.ts` 执行同一份有序处理器列表，日志和错误呈现由宿主注入。`core/pipeline/processors/` 包含全部 11 个生产处理器工厂，`createContextProcessors` 接收每个处理器所需的显式服务；Node 装配使用 `processor-list.ts`，序列化元数据与处理器工厂共用 `processor-catalogue.ts`。原 `context-processors/` 入口注入现有日志、检索、任务、转写、媒体与 Token 服务，并保留原公开导出。全局正则配置来自当前 `PipelineContext.settings`；单节点执行将同一 `AbortSignal` 交给管道，外部服务异步返回后检查取消，拦住迟到的宏、检索、转写和媒体结果。

`macro-engine/runtime/` 复用宏注册、三阶段处理、静态校验和上下文构建。后台按执行作用域装配配置、Recall/Knowledge、资产及所需宿主端口，共享处理器接收显式服务。详见[上下文管道架构](./docs/architecture/context-pipeline.md#23-执行所有者与共享处理器)。

Tauri、Electron 共用 Bun 生产生成运行时及模型执行核心；后台持久保存任务、工具审计与审批，前端通过命令客户端和观察投影交互。输入补全通过独立后台有界作用域执行，窗口按原会话与原文本确认回填；管道配置目录、版本保存及跨窗口通知已交后台；插件生命周期等剩余交接见[整体重构记录](../../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md)。

输入 Token 预估与历史消息重算／补齐由后台有界请求作用域处理。已受理发送的用户消息在上下文管道与转写准备后，复用本次执行的附件、长图计划和 Tokenizer 计算 `contentTokens`，随生成检查点保存后再发起模型请求。窗口只投影统计结果。

手动压缩后台入口为 [`ChatCompressionRuntime`](../../../src/backend/chat/compression-runtime.ts)，通过提交、查询和取消命令管理独立于观察窗口的任务。任务回执与摘要提交共用会话仓储事务；压缩期间受理的新问题在摘要发布后重读路径继续执行。工具栏与消息菜单通过后台压缩客户端提交，观察管理器恢复手动及自动任务进度、按身份取消，并以仓储基线保护新编辑后投影摘要。窗口刷新或关闭只结束本地观察，后台任务继续执行；当前迁移记录见整体重构计划第 57 节。

## 7. 数据持久化

请求记录的采集开关与文本预览设置由 Bun 的 `RequestSnapshotSettingsRepository` 保存；分析器使用版本化编辑投影，跨窗口更新保留未保存草稿，冲突时提供原命令重试和重新加载。正式模型执行从同一仓储读取已保存配置，设置文件随配置归档协调。详见 [`data-persistence.md`](./docs/architecture/data-persistence.md#4-请求记录与采集设置)。

为了性能和数据安全，聊天会话、智能体配置和用户档案均采用**分离式存储策略**，但它们的存储所有者不同。

- **会话存储**: `sessions-index.json`（索引，含收藏夹元数据 `favoriteFolders`）+ `sessions/{sessionId}.json`（完整数据）。收藏状态变更仅修改索引层，无需读写会话详情文件，确保高性能。
  - **选择槽独立写入**: 批量保存内容与索引元信息时不写入 `currentSessionId`；当前会话选择由独立且串行的写入路径提交。切换会话使用单调递增的请求序号识别过期响应，仅最新请求提交选择；删除或清空全部会话时显式清空选择槽。
- **智能体存储**: 由 Bun 的 Agent 仓储持有，位于 `agent-manager/repository/{agentId}.json`；`agents/{agentId}/agent.json` 用作外部编辑投影，目录继续保存头像和私有资产。`llm-chat` 通过 `useAgentStore` 的命令客户端读取和编辑，保存携带草稿版本；主聊天循环和 Agent 工具权限解析继续迁移。
  - **全量加载与手动刷新**: `loadAgents()` 读取所有完整智能体，避免索引与详情字段不一致；`refreshAgentFromFile()` 可从磁盘重新读取单个智能体并同步索引元数据。
  - **历史路径兼容**: 索引和实体读写前执行版本化收敛迁移；跨 WebView 锁保证同一时刻只有一个迁移者，目标有效文件优先，仅补入旧 `llm-chat/agents/` 或 `agents.migrated.bak/` 中缺失的配置与嵌套资产，成功后以完成标记常量时间跳过后续扫描。旧目录只读保留，资产路径解析继续兼容旧 `appdata://llm-chat/agents/...` 协议头。
- **用户档案存储**: 由 `user-profile-manager` 持有，位于 `user-profile-manager/user-profiles-index.json`（索引，含 `globalProfileId`）+ `user-profile-manager/user-profiles/{profileId}/profile.json`（完整档案），头像与档案文件放在同一专属目录。`loadProfiles()` 会全量读取完整档案。
  - **历史路径兼容**: 与 Agent 使用同一轻量协调机制，但索引合并规则保留在 `user-profile-manager` 内：目标条目优先、补入旧条目，空或损坏目标索引可从旧索引恢复，详情与头像只补缺失文件。迁移失败不写完成标记并可原地重试；头像解析继续兼容旧 `appdata://llm-chat/user-profiles/...` 协议头。

会话的目录结构、加载过程和历史迁移逻辑详见 [`data-persistence.md`](./docs/architecture/data-persistence.md)；智能体和用户档案的实际读写入口分别见 [`useAgentStorage.ts`](../agent-manager/composables/storage/useAgentStorage.ts) 与 [`useUserProfileStorage.ts`](../user-profile-manager/composables/storage/useUserProfileStorage.ts)。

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

> 2026-11-07 施工更新：展示配置、分离视图、设置表单和资产菜单已拆到各工具的 `.presentation.ts`，通过 `src/presentation/tools.ts` 注册。业务默认值独立于表单；工具发现和执行已读后台目录并提交持久任务，Agent 配置及工具调用权限已由后台仓储提供，聊天按当前已保存权限准入；会话仓储与用户树命令已接后台，聊天主生成已接后台持久任务与窗口发送箱，剩余服务继续交接。当前断点见[整体重构记录](../../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md)。

### 实发请求轨迹

[会话上下文轨迹](docs/architecture/context-trajectory.md)说明分支对照、会话内摘要及近期快照的保留范围。
