# AI 调用日志：参考调查与设计建议

> 调查日期：2026-11-17  
> 状态：设计建议，待进入实施  
> 范围：AIO Hub 桌面端由统一模型服务发起的全部内部 AI 调用，覆盖 Chat 及其他用途；兼顾 Tauri / Electron 共用后台。本文记录本地源码调查、已确认边界与设计建议。

## 1. 产品定位与推荐结论

增加独立的「AI 调用日志」工作区，后台统一记录调用摘要，供主人回答以下问题：

- 哪个工具、Agent 或后台任务调用了哪个模型？
- 请求经过哪些渠道，切换了几次，最终结果如何？
- 调用花了多久，等待输出多久，模型报告了多少用量？
- 最近的失败集中在哪个渠道、模型或用途？
- 某次聊天、翻译或媒体生成，可以对应到哪些模型调用？

推荐采用 **逻辑调用主记录 + 实际渠道尝试明细 + 后台 SQLite 存储**。页面常驻框架包括筛选栏、统计摘要、调用表格和详情区；空数据时仍保留这些操作入口。

现有 Inspector 继续负责即时协议与原文观察；新日志负责跨页面、跨窗口和应用重启后的历史查询。两者通过调用和请求标识关联。基础日志采集默认开启，并提供关闭与清理入口；正文采集后续作为显式开启的诊断能力。

### 1.1 已确认的采集边界（2026-11-17）

调用日志属于后端全局服务，采集覆盖 AIO 统一模型服务的全部内部调用，独立于聊天模块、工具页面和 Inspector 的启用状态。聊天、翻译、标题、压缩、子代理、知识库、Embedding、重排、Decision、转写和媒体生成均按同一套记录语义接入；模型发现与探测也记录，并通过用途筛选区分。

Inspector 外部转接反代的流量保留在 Inspector，排除在本调用日志的采集和统计范围之外。外部请求通常缺少 AIO 的工具、会话与渠道绑定上下文，也可能只是临时协议排查，将其混入会影响内部用量和渠道质量的解释。该边界作为本方案的产品范围固定，后续阶段围绕内部调用完善能力。

后台模型服务是记录入口，Inspector 事件仅用于按需关联原文；日志页面负责查询与操作。外部流量观察和内部调用历史分别使用各自的数据来源。

## 2. New API 本地实现调查

参考目录为 `E:\git\new-api`，调查时 HEAD 为 `0f9cd57cf`（2026-11-17，`fix(model): migrate token usage data`）。下表涉及文件当时没有本地未提交改动。结论基于这个本地快照。

| 能力                     | 源码入口                                                                                                 | 对 AIO 的启发                                                             |
| ------------------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 消费与错误日志           | `model/log.go:Log`、`RecordConsumeLog`、`RecordErrorLog`                                                 | 时间、渠道、模型、输入/输出 Token、流式标记、耗时、请求关联标识是基本字段 |
| 请求关联                 | `Log.RequestId`、`Log.UpstreamRequestId`                                                                 | 同时保留应用请求标识与上游排障标识；应用内部另设唯一日志主键              |
| 元数据扩展               | `model/log_other.go:LogOther`                                                                            | 稳定查询字段独立建列，协议扩展放结构化详情；AIO 使用明确类型约束详情      |
| 首响应、模型映射和流结束 | `service/log_info_generate.go:GenerateTextOtherInfo`、`AppendResponseModelLogInfo`、`appendStreamStatus` | 区分请求模型、执行模型、上游返回模型；HTTP 成功后仍需观察流终态           |
| 错误与渠道切换           | `controller/relay.go`、`service/relay_error.go:RecordRelayErrorLog`                                      | 记录错误、重试决策及渠道经过；AIO 在一条逻辑调用下展示各次尝试            |
| 条件查询                 | `model/log.go:LogFilter`、`GetAllLogs`                                                                   | 时间、模型、渠道、状态、请求标识支持组合筛选                              |
| 导出                     | `model/log_export_query.go`、`service/log_export.go`                                                     | 导出沿用查询过滤条件，分批读取，固定导出开始时的数据上界                  |
| 用量统计                 | `model/token_usage.go:TokenUsageData`、`TokenUsageInputTokens`                                           | 明确缓存输入口径；其小时汇总适合网关规模，AIO 首期直接聚合明细            |
| 表格与详情               | `web/src/features/usage-logs/components/columns/common-logs-columns.tsx`、`dialogs/details-dialog.tsx`   | 默认表格紧凑，详细诊断按需展开；吞吐与首响应指标提供缺失态                |
| 日志清理                 | `model/log.go:DeleteOldLogBatch`                                                                         | 历史按保留时间清理，删除按批处理                                          |

