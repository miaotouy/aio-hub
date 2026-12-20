# Media Generator: 架构与开发者指南 (v1)

> 最后更新：2026-11-07

本文档旨在深入解析 `media-generator` 工具的内部架构、设计理念和数据流，为后续的开发和维护提供清晰的指引。

## 1. 核心概念 (Core Concepts)

普通提示词优化和翻译使用共用 `textResult` 的 `prompt` 字段，按实际模型能力选择提交工具或 JSON 格式。结果在生成时逐段预览，完整提示词通过校验后由用户显式应用。格式错误、拒答或截断沿优化失败状态展示，并清除本次未完成的预览；取消或关闭面板会中止请求。

新配置的提示词优化输出预算默认为 16K（16,384），翻译输出预算使用共享默认值 65,536，命名预算为 4096。输出预算控件和请求均取 128K（131,072）与实际模型 `tokenLimits.output` 的较小值，模型未声明输出限制时使用 128K。

话题命名复用 Chat 的标题提交协议：支持工具调用时优先指定 `submit_topic_title`，从 `title` 参数提取标题；渠道拒绝工具调用时回退到 JSON，再按需回退到文本解析。命名默认关闭思考，思考模型在重试时额外预留 4096 tokens；关闭“命名时关闭思考”后按 Chat 的模型能力策略处理。追加预留后的请求总预算同样受模型输出上限和 128K 限制。加载旧配置时，将早期的 40 token 命名预算升级为 4096，其他已保存预算继续沿用。

`media-generator`（媒体生成中心）是一个基于**会话-任务双轨制**架构的一站式媒体生成工作站。它将"多轮会话交互"与"异步任务执行"两条逻辑线解耦，同时通过树形分支结构管理复杂的生成实验。

### 1.1. 会话与任务双轨架构

系统采用**双轨架构**：一条轨道是**会话树 (Session Tree)**，管理用户与 AI 之间的交互历史，支持分支、重试和上下文选择；另一条轨道是**全局任务池 (Global Task Pool)**，管理所有生成任务的执行状态、进度和结果。

```
用户操作
    │
    ├─→ 会话树 (Session Tree)
    │   ├── 节点 (MediaMessage) — 消息内容、元数据
    │   ├── 分支 (Branch) — 多版本探索
    │   └── 活跃路径 — 当前上下文线
    │
    └─→ 任务池 (Task Pool)
        ├── 任务 (MediaTask) — 生成参数、状态、结果
        ├── 进度追踪 — progress / statusText
        └── 结果资产 — resultAssetIds / resultAssets
```

- **为什么解耦？** 一个任务可能对应会话中的一个 Assistant 节点，但任务的状态管理（进度、中止、重试）需要独立于 UI 状态进行。
- **关联方式**: 通过 `taskSnapshot` 元数据桥接。每次创建任务时，在对应的 Assistant 节点上保存 `metadata.taskSnapshot`（任务参数快照），用于重试时恢复参数。

### 1.2. 树形分支结构 (Branch Tree)

与 `llm-chat` 一致，会话历史采用树形结构而非线性列表：

```
Root (system)
  └─ User: "画一只猫"           ← 分支 A
      ├─ Assistant: [结果 A1]   ← 活跃叶节点
      └─ Assistant: [结果 A2]   ← 分支 B（重新生成）
          └─ User: "加个帽子"   ← 在分支 B 上继续
              └─ Assistant: [结果 B1]
```

- **节点 (Node)**: `MediaMessage`，包含 `id`、`parentId`、`childrenIds`、`lastSelectedChildId`。
- **活跃叶节点**: `activeLeafId` 指向当前正在查看/编辑的路径最深端的节点。
- **分支切换**: 通过 `lastSelectedChildId` 记忆用户在每个父节点下最后一次选择的子节点。
- **重试语义**: `regenerateFromNode` → `createRegenerateBranch` 创建兄弟节点 → 生成新结果。

### 1.3. 全局任务池 (Global Task Pool)

工作台任务池是一个**跨会话的全局单例**，由 `useMediaTaskManager` 管理。任务列表同时通过 `useAgentMediaTasks` 读取后台 `media-generator:agent` 生成任务，合并显示状态、进度和资产预览；取消 Agent 任务直接调用后台取消入口。

Agent 任务以后台记录为准，列表挂载后分页加载历史并定时更新；工作台快速生成视图和独立任务页共用这份状态，最后一个列表关闭后停止更新。完成结果从资产库加载，完整生成元数据可用时支持恢复到工作台编辑。移除列表中的 Agent 任务只将 ID 保存到 `media-generator/agent-task-list.json`，聊天回执和资产继续保留。

`useMediaTaskOverview` 合并工作台、Agent 和 `useComfyTasks` 的记录，供快速视图、任务页与运行角标共用。工作流按 `runId` 关联后台进度与运行快照，重取沿用原卡片。应用结果从后台回执按需读取，编辑器直接使用已收录的资产 ID。缺少后台状态的旧运行显示 `unconfirmed`，可按原任务重取。列表移除沿用上述隐藏配置，工作流 ID 带 `comfy:` 前缀。

以下持久化与自动清理规则适用于工作台：

- **持久化**: 任务列表自动保存到 `{appDataDir}/media-generator/tasks.json`，通过 `watch` 监听变化自动防抖保存。
- **状态转换**: `pending → processing → completed | error | cancelled`
- **生命周期**: 从提交生成开始，到生成完成/失败/取消结束。任务完成后保留在池中供 UI 展示，可通过 `autoCleanCompleted` 配置自动清理。

### 1.4. 持久化策略 (Persistence Strategy)

采用**分离式存储**方案，参考 `llm-chat`：

- **索引文件**: `sessions-index.json` — 轻量级列表，快速加载会话概览
- **会话详情文件**: `sessions/{id}.json` — 完整的树形节点数据
- **任务文件**: `tasks.json` — 全局任务池
- **设置文件**: `settings.json` — 全局用户偏好与生成配置，由 `useMediaGenPersistence` 负责加载、监听和防抖保存

```
{appDataDir}/media-generator/
├── sessions-index.json          # 会话索引（版本 + 列表 + 当前 ID）
├── tasks.json                   # 全局任务池
├── settings.json                # 用户设置
└── sessions/
    ├── {uuid-1}.json            # 单个会话完整数据
    ├── {uuid-2}.json
    └── ...
```

**索引同步**: 启动时通过 `syncIndex()` 扫描物理文件与索引进行比对，自动补全新增会话、移除已删除会话的索引项。

## 2. 核心业务逻辑 (Core Business Logic)

### 2.1. 生成提交流程

聊天工具在 Worker 内读取授权的参考资产。带参考附件的内部媒体请求按媒体输入预算受理，并计入媒体队列的累计容量；普通渠道 RPC 仍使用内联消息上限。

桌面同步图片、语音生成及视频/音乐任务通过 `useLlmRequest → background-channel-client → ChannelTaskRuntime` 执行，由应用级 Worker 持有渠道快照、凭据选择、请求、回退与取消。Blob 参考图/遮罩按需分块交接，文件引用由宿主读取；较大预览通过独立任务资源分块恢复后交给原预览回调；连续帧合并为最新预览，缓存紧张时沿用上一帧。终态媒体通过任务资源引用分块取回，并恢复原 Base64 / ArrayBuffer 契约。刷新提交窗口后，已接受的模型请求继续执行。

