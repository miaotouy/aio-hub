# Recall（思绪）架构说明

> 最后更新：2026-11-12

Recall 是 AIO Hub 的完整语义条目与召回领域。它管理思绪集、原子条目、标签、优先级、向量及检索运行时，不负责文档切片、文件同步或来源回溯；后者属于独立的 Knowledge 文档资料域。

本文描述 Stage 3 完成后的代码边界。Recall 运行时已以 SQLite 为真源；Agent 配置、宏和占位符已迁至 `recallConfig`、`recallSettings`、`{{recall}}` 与 `【recall::key=value】` 契约。旧字段只作为版本化迁移输入，不意味着领域所有权仍属于 Knowledge。

## 1. 领域边界

标签生成通过共用 `jsonResult` 契约提交 `tags` 数组，每项包含名称和 0–1 权重。请求在物理模型确定后选用提交工具或 JSON 格式，写入前校验完整结构及每项值；空数组表示未提取到标签。新配置默认输出预算为 4096 tokens，并请求关闭思考。

### 1.1 核心模型

- `RecallCollection`：思绪集，聚合条目索引、集合配置和向量化状态。
- `RecallEntry`：完整语义条目，包含 `key`、Markdown `content`、带权标签、`priority`、启用状态、内容哈希与资产引用。
- `RecallResult`：召回结果，包含条目、思绪集信息、分数、匹配类型与高亮信息。
- `RecallSearchFilters`：集合、标签、启用状态、分数与数量等过滤条件。

Recall 条目不自动切片，也不保存文档 manifest、文件监听状态或检索算法中间结果。旧名称 CAIU 只应出现在迁移夹具、备份格式或历史说明中。

### 1.2 Knowledge 边界

`src/tools/knowledge-base/` 与 `src-tauri/src/knowledge.rs` 是与 Recall 并列的独立 Knowledge 文档资料域，已具备完整的 SQLite repository 与 `knowledge_*` commands，覆盖 document、chunk、source、文件同步、FTS/BM25 索引和检索实现。该域不导入 Recall store、service、action 或 entry 类型，两个领域各自独立持久化与检索。

## 2. 模块结构

### 2.1 前端 `src/tools/recall/`

- `recall.presentation.ts` 注册 `/recall` 工作台。[后台工具](../../backend/tools/recall.ts)将 Agent 日常记忆能力注册为 `recall-basic`，支持列出绑定集合、主动搜索、读取、创建及更新条目。`recall-basic.searchEntries` 默认查当前角色启用的绑定集合。`recall-admin` 的整库管理仍待接入，升级保留其配置。
- `Recall.vue`、`views/`、`components/`：工作区、统计、监控、实验室与设置界面。
- `stores/recallCollectionStore.ts`：Pinia 运行态，管理工作区、当前集合、条目缓存、向量状态和监控缓冲区。
- `services/api.ts`：供工作台的集合和条目搜索，以及前端聊天和占位符编辑器使用。实验室走 `services/retrievalPipeline.ts`，[聊天后台](../../backend/chat/recall.ts)通过共享检索工厂解析被动召回。
- `logic/orchestrator.ts`：索引与向量同步的业务编排；产品检索统一由 pipeline service 执行。
- `composables/`：集合、条目、索引、搜索、向量同步、监控及备份交互。
- `core/`：Embedding、检索策略、查询准备与标签生成等纯逻辑。`pipeline-runtime.ts`、`api-runtime.ts`、`placeholder-runtime.ts` 和 `query-preprocessor.ts` 提供共享工厂及查询算法，依赖由使用方注入；前端 service 保留原有 API 和 Store／IPC 适配。
- [`shared/recall/types/`](../../shared/recall/types/)：集合、条目、检索、备份与管线 v1 契约，供后台和工作台直接引用。页面的监控投影及 [`types/pipeline-ui.ts`](./types/pipeline-ui.ts) 继续归工作台。
- `utils/recallStorage.ts`：原生 Recall repository 与 Bun 工作区配置的薄客户端，保存操作携带固定编辑版本及可重试身份。`src/backend/recall/workspace.ts` 是工作区配置文件的唯一持久化所有者；集合、向量和原生检索仍沿用原领域边界。
- `utils/recallTime.ts`：将旧/native 秒时间戳与浏览器毫秒时间戳统一用于日期展示和更新时间排序，保持原始持久化数据。