New API 的错误路径可在每次渠道失败时落日志，成功路径再记录消费日志，并通过 `request_id` 与 `other.admin_info.use_channel` 等信息联系起来。AIO 页面应直接把“一次调用及其多次尝试”组织成主从关系，方便计算成功率和解释回退过程。

New API 的 `content` 主要承载日志说明，`other` 保存用量、计费和诊断元数据。不能据这张表推断它提供完整提示词和响应正文归档。

New API 的权限、分组和计费字段服务于多用户网关。AIO 首期关注本机工具来源、会话关联、渠道质量和已报告用量，采用自己的 DTO 与界面结构。

## 3. AIO 现有基础与缺口

### 3.1 当前生产调用链

```mermaid
flowchart TD
    UI[工具页面] --> Client[useLlmRequest / 后台任务客户端]
    Client --> Tasks[ChannelTaskRuntime]
    Tasks --> Models[ChannelModelServices]
    Chat[后台聊天 / 标题 / 压缩 / Agent] --> Models
    Models --> Route[模型执行与渠道主备]
    Route --> Adapter[Provider Adapter]
    Adapter --> Transport[统一 Transport]
    Models -. 建议：逻辑调用生命周期 .-> Log[AI 调用日志服务]
    Route -. 建议：渠道尝试与决策 .-> Log
    Transport -. 建议：HTTP 摘要与上游用量 .-> Log
    Log --> DB[(SQLite)]
    Log --> View[调用日志工作区]
```

核对入口：

- [`useLlmRequest`](../../src/composables/useLlmRequest.ts) 已将桌面调用交给后台；[`desktop-channel-client`](../../src/services/desktop-channel-client.ts) 将 Inspector 作为可选诊断消费者。
- [`ChannelModelServices`](../../src/llm-apis/execution/modelServices.ts) 装配共享模型、Embedding、渠道配置和 Key 执行能力；[`BackgroundServices`](../../src/background-runtime/services.ts) 是后台宿主装配位置。
- [`ChannelTaskRuntime`](../../src/background-runtime/channel-tasks.ts) 承载 Renderer 提交的任务；后台聊天的 [`single-node-runtime`](../../src/backend/chat/single-node-runtime.ts) 与 [`maintenance-runtime`](../../src/backend/chat/maintenance-runtime.ts) 还会直接创建模型 scope。采集若只放在任务层，会漏掉这些直接调用。
- [`modelRequestExecutor`](../../src/llm-apis/execution/modelRequestExecutor.ts) 区分逻辑发送和物理发送；[`channelRequestExecutor`](../../src/llm-apis/execution/channelRequestExecutor.ts) 为虚拟渠道的物理尝试生成 `:channel:<序号>` 请求标识。

### 3.2 可以复用的数据