工作台维护会话树、参考资产准备和任务卡持久化。桌面生成携带 `mediaOutput` 提交后台，共用媒体队列并在后台入库；浏览器回退使用本地队列和入库流程。

Suno 和 MiniMax 音乐执行由同一后台持有，Suno 返回全部音频/视频/封面，MiniMax 保留歌词生成、器乐、翻唱及 URL / hex 音频。Suno 收到上游任务回执后固定成员；MiniMax 成功生成歌词后固定成员，后续合成失败停止。

MiniMax 两步翻唱的 `useMiniMaxCoverWorkflow` 使用 `useLlmRequest` 提交显式 `musicAction: "cover-preprocess"`，后台读取凭据并执行预处理，较大音频通过输入引用分块交接。返回的 `musicCoverPreprocess` 投影为工具现有特征、歌词、结构和时长；音频源标识、24 小时有效期及表单回填仍由工具维护。随后按明确绑定提交特征翻唱。

视频由后台持有创建、轮询和下载，进度与上游任务 ID 回传工具。虚拟视频创建前的明确可重试失败可转备，上游接受任务后固定物理渠道；轮询/下载失败保留停止归因。取消与期限覆盖本地等待和传输，远端作业终止取决于 Provider 能力。

当用户在工作台点击"生成"时：

```
1. 翻译 (可选)
   └─ useMediaGenAILogic.translatePrompt — 将中文提示词翻译为目标语言

2. 构建任务
   └─ useMediaGenerationManager.buildTask — 创建 MediaTask 对象
       ├─ 生成 UUID 作为 taskId
       ├─ 打包所有参数（提示词、模型、尺寸、seed 等）
       └─ 确定是否包含上下文（根据模型能力自动判断）

3. 注册任务
   └─ useMediaTaskManager.addTask — 加入全局任务池

4. 创建节点
   └─ useTaskActionManager.addTaskNode — 在会话树中创建节点
       ├─ 创建/复用 User 节点
       └─ 创建 Assistant 节点（设置 metadata.taskSnapshot）

5. 自动命名 (条件触发)
   └─ useMediaGenAILogic.generateSessionName — 达到阈值后自动生成标题

6. 执行生成
   └─ useMediaGenerationManager.executeGeneration
```

### 2.2. 生成执行流程

`executeGeneration` 是核心方法：

```mermaid
sequenceDiagram
    participant Store as mediaGenStore
    participant Manager as useMediaGenerationManager
    participant Rules as useMediaGenParamRules
    participant LLM as 后台渠道任务
    participant Asset as 后台资产目录

    Store ->> Manager: executeGeneration(task, contextMessages, config)
    Manager ->> Manager: 创建 AbortController (支持中断)
    Manager ->> Manager: 处理参考图 (Asset → Base64)
    Manager ->> Rules: sanitizeParams(params, rules)
    Rules -->> Manager: 清洁后的参数
    Manager ->> Manager: applyContextRules(contextMessages, task)
    Manager ->> Manager: 构造请求参数
    Manager ->> LLM: sendRequest(options, mediaOutput)
    LLM ->> LLM: 等待共享媒体槽位 (支持取消)
    LLM ->> LLM: 生成并等待上游结果
    LLM ->> LLM: 下载或解码媒体，写入文件元数据
    LLM ->> Asset: 导入文件并关联生成参数
    Asset -->> LLM: Asset 对象
    LLM -->> Manager: generatedAssets { assets, assetIds }
    Manager ->> Store: updateTaskStatus(taskId, "completed", { resultAssets })
```

**关键子流程**:

#### 2.2.1. 视频与音频生成

视频生成链路支持 Ark/Agnes 视频 API，并通过统一路径处理远程媒体下载、模型选择、失败重试和错误信息复制。新增生成 Provider 或任务结果类型时，应同时检查 `useMediaGenerationManager`、`MediaTaskCard`、`MediaGallery` 和 `useMediaGenPersistence`，避免只更新请求适配器而遗漏任务展示或持久化。

#### 2.2.2. 参数清洁 (Param Sanitization)

`useMediaGenParamRules.sanitizeParams` 根据模型信息中的 `mediaGenParams` 规则：

- 剔除模型不支持的参数（如 `negative_prompt`、`quality`、`style`）
- 校验参数值是否在有效范围内（如 `n` 在 1~10 之间）
- 对 xAI/Gemini 等特殊模型进行参数适配（如 `aspect_ratio` + `resolution` 替代 `size`）

**透明图输出**：模型编辑和元数据规则共用「高级与输出参数 → 透明图输出」。创建、导入或显式应用预设时写入 `mediaGenParams.transparency`。已有渠道可以单独修改。工作台和 Agent 通过 `shared/image-transparency.ts` 读取模型快照；`list_models` 与 `get_model_parameters` 在图片模型上返回 `transparency`。

| 值 | 使用方式 |
| --- | --- |
| `parameter` | 发送 `background=transparent`；可选输出格式时使用 PNG 或 WebP。 |
| `prompt` | 在提示词中明确要求 Alpha 通道。宫格自动加入透明要求，并在支持时选 `background=auto`。 |
| `native` | 透明专用模型。宫格固定透明，省略背景参数。 |
| `unsupported` | 明确禁用透明输出，或仅能输出 JPEG 等缺少 Alpha 通道的格式。 |
| `unknown` | 缺少能力信息，宫格使用纯色底。仅作为查询结果。 |

