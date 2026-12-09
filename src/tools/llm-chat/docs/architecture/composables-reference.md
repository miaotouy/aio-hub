# 核心逻辑参考 (Composables Reference)

窗口 Composables 负责交互、草稿与后台投影；生成、持久化和请求上下文由 Bun 后台执行。下文按职责列出维护入口（2026-12-01 核对相关迁移）。

## 1. 树形对话管理

- **`useNodeManager`**: **树的底层操作者**。提供原子级别的节点操作功能（创建、删除、获取路径、嫁接子树、单点移动等）。
- **`useBranchManager`**：窗口阅读导航，负责分支切换与选择记忆。编辑、复制、移动和嫁接由 `useGraphActions` 提交后台树命令。

## 2. 对话处理核心

- **`createSessionGenerationManager`** ([`stores/session/sessionGenerationManager.ts`](../../stores/session/sessionGenerationManager.ts)): 发送、续写、重新生成与工具重解析的窗口命令入口；持久发送箱处理受理回执与重试，后台承担执行。
- **`createBackendGenerationManager`** ([`stores/session/backendGenerationManager.ts`](../../stores/session/backendGenerationManager.ts)): 将后台生成快照与增量事件投影到已加载会话，维护窗口阅读状态及取消入口。
- **共享执行核心**: [`runChatOrchestration`](../../../../backend/chat/execution/chat-orchestrator.ts)、[`executeSingleNode`](../../../../backend/chat/execution/single-node-executor.ts) 和 [`createChatResponseHandler`](../../../../backend/chat/execution/response-handler.ts) 分别负责多轮工具编排、单节点请求与流式响应收尾。后台生成运行时注入生产服务、持久化和取消作用域。
- **`createChatContextPreview`** ([`services/contextPreview.ts`](../../services/contextPreview.ts)): 可注入管道与 Token 服务的上下文预览核心；窗口通过后台预览客户端提交保存态身份，接收可展示结果。

## 3. 上下文构建 (统一管道)

上下文构建由 **统一上下文管道** 的各个处理器协同完成。详见 [`context-pipeline.md`](./context-pipeline.md)。

- **`useContextPipelineStore`** ([`stores/contextPipelineStore.ts`](../../stores/contextPipelineStore.ts)): **后台管道配置的窗口投影**（Pinia Store）。读取可序列化目录，提交开关、顺序和重置命令；后台通知触发重读，失败保留草稿及原保存身份，支持重试和显式重新加载。
- **`useContextCompressor`** ([`composables/features/useContextCompressor.ts`](../../composables/features/useContextCompressor.ts)): **手动压缩界面入口**。调用聊天 Store 的后台压缩命令与观察管理器；共享压缩核心及后台维护作用域负责摘要生成、统计和树变换。详见 [`context-compression.md`](./context-compression.md)。
- **`buildPreviewDataFromContext`** ([`core/context-utils/preview-builder.ts`](../../core/context-utils/preview-builder.ts)): **上下文预览构建器**。在管道执行完毕后，基于 `PipelineContext` 构建用于 UI 展示的 `ContextPreviewData`，包括分段消息列表（预设 / 历史）、Token 统计、世界书激活条目、附件 Token 计算与截断统计等，供上下文分析器等 UI 消费。模型名称、图标与视觉 token 成本只从 Profile 的持久化模型快照读取，不回并可变的全局模型元数据目录。

## 4. 正则管道处理

正则管道在请求阶段的处理逻辑已统一并入上下文管道处理器，不再通过独立的 composable 暴露给业务层。详见 [`chat-regex-pipeline.md`](./chat-regex-pipeline.md)。

- **`regexProcessor`** ([`backend/chat/pipeline/processors/regex-processor.ts`](../../../../backend/chat/pipeline/processors/regex-processor.ts)): **请求正则处理器**。作为 `ContextProcessor` 注册到统一上下文管道（id 为 `primary:regex-processor`，priority 200）。合并 Global、Agent、User 三层 `ChatRegexConfig`，按预设 `priority` 和规则 `order` 排序，再按角色和深度过滤，通过共享正则解析与正文编辑区间执行替换。结果与日志写回 `PipelineContext`。
- **工具函数 ([`utils/chatRegexUtils.ts`](../../utils/chatRegexUtils.ts))**: 为渲染阶段和正则管理 UI 提供规则解析、应用与导入能力，主要导出包括：
  - `resolveRawRules` / `collectRulesForPipeline`: 从多个 `ChatRegexConfig` 中按阶段收集已启用规则并完成排序。
  - `filterRulesByRole` / `filterRulesByDepth`: 按消息角色与深度过滤规则。
  - `resolveRulesForMessage`: 一次性完成「收集 + 角色过滤 + 深度过滤」的复合解析。
  - `processRulesWithMacros`: 在规则副本上按替换模式处理 `regex` 和 `trimStrings` 中的宏。
  - `applyRegexRules`: 将一组规则按顺序应用到文本内容上，返回替换后的结果。
  - `parseRegexString`: 解析形如 `/pattern/flags` 的字符串，统一前端正则语法。
  - `executeReplacementScript` / `scanScriptForRisks` / `clearScriptCache`: 脚本式替换的执行、风险扫描与缓存控制。
  - `convertSillyTavernScriptToRule` / `convertFromSillyTavern` / `convertSillyTavernArrayToPreset` / `convertMultipleFromSillyTavern` / `checkPresetHasScript`: SillyTavern 正则脚本与本工程 `ChatRegexRule` / `ChatRegexPreset` 之间的互转和检查。