| 现有能力                                                                                                                   | 可复用内容                                                     | 需要补齐                                            |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------- |
| [`ChannelExecution / ChannelAttempt`](../../packages/llm-core/src/virtual-channel.ts)                                      | 请求与实际绑定、适配器、每次尝试时间、状态、回退决策           | 尝试级用量、HTTP 摘要、取消和中断语义               |
| [`TransportObserver`](../../packages/llm-core/src/types/transport.ts)                                                      | 发出请求、响应开始、响应字节、错误、上游报告用量               | 与调用主键、物理尝试的明确关联                      |
| [`TokenUsage`](../../packages/llm-core/src/types/response.ts) 与 [`mergeTokenUsage`](../../packages/llm-core/src/usage.ts) | 缓存与推理分项、原始数值报告、完整/部分/缺失标记、累计用量合并 | 日志投影和统计口径                                  |
| `inspectorContext`                                                                                                         | 工具名、会话、用途、逻辑绑定                                   | 独立于 Inspector 的类型化调用上下文、Agent/节点关联 |
| [`ChannelDiagnosticJournal`](../../src/background-runtime/channel-diagnostics.ts)                                          | 已有脱敏方式和诊断生命周期                                     | 持久摘要；现有诊断由采集开关控制并有内存容量限制    |
| [`ChannelTaskRecords`](../../src/background-runtime/channel-task-records.ts)                                               | 任务状态和启动后中断标记方式                                   | 历史查询所需字段、容量与覆盖面                      |
| [`后台数据库适配`](../../src/backend/chat/database.ts)                                                                     | Bun SQLite 与 Node 测试驱动的既有用法                          | 独立日志库及其领域表结构                            |

任务记录当前为 `llm-runtime/task-records.json`，保留 7 天、最多 256 条，投影包含任务身份、绑定、状态与时间。它承担任务对账，适合保持现有职责。

Inspector 记录位于 Pinia 内存，默认 100 条，上限 1000 条（[`inspectorRecordsStore`](../../src/tools/llm-inspector/stores/inspectorRecordsStore.ts)）。后台通过可选诊断桥将捕获事件交给它。日志采集与持久化应由后台服务直接完成，页面刷新或关闭只影响显示。

Inspector 架构文档部分段落仍以旧的 Renderer `fetchWithTimeout` 钩子描述内部调用。本方案以当前生产代码和[后台运行时计划](./llm-channel-backend-runtime-plan.md)为接线依据；实施涉及 Inspector 时同步更新对应文档。

### 3.3 实施前已明确的接入细节

1. `requestCapture` 在物理执行器完成部分校验和选钥后才创建。逻辑日志必须在统一服务入口开始，才能记录配置、路由、Key 不可用等早期失败。
2. `ModelScopeOptions.onChannelExecution` 当前属于 scope。同一个 scope 可能执行多个请求，新增日志观察器须按每次调用绑定，避免并发请求互相覆盖。
3. Chat 与独立 Embedding 采用不同执行入口；两条都需接入，并统一调用上下文。
4. [`共享 Transport`](../../src/llm-apis/transports/transport.ts) 在 `ensureResponseOk` 后通知 `onResponseStart`。失败状态应同时从结构化错误提取；网络失败的 HTTP 状态保留空值。
5. `TransportResponseStartEvent.startedAt` 是请求开始时间。响应到达耗时在回调发生时测量，后续可补明确的响应时间字段，避免把开始时间误作到达时间。
6. 当前后台模型服务主动关闭旧 Inspector hook；新日志不能依赖开启该 hook 来获得生产请求。

## 4. 调用、尝试与业务来源

### 4.1 记录单位

- **逻辑调用**：一次统一模型服务的 `sendRequest` 或 `sendEmbedding` 调用，列表显示一行。
- **渠道尝试**：在某个实际渠道和模型上执行一次 Provider 操作；主备切换产生新的尝试。
- **HTTP 请求**：一次 Provider 操作内部可能包括提交、轮询和取回结果，汇入该尝试的请求计数、状态及时间摘要。
- **业务任务**：一条用户消息可能产生标题、压缩、子代理、工具循环和正式回答等多次模型调用，按会话、节点、用途等字段联系。

例如，用户发送一条消息，后台另发起一次标题生成；正式回答先访问渠道 A 失败，再通过渠道 B 成功。调用列表得到两行，正式回答的详情包含两次渠道尝试。

视频、音乐等异步 Provider 的提交和轮询属于同一调用生命周期。调用日志在结果或错误确定后结束；取消后的上游任务可能继续执行，应保存已知任务标识及“本地已取消”的语义，费用保持未知。