旧快照若已启用 `background` 且选项含 `transparent`，按 `parameter` 处理。显式标注优先，兼容渠道可改用 `prompt`。模型选择和回退仍由渠道管理。型号依据和出图样例见[宫格试作记录](./docs/Plan/sticker-sheet-presets.md#透明图能力依据)。

#### 2.2.3. 上下文规则 (Context Rules)

`applyContextRules` 决定哪些历史消息作为多轮上下文的输入：

- **无上下文模式**: 只保留最后一条 User 消息
- **自动上下文模式**: 决定是否包含上一轮的生成结果作为参考图（仅当模型能力支持视觉输入或迭代微调时）；上下文必须由显式模式或 `contextMessageIds` 控制
- **手动选择模式**: 使用 `contextMessageIds` 精确指定上下文消息

#### 2.2.4. 资产处理 (Asset Handling)

桌面工作台通过 `mediaOutput` 指定入库目标。后台渠道任务收到 `images`、`videos` 或 `audios` 后，由 [资产入库适配](../../background-runtime/media-generation.ts)调用 `storeGeneratedMedia`：

1. 解码内嵌媒体，或下载上游的 HTTP(S) 结果。上游请求和下载入库各有超时预算，取消信号贯穿两段。
2. 在文件中嵌入生成参数；按配置写入 MP3/WAV 标准音频标签。
3. 导入统一资产目录，将生成参数写入 `derived/media-generator/{date}/{assetId}.json` 并关联资产。
4. 渠道任务终态返回资产对象和 ID，工作台直接更新任务卡。没有后台运行时时，工作台沿用同一套入库算法及前端资产适配。

入库全部失败时，工作台保留渠道返回的 HTTP(S) 媒体地址。任务卡和会话可查看地址、用系统浏览器打开，或用原地址重试下载和入库；重试沿用工作台当前的入库设置，成功后更新原任务。仅返回内嵌媒体的任务仍可重新生成。

### 2.3. 结果展示

视频任务支持预览海报与悬停播放，完成任务卡可直接打开文件位置；音频任务的波形加载与持久化纳入任务卡展示。任务卡凭资产引用展示产物，生成参数由入库阶段统一写入。

### 2.4. 重试/分支流

当用户在某个 Assistant 节点上点击"重新生成"：

```
regenerateFromNode(messageId, temporaryModel?)
  ├─ nodeManager.createRegenerateBranch(session, targetNodeId)
  │   ├─ 找到目标节点
  │   ├─ 如果目标是 Assistant → 找到其父 User 节点
  │   ├─ 如果目标是 User → 直接使用该节点
  │   └─ 在用户节点下创建新的 Assistant 节点 (status: "generating")
  │
  ├─ taskActionManager.getRetryParams(messageId)
  │   └─ 从 taskSnapshot 恢复参数
  │
  ├─ mediaGenerationManager.buildTask(options, type)
  │   └─ 复用参数，但 taskId = assistantNode.id
  │
  └─ mediaGenerationManager.startGenerationWithTask(task)
      └─ 直接调用 executeGeneration(task)
```

### 2.5. 会话切换流程

```
switchSession(sessionId)
  ├─ 检查 sessionDetailMap，如果详情未加载
  │   └─ storage.loadSessionDetail(sessionId) — 按需加载
  ├─ 填充：nodes / rootNodeId / activeLeafId / inputPrompt / currentConfig
  ├─ 不自动持久化（仅更新索引中的当前会话 ID）
  └─ 触发 UI 重渲染
```

### 2.6. 初始化与自愈 (Self-Healing)

初始化时，`useMediaGenPersistence.init()` 执行以下自愈逻辑：

1. **Stale Generating 节点修复**: 加载时如果检测到 `status === "generating"` 的节点（上次应用崩溃/重启遗留），自动将其标记为 `error`。
2. **ActiveLeaf 修复**: 如果 `activeLeafId` 指向中间节点（有子节点的节点），自动修复为最深叶子节点。
3. **根节点自愈**: 如果没有根节点，自动创建一个。
4. **索引同步**: 扫描物理目录与索引文件比对，修复不一致。

运行时，Store 通过 `watch` 持续监控 `generatingNodes` 与 `nodes` 的对应关系，一旦检测到任务已完成但节点仍处于 "generating" 状态的"僵死节点"，自动修复其状态。

## 3. 架构概览

### 3.1. 分层架构

```mermaid
graph TD
    subgraph UI Layer[UI 层 - Vue Components]
        MediaGeneratorView
        MediaWorkbench
        MediaGenerationInput
        MediaGenerationInputToolbar
        ParameterPanel
        MediaTaskList
        MediaGallery
        MediaSettings
        SessionManager
        QuickTaskView
        AssetGallery
        GenerationStream
        GenerationInfoDialog
        subgraph Message[消息组件组]
            MessageList
            ChatMessage
            MessageContent
            MessageHeader
            MessageMenubar
            BranchSelector
            ExportBranchDialog
            MessageDataEditor
        end
    end

    subgraph State Layer[状态层 - Pinia Store]
        mediaGenStore
    end

    subgraph Logic Layer[逻辑层 - Composables]
        useNodeManager
        useBranchManager
        useSessionManager
        useTaskActionManager
        useMediaGenerationManager
        useMediaTaskManager
        useMediaGenInputManager
        useAttachmentManager
        useMediaGenParamRules
        useMediaExportManager
        useInputResize
        useGenerationInfoViewer

        subgraph Logic[逻辑子模块]
            useMediaGenAILogic
            useMediaGenBatchMode
            useMediaGenPersistence
        end
    end

    subgraph Service Layer[服务层 - Services]
        useMediaStorage
    end

    subgraph Resource Layer[资源层 - Tauri API & 物理文件]
        PhysicalFiles[物理文件系统]
        LlmApis[LLM API 请求]
        AssetManager[资产管理器]
    end

    UI Layer --> State Layer
    UI Layer --> Logic Layer
    State Layer --> Logic Layer
    State Layer --> Service Layer
    Service Layer --> Resource Layer
    Logic Layer --> Resource Layer
```

### 3.2. 核心角色与职责

#### 3.2.1. Pinia Store: `mediaGenStore`

**核心业务状态的中心管理者**。负责编排所有会话管理、任务管理、节点操作和持久化。

- **状态**:
  - `sessionIndexMap` / `sessionDetailMap`: 会话索引和详情 Map
  - `nodes`: 当前会话的节点池
  - `rootNodeId`: 根节点 ID
  - `activeLeafId`: 当前活跃叶节点 ID
  - `tasks`: 全局任务列表
  - `settings`: 用户配置
  - `currentConfig`: 当前生成配置（类型、参数等）
  - `inputPrompt`: 输入框内容
  - `attachments`: 输入框附件（通过 `useAttachmentManager` 委托暴露，Store 自身不持独立的附件 ref；随会话详情 `inputAttachments` 持久化）

- **职责**:
  - 协调 `useMediaPersistence`、`useSessionManager`、`useNodeManager`、`useTaskActionManager` 等模块
  - 提供高级操作 API（`submitTaskInSession`、`regenerateFromNode`、`switchSession`、`saveToBranch` 等）
  - 维护状态自愈 (watch 僵死节点修复)

#### 3.2.2. `useNodeManager` (节点管理器)

**纯树形节点操作逻辑的封装**。不包含任何业务逻辑，只负责节点的增删改查和路径计算。

- **能力**: 创建节点、添加到会话树、硬删除（级联删除子节点）、获取路径、寻找最深叶子、创建重试分支
- **关键方法**:
  - `createNode(config)`: 创建节点对象
  - `addNodeToSession(session, node)`: 添加节点到会话树（更新父子关系）
  - `hardDeleteNode(session, nodeId)`: 硬删除节点及所有子节点
  - `getNodePath(session, nodeId)`: 获取根节点到指定节点的路径
  - `findDeepestLeaf(session, nodeId)`: 寻找最深叶子节点（遵循 `lastSelectedChildId`）
  - `createRegenerateBranch(session, targetNodeId)`: 创建重新生成分支

#### 3.2.3. `useBranchManager` (分支管理器)

**用户交互层面的树结构操作**。负责编辑、删除、切换分支等业务语义的操作。

- **能力**: 删除消息、切换分支、编辑消息、复制分支、获取兄弟节点
- **注意**: `createBranch` 仅执行"复制语义"——创建源节点的副本，不再自动触发重试

#### 3.2.4. `useMediaGenerationManager` (核心生成引擎)

**媒体生成的核心业务引擎**。负责任务构建、参数处理、请求发送和结果处理。

- **能力**:
  - `buildTask(options, type, translatedPrompt?)`: 构建任务对象（纯函数）
  - `executeGeneration(task, contextMessages?, config?)`: 准备请求并提交后台；浏览器使用本地队列
  - `startGenerationWithTask(task)`: 直接从现有 Task 启动（用于重试）
  - `abortTask(taskId)` / `abortAll()`: 取消排队任务或中止运行中任务
  - 以后台返回的资产引用更新任务结果

桌面 Worker 从 `media-generator/settings.json` 读取 `maxConcurrentTasks`（默认 6，范围 1–10），工作台与 Agent 共享。队列等待期间会重新读取设置；降低上限会让后续任务等空位，已有任务照常执行。每个槽位从启动渠道请求持有到资产入库与任务收尾，普通渠道请求有独立的运行额度。`autoCleanCompleted` 开启时，已完成任务在 5 分钟后从全局任务池移除，但会话树中的结果节点保留。应用启动时，持久化的 `pending` / `processing` 任务会恢复为 `error`，因为远程媒体请求不支持跨进程续接。

#### 3.2.5. `useMediaTaskManager` (任务池管理器)

**全局任务池的单例管理器**。所有任务的生命周期统一在此管理。

- **全局单例**: `globalTasks` 是一个模块级 `ref`，确保跨组件共享
- **自动持久化**: 通过 `watch(globalTasks, ...)` 自动触发防抖保存
- **能力**: 添加/更新/移除/获取任务、统计信息
- **运行时控制**: 为浏览器回退同步最大并发数；完成任务按 5 分钟延迟自动清理；重启时将未恢复的 pending/processing 任务落为 error

#### 3.2.6. `useMediaGenInputManager` (输入管理器)

**输入框状态管理及跨窗口同步**。采用单例模式（`getOrCreateInstance`），管理输入内容、附件和跨窗口状态同步。

- **跨窗口同步**: 通过 `useStateSyncEngine` 和 `useWindowSyncBus` 实现增量/全量同步
  - 使用 `calculateDiff`/`applyPatches` 做增量同步
  - 使用 `VersionGenerator` 防止旧版本覆盖新版本
  - 支持防抖推送（100ms）

##### 输入工作区与功能面板

`MediaGenerationInput.vue` 用于会话和快捷生成两种模式，从上到下依次为功能面板、附件、提示词编辑器、工具栏与发送/停止操作。工具栏左侧提供模型胶囊、规格摘要和上下文开关，右侧提供附件、快捷提示词、提示词优化和输入框展开操作。规格配置、快捷提示词与提示词优化共用单面板槽位。展开时填满当前可用编辑高度，附件与功能面板占用从高度预算中扣除；收起恢复自适应或手动高度，拖拽退出展开，双击顶部手柄恢复自适应。

- `MediaModelPopover.vue` 用向上气泡承载媒体类型与模型选择，复用 `useSelectableLlmModels` 的渠道排序、能力过滤和当前已选回显。类型切换保留气泡，选定模型后关闭；超过 8 个候选时提供搜索。
- `media-params` 规格面板的内容高度上限为 340px，复用 `ModelParameterFields.vue` 的 compact 网格；标题中的模型名随选择更新，支持恢复默认与展开侧栏。切换媒体类型时保留规格面板，切换会话或工作台模式时关闭。
- 图片模式的「快捷提示词 → 宫格预设」使用独立的清单事件。内置内容见 `sheetPresets.ts`，个人套装随 `settings.sheetPresets` 持久化，可编辑的 `sheetDraft` 随会话输入和跨窗同步保存。窄窗下工作台两侧面板临时浮出，保留宽窗偏好。
- 图片优化识别 `【随便表情】`、现有草稿和面板里的规划选择。规划请求使用独立的 `{ prompt, cells }` JSON 约定，流结束后由 `utils/sheetPlanner.ts` 校验行列和唯一性。用户确认后一起替换正文和清单。仅翻译仍走普通文本路径。
- 预览和提交共用 `assembleSheet`。任务输入的 `prompt` 为实际绘图正文，`editablePrompt` 和 `sheetPlan` 随 `MediaAssetOutput` 送至入库逻辑。每张图片各自写入派生生成记录，模型参数和图片内嵌元数据只使用原有字段。查看器从当前资产读取清单，核对图片身份后打开独立的切图副本。切图器用行列坐标保存命名、选取和去底设置，同一弹窗内按目标与行列记录已写入的格子。
- 侧栏与输入区共用 `useMediaGenParameterState`。`MediaWorkbench` 只挂载一次 `useMediaGenParameterSync` 处理上下文和 MiniMax 模式同步。切换模型时应用模型声明的默认规格并清理不支持的字段，保留兼容的歌词、朗读指令与翻唱预处理结果；显式恢复默认时重建当前类型参数。尺寸为 `auto` 时，侧栏、规格面板和摘要均显示自动尺寸，切换自定义后再编辑具体宽高。参数摘要通过 `parameterSummary.ts` 生成，并以模型规则清洗后的类型默认值统计可见次级参数的改动。输入容器按实际宽度分级收起标签：960px 及以下收起快捷提示词与提示词优化文字，760px 及以下收起参考附件文字，600px 及以下收起上下文文字，480px 及以下将主力区与辅助区分行。图标按钮保留悬停提示与可访问名称，模型名和规格摘要随剩余空间截断。
- 与 Chat 复用 `src/components/common/input-panel/InputPanelHost.vue`、`InputPanelLayout.vue` 及 `src/composables/useInputPanel.ts`。标题操作、单面板替换、折叠保留状态、Escape 关闭与返回入口焦点遵循[公共组件契约](../../components/common/README.md#inputpanel)。
- 再次点击已展开面板的入口默认关闭；可在媒体设置的“界面与交互”中将 `panelRepeatClickAction` 改为折叠。偏好沿媒体全局设置持久化，会话和快捷生成共用；点击已折叠面板始终展开，标题栏折叠与关闭控件保持独立。
- 快捷词库将分类与提示放入 `controls`，词条在默认内容区滚动；选择词条后按编辑器选区插入，关闭面板并恢复光标。
- 优化面板声明 320px 内容高度上限，按表单内容自然撑开，并随输入区可用空间收紧。模型、处理模式、语言放入 `controls`，面板宽度达到 680px 时标题与下拉框同行，较窄时上下排列，附加要求与优化结果由布局内容区统一滚动，宽度充足且已有结果时改为等宽双列，标题与内容框上下对齐，附加要求输入框填满列高，优化结果独立滚动；开始优化、取消、应用放入 `footer`，底部左侧居中排列“参考附件图片”开关、可见的参考状态与帮助图标，空间不足时自然换行；纯文本模型显示“当前模型仅处理文本”，开关按当前能力与处理模式展示实际可用状态并置灰，用户偏好保留供切回视觉模型时恢复；帮助图标提供进一步说明（默认开启，偏好随全局设置保存；关闭时跳过图片读取，仅翻译模式使用纯文本，图片输入受优化模型视觉能力约束），右侧保留操作按钮，窄面板自动换行。下拉菜单挂载到页面，跨过面板滚动边界。
- 优化读取当前草稿，应用结果通过编辑器原生文本替换记录撤销历史并聚焦编辑器；结果图片可直接添加到参考图输入，拖放支持批量文件。折叠保留优化进度与表单状态，关闭、替换或切换媒体类型/会话会释放面板并中止其进行中的请求。
- 面板可用高度随视口与附件变化，`useInputResize` 同时扣除面板和附件高度；手动调整的编辑器高度也随可用空间收缩。

#### 3.2.7. `useMediaStorage` (持久化存储)

**文件系统存储层**。所有文件读写操作集中于此。

- **配置管理器**: 使用 `createConfigManager`（带版本支持的 JSON 配置管理器）管理索引、任务、设置
- **会话管理**: 独立的 `loadSession`/`saveSession`/`deleteSession`
- **索引同步**: `syncIndex()` 根据成功的目录扫描结果更新索引；扫描失败时展示已有索引并留待重试。索引读取失败会阻止后续索引修改，保存使用原子替换。
- **详情往返**: `loadSessionDetail()` 返回 `inputPrompt` 与 `inputAttachments`，会话懒加载、切换和再次保存时完整保留输入草稿。

#### 3.2.8. `useSessionManager` (会话管理器)

**会话 CRUD 业务的封装**。负责创建会话对象、加载会话列表、持久化会话。

- **能力**:
  - `createSessionObject(name?)`: 创建全新的会话对象（包括根节点）
  - `createDefaultTypeConfig()`: 创建默认的媒体类型配置模板
  - `loadSessionsIndex()`: 加载轻量级索引
  - `persistSession(session)`: 持久化单个会话

#### 3.2.9. `useTaskActionManager` (任务-节点关联器)

**任务与节点的桥接层**。负责创建任务节点（同时操作任务池和会话树），以及提取重试参数。

- **能力**:
  - `addTaskNode(task, attachments)`: 在会话树中创建 User 和 Assistant 节点，同时注册任务
  - `getRetryParams(messageId)`: 从现有节点的 `taskSnapshot` 恢复重试参数

#### 3.2.10. AI 辅助逻辑 (`useMediaGenAILogic`)

**AI 辅助功能的封装**。包括会话自动命名和提示词翻译。

- `generateSessionName(sessionId, currentName)`: 提取活跃路径的上下文，调用 LLM 生成标题
- `translatePrompt(text, targetLang?)`: 调用 LLM 翻译提示词（失败回退到原文）

#### 3.2.11. 持久化编排 (`useMediaGenPersistence`)

**持久化逻辑的编排者**。负责初始化加载、手动触发持久化、以及通过 `watch` 自动监听保存。

- **初始化自愈**: `init()` 方法中包含完整的自愈逻辑
- **防抖保存**: 输入和配置变化通过 `watch` 自动触发 `debouncedPersist`（Store 层 1 秒防抖）。注意 `useMediaStorage` 内部还有一层独立的 2 秒防抖（`debouncedPersist`），形成双层防抖设计。
- **设置自动保存**: 设置变化通过独立的 `watch` 自动保存

### 3.3. Agent 集成

后台 `media-generator:agent` 提供 `list_models`、`get_model_parameters`、`generate`、`get_task_status` 和 `cancel_task`。图片、视频、语音和音乐共用「生成媒体」的启用和免审批设置。旧角色的四项开关全部开启时，沿用开启状态；部分开启时，合并后的开关默认关闭，提示用户确认。免审批按相同规则单独迁移。已有的统一设置优先。

用户在「媒体生成中心 → Agent 模型」中为每类媒体添加多个渠道模型。点击「设为默认」将该模型移到首位并保存，其余模型保持原有顺序。首个可用绑定作为默认模型；生成调用可通过 `model` 指定列表中的完整模型标识，省略时沿用默认模型。旧单模型字符串按单项列表读取，新设置保存为模型标识数组。绑定留空或失效时，调用返回对应设置入口。

`list_models` 列出全部已绑定且可用的模型、渠道和生成方法，`model` 是完整的渠道模型标识，`isDefault` 标记默认模型。`get_model_parameters` 接收 `kind`（`image`、`video`、`speech` 或 `music`）和可选的 `model`，返回对应模型的参数名、类型、必填标记、默认值、可选值和约束。`generate` 只公布公共字段，模型参数放在 `params` 中，图片引用放在 `inputs` 中。查询结果用 `path` 标明嵌套字段的位置，查询与生成共用同一份模型定义。自由尺寸的快捷预设以示例返回，宽高和像素限制单独列出。

`generate` 通过 `kind` 选择媒体类型。图片的 OpenAI Images 与 Responses 协议支持扩展字段，后者写入 `tools` 中的 `image_generation` 对象。`get_model_parameters` 在该参数下列出协议、保留字段、数量范围和示例。普通参数先按模型配置整理，显式 `params` 通过 `providerParams` 独立传递，在适配器组包时覆盖同名字段。`params.n` 单独校验并写入生成数量，导出预检与请求共用。JSON 保留原始类型，编辑请求的 multipart 参数只接收字符串、数字和布尔值。附件仍走资产引用。渠道选定后复核实际协议，遇到不兼容的成员会在发送前提示。详见[调用示例与统一入口计划](./docs/Plan/agent-media-generation.md)。

`generate` 默认同轮交付。本地角色聊天可显式传入 `async: true`，审批和预检完成后由聊天工具循环返回原工具任务的 `task_id`，共享后台继续执行。原会话同一角色可用 `get_task_status` 取回附件，生成与查询权限均需有效。`cancel_task` 单独授权，取消已受理的异步生成。VCP 节点沿用同步交付。详见[异步生成](./docs/Plan/agent-media-generation.md#本地聊天先回执稍后取回)。

`get_task_status` 省略参数时列出当前角色在本会话中最近 20 个生成任务摘要，包含状态、进度、错误或成品资产 ID；传入生成回执的 `task_id` 可查完整成品路径和导出结果。历史 `generate_*` 回执和新任务均可查询。`queue_ms` 记录等待媒体队列槽位的耗时，`execution_ms` 从取得槽位计到资产入库完成。图片回执按可用信息提供 `requested_size` 和 `assets[].actual_size`，实际像素来自资产入库读出的宽高。

`generate` 支持可选的 `export_path` 与 `allow_overwrite`。单份结果可指定带扩展名的文件路径，多份结果使用已有目录或以 `/`、`\` 结尾的新目录，目录内沿用资产原文件名。后台在调用模型前通过共用文件授权检查目标路径和覆盖策略，保存时复核策略及真实路径，沿用文件工具的大小限制和 `publishFile` 发布逻辑。资产原文件按本次生成结果授权读取，外部目标沿文件安全配置执行；已有目标按 `always` / `never` / `follow` 与 `allow_overwrite` 决定覆盖。单文件目标在生成期间被外部修改时保留外部修改；格式扩展名需与实际成品一致。

生成回执的 `assets` 始终包含资产 ID、应用内 `path` 和本机 `localPath`，成功导出的条目另含 `exportPath`；关闭自动回图仍返回这些文件元数据。导出结果单独放在 `export`：生成入库成功而导出失败时，保留 `assetIds`、原文件路径和已经完成的导出文件，并返回具体错误，调用方可补存成品。导出参数仅由后台消费。受信 VCP 回调的转写与图片省略分支也保留文件回执。

工作台和 Agent 共用后台渠道任务服务。`generate` 的 `inputs.reference_images` 按顺序混排角色图片地址与 `{"asset_id":"聊天图片ID"}`，也可以沿用纯聊天图片参数 `inputs.reference_asset_ids`，两者选一。遮罩用 `inputs.mask_asset_id`。重复引用只读一次，按原位置逐张发送。聊天附件按本轮范围取图，角色图片从私有目录读取，生成参数只留可复用的普通附件引用。

物理渠道选定后，专用图片适配器读参考附件，对话式适配器使用多模态用户消息。虚拟渠道沿用成员和回退策略。每次调用适配器前复核角色图片的条目身份和路径，并按实际渠道检查已知图数上限和遮罩支持。任一项无法使用时，停止发送并指出对应输入。

生成图片入库后，聊天节点持有有序 `localMedia` 引用并展示成品。「自动将生成图片发给 Agent」默认开启，沿用接收聊天模型的视觉与转写策略；仅有回执时，Agent 仍可凭有序 `assetIds` 继续改图。新结果保存当时的回送选择，回看历史时沿用。受信 VCP 回调复用本轮引用范围与回送策略，媒体与转写的外传仍走文件传输审批。工作台参考素材由工作台独立准备。

生成图片的回执通过 `assets[].display` 提供可直接引用的 `<img src="【file::资产ID】" alt="生成图片">`，正文也可使用 `![图片说明](【file::资产ID】)`。旧消息的 `appdata://` 图片继续按资产库路径解析。Agent 可用 `<audio>` 或 `<video>` 播放音视频成品，`src` 使用回执中对应资产的完整 `path`；聊天默认的 V2 富文本渲染器负责展示。资产库中的工具附件超出本轮内联大小上限时，工具回执照常交给模型，并附上媒体省略提示。

角色可在「文件交互工具」中启用「查看资产媒体」(`inspect_media`)，按本轮聊天中的 `asset_id` 查看图片、音频或视频，核对细节时可附上 `question`。即使生成时关闭自动回图，视觉聊天模型也能在下一轮收到这张图以核对指定细节。纯文本模型走已开启的图片转写，无法取得内容时给出提示。查看调用沿用工具审批；已经展示过的成品保留在原消息中。查看[角色私有图片](../llm-chat/docs/architecture/agent-assets.md)时改传 `ref`，由后台单次问答返回文字。

「查询媒体文件路径」(`get_media_path`) 按本轮聊天的 `asset_id` 返回原文件的本机绝对路径，供脚本或 `copy_file` 使用；角色需显式开启，VCP 使用受信角色回调上下文。读取和复制路径继续由相应工具校验权限。编辑与交付使用工作目录中的副本。

此外，通过 `getAssetSidecarActions` 在资产管理器中注册了"查看生成参数"的右键操作：

1. 从 `asset.metadata.derived["generation"]` 获取生成数据（优先）
2. 如果无衍生数据，尝试从文件内嵌元数据中提取（通过 `extractMetadata`）
3. 弹出 `GenerationInfoDialog` 展示

### 生成图片的壁纸操作

工作台消息结果、任务结果卡、作品图库和生成历史通过 `WallpaperAssetMenu` 提供「设为壁纸」「加入壁纸目录」。操作以单张已完成入库的图片资产为单位，由共用 `wallpaperAssets` 服务保存独立副本；暂存预览继续等待入库完成。壁纸设置中的资产选择器也可筛选全部生成图片。

任务卡片通过 `MediaTaskMoreMenu` 收纳「发送到 Chat」「下载」「打开文件所在位置」。发送到 Chat 将任务的全部结果资产加入聊天输入草稿，可勾选附带任务提示词与输入参考素材，资产按 ID 去重。针对单张图片的壁纸操作和「添加到参考图」保留在图片覆盖层，作用于当前选中的结果。

## 4. 存储架构 (Storage Architecture)

### 4.1. 物理存储布局

```
{appDataDir}/media-generator/
├── sessions-index.json        # 会话索引（轻量级）
│   {
│     "version": "1.0.0",
│     "currentSessionId": "uuid-xxxx",
│     "sessions": [
│       { "id": "uuid-1", "name": "猫咪生成", "taskCount": 3, ... },
│       ...
│     ]
│   }
│
├── tasks.json                 # 全局任务池
│   {
│     "version": "1.0.0",
│     "tasks": [ ... MediaTask[] ... ]
│   }
│
├── settings.json              # 用户设置
│   {
│     "version": "1.0.0",
│     "data": { ... MediaGeneratorSettings ... }
│   }
│
└── sessions/
    ├── {session-uuid-1}.json  # 完整会话数据
    ├── {session-uuid-2}.json
    └── ...
```

### 4.2. 会话文件结构

```typescript
interface GenerationSession {
  // 索引部分 (MediaSessionIndexItem)
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  taskCount: number;

  // 详情部分 (GenerationSessionDetail)
  type: "media-gen";
  generationConfig: {
    activeType: "image" | "video" | "audio";
    includeContext: boolean;
    types: Record<MediaTaskType, MediaTypeConfig>;
  };
  nodes: Record<string, MediaMessage>; // 节点池
  rootNodeId: string; // 根节点 ID
  activeLeafId: string; // 活跃叶节点 ID
  inputPrompt?: string; // 输入框草稿
  history?: any[]; // 历史记录栈（不持久化）
  historyIndex?: number;
}
```

### 4.3. 索引同步机制

`useMediaStorage.syncIndex()` 负责保证索引与物理文件的一致性（通过 `loadSessionsIndex()` 间接触发）：

1. 扫描 `sessions/` 目录获取所有物理文件 ID
2. 与索引中的 ID 列表比对
3. 新增文件 → 加载并创建索引项
4. 已删除文件 → 从索引中移除
5. 重新保存索引

> 调用路径: `useSessionManager.loadSessionsIndex()` → `storage.loadSessionsIndex()` → 内部调用 `syncIndex(index)`

## 5. 配置体系 (Configuration System)

### 5.1. 配置分区

| 分区       | 说明                                                  |
| ---------- | ----------------------------------------------------- |
| 界面与交互 | 输入面板重复点击行为、自动打开资产、左侧/右侧面板折叠 |
| 话题命名   | 自动命名模型、提示词、温度、触发阈值                  |
| 提示词优化 | 优化模型、按媒体类型区分的提示词、温度、输出上限      |
| 任务与并发 | 最大并发数、自动清理、超时、重试、自动关联上一轮结果  |
| 发送前翻译 | 翻译开关、目标语言、翻译提示词                        |
| 通知设置   | 任务完成通知                                          |

### 5.2. 配置持久化

- 用户配置保存到 `{appDataDir}/media-generator/settings.json`（通过 `createConfigManager` 管理）
- 每个会话的 `generationConfig` 保存到会话文件中
- 设置变化通过 `watch` 自动触发防抖保存

## 6. 关键类型定义 (Key Types)

### 6.1. 会话相关

- **`MediaSessionIndexItem`**: 会话索引项
  - `id`, `name`, `createdAt`, `updatedAt`: 基础信息
  - `taskCount`: 关联的媒体任务数

- **`GenerationSessionDetail`**: 会话详情（重型）
  - `type`: `"media-gen"`（标记类型）
  - `generationConfig`: 媒体生成专属配置
  - `nodes`: 节点池
  - `rootNodeId`: 根节点 ID
  - `activeLeafId`: 当前活跃叶节点 ID
  - `inputPrompt`: 输入框草稿

- **`GenerationSession`**: 完整会话（= `MediaSessionIndexItem` + `GenerationSessionDetail`）

### 6.2. 节点相关

- **`MediaMessage`**: 消息节点（继承自 `ChatMessageNode`）
  - `id`, `parentId`, `childrenIds`, `lastSelectedChildId`: 树形结构
  - `role`: `"user" | "assistant" | "system"`
  - `content`: 消息内容
  - `status`: `"complete" | "generating" | "error"`
  - `isSelected`: 批量模式选中状态
  - `metadata.taskId?`: 关联的任务 ID
  - `metadata.isMediaTask?`: 是否为媒体生成任务节点
  - `metadata.taskSnapshot?`: 任务快照（用于重试）
  - `metadata.translatedContent?`: 翻译后的提示词

### 6.3. 任务相关

- **`MediaTask`**: 媒体生成任务
  - `id`, `sessionId?`: 标识
  - `type`: `"image" | "video" | "speech" | "music"`: 媒体类型
  - `status`: `"pending" | "processing" | "completed" | "error" | "cancelled"`
  - `input`: 输入参数（prompt, negativePrompt, modelId, profileId, params, referenceAssetIds, inputAttachments, contextMessageIds, includeContext 等）
  - `progress`, `statusText`, `error`: 进度追踪
    - 轮询型任务（视频/音乐异步生成）通过 `MediaGenerationOptions.onMediaProgress` 回调实时上报：适配器在 `executeAsyncMediaTask` 每次轮询后触发，`sendRequest` 透传该回调，Manager 将其映射为 `30~89` 区间的任务进度并刷新 `statusText`；上游未携带百分比时进度缓慢自增，避免进度条长时间静止
  - `resultAssetIds`, `resultAssets`, `previewUrls`: 结果关联

### 6.4. 配置相关

- **`MediaGenerationConfig`**: 媒体生成配置
  - `activeType`: 当前选中的媒体类型
  - `includeContext`: 是否包含上下文
  - `types`: 各类型独立的配置（`MediaTypeConfig`）

- **`MediaTypeConfig`**: 特定媒体类型的配置
  - `modelCombo`: 模型组合（`profileId:modelId`）
  - `params`: 模型参数（size, quality, style, seed, steps 等）

- **`LlmTaskConfig`**: LLM 辅助任务基础配置（命名/翻译/优化）
  - `modelCombo`, `prompt`, `temperature`, `maxTokens`

- **`PromptOptimizationConfig`**: 提示词优化配置
  - 继承 `LlmTaskConfig`
  - `promptsByType`: 按 `image` / `video` / `speech` / `music` 区分的优化模板

### 6.5. 生成信息

- **`AssetGenerationInfo`**: 存储在资产衍生数据中的生成信息
  - `taskId`, `prompt`, `negativePrompt`, `modelId`, `params`
  - `seed?`, `sourceModule`, `timestamp`

## 7. 数据流 (Data Flow)

### 7.1. 生成提交流

```mermaid
sequenceDiagram
    participant User as 用户
    participant UI as MediaWorkbench
    participant Store as mediaGenStore
    participant AI as useMediaGenAILogic
    participant Manager as useMediaGenerationManager
    participant TaskMgr as useMediaTaskManager
    participant TAM as useTaskActionManager

    User ->> UI: 输入提示词 + 调整参数 + 点击生成
    UI ->> Store: submitTaskInSession(options, type)

    alt 翻译已启用
        Store ->> AI: translatePrompt(options.prompt)
        AI -->> Store: translatedPrompt
    end

    Store ->> Manager: buildTask(options, type, translatedPrompt)
    Manager -->> Store: task: MediaTask

    Store ->> TaskMgr: addTask(task)
    Store ->> TAM: addTaskNode(task, attachments)
    TAM ->> TAM: 创建/复用 User 节点
    TAM ->> TAM: 创建 Assistant 节点 (status=generating, metadata.taskSnapshot)

    alt 自动命名条件满足
        Store ->> AI: generateSessionName(sessionId, currentName)
    end

    Store ->> Manager: executeGeneration(task, contextMessages, config)
```

### 7.2. 生成执行流

```mermaid
sequenceDiagram
    participant Store as mediaGenStore
    participant Manager as useMediaGenerationManager
    participant Rules as useMediaGenParamRules
    participant LLM as 后台渠道任务
    participant AssetMgr as 资产管理器
    participant TaskMgr as useMediaTaskManager

    Manager ->> TaskMgr: updateTaskStatus(taskId, "processing")

    par 处理参考图
        Manager ->> Manager: 将 Asset path 转换为 Base64
    end

    Manager ->> Rules: sanitizeParams(options, rules)
    Rules -->> Manager: cleanOptions

    Note over Manager: 构建多轮会话上下文
    Manager ->> Manager: applyContextRules(contextMessages, task)

    Manager ->> LLM: sendRequest(options, mediaOutput)
    Note over LLM: 返回预览图与上游轮询进度
    loop 每个响应媒体项
        LLM ->> LLM: 下载或解码媒体，写入生成参数
        LLM ->> AssetMgr: 导入文件并关联衍生数据
        AssetMgr -->> LLM: Asset
    end
    LLM -->> Manager: generatedAssets { assets, assetIds }

    Manager ->> TaskMgr: updateTaskStatus(taskId, "completed", { resultAssets, resultAssetIds })
```

### 7.3. 会话切换与初始化流

```mermaid
sequenceDiagram
    participant UI as MediaGeneratorView
    participant Store as mediaGenStore
    participant Persistence as useMediaGenPersistence
    participant Storage as useMediaStorage

    UI ->> Store: init()
    Store ->> Persistence: init()

    Persistence ->> Storage: loadSettings()
    Storage -->> Persistence: settings

    Persistence ->> Storage: loadSessionsIndex()
    Storage -->> Persistence: { sessions, currentSessionId }

    alt 有保存的会话 ID
        Persistence ->> Storage: loadSession(currentSessionId)
        Storage -->> Persistence: fullSession
    else 无保存的会话
        Persistence ->> Persistence: createSessionObject("默认生成会话")
        Persistence ->> Storage: persistSession(newSession)
    end

    Persistence ->> Persistence: 自愈 generating 节点 → error
    Persistence ->> Persistence: 修复 activeLeafId → 最深叶子
    Persistence ->> Persistence: 创建根节点（如果没有）
    Persistence ->> Persistence: 填充 nodes, rootNodeId, activeLeafId, inputPrompt, currentConfig

    Persistence ->> Storage: taskManager.init() 加载全局任务池

    Store -->> UI: isInitialized = true
```

### 7.4. 跨窗口同步流

```mermaid
sequenceDiagram
    participant WndA as 主窗口
    participant InputMgr as useMediaGenInputManager
    participant Bus as useWindowSyncBus
    participant WndB as 分离窗口

    Note over WndA: 用户修改输入框内容
    WndA ->> InputMgr: watch → debouncedPushState()
    InputMgr ->> InputMgr: calculateDiff(lastSyncedValue, newValue)

    alt 增量同步（变化小于 50%）
        InputMgr ->> Bus: syncState(... patches, isFull: false)
    else 全量同步
        InputMgr ->> Bus: syncState(... newValue, isFull: true)
    end

    Bus ->> WndB: state-sync message
    WndB ->> InputMgr: onMessage → applyPatches / 直接赋值
    WndB ->> WndB: 更新 store.inputPrompt / attachments
    Note over WndB: isApplyingSyncState = true（防回环）
```

## 8. Diff 引擎 (N/A)

`media-generator` 不包含类似 `canvas` 的 Search/Replace Diff 引擎。其核心数据操作方式为：

- **树形节点操作**: 通过 `useNodeManager` / `useBranchManager` 操作节点树
- **任务参数**: 通过 `MediaTask.input.params` 传递完整参数快照
- **状态管理**: 通过 Pinia Store 统一管理状态，不同于 `canvas` 的 Physical-First 架构

## 9. audio.cpp 渠道的语音适配

本地 audio.cpp (`audiocpp`) 渠道的 `/v1/audio/speech` 与 OpenAI 默认行为有两处差异，媒体工作台做了渠道感知适配：

- **输出格式**：audio.cpp 只输出 WAV（除 `json`/`b64_json` 外忽略 `response_format` 值）。wire 层默认按渠道取 `wav`（`packages/llm-core/src/providers/sync-media.ts` 的 `openAiAudioAdapter`），且响应解析以实际 `content-type` 推断真实格式（`metadata.format`），确保资产按 `.wav` 落盘而不是把 WAV 字节存成 `.mp3`。
- **音色**：audio.cpp 的 voice 语义是服务端预设 / `voice_dir` 音色名 / 模型 cached voice id，与 OpenAI 的 `alloy` 等音色不同。`audiocpp` 渠道下不注入默认 voice（留给服务端 `default_voice_preset`），UI 的 voice 下拉提供"默认（服务端预设）"空选项并允许自由输入（`useMediaGenParameterState` / `ModelParameterFields.vue`），Agent 方法参数默认值同样按渠道调整（后台媒体工具）。

## 10. 数据持久化 (Data Persistence)

| 数据类型 | 存储位置                                         | 格式 | 读写时机                                  |
| -------- | ------------------------------------------------ | ---- | ----------------------------------------- |
| 会话索引 | `AppData/media-generator/sessions-index.json`    | JSON | 启动时加载，增删改时更新                  |
| 会话详情 | `AppData/media-generator/sessions/{id}.json`     | JSON | 按需加载（切换会话时），保存时写入        |
| 全局任务 | `AppData/media-generator/tasks.json`             | JSON | 启动时加载，通过 watch 自动防抖保存       |
| 用户配置 | `AppData/media-generator/settings.json`          | JSON | 启动时加载，通过 watch 自动防抖保存       |
| 输入状态 | 内存 + 会话详情 `inputPrompt`/`inputAttachments` | JSON | 跨窗口同步；随会话持久化，重启/切会话还原 |
| 附件     | 内存 + 会话详情 `inputAttachments`               | JSON | 已入库资产的元数据快照，随会话防抖保存    |

## 10. OpenRouter 多媒体适配

OpenRouter 渠道的多媒体请求在现有媒体生成入口中选择 `packages/llm-core/src/providers/openrouter-media.ts` 的专用协议适配器。渠道身份与官方域名均可触发识别，模型级协议绑定后的官方 OR 地址仍保留多媒体协议。其他 OpenAI 兼容渠道继续使用原有适配器。

- **图像**：通过 `POST /api/v1/images` 获取完整结果。参考图使用 JSON `input_references[].image_url.url`；本地文件保留结构化引用，由原生 transport 转换为 data URL。支持尺寸、比例、分辨率、质量、种子及输出编码。显式像素尺寸优先，比例和分辨率在对应模式下发送；旧品质值 `standard` / `hd` 映射为 `auto` / `high`，随机种子 `-1` 留给上游随机采样。返回的 `media_type` 贯穿响应映射与资产入库，JPEG、WebP、SVG 使用对应扩展名。遮罩请求给出明确错误，提示选择支持图像编辑的渠道。
- **视频**：通过 `POST /api/v1/videos` 创建任务，时长使用整数 `duration`，已选分辨率或比例时优先发送规范化参数。首尾帧写入 `frame_images`，图片、音频和视频参考素材写入 `input_references`。OR 协议优先于 Seedance 等模型名触发的 Ark 协议识别。轮询遵循同源 `polling_url`，保留自定义 `videoStatus` 的优先级；跨源轮询地址在发送认证信息前报错。`pending`、`in_progress`、`completed`、`failed`、`cancelled`、`expired` 映射至统一任务状态。完成后读取全部 `unsigned_urls`，缺少地址时使用认证的 `/videos/{video_id}/content` 下载。
- **语音**：通过 `POST /api/v1/audio/speech` 请求音频。默认音色交给上游，允许填写模型支持的音色标识；UI 与 Agent 方法支持 `mp3`、`pcm`。参考音频按来源分别使用 `input_audio.data` 或 `input_audio.url`，参考图片使用 `image_url`。返回字节和实际音频格式沿用统一解析与入库链路。
- **自定义端点**：图像沿用 `imagesGenerations` 配置键，视频支持 `videos`、`videoStatus`、`videoContent`；查询和下载路径支持 `{video_id}`。

协议依据为 OpenRouter 官方文档仓库 `openrouterteam/docs` 中的 `openapi/openapi.yaml`。相关回归用例覆盖共享协议、桌面入口分发和媒体资产 MIME 入库。

## 画廊与选片

主画廊和工作台侧栏复用 `useGalleryListing`。后台[画廊查询](../../background-runtime/assets/gallery.ts)按来源、选片状态、媒体类型与关键词筛选后排序分页。总览按资产去重，弃用页逐个生成来源展示，收藏页包含只靠星标保留的文件。任务卡、查看器和工作流结果按资产 ID 订阅当前标记。

同一文件可以同时有本地输入和生成来源。星标属于文件，弃用属于具体生成模块。清理按当前筛选预览全部命中来源并单独统计文件数，提交时复核星标、弃用时间和其他来源。画廊「更多 → 收进角色库」会创建角色私有副本。

「工作流应用」标签按需挂载 `ComfyWorkspace.vue`，切换标签保留表单和运行结果。从独立 ComfyUI 入口点「工作流应用」时，`openWorkflowApps` 在媒体中心初次打开或恢复时选中该标签。编辑器窗口由[ComfyUI 宿主入口](../comfyui/ARCHITECTURE.md#编辑器窗口)单独管理。

「发送到工作流应用」列出有公开图片输入的 ComfyUI 应用。`WorkflowImagePicker` 传递应用 ID、表单字段位置、图片资产 ID 和预览地址，同一应用只替换选中字段。反向的「用作参考图」按当前输出资产 ID 取图，切回工作台，沿用参考图去重和数量限制。两条路径由 `workflowImages.ts` 在同一窗口内投递一次，等目标页面激活并初始化后填入，生成仍需用户确认。

[历史检索](../../background-runtime/assets/gallery-history.ts)合并文件名、按来源累积的生成提示词与旧会话任务快照。保存生成信息时，先读取旧指针里的提示词，再写新内容。会话已移除时，仍可用保留的生成信息检索原图。

## 展示层后台负载

媒体画廊通过共享 `useScrollPagination` 在向下滚动到距底部约两行时预取下一页。追加时只处理新卡片，图片优先显示缩略图，缩略图缺失或加载失败时回退到原图。点击预览和复制图片始终使用原图。画廊显式开启该 composable 的 `fillViewport` 选项，在可见首屏和窗口放大后补到内容可滚动；补页和滚动共用请求互斥，页面停用、零尺寸、数据耗尽或追加无进展时停止。生成流的空白示例提示词仅在页面激活且空白区展示时轮换。生成任务、进度同步和持久化沿用独立的后台生命周期。