## 5. 附件与输入管理

- **`useAttachmentManager`**: **附件的完整管理者**。负责附件的添加、移除、验证、去重和状态追踪。`addAttachments(paths, { notify })` 支持静默模式，并返回添加阶段的失败路径与原因：批量路径转换关闭逐条浮动提示，由调用方汇总数量、失败原因与路径后统一反馈。
- **`useChatInputManager`**: **会话草稿管理器**。处理正文、附件、文本材料和模型选择的按会话保存与跨窗口同步。
- **`useTranscriptionManager`**: **转写业务协调者**。
  - 它是对 `transcriptionRegistry` 的本地封装，处理 `llm-chat` 特有的转写逻辑。
  - **同步配置**: 负责将聊天设置中的转写偏好同步给全局转写引擎。
  - **自动触发**: 监听附件导入事件，根据策略自动发起转写任务。
  - **等待机制**: 实现 `ensureTranscriptions`，在发送消息前确保所有必要的转写任务已完成。
  - **预览边界**: 上下文统计和分析沿用标准管线读取现有转写结果，预览阶段只观察当前状态。任务补建与等待由发送和显式转写操作负责；转写完成后的发送内容与 Token 统计可能更新。 自动统计按下一次发送所用的模型计算（临时选择优先，其次为当前智能体模型），消息分析器沿用目标节点的历史模型。生成期间保留上次完成的统计，后台任务状态覆盖 Loop 交接与节点同步；压缩完成触发的刷新同样等待整次生成结束，结束后合并刷新。自动统计通过 `purpose: "statistics"` 传递至管线，资产解析器延后媒体二进制物化，沿用最终媒体类型的空消息占位文字并保留附件元数据；有延后媒体的结果标记为估算。分析器默认构建完整请求。
- **[`shared/chat/transcription-retry-policy.ts`](../../../../shared/chat/transcription-retry-policy.ts)**: **转写重试与降级策略**。提供 `shouldAutoCreateTranscriptionTask`（仅 `none` 状态允许自动补建任务）与 `shouldUseFailedTranscriptionFallback`（模型依赖转写而任务已失败时降级为文本占位），由 `useTranscriptionManager` 与 `attachment-resolver` 共享。

## 6. 会话、工具与同步

- **`useSessionManager`**: **会话的生命周期管理者**。负责会话的创建、加载、删除和持久化。
- **`useLlmChatSync`**: **跨窗口同步引擎**。初始化状态同步引擎，注册操作代理处理器，确保多窗口协同工作。
- **`createTopicNamer`** ([`backend/chat/execution/topic-namer.ts`](../../../../backend/chat/execution/topic-namer.ts)): **话题命名器**。负责调用 LLM 为新会话自动生成简洁、有意义的标题。自动命名按当前活跃分支中已完成的用户-AI 对话轮数判断 `topicNaming.autoTriggerThreshold`；跳过禁用节点、开场消息（含已固化开场）及预设显示副本，工具调用和连续助手回复归入同一轮，以该轮最后一段助手回复的完成状态为准。手动命名沿用强制触发入口。模型声明 `capabilities.toolUse` 时，优先指定调用 `submit_topic_title`，从工具参数 `title` 读取标题并保存；同时返回正文时优先使用有效的工具参数。渠道拒绝工具参数时降级到现有 JSON／文本输出路径。命名请求的 `maxTokens` 默认 4096，设置页可调至 16384；工具参数、JSON 和文本标题都在提取后统一裁剪为最多 50 个 Unicode 字符（包含省略后缀）。已有自定义请求额度沿用保存值。思考模型按 `topicNaming.thinkingTokenReserve`（默认 4096）预留额外空间；开启“命名时关闭思考”时首次只使用 `maxTokens`，重试时增加预留空间以兼容仍消耗推理 Token 的渠道，并继续透传 `thinkingEnabled = false`。
- **`useModelSelectDialog`**: **全局模型选择器**。提供弹窗式的模型选择 UI。
- **`useAnchorRegistry`**: **锚点注册表**。管理上下文注入系统中可用的锚点列表（如 `chat_history`）。