### 4.2 身份与来源上下文

为每次逻辑调用生成独立 `callId`。现有 `requestId` 用于取消和跨层关联，允许被调用者复用；数据库主键使用 `callId`，避免将两次发送覆盖为同一条记录。

建议增加内部 `callContext`：

| 字段                    | 含义                                                    |
| ----------------------- | ------------------------------------------------------- |
| `toolId`                | 聊天、翻译、媒体生成、知识库等来源                      |
| `purpose`               | 正式回答、标题、压缩、翻译、Embedding、重排、探测等用途 |
| `sessionId` / `nodeId`  | 会话和消息节点，支持回到来源                            |
| `agentId` / `agentName` | Agent 身份与当时名称                                    |
| `parentCallId`          | 有明确父子关系时关联上级调用                            |
| `taskId` / `sourceKind` | 业务任务关联，区分正常调用与诊断探测                    |

后台业务应主动填入来源；Renderer 调用传入描述性上下文，由后台校验并补执行身份。来源暂缺时仍记录，显示“来源未标记”。

兼容阶段从现有 `inspectorContext` 提取已支持字段。`callContext` 是内部选项，要同步纳入请求清洗与任务 DTO；Provider 的 `metadata` 继续按上游 API 参数使用。

## 5. 数据模型建议

首期两张表；稳定查询字段独立建列，结构化扩展放有类型约束的 JSON。

### 5.1 `ai_calls`：逻辑调用

| 字段组           | 建议字段                                                                               |
| ---------------- | -------------------------------------------------------------------------------------- |
| 身份             | `id`（自增内部序号）、`call_id`（唯一）、`request_id`、`parent_call_id`、`task_id`     |
| 来源             | `tool_id`、`purpose`、`source_kind`、`session_id`、`node_id`、`agent_id`、`agent_name` |
| 请求绑定快照     | `requested_profile_id/name`、`requested_model_id/name`、`operation`                    |
| 最后执行目标快照 | `last_profile_id/name`、`last_model_id/name`、`provider_type`、`adapter_id`            |
| 时间             | `started_at`、`finished_at`、`duration_ms`、`first_output_ms`                          |
| 结果             | `status`、`finish_reason`、`output_observed`、`attempt_count`                          |
| 汇总             | `usage_summary_json`、`error_code`、`error_message`                                    |
| 诊断             | `configuration_revision`、`details_json`                                               |

名称保存请求时快照，之后渠道改名或删除仍可解释历史。“最后执行目标”允许为空；只有成功调用才作为最终成功模型展示。

`status` 建议为 `running / succeeded / failed / cancelled / interrupted`。超时记录为失败，并保留超时错误码。流式已输出后中断仍为失败或取消，详情显示“已收到部分输出”。

### 5.2 `ai_call_attempts`：渠道尝试

| 字段组       | 建议字段                                                                            |
| ------------ | ----------------------------------------------------------------------------------- |
| 身份         | `call_id`、`attempt_index`，联合唯一；`request_id`                                  |
| 执行目标快照 | `profile_id/name`、`model_id/name`、`provider_type`、`adapter_id`                   |
| 执行摘要     | `status`、`dispatched`、`streaming`、`http_request_count`、`http_status`            |
| 时间         | `started_at`、`finished_at`、`duration_ms`、`ttfb_ms`、`first_output_ms`            |
| 用量         | 可空输入/输出/总数及缓存/推理分项、`usage_status`、`usage_json`                     |
| 归因         | `upstream_request_id`、`upstream_task_id`、`reported_model`、`endpoint_origin/path` |
| 错误与决策   | `error_code`、`error_message`、`retry_action`、`retry_reason`                       |

`usage_json` 保存规范化用量、`reportedUsageFields` 等数值报告。`http_status` 指最终执行失败或完成结果对应的响应状态，轮询中的临时状态放详情。完整 URL 只投影 origin 与 path，查询参数中的凭据不会落入摘要。