### 2.2 后端 `src-tauri/src/recall/`

- `core.rs`：`RecallCollection`、`RecallEntry`、`RecallResult` 与公共过滤器。
- `retrieval_pipeline.rs`：artifact store、module registry、pipeline compiler、串行 Runner 与 trace v1 契约。
- `retrieval_modules.rs`：生产检索模块、内置 preset 定义与公共过滤/finalizer；当前已提供 `algorithmic` 与 `comprehensive` 可执行链路。
- `state.rs`：`RecallState`，持有内存数据库、标签池、管线 artifact store 和检索缓存。
- `commands/`：集合、条目、向量、标签、pipeline、备份和检索缓存的 `recall_*` Tauri commands。
- `index/`：集合内存索引、倒排索引和向量矩阵。
- `ops.rs`：预热、模型向量加载和内存读模型同步。
- `io.rs`：Stage 2 前对旧文件目录的读写。
- `tag_pool.rs`：按 Embedding 模型隔离的标签向量运行时。
- `utils.rs` 的余弦相似度使用 `f64` 累加，并将空向量、维度不一致、零能量或包含非有限数值的向量稳定降级为 `0`，避免异常向量把 `NaN` 传播到排序与阈值模块。
- `entry_import.rs`：跨宿主共享的文件扫描、导入配置与结果、文本提取和 Index 监控构造；文本识别复用 `src-tauri/src/utils/text_file.rs`。
- `statistics.rs`：按所选模型从 repository 计算集合、条目、向量、token 与标签统计。
- `backup_archive.rs`：两宿主共享的单包/多库格式、归档校验、写入函数和只读检查，冲突信息直接读取 repository；格式与输入兼容测试集中于 `backup_archive_tests.rs`。
- `backup_conversion.rs`：显式将旧格式标题与正文转换为 Knowledge 文档，复用 Knowledge repository，保留摘要兜底、空条目处理、告警和新库回滚。
- `monitor_types.rs`：两宿主共享的监控事件序列化结构；`monitor.rs` 提供 Tauri 事件发送和心跳 command。

`src-tauri/src/lib.rs` 管理 `RecallState`，并在 Tauri `setup` 阶段初始化 repository 与内存读模型；`src-tauri/src/commands.rs` 注册 `recall_*` commands。Knowledge 域持有自己的 repository 与 `knowledge_*` commands，不持有 Recall 状态，也不导出 Recall 命令。

## 3. 检索管线

检索管线模块化已冻结 `recall-retrieval-pipeline-v1` 契约和
`algorithmic / comprehensive` 两个预设 ID。Rust 与 TypeScript 通过
`recall-pipeline-contract-v1.json` 对照内置预设。后端已有生产 module registry、compiler、串行 Runner、
公共过滤/finalizer 和两个内置预设，并通过独立 IPC 提供 preset 列表、编译与运行。
`algorithmic` 不声明外部产物依赖，不读取查询向量，也不会触发 Embedding 请求。