## 7. 宏处理引擎

宏引擎以纯类与纯函数提供共享能力。后台 [`message-input.ts`](../../../../backend/chat/message-input.ts) 负责发送前的消息准备，[`macros.ts`](../../../../backend/chat/macros.ts) 按请求作用域装配模型、Agent、用户与附件等依赖；窗口保留宏目录与编辑辅助。公共能力从 [`macro-engine/index.ts`](../../macro-engine/index.ts) 导出。

- **`MacroProcessor`** ([`macro-engine/MacroProcessor.ts`](../../macro-engine/MacroProcessor.ts)): **宏执行的核心引擎**。按 `PRE_PROCESS → SUBSTITUTE → POST_PROCESS` 三阶段处理文本中的 `{{...}}` 占位符，支持参数解析、上下文传递与执行结果统计；同时提供静态方法 `extractMacros` / `executeDirectly` / `getContextFreeMacros` / `isContextFree`，用于在不构建完整管道的情况下做轻量调用与校验。
- **`MacroRegistry`** ([`macro-engine/MacroRegistry.ts`](../../macro-engine/MacroRegistry.ts)): **宏定义的中心化管理器**（单例）。负责注册、注销、查询所有内置与扩展宏的 `MacroDefinition`，并提供 `getInstance()` / `getAllMacros()` / `getMacro()` 等接口供 UI（如 `MacroSelector`、`PresetMessageEditor`）和处理器消费。
- **`initializeMacroEngine`** ([`macro-engine/index.ts`](../../macro-engine/index.ts)): **宏引擎全局初始化函数**。在应用层（[`LlmChat.vue`](../../LlmChat.vue) 的 `onMounted`）调用一次，会清空注册表并依次注册 9 类内置宏：`core` / `datetime` / `variables` / `functions` / `system` / `assets` / `tools` / `knowledge` / `cssVariables`；UI 组件在 registry 为空时也会按需触发它，保证宏列表始终可用。
- **`createMacroContext`** ([`macro-engine/MacroContext.ts`](../../../../shared/chat/macros/context.ts)): **基础宏上下文构造器**。根据 `userName`、`charName`、`agent`、`userProfile`、`modelId`、`modelName`、`profileId`、`providerType`、`timestamp` 等可选选项构建初始 `MacroContext`，初始化空的 `variables` / `globalVariables` Map，供 `MacroProcessor.process()` 使用。
- **`extractContextFromSession`** ([`macro-engine/MacroContext.ts`](../../../../shared/chat/macros/context.ts)): **会话级上下文增量提取器**。基于 `ChatSessionIndex` + `ChatSessionDetail` 沿 `activeLeafId`（或指定 `targetNodeId`）回溯活跃路径上启用的节点，提取 `lastMessage` / `lastUserMessage` / `lastCharMessage` 等会话语义字段，并把 `index` / `detail` / `agent` / `userProfileObj` 一起返回为 `Partial<MacroContext>`，由调用方与 `createMacroContext` 的基础上下文合并后使用。

## 8. 历史记录管理

- **`useSessionNodeHistory`**: **撤销/重做投影门面**。
  - 从已接受 `history` 和 `historyIndex` 派生历史列表与按钮状态。
  - `sessionHistoryManager` 提交显式会话目标的 `undo`、`redo`、`jump` 和 `clearHistory` 命令。
  - Bun 仓储使用共享纯函数记录完整树变化、裁剪快照锚点并回放历史。
  - 详见 [`undo-redo-system.md`](./undo-redo-system.md)。

**`useAttachmentCharacterCount`** 只投影后台附件字符数，按资产、模型／渠道与深度变化读取，取消旧观察并隔离迟到结果；正文及虚拟文本材料的即时计数由消息组件合并。

## 9. 导出管理

消息工具栏按打开状态挂载分支导出弹窗，关闭时销毁实例并停止预览监听；后台预览随选项变化或关闭释放。

- **`backend-chat-output-client`**：截图编码后的 PNG、虚拟附件当前草稿和正则预设 JSON 共用同机暂存与持久保存客户端。内容在用户操作时固定，路径选择及编辑继续留在窗口；后台受理后接管输入、轻量原子发布与最终释放。损坏诊断直接提交目标路径，由后台会话仓储生成报告。单份内容上限 64 MiB；回执丢失时查回原操作，确认未受理才清理窗口暂存。