物理尝试在调用实际执行函数时开始；路由或配置检查失败且尚无执行目标时，仅写主记录。已有 `ChannelAttempt.status` 保持原兼容类型，日志服务结合取消原因生成自己的终态。

初始索引覆盖 `call_id`、`(started_at, id)`、`(tool_id, started_at)`、`(status, started_at)`、来源会话，以及尝试表的 `(profile_id, started_at)`、`(model_id, started_at)`。实际慢查询再推动补充索引。

## 6. 用量与性能指标口径

### 6.1 用量

1. 优先使用 `TransportObserver.onUsage` 的上游报告，再以适配器最终响应补齐。累计流式用量按 `mergeTokenUsage` 合并，同一次尝试只计一次，不能逐块相加。
2. 保留 `reported / partial / missing`；本地估算另标 `estimated`。归一化结构中的兜底 0 要结合报告字段判断，缺失输入/输出列写 `null`。
3. 列表“已报告用量”汇总各次尝试已知数值，包含失败前已经报告的用量；详情另列最终返回结果的用量。这样能看到重试开销。
4. 一个尝试缺少报告时，整个调用的消费总量标为部分已知；显示已知量和覆盖情况。HTTP 429、取消或失败不能推导为免费。
5. AIO 的 Anthropic 解码器已经将普通输入、缓存读取和缓存写入合并到 `promptTokens`。日志直接采用它，避免照搬 New API 对原生 Anthropic 字段再次加缓存的逻辑。
6. `totalTokens` 沿用共享核心契约，缓存和推理分项按解码器语义解释。保留 Provider 原始数值字段供详情核对；Google 等协议的原生总数与规范化输入/输出总数可能不同，日志层不擅自重定义。
7. 缓存命中率使用同一筛选集合里可解释输入口径的总缓存读取量 / 总输入量；缺少报告的覆盖率同时展示，禁止平均每条请求的百分比。
8. 图片、音频、视频和音乐采用可选单位详情（数量、时长等），Token 缺失时显示“未报告”。

### 6.2 时间和成功率

| 指标        | 建议口径                                                                            |
| ----------- | ----------------------------------------------------------------------------------- |
| 总耗时      | 统一服务接收调用至终态，包括渠道切换、Provider 轮询；工具自身排队时间由业务任务展示 |
| 首字节 TTFB | 每次物理尝试从首个 HTTP 请求发出，到首个实际响应体字节到达；支持采集时展示          |
| 首输出耗时  | 逻辑调用开始至首个非空正文、推理或可用媒体预览；与 TTFB 分别标注                    |
| 生成速度    | 具备完整文本输出用量、流式输出起止数据时计算；其余显示空值                          |
| 调用成功率  | 成功 /（成功 + 失败）；取消、中断和运行中分别计数                                   |
| 渠道成功率  | 按物理尝试单独统计，用于发现被主备成功掩盖的渠道故障                                |

文本生成速度使用输出 Token /（最后文本或推理输出时间 - 首输出时间），称为“生成速度估算”；最终 usage、空结束帧和等待下游消费的时间不作为文本生成结束时间。首期可仅展示耗时与首输出，速度在时间观察点完善后加入。

统计默认最近 24 小时，诊断探测有独立筛选，默认统计正常业务调用。成功率始终按调用计数，用量始终按物理尝试计数。按实际渠道筛选时，明确展示“相关调用数”与“该渠道用量”，避免把其他尝试的用量归给当前渠道。

## 7. 后台采集与存储

### 7.1 推荐接线

- 在 `ChannelModelServices` 的模型发送入口建立逻辑生命周期，覆盖 Renderer 任务和后台直接调用；独立 Embedding 使用同一服务。
- 在逻辑调用中创建独立观察器，注入模型与 Embedding 执行器。在物理发送边界记录尝试，组合 `requestCapture`、`transportObserver`、返回结果和结构化错误；Inspector 继续订阅自己的诊断回调。
- `ChannelExecution` 提供路由和回退解释，尝试记录提供用量和网络摘要。两个投影按明确的尝试关联键合并；同渠道重试也使用不同尝试序号。
- 写库服务由共享 Bun 后台装配，页面只请求列表、详情、统计、设置和清理。观察回调独立处理错误，沿用项目日志与错误处理方式。
- 正式接入时复核 Provider 内部重试；内部多次 HTTP 请求先归入当前渠道尝试，后续如需精确按传输重试归因，再补对应观察点。