`algorithmic` 显示名为“算法召回”，`comprehensive` 显示名为“综合召回”；
旧 `keyword/vector/lens/blender/semantic/associative` 不属于新预设列表。
Recall service、Chat 被动召回、Agent tool、Agent 配置、管理页局部搜索和 Playground 已通过 pipeline service 使用预设；
该 service 先编译配置，再按编译结果准备外部产物并执行 Runner。legacy `RetrievalEngine`
registry、`recall_search` / `recall_list_engines` commands 及 Keyword、Vector、Lens、Blender
实现已经删除。旧选择由 Playground 和 Agent 的配置加载路径转换，历史 trace 仍可读取旧 ID。`comprehensive` 已包含
关键词、内容向量与原子标签图模块，并复用同一请求的查询向量 bundle：`tag-vector-recall`
输出标签种子，`bounded-tag-propagation` 生成受限的查询能量场，`tag-to-entry-expansion`
输出 `tag-graph` 候选。当前稳定预设不包含查询残差标签扩展，也不以标签上下文改写
内容向量召回使用的原始查询向量。该能力如后续立项，只能先进入 Playground 自定义管线，
并使用独立的基础、残差和合并种子 artifact；legacy Blender 的 residual mining 实现不会迁移。
生产管线不再调用 Lens engine。

Agent 编辑器通过 `recall_list_retrieval_presets` 读取产品预设摘要，不在组件内复制预设
显示名、描述或 override 范围。全局和绑定级 `limit` 控件使用 `allowedOverrides` 的整数
schema；全局预设变更后调用同一 compiler 获取 external requirements，并结合 Recall 全局
活动 Embedding 模型执行 capability 预检。预检使用请求序号隔离异步结果，较早的 compile
响应不能覆盖较新的预设或 limit。该预检只判断编辑期可知的全局模型路由；条目向量、标签池
等集合相关资产仍由实际运行的 prepare 阶段校验和准备。

Playground 使用 `useRetrievalPipelineRun` 执行 `idle -> compiling -> ready -> preparing ->
running -> outcome` 状态机。controller 只接受与当前 `runId + configHash` 一致的响应；新运行
或取消会提升本地世代，较晚返回的旧 compile/run 结果不会覆盖当前槽位。工作面固定比较两个
产品预设，支持多查询批量回放、阶段摘要和完整 trace；槽位可从当前预设模板打开阶段编辑器。
`recall_list_retrieval_modules` 仅返回后端已注册模块，`recall_compile_custom_retrieval_pipeline`
和 `recall_run_custom_retrieval_pipeline` 会将配置规范化为 `playground-custom`、限制节点数，
并复用同一 compiler/runner 校验和 trace。custom 只作为临时 Playground 执行身份，不可作为
产品 preset、fallback 目标或持久化 workspace 配置。槽位模型选择、legacy engine 参数、覆盖率
交互和运行结果持久化已删除。

完整的稳定契约见
`docs/architecture/retrieval-pipeline-contract.md`；当前施工状态见
`docs/Plan/recall-retrieval-pipeline-modularization-plan.md`。

### 3.1 工作区配置兼容

首次由 Bun 接管 `knowledge/workspace.json` 时保留原字节到 `knowledge/backups/`，按字段填补旧聊天 `knowledgeBase.embeddingCacheMaxItems` 与 `retrievalCacheMaxItems`。Recall 已有配置优先，完成后记录迁移状态；旧聊天文件保留原样，实际使用到的旧来源另做原字节备份。格式损坏时保留来源并报告可行动错误。配置与顶层扩展字段继续保存，废弃检索参数退出运行投影；旧集合索引保留在兼容文件内，集合列表由原生 repository 返回。

保存采用预期版本校验、原子替换及最近 128 项操作回执，同值保存也产生新版本。默认模型变更与资产代次生成在同一保存中完成，调用方旧代次会由当前保存态替换。原生旧目录的数据迁移继续沿用确认式导入流程，详见 `docs/architecture/storage-migration-contract.md`。

## 4. 核心流程

### 4.1 初始化与预热