- **`branchExportClient`**：分支导出的预览、释放与持久保存客户端。预览只提交保存态会话／Agent 引用及选项，后台取得预设与上下文处理结果，并读取附件；窗口切换选项或关闭时释放旧预览。`shared/chat/branch-reading.ts` 保存三格式排版、范围与角色筛选契约。后台预览缓存最多 8 项／128 MiB，单项上限 64 MiB，保留 10 分钟；正式受理时按任务身份持有缓存，受理失败、调用前取消及执行排空均释放占用，发布结果只含路径与字节数。预览过期时重新生成，已接受任务跨窗口刷新继续。
- **`sessionExportClient`**：完整会话导出窗口的后台客户端。四格式预览读取保存态版本，固定时区、时间与阅读位置；最终保存提交预览身份、摘要和目标路径，经持久任务直接原子发布冻结正文；来源内容及渠道／模型显示名变化保持已有预览有效。预览正文由窗口展示，后台任务结果只保存路径与字节数。完整树排版位于 `shared/chat/session-reading.ts`，旧窗口完整树适配器已撤下。
- **`sessionTransferClient`**：批量备份窗口的持久任务客户端。提交路径、冲突策略或保存态会话引用，复用后台任务接受回执恢复、观察与取消排空；后台负责有界解析、事务导入、ZIP 压缩和原子文件发布。原生导入失效通知通过会话基线读取器刷新各窗口，保留本地编辑稿。
- **`sessionImportExportService`** ([`services/sessionImportExportService.ts`](../../services/sessionImportExportService.ts)): 共享编解码器 `shared/chat/session-backup.ts` 的兼容导出入口，供后台备份任务及相邻调用复用。
  - `exportSessionAsBackupJson`: 生成单会话备份 JSON（`format: "aiohub-chat-session"`、`version`、`exportedAt` 与完整的 `session.index` + `session.detail`），与只含当前路径的阅读型 JSON 区分。
  - JSON 与 ZIP 保留未知字段及撤销／重做历史。批量导入导出限制为 4096 个会话，输入、输出和 ZIP 展开总量各限 64 MiB。
  - 导入时会识别该信封并校验版本；对普通 Raw JSON 则要求能解析出完整的 `id` / `nodes` / `rootNodeId` / `activeLeafId`，否则给出"请使用 Raw JSON 或 AIO Hub 备份 JSON"的提示。

## 10. 翻译服务

- **`useTranslation`**: **翻译服务核心**。
  - 封装了文本翻译的 LLM 请求逻辑。
  - 处理 XML 标签保护（如 `<think>`）。
  - 管理翻译模型和提示词配置。

## 11. 渲染引擎集成

消息正文由 [MessageContent.vue](../../components/message/MessageContent.vue) 按有序内容块组织，并交给独立的 [RichTextRenderer.vue](../../../rich-text-renderer/RichTextRenderer.vue) 呈现。渲染器的解析、补丁、Worker、显示回收和交互节点统一见其 [ARCHITECTURE.md](../../../rich-text-renderer/ARCHITECTURE.md)。

- **类型**：`AstNode`、`Patch`、`StreamSource`、样式和思考规则来自 [shared/rich-text/types.ts](../../../../shared/rich-text/types.ts)。
- **聊天配置**：角色和用户档案提供思考规则、富文本样式及交互偏好；显示正则使用派生内容，原文继续用于编辑与保存。
- **流式输入**：正文与思考按有序块分别接入流源，协议调用和工具回执保留自己的呈现入口。`useMarkdownAst` 负责补丁批处理，平滑输出由渲染器配置控制。
- **阅读范围**：列表的行测高与正文挂载通过共享阅读区协调，屏外保留可复用的占位与状态；截图按导出选区准备完整正文。
- **交互边界**：资产解析、HTML 预览、样式和按钮沿用渲染器的专门入口。聊天按钮通过工具注册服务提交业务操作，能力与限制见 [ChatArea UI](./chat-area-ui.md#33-富文本渲染系统-rich-text-rendering-system)。

本页保留聊天侧集成关系，渲染器内部阈值和节点实现随所属模块文档维护。

## 12. 对话树图逻辑 (Tree Graph Logic)

- **`useFlowTreeGraph`**: **树图逻辑入口 (Facade)**。整合物理引擎、交互行为和数据转换，对外提供统一接口。
- **`useGraphD3Simulation`**: **物理仿真核心**。基于 D3.js 实现高性能的节点布局计算，支持自定义重力场。
- **`useGraphConnectionPreview`**: **连线交互引擎**。负责节点间的嫁接（Graft）与移动（Move）逻辑及实时预览。
- **`useGraphSubtreeDrag`**: **批量拖拽处理器**。支持带修饰键的子树整体拖拽位移计算。
- **`graphContentUtils`**: **内容解析工具**。处理树图节点内的思考块剥离、角色头像解析等纯逻辑。