### 7.2 存储选择与生命周期

建议路径为 `<应用配置根>/llm-runtime/call-logs.sqlite`，使用宿主已有的应用根目录传入后台。桌面根目录遵循 `getAppConfigDir()`，后台文件通过现有受限存储方式解析。

复用现有 Bun SQLite 的装配经验。数据库由后台单一服务持有，使用短事务和分页查询。首次实现可提取中性 SQLite 打开适配，避免日志领域依赖聊天领域模块。

写入流程：

1. 调用接受后提交一条 `running` 摘要，再开始模型执行。日志存储失败时记录降级状态，模型照常执行。
2. 网络事件只在当前调用的内存摘要中累计。每次渠道尝试结束时提交其记录，调用结束时在短事务内更新主记录与最后一次尝试。
3. 后台重新启动时，将库中遗留的 `running` 记录标记为 `interrupted`，结束时间保持未知，说明实际完成时间无法确定。
4. 正常退出时完成已接受的短写入，再关闭数据库。

日志写入失败的影响是历史可能出现缺口。页面顶部显示“日志保存异常”及可行动错误，状态恢复后更新；诊断记录使用统一 logger。沿用现有后台所有者与退出管理即可。

初始保留期建议 30 天，可选 7 / 30 / 90 天和长期保留。启动后及每日执行过期摘要清理，跳过活跃调用。主从记录同事务删除，页面支持按时间清理；“清空”只清理已结束记录。删除的数据对应统计随之更新。

SQLite 复用已释放空间；用户显式整理空间时再做数据库压缩。备份与配置恢复必须遵循现有 Repository Archive 的数据库关闭/快照方式，避免复制仍有 WAL 写入的裸文件。推荐把调用历史作为可选备份项，配置恢复时先关闭连接，再由恢复后的库重建视图。

### 7.3 查询与导出

建议 RPC：`callLogs.list`、`get`、`stats`、`getSettings`、`updateSettings`、`clear`。具体接入共享后台 RPC 与宿主白名单时，沿用项目现有协议。

列表默认每页 50 条，以 `(started_at, id)` 倒序和游标分页。开始浏览时固定 `id` 上界，新调用通过“有新记录”提示刷新；统计与导出复用筛选和数据上界。时间边界统一使用毫秒时间戳及 `[from, to)`，界面按本地时区显示。

按尝试字段过滤主表时采用 `EXISTS` 或去重后的调用集合，避免 JOIN 导致一条调用重复出现。统计直接从库内聚合；打开页面后可定时刷新，初期复用现有 RPC 即可。

导出优先提供当前筛选结果的 CSV，逐批读取。CSV 文本字段要处理表格公式前缀。需要完整尝试关系时后续加入 JSON 导出。大文件交给后台导出流程和既有保存能力。

## 8. 页面与来源跳转

推荐新增 `src/tools/llm-call-log/`，展示名「AI 调用日志」，分类为 AI 工具与开发工具。采集服务属于公共后台领域，工作区按 `.presentation.ts` 注册。

默认布局：

```text
时间范围  来源工具  模型  渠道  状态  用途       刷新  导出  设置
调用数    成功率    已报告输入/输出    报告覆盖    首输出/总耗时
时间 | 来源/用途 | 请求模型 → 实际模型 | 状态 | 耗时 | 用量 | 尝试数
----------------------------------------------------------------
选中记录：概览 / 渠道尝试 / 用量详情
```