1. Tauri `setup` 只准备 Recall 数据目录与恢复等待状态；主窗口显示并发出 `frontend-ready` 后，在 blocking worker 中初始化 SQLite repository 和预热内存读模型。若存在后台配置文件发布日志，先冻结 Recall 与 Knowledge 原生入口；Bun 完成启动恢复后解除持有，Recall 在界面显示与恢复检查均完成后预热，两者到达顺序均可。用户提前访问 Recall 时，恢复检查完成后可按需初始化，并与后台预热共用现有初始化锁，避免重复加载。等待恢复按正常启动状态记录，实际数据库或预热失败保留错误并允许后续访问重试。
2. 同一后端初始化临界区从 `recall.db` 构建 `InMemoryDatabase`，并从 `recall-vectors.db` 恢复向量矩阵和标签池索引。
3. `recall_initialize` 作为兼容 command 复用同一幂等入口；`recall_warmup` 只用于显式重建派生读模型。
4. `recallCollectionStore` 从 Bun 读取工作区配置及版本，从原生 repository 读取集合列表，并订阅 `recall-workspace://changed` 刷新保存态。设置草稿固定其显示版本，失败保留输入并提供重试或确认重新加载；窗口切库及实验室查询条件使用本地阅读偏好。

### 4.2 条目写入与向量化

1. 前端创建或更新 `RecallEntry`，维护内容哈希和集合元数据。
2. `recall_upsert_entry` 或批量 command 持久化条目并同步内存索引。
3. 前端索引编排器调用配置的 Embedding 模型，向量缓存按内容和模型复用结果。
4. `recall_update_entry_vector` 写入模型隔离的向量表并刷新向量矩阵。
5. 标签向量通过 `recall_sync_tag_vectors` 更新。最多 256 个标签时直接精确检索；更大的标签池使用 HNSW，向量变化后可按需重建索引。

查询向量由 `VectorCacheManager` 先读取内存及共享后端缓存；未命中时通过 `callEmbeddingApi` 提交所选渠道/模型。桌面端由共用 Bun 的渠道任务读取权威配置、解析虚拟绑定并选择 Key，返回向量后再写缓存。单成员虚拟向量绑定沿用共享空间兼容约束；渠道错误直接交给调用方处理。

### 4.3 搜索与 Chat 召回