- 默认显示业务名称。请求模型与实际模型相同时只显示一次，切换后显示目标及尝试数。
- 详情中的尝试按时间顺序显示状态、耗时、报告用量、错误摘要和切换原因。
- 会话、消息节点、Agent 和媒体任务提供“回到来源”。源对象已删除时保留快照信息。
- 请求标识、适配器、路由版本、端点和报告原始字段进入“技术详情”。
- Inspector 正在保留对应记录时支持“在检查器查看”；只留下摘要时提示原文未保留。后续持久正文可复用其解析与展示组件。
- 筛选持久化复用现有配置方案；页面运行态刷新不重新加载完整历史。

## 9. 费用与正文的后续设计

### 9.1 费用估算

现有模型价格存在多种来源和单位：`LlmModelInfo.pricing.prompt/completion` 描述每 Token 字符串价格，模型元数据源另有每百万 Token 的数值价格、货币和缓存价。渠道可能另有折扣或订阅结算。

费用宜在单位与覆盖规则明确后加入。每次尝试保存当时适用的价格快照、货币、来源与计费单位；历史金额保持请求时口径。缺少缓存写入价格或阶梯规则时，标记部分估算。不同货币分别汇总。

页面名称使用“估算费用”；实际消费需由渠道账单或明确的上游收费字段确认。首期交付用量统计后，再处理价格编辑、缓存价格与媒体计费单位。

### 9.2 正文诊断

基础记录采用字段投影，错误摘要先脱敏并限长；Authorization、自定义敏感请求头、带密钥的查询参数和 Base64 资源经现有脱敏方式处理后才进入任何可保存内容。

完整提示词、对话和响应正文安排为可选诊断模式，明确展示采集状态、保留期和占用空间。正文按调用独立保存、按需加载，二进制资源保存引用；采用较短保留期和单条大小上限，摘要能够长期保留。仅靠 Key 替换无法保护提示词中的个人信息，开启正文采集时应告知具体保存内容。

## 10. 实施顺序与验证

### 第一阶段：完整摘要链路

- 定义调用上下文、主从记录和查询 DTO；实现后台存储与独立采集生命周期。
- 接入 Chat、独立 Embedding、Decision、Rerank、专用转写以及统一服务下的图片、音频、视频和音乐调用。给标题、压缩、输入补全、子代理、翻译和知识库等直接消费者补来源上下文。
- 交付完整日志工作区，提供筛选、详情、基础统计、来源跳转、保留与清理。
- 模型列表发现和连通性探测以诊断用途接入，默认统计正常业务。插件自身绕过统一模型服务的网络调用，按后续明确的宿主接入能力扩展覆盖。

### 第二阶段：统计与导出

补齐缓存覆盖视图、渠道尝试质量、趋势与分组，以及筛选结果导出。基于实际查询耗时再决定是否引入小时汇总表。

### 第三阶段：诊断与费用

按使用需求加入内部调用的受控正文留存、Inspector 历史读取和费用快照。移动端后续复用记录语义与页面交互，再适配实际运行时和存储端口。

验证围绕公开行为：一次主备成功只产生一条调用且保留失败尝试；后台直接调用与多窗口调用均可见；累计 usage 只计一次且缺失值保留；取消、超时、流式中断与重启后状态可解释；筛选、统计、导出和清理对应同一集合；日志存储异常时模型仍可正常执行。

复用现有渠道、后台任务与 usage 相关测试补充这些回归点。前端实施后按仓库要求运行类型检查、Vite 构建，并在真实 Tauri / Electron 运行态检查交互和后台采集。当前设计文档不触发应用测试。

## 11. 相关文档

- [LLM APIs 架构](../architecture/llm-apis-architecture.md)
- [模型执行路由契约](../architecture/llm-execution-routing.md)
- [渠道后台运行时计划](./llm-channel-backend-runtime-plan.md)
- [虚拟渠道方案](./llm-virtual-channel-investigation.md)
- [LLM Inspector 架构](../../src/tools/llm-inspector/ARCHITECTURE.md)
- [添加新工具指南](../guide/adding-new-tool.md)
- [工具注册指南](../guide/tool-registry-guide.md)