1. 调用方通过 `services/api.ts` 构造预设查询。Playground 恢复旧槽位时读取 `engineId`，旧 `profile` 由占位符或 Agent migration 转换为预设。
2. service 编译管线，以 `presetId`、配置哈希、算法版本和 Embedding 身份查询缓存。
3. 缓存未命中时，Runner 仅在编译结果声明 `query-embedding` 时准备主/次查询的融合向量，并将 bundle 交给各检索模块复用。
4. Runner 执行候选、归一化、融合、过滤和 finalizer；前端按需格式化结果并执行字符上限截断。
5. Chat 的 `RecallProcessor` 解析严格命名参数协议、校验 Agent binding 授权，再按[桌面记忆回合](../llm-chat/docs/architecture/context-pipeline.md#44-recall-处理器与-knowledge-目录宏)复用占位符展开结果。未命中时构造 `RecallRetrievalRequest` 并调用 Recall service。旧自由文本语法只生成告警。

Chat processor、`{{recall}}` 宏、占位符编排器、Agent action 和普通 service 都不接受
逐请求 Embedding 模型覆盖；pipeline service 只读取 `WorkspaceConfig.defaultEmbeddingModel`，
缓存也使用这一完整模型身份。`{{recall}}` 会保留 binding `presetId`，使手动宏与自动注入
路径使用同一预设。上述后台入口的错误处理只记录日志或返回结构化失败，不调用用户提示或
交互对话框。

`WorkspaceConfig.embeddingAssetGeneration` 记录当前活动模型的 `modelIdentity`、版本化
`generationId` 和激活时间。旧 workspace 首次加载时会补齐该字段；设置页从已有模型切换或
清空模型前会提示覆盖率影响，后台接受保存后轮换 generation，使原有缓存自然隔离。query bundle
携带同一 `assetGeneration`，使模块 trace 可以关联实际活动资产代际。

检索结果缓存使用 `recall_retrieval_cache_*` commands。缓存键包含规范化后的主/次查询、`recallIds`、标签、融合权重、数量、阈值、预设、编译配置哈希、Embedding 身份、活动资产代际和算法版本；任一字段变化都会形成不同缓存项。

## 5. IPC 与事件

- Tauri command 前缀统一为 `recall_*`，前端参数使用 camelCase，例如 `recallId`、`recallIds`。
- Rust 返回前端的结构体使用 `#[serde(rename_all = "camelCase")]`。
- 监控事件为 `recall-monitor`，备份进度事件为 `recall-backup-progress`。
- `recall_run_retrieval_pipeline` 为 success、empty、fallback、failed 和 cancelled 结果发送 RAG 监控事件；payload 可选携带完整 `recall-pipeline-trace-v1`、结构化错误及 requested/actual preset。历史 `recall_search` 事件可能携带 engine metadata 和 legacy 条目 trace，同一前端组件按 `executionPath` 兼容展示。
- llm-chat 等外部模块优先通过 `src/tools/recall/services/api.ts` 访问 Recall。

## 6. 存储与迁移边界

旧版只读迁移源位于：

```text
appData/knowledge/
├── workspace.json
├── bases/{recallId}/
│   ├── meta.json
│   └── entries/{entryId}.json
├── vectors/{recallId}/
│   ├── models.json
│   └── {modelHash}/{entryId}.vec
└── tag_pool/{modelHash}/
    ├── registry.json
    └── vectors.bin
```

目录名和 `.aio-kb` v1 格式保持只读兼容，避免破坏用户源数据与已导出的备份。旧目录只能由 Recall legacy importer、备份格式夹具和迁移测试读取；备份恢复自身直接写入 SQLite repository，不能被 Knowledge 域作为业务存储使用。

新导出使用 `.aio-recall` 容器与 `aiohub.recall-collection@1`，manifest 同时声明 `dataSchemaVersion = 1` 和 `configSchemaVersion = 1`，主数据文件为 `collection.json`。多集合 ZIP 使用 `aiohub.recall-collection-backup-collection@1`、相同 schema 版本和 `collections/` 子目录。两种新格式都只保存集合源数据与引用资产，不保存向量、tag pool 或运行时索引；恢复后重建派生数据。导入器按 `format + formatVersion + dataSchemaVersion + configSchemaVersion` 严格分派，并继续读取旧 `aiohub.knowledge-library@1` `.aio-kb`、旧多库 ZIP 及 legacy JSON/YAML。

旧格式中的 “knowledge library / 知识库” 是重构前的产品命名，底层实际使用思绪条目结构，不天然等同于新版 Knowledge 文档资料域。检查旧包时后端返回 `legacyRecallBackup` 结构化告警；前端在导入前说明两种去向：完整恢复到 Recall / 思绪，或将旧条目的标题和 Markdown 正文不可逆转换成新版 Knowledge 文档。默认推荐思绪；仅当用户确认旧内容当作传统文档库使用时才进入二次确认并转换到 Knowledge。Knowledge 转换会为每个旧集合新建资料库，任一文档写入失败则删除本次新库；原备份不修改，但标签、优先级、启用状态、条目关联和附件不转换为 Knowledge 字段。

两端的单集合／批量导出、含资产恢复与窗口所属取消由 Bun 的 `src/background-runtime/recall/backup.ts` 编排，直接持有同进程 AssetManager 队列。Native Addon 和 Tauri 共享 `src-tauri/src/recall/backup_sessions.rs` 的快照、包编解码、暂存及数据库提交会话；单包／多库检查与旧版转 Knowledge 继续复用原生核心。Tauri 公开备份通过绑定调用窗口的私有 RPC 进入相同后台，原生层只处理包／数据库叶子及读模型更新；恢复提交在 SQLite 写事务内再次核对源集合快照，保留提交前的新编辑。界面沿用旧格式去向选择、转换二次确认与当前格式冲突策略。应用退出等待已接收的备份收尾；Worker 异常退出后先排空原生工作，再清理该代会话，最后恢复受理。显式失败回滚资产；数据库提交回执丢失时保留资产并提示核对结果。

Windows 生产资源已通过真实系统选择器验证多文件导入、损坏文件失败隔离、冲突导入副本及跳过、单包/批量目录导出。运行中点击“停止后续项目”后，当前集合完成、后续集合显示跳过，源集合保留且暂存目录清理；随后可完整导出原选择。含资产包、联合主键隔离和退出后独立进程恢复已验证。替换现有集合的二次确认 UI 与跨平台交互按 [Electron 执行待办](../../../docs/Plan/device-validation-pending.md#桌面端) 接续。

`appData/recall/recall.db` 与 `recall-vectors.db` 构成 Recall SQLite repository，并各自维护 migration 表；主库 schema v3 在保留集合活动模型的基础上，将条目主键迁移为 `(collection_id, id)`；复制恢复保留条目 ID，条目内容、向量状态与删除均按集合隔离。旧 v2 数据在事务内保留迁移，模型维度、tokens 和最后索引时间从向量库统计恢复。Tauri 在界面显示后的后台预热或首次访问时初始化 repository、检测旧目录并 warmup 内存读模型；旧用户数据迁移仍由用户明确触发；`recall_initialize` 是幂等初始化入口。集合、条目、向量、标签池 command 与备份导入导出均以 repository 为真源。`LegacyFileRecallImporter` 负责旧集合、条目、向量与 tag pool 的幂等导入、运行状态续跑和结构化报告；执行迁移前必须校验 migration ID、source fingerprint 和用户确认，迁移可在中断后从已提交状态继续。迁移失败或验证未通过时必须保留源目录并返回原因，只有验证完成且用户再次确认后才能清理。

### 配置联合归档

配置归档通过私有 `context.recall.archive` 接入原生所有者，双宿主共用 SQLite 归档核心。捕获和恢复按整组持有主库与向量库；普通命令、缓存访问、初始化和旧数据迁移均参与原生准入。后台 Recall 备份编排及已准备的原生导入／导出会话存续期间，配置归档返回可重试提示。异步迁移的准入随物理任务持有，IPC 等待结束后仍覆盖实际工作。

捕获前将已提交 WAL 页合入主文件；恢复前处理现存 SQLite 日志，无日志的损坏旧主文件可由有效归档修复。文件发布后、联合数据库回执前只读检查两库完整性、版本、领域 JSON、集合／条目引用、向量维度和标签池索引。校验保留文件字节，旧主库版本在后续初始化中迁移。校验失败沿后台文件事务撤回整组。

恢复结束或失败补偿后，下一次原生访问从当前数据库重建检索读模型、向量矩阵与标签池，清除检索及嵌入缓存。Worker 中断后的未确认恢复继续冻结原生访问，替代 Worker 完成文件恢复后再接管。冷启动遇到既有发布日志沿同一恢复屏障处理，避免原生初始化先打开中间文件。归档完成控制复用独立的有界宿主容量；SQLite WAL／SHM／回滚日志及 `recall/backup-staging` 由三层归档统一保护。

稳定的数据真源、写入顺序、备份格式、旧目录清理条件和迁移报告字段见 `docs/architecture/storage-migration-contract.md`。

## 7. 兼容与后续迁移

- Agent 加载或导入时转换 `knowledgeBaseConfig`、`knowledgeSettings`、`kbId`、`kbName` 和 `kb-*` 权限 key，已有 Recall 配置和新权限 key 优先。
- `{{kb}}` / `{{kb_list}}` 与旧 Knowledge processor 已删除；旧 `【kb】` / 历史位置参数 `【knowledge】` 仅生成可定位告警，不触发检索。
- 工作台路径为 `/recall`，集合与条目分别使用 `RecallCollection` 和 `RecallEntry`。旧 Agent 工具绑定保留 `recall-basic` 和 `recall-admin` 标识。
- Playground 加载保存的槽位时将 `keyword` 映射为 `algorithmic`，将 `vector`、`lens`、`blender`、`semantic`、`associative` 映射为 `comprehensive`。没有可恢复的槽位时使用算法召回和综合召回两个默认槽位。
- 新代码不得向 Knowledge 域导入 Recall 业务类型，也不得新增 `Thought` 作为第三套领域名。

检索管线的实施顺序与阶段完成门槛见
`docs/Plan/recall-retrieval-pipeline-modularization-plan.md`。

## 8. Bun 上下文召回

保存态上下文预览由 `src/backend/chat/recall.ts` 装配共享 Recall 工厂。Bun 通过共享工作区仓储固定本次检索配置，按已接受 Agent 的绑定决定集合范围、检索预设、激活条件和格式化方式。普通预览按需初始化 Recall；静态读取直接查询绑定集合，算法检索从宿主读取当前标签统计。

Embedding 通过 `ChannelModelServices` 创建独立作用域，沿用后台渠道、密钥与网络所有者。查询向量缓存以完整渠道／模型身份和资产代次隔离，检索缓存继续携带配置哈希和算法版本。取消与退出释放本次模型作用域，必要库或模型依赖失败会结束组装。

`context.recall.run` 是 Bun 到宿主的私有能力端口。两种宿主均限制命令集合与参数，开放编译／运行内置管线、条目与元数据读取、单条写入、向量／标签索引准备和查询缓存。Tauri 转发到共享 `RecallState`，Electron 转发到现有 Recall N-API 所有者；条目写入沿用该实例的摘要、哈希、索引和缓存失效逻辑。

### 8.1 Agent 主动记忆工具

`recall-basic` 沿用原工具开关及三个原方法名 `searchEntries`、`upsertEntry`、`updateEntryContent`，增加 `listRecallCollections` 与 `readEntry`。角色在「思绪」页启用并绑定集合后，在「工具」页开启「思绪」即可使用；逐方法开关和审批由后台工具运行时处理。

调用受理时，从已保存角色的 `recallConfig` 固定已启用绑定，后续读取和写入均在此范围执行。集合名称从当前元数据精确解析，同名时要求稳定 ID；空绑定与显式空搜索范围返回错误。省略搜索范围时只搜有效绑定，省略单条操作的集合时要求唯一绑定。集合内的条目 ID 或完整标题需唯一匹配，片段替换也要求唯一匹配。

搜索默认 `algorithmic`，显式 `comprehensive` 沿用全局活动 Embedding 模型、模型作用域和查询向量缓存。结果保留来源 ID 与原始分数，正文片段默认总预算 12000 字符；`readEntry` 支持 `offset` / `maxChars` 继续读取。主动搜索直接运行当前管线，避免写入后复用旧工具结果。

创建按完整标题执行 upsert，更新保留未传入的标签、优先级、启用状态与附件。`updateEntryContent` 提供完整正文或唯一片段替换及 `dryRun` 预览；取消和退出等待原生写入结算。新条目和变更正文可立即参与关键词检索，向量仍由工作台同步；旧 `autoVectorize`、模糊定位与搜索后直接写入参数需调整为现行方法参数。

2026-12-08 已通过后台范围、审批、片段更新及预览回归；Electron 宿主服务、打包 Bun Worker 和 SQLite addon 的集成测试已验证工具发现、创建后检索、修改后重启读取与检索。综合检索已验证保存态 Embedding 渠道及成功／失败后的模型作用域释放。类型检查、Electron 类型检查、Vite 构建与 Tauri Cargo check 均通过；Tauri 私有转发使用相同原生命令。

## 9. 验证要求

涉及 Recall 的变更至少验证：

- 前端 lint、类型检查、Recall 单元测试与 Vite build。
- Rust 单元测试或 Clippy / backend check。
- Tauri command、camelCase 参数、事件名和前端调用保持一致。
- 旧目录、`.aio-kb` v1、`.aio-recall` v1、集合与条目 UUID、Agent binding 在对应迁移阶段保持可恢复。
- 真实运行态行为使用具名 Tauri E2E preset 在真实 WebView 中验证，普通浏览器页面和独立人工清单不能替代。
