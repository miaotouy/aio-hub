# Bun 后台业务模块

本目录承载独立于桌面工作台窗口的业务所有者，由 `src/background-runtime/services.ts` 创建。当前已接入工具运行时、首批三个工具、通用进程服务和 Knowledge 原子检索／读取；核心能力交接进度与工具取舍见 [施工记录](../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md)。

## 施工范围

优先交接工具管理器、聊天与子 Agent、文件安全编辑、受管进程／Shell／脚本，以及核心上下文依赖。外围专项工具按实际价值安排，具体分组见施工记录第 1.1 节。已接入的三个工具保留，暂停外围功能扩展。Agent 工具目录与通用执行已读取后台投影并提交持久任务；尚未接入后台的旧服务退出自动实例化，源码继续作为迁移来源。

## 工具服务

- `tools/types.ts`：服务、工厂、调用上下文与资源作用域契约。
- `tools/registry.ts`：实例、依赖、工厂、方法分派及生命周期。
- `tools/runtime.ts`：持久接受、去重、取消、审批、状态恢复、事件与工具设置。
- `tools/settings-schema.ts`：数据型字段元数据、保存值与执行参数的校验。
- `tools/builtins.ts`：当前工具装配及 UI / Agent 调用方法。
- `tools/process.ts`：需审批的程序、Shell 和脚本执行。
- `../background-runtime/host/process-runner.ts`：复用的进程捕获端口、输出限额、超时和进程监督。
- `tools/files.ts`：带文件策略的文本读取端口。
- `tools/node-storage.ts`：宿主选定数据根下的 `backend/tool-runtime.sqlite`；工具配置、任务回执与独立结果表按 SQLite 事务保存，复用 Bun／Node 数据库适配器。旧 `backend/tool-runtime.json` 经运行时校验后备份原字节并导入，迁移后以 SQLite 为准。

服务实现通过 `ToolServiceScope.defer()` 托管资源，通过 `ToolCallContext.signal` 接收取消。方法返回 JSON 数据，状态通过 `reportProgress()` 投影。调用超时后，实际方法仍归服务管理，待其结束后再释放相应资源。

共享协议中，无参数查询使用 JSON `null` 作为 payload，保持两种宿主 IPC 的字段契约一致。

服务可声明数据型 `settingsFields`。`tools.getToolSettings/saveToolSettings` 定向读取与保存工具配置，目标修订保护并发编辑，字段修订拒绝旧表单，同值重试按当前值收敛。其他工具及离线记录保持原样。保存成功后两宿主广播无载荷 `tool-settings://changed`，在途任务保留受理时配置；执行依次合并服务默认值、全局配置、Agent 覆盖与显式参数。目录中的私密字段隐藏默认值，编辑表单使用专用配置响应。配置及任务数据库在 POSIX 环境使用 0600 权限。

即时计算声明 `kind: "query"`；其余调用提交持久任务。查询与任务共享同一服务实例。页面断开只结束观察，取消通过显式命令提交。

任务结果与回执采用分表事务，历史结果累计大小与单项结果大小均脱离旧日志的 32 MiB 上限。普通更新只写受影响的任务，设置保存仅更新配置；运行时同时避免复制无关历史结果。终态任务按 1000 项、64 MiB 序列化记录、30 天保留窗口收拢常驻集合；超过任一预算的已保存记录在同一数据库标为冷记录，完整结果、审批、接受策略和操作回执持续保留。运行中及资源收尾中的任务、待保存结果维持常驻。归档写入失败保留当前集合并在后续观察时重试。已接显式结果清理，详见下段。

`tools.listTasks` 返回常驻任务；`tools.taskHistory` 按创建时间和任务标识倒序分页，支持工具筛选，每页 1–100 项，仅传摘要。完整结果通过 `tools.getTask` 定向读取，`tools.findTask` 按操作标识查找冷热回执；重新提交先核对全局持久回执，再读取当前工具或 Agent 配置。任务面板每页加载 50 项，选中后读取结果，已结算且摘要未变的详情沿用缓存。

任务面板提供单项“清除结果”，经确认调用 `tools.clearTaskResult`。冷热任务共用 SQLite 事务，删除结果表中的正文并记录 `resultClearedAt`，保留任务身份、原执行时间、状态、审批、接受策略及幂等回执；重复清理沿用首次结果。清理只读取目标元数据，旧备份覆盖保留本机清理状态，新备份携带清理标记；同操作执行客户端返回 `TASK_RESULT_CLEARED`。活动、资源收尾、结果待保存和父聊天生成仍使用的任务保持占用，待处理文件恢复信息继续保留。清理后的 SQLite 页可供后续写入复用，文件压缩可另行安排。

受理顺序独立于常驻集合持久保存，文件日志的清空边界在归档和重启后继续有效。文件审计投影按工具查询，并保留旧版本指向其他工具任务的边界元数据；审批投影按生成代次查询，覆盖冷记录。

执行结算与保存结算分别处理。结果暂时写入失败时，后台保留完整结果和预期终态，投影为 `interrupted / RESULT_NOT_SAVED`，并通过后台定时器、重新观察、重试原操作或退出排空再次保存；写入恢复后发布真实终态。待保存期间暂停接收新操作，同一操作继续返回原回执。执行前状态写入失败按 `TASK_STATE_NOT_SAVED` 中断，调用效果保持未开始。

磁盘持续不可写时需保持应用运行并恢复可写状态；退出排空会报告保存错误。强制终止后的未提交结果无法恢复，重启按持久受理记录标记中断，原操作回执继续约束重复执行。后续配置归档需对工具数据库取得一致快照，与会话数据库一起交接。

`tools.submitAgent` 在接受前检查绑定、方法开放和协议参数，并捕获全局设置与 Agent 预设。调用方提交已保存 Agent 的身份引用，后台读取权威配置并冻结本次权限、预设和知识库范围。方法预算在审批等待时暂停，停用、取消和退出仍会结束租约。

需审批的操作通过 `context.requestApproval(prompt, context.signal)` 等待后台结算。`tools.listApprovals` 返回待处理任务，`tools.resolveApproval` 按任务与审批标识处理。决策先落盘，再恢复调用；重启后待审批失效。方法可设置 `timeoutMs: null`，由领域执行器控制实际运行时限，同时保持取消和服务资源租约。

通用进程每次调用都确认主机权限，默认在应用 workspace 执行，并使用精简环境。Windows 采用挂起入 Job 与所有者存活监视；POSIX 采用独立命令进程组与非阻塞存活通道，监督器在命令自然退出时及时结算。命令结束、取消、超时或 Bun 退出时回收所属资源。

注册先登记定义，运行时加载持久配置后再按依赖启动；后续动态工厂遵循相同可用策略。`getExtraPromptContext()` 也使用统一租约，扩展退出后再释放资源。

新服务在后台定义和装配，界面贡献位于 `src/tools/{toolId}/{toolId}.presentation.ts`，展示注册表位于 `src/presentation/tools.ts`。已有原生能力经宿主端口接入，业务数据和任务终态由后台提交。

## 启动任务

- `startup/runtime.ts`：后台代唯一的启动执行所有者，装配类型化任务、预算、取消、失败策略与退出排空。当前任务为 VCP 自动连接；手动接管按取消结算，连续三次失败自动关闭，手动开启恢复计数。
- `startup/repository.ts`：独占 `backend/startup/owner.lock` 并原子保存 `tasks.json`。首次迁移旧应用设置中的启动项，备份原字节、保留未知记录与字段；POSIX 状态和备份权限为 0600。中断记录在下代初始化时结算。
- `../shared/runtime/startup.ts`：目录／执行快照与 `startup.read/setEnabled` 契约。保存复核任务版本，稳定操作身份回放已接受的策略变更。两宿主广播无载荷 `startup://changed`，窗口只投影和提交人工操作；开启在下次应用启动执行。
- VCP 异常断线重试从同一后台策略读取，窗口刷新保持后台代与连接。旧 `startupManager` SDK 导出保留读取兼容门面。

## 数据库一致快照

- `repository-archive/runtime.ts` 提供 `repositories.export/release`。调用方生成 UUID，在租约内重试复用同一组快照；响应丢失或窗口重载后仍能按身份取得并释放。后台等待装配、子 Agent 检查点及工具结果保存，在工具写队列中同轮同步捕获会话、工具及已注册的世界书、画布 files／projects／runtime、转写 tasks，包含 WAL、冷结果与回执。
- `repository-archive/snapshot.ts` 预留私有空文件，核对身份后写入并显式释放 Bun 的临时 VACUUM 语句。最多两组托管快照，部分失败、并发释放及正常退出均有清理。归档按画布 runtime → files 的既有锁顺序冻结文件操作；停用及尚未启动的画布使用归档专用连接，初始化等待归档作用域结束。租约上限十分钟，超时释放所有者并使归档完成调用返回错误。
- `repository-archive/leases.ts` 将生产快照与租约记录保存到 `backend/repository-archives/`，在启动、周期扫描及租约操作时标记死亡所有者／到期租约并清理私有分组。状态先落盘，确认凭据覆盖后台代与期限，重启及有界历史压缩后仍能报告中断；两宿主消费 ZIP 后返回原凭据。清理核对目录身份、固定文件名及链接边界，占用或未知文件保留现场后重试。兼容单库导出共用该机制，文件删除视为消费完成。旧版未登记 transfer 文件继续保留。详见施工记录第 110 节。
- `repository-archive/restore.ts` 在各所有者静默期切换回滚日志，通过 SQLite super-journal 在同一事务恢复各库及导入回执，结束后恢复 WAL。领域策略校验来源记录和恢复路径，保留本机已接受的操作回执，拒绝身份冲突；覆盖恢复世界书内容并推进版本，合并保留本机同 ID 内容；导入的未完成工具／转写／画布操作转为中断，审批过期，预览失活，历史结果和错误记录保留。聊天、工具或转写执行存活时拒绝导入。
- 两宿主配置 ZIP 使用同一套快照与受管恢复，排除领域库的日志和暂存文件。导入使用 `hold` 保持所有者隔离，普通文件处理结束后在 finally 调用 `repositories.finishImport`，确认收尾结果；单会话旧包保留兼容。SQLite 联合提交与普通文件复制各有边界，普通文件沿用现有复制／合并流程。异常退出后的快照遗留清理、文件卷事务继续交接，详见[整体方案第 109 节](../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#109-领域数据库统一归档与完整配置包互通2026-11-09)。

## 文件整路径替换与异常退出恢复

`file-operator/transfer.ts` 在同卷暂存源内容、独占发布新目标，并保护已有目标。复制／移动由 `transfer-journal.ts` 将操作身份、原任务、物理父目录、暂存／旧目标／已发布条目及恢复阶段保存到本机 `backend/file-replacements/journal.sqlite`，逐项写入使用现有 FULL 同步 SQLite 适配器。源目录与目标目录的原有安全检查继续生效；相交路径保留在同一操作通道，跨所有者的在途复制／移动也保持占用。

进程装配在注册工具和开放调用前接管死亡所有者，工具停用期间同样执行启动恢复。已确认归属的半成品逐项撤回，有旧目标时独占恢复原内容，恢复途中再次退出可继续收尾。新目标与普通单文件覆盖同样登记；操作接受与旧目标快照在同一事务中落盘。单文件覆盖沿旧目标保护与独占发布流程执行。已发布的移动保留剩余源路径供主人确认。补偿基于原操作记录的父目录与保护区身份，保持已接受操作的归属；路径重定向、目录替换、外部新增／修改及来不及登记身份的条目均保留现场，并返回具体路径。

发布和回滚共用逐项发布逻辑。硬链接不可用时通过 `wx+` 独占创建副本，分块复制、处理短写、同步文件并读回校验完整内容，源句柄与路径版本在复制后复核。完成校验后才登记可清理的完整版本；复制中断、磁盘写满、取消及外部写入产生的未验证条目保留，原目标保护区与源文件持续可检查。普通访问拒绝直接传播；文件权限沿现有 POSIX mode 处理，原生 ACL／扩展属性继续专项交接。

恢复结果先落到原任务回执，再确认日志消费。冷热任务保持原身份、审批、执行时间和取消状态；原操作重试沿用回执，已明确清除的结果保持清除状态。保存失败保留日志供重启继续交接，缺失原任务时也保留结果记录。需要人工检查的恢复路径保持结果清理保护。主人检查并整理文件后，可在任务面板“确认已处理”，经 `tools.resolveFileRecovery` 保存独立的 `fileRecoveryResolvedAt`；执行结果仍可查看，并可另行清除。确认携带当前恢复报告的版本，信息变化时提示重新检查；活动、收尾、待保存及父生成占用中的任务继续等待。原状态、执行时间、审批和幂等回执保持，旧备份覆盖保留本机确认，新备份携带确认标记。已确认任务消费对应的已结算日志，重启沿用确认状态；外部文件继续由主人管理。文件审计同步已处理状态，保留原执行成败与执行时间；待处理的中断恢复沿白名单展示源、目标、暂存和保护区路径。两宿主配置导出、导入预检及覆盖流程隔离本机日志目录；历史未登记保护区继续由主人确认归属。后续文件卷能力及配置文件联合事务见[施工记录第 115 节](../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#115-文件恢复结果的人工结算2026-11-09)。

## 会话、Agent 与用户档案仓储

- `chat/repository.ts`：`sessions.mutateTree` 按预期版本执行用户树编辑、Undo/Redo 和历史重置，内容、索引与小型回执在同一事务接受；新节点身份随回执持久保存。纯树操作和历史回放位于 `shared/chat/`，前端只在未保存新会话草稿中复用。
- `chat/repository.ts`：Bun 内置 SQLite 持有会话内容、索引、收藏夹、诊断快照、删除标记和操作回执。内容、索引和回执同事务接受，删除同时清除可读的请求诊断；迟到写入按删除状态拒绝。
- `chat/document.ts` / `shared/chat/content.ts`：完整消息树校验、历史数据修复、阅读状态分离和稳定命令指纹。
- `user-profiles/repository.ts`：档案配置、全局身份选择、使用时间与回执；按原子文件接受并保留旧详情投影，后台可直接解析生效身份。接受后通过两种宿主广播失效通知，各窗口重载已保存状态。
- `agents/repository.ts`：Agent 配置、版本化命令、迁移及持久回执；工具准入直接读取权威 Agent。
- `shared/runtime/sessions.ts` / `shared/runtime/agents.ts`：两种桌面宿主共用的命令及投影契约。完整会话 RPC 单帧限额为 128 MiB，宿主提前校验。

客户端保存自己的阅读分支和编辑版本；仓储的更高版本读取不会替旧编辑稿推进版本。全配置归档中的会话数据库经后台一致快照导出及事务导入，SQLite 日志文件保持由数据库管理。

## 上下文宏与工具发现

- `tools/discovery.ts`：按已保存 Agent 引用读取工具定义、方法过滤、显示覆盖和运行上下文，服务端聚合工具／扩展并托管提供者租约。公开入口为 `tools.describeAgent`。
- `chat/macros.ts`：每次组装独立的宏注册表、Agent／用户档案快照与取消信号。复用原有核心、日期、变量、函数、资产及工具宏；系统信息来自 Node 端口。
- `BackendServices.createAgentMacroScope()`：从后台仓储解析 Agent 与生效档案，退出或释放作用域时取消相关上下文读取。主聊天完整管线和执行任务仍在迁移，此入口供后续后台装配使用。

Recall 宏复用共享定义，按已保存 Agent 的启用绑定生成占位符与目录。知识库目录宏按保存态 Agent 授权读取宿主共享的原生资料库摘要，保留已删除／暂不可用状态；CSS 变量宏的后台端口继续交接。工具上下文等必要依赖的错误使用 `ContextDependencyError` 穿过宏和管线的容错层，阻止缺失上下文的请求继续执行。

## 上下文资源与预览算法

- `../background-runtime/context/services.ts`：应用级资源所有者，按组装创建模型／分词器快照、附件、图片和资产元数据作用域，释放或退出会取消等待。
- `../tools/llm-chat/core/context-utils/attachment-resolution.ts` / `preview-runtime.ts`：原有附件选择和预览统计的可注入工厂，端口使用领域契约。前端薄适配器继续供发送侧迁移使用；现有预览入口已改接后台命令。
- `../shared/chat/anchors.ts`、转写默认值与文本解码核心：可直接由 Bun 加载的共享定义。
- Tauri 私有宿主通道提供资产根、资产元数据及系统标准目录；文件策略由 Bun 读取现有配置。Electron 提供相同资源能力。
- 两种宿主复用 `scripts/prepare-context-runtime.ts` 部署原生图片运行库与独立 PDF 渲染目录；Tauri 另将内置分词器资产部署到 Worker 资源根，随现有资源映射进入安装包。

## 保存态上下文预览

- `chat/context-runtime.ts`：后台预览所有者，从仓储读取会话和目标，通过共享管线作用域组装，持有待发送输入、预览标记、统计、取消与超时。
- `chat/pipeline-runtime.ts`：预览和实际执行共用的保存态管线作用域，固定 Agent／档案／渠道模型、聊天与处理器设置、宏、Recall 和附件端口；执行调用保留生产语义，作用域按序复用并托管释放。
- `chat/settings-repository.ts`：共享聊天设置的版本化所有者，沿用 `llm-chat/chat-settings.json`，跨仓储锁与原子发布、最近操作回执、原字节备份及未知字段保留；每次接受保存产生新版本。`chat.readSettings` / `chat.saveSettings` 和 `chat-settings://changed` 无载荷通知供各窗口直接访问，草稿版本由编辑器固定。
- `chat/context-configuration.ts`：从共享仓储读取聊天设置，处理器设置和世界书沿保存态快照组装，必要资源损坏或缺失会结束本次预览。世界书和 Recall 工作区配置通过各自共享仓储读取。
- `worldbooks/repository.ts`：共享世界书目录、内容、版本与幂等回执的 SQLite 所有者；批量删除及跨书移动在同一事务提交。首次导入新／旧 JSON 目录并保存原字节备份，保留扩展字段及缺失内容的索引；`worldbooks.list/read/write` 与无载荷 `worldbooks://changed` 通知供窗口直接使用，编辑草稿保持固定版本。
- `recall/workspace.ts`：工作区配置的版本化所有者，保存到 `knowledge/workspace.json`，串行迁入旧聊天缓存字段，保留原字节备份、扩展字段和最近操作回执；已配置值优先，迁移只执行一次。后台统一维护模型资产代次，窗口通过 `recall.readWorkspace/saveWorkspace` 和无载荷 `recall-workspace://changed` 获取保存态；阅读选择与实验室条件保存在窗口偏好。
- `chat/recall.ts`：作用域内固定保存的 Recall 工作区配置，复用查询预处理、管线准备与占位符格式化；Embedding 通过共享渠道模型服务执行。私有 `context.recall.run` 端口仅开放检索、读取及缓存操作，原生库、索引与缓存由宿主现有 Recall 实例共享持有。
- `chat/context-attachments.ts`：本次预览的资产元数据、字节、文本解码、Office 解析／插图及已有转写读取；临时图片保留在作用域内。
- `../shared/runtime/chat-context.ts`：`chat.previewContext` / `chat.cancelContextPreview`。客户端提交身份、目标、可选版本及独立待发送输入；后台生成消息与统计，已保存配置保持后台来源。
- DOCX 和 Office 插图复用注入式共享算法；读取失败使用 `ContextDependencyError` 结束组装。PDF 页面由受管 Bun 子进程通过部署的 PDF.js 与 Canvas 渲染，字体、CMap 和 WASM 资源随应用分发；限额、排队、取消和退出回收由资源所有者控制。损坏或加密 PDF 沿用原始文档回退，渲染服务或部署失败结束组装。旧异步工具状态与新转写任务继续交接；完整发送和子 Agent 执行仍待迁移。

## Knowledge 原子服务

- `tools/knowledge.ts`：在后台目录登记 `knowledge.listLibraries`、`knowledge.search` 和 `knowledge.read`，任务接受时固化 Agent 授权；结果和来源元数据随原有持久任务回执保存。
- `../tools/knowledge-base/core/application.ts` / `search.ts`：可注入的授权、查询解析、跨空间排序、相邻分块、字符预算与 Embedding 身份／维度校验。前端工作台和旧引用入口保留薄适配器。
- `../background-runtime/host/context-knowledge.ts`：私有原生只读通道，仅接受有明确库范围的搜索与分块读取。两种宿主复用编辑器已有资料库所有者；Tauri 首次读取自动初始化，同步初始化调用继续复用同一个所有者。
- 语义查询使用 `ChannelModelServices` 的保存态模型作用域；取消与服务退出覆盖模型请求、原生读取等待及作用域释放，`auto` 保留关键词降级和原因。研究任务与聊天显式引用的后台编排继续迁移。

## 响应执行服务

- `chat/response-runtime.ts`：应用级响应所有者，为后续主生成任务创建独立作用域。调用方提供已接受会话的保存入口、Token 计算与增量日志，作用域负责流缓冲、收尾、usage、生成附件及释放排空；保存失败经 `flush()` 返回。
- `../tools/llm-chat/core/execution/responseHandler.ts`：前端与后台共用的生产响应算法，包含续写、交错推理、VCP 段落、计时、空响应诊断和使用统计。流段结束同步发布剩余偏移增量，已关闭段落的帧回调失效。
- `../shared/assets/inline-data.ts`：可注入的内联数据识别、解码、阈值与链接替换。后台生成资产限单项 32 MiB、每作用域累计 64 MiB／64 项，宿主私有端口固定目录和来源，复用资产目录所有者。
- `../tools/llm-chat/core/execution/requestSnapshotRecorder.ts`：可注入的物理请求快照捕获，保留渠道尝试、usage、来源和转换投影。前端适配器和后台记录器共用 `backend.sessions.snapshots` 的追加与清空边界。
- 主发送编排与持久生成任务继续交接；本批响应服务通过作用域端口等待任务日志、仓储检查点接入；快照代次已接后台。执行态对象在检查点处转为严格 JSON DTO，仓储仍负责版本与接受边界。

## 压缩与会话命名

- `chat/maintenance-runtime.ts`：后台维护作用域，接收已经准备的管线和会话所有者保存入口。摘要与标题共用实际渠道模型服务，命名使用保存态思考标签及实际请求的模型元数据。
- `../tools/llm-chat/core/execution/contextCompressor.ts`：前后端共用的生产压缩算法，保留用户回合分组、保护与手动范围、连续摘要、材料、推理状态及 Token 统计。
- `../tools/llm-chat/core/execution/topicNamer.ts`：共用的标题生成与完成回合判断、标签清洗、思考预算、结构化输出和文本降级。前端保留响应式状态与反馈。
- 后台在草稿上计算，保存前检查内存基线，交由会话所有者提交版本后再发布；存活消息的对象身份保持稳定。压缩进度、取消与等待由后台持有，管线释放和服务退出联动回收模型作用域。
- 主发送、工具循环、转写、子 Agent 及前端命令／观察继续接线。

## 生成接受与检查点

- `chat/generation-journal.ts`：后台内部生成仓储，与会话共享 SQLite 事务。接受时固定后台准备的助手节点和 Agent／模型绑定，并持久保存幂等操作回执；公开生成命令由后续执行所有者接入。
- `../shared/runtime/chat-generation.ts`：接受命令、回执、状态、输出偏移和观察游标 DTO。游标失效时返回完整持久输出投影；常规检查点事件供观察方按会话版本重新读取节点。
- 正文与推理按 UTF-16 偏移追加；事件窗口保留 256 条，每页 128 条，单增量最多 32 KiB，当前持久输出最多 64 MiB。任务与会话双版本检查点原子保存，常规保存合并流式尾部，最终资产链接等变换显式替换正文。
- `chat/generation-session-runtime.ts`：`backend.chatSessions` 内部持久化与生命周期所有者。每个会话串行提交，各生成分支持有独立草稿、取消信号与资源；接受前先重放持久回执。准备阶段可取消，退出排空已受理提交并封存任务，资源释放在提交队列外运行。
- `chat/generation-merge.ts`：按上次提交视图、当前草稿和仓储最新文档三方协调。保留旁支、标题和无关编辑，已登记输出的精确正文／推理发生编辑时终止对应作用域；后续新增工具／助手节点沿所属分支登记。中间响应的资产链接变换按节点显式提交。
- 取消、启动恢复、会话删除和归档恢复封存活动任务。检查点持久保存各所属节点的输出指纹，允许其他分支或标题更新后的独立恢复；所属节点被用户编辑时保留当前会话与完整任务投影。旧记录继续按保存版本恢复。schema v1 升级前保存一致备份，归档兼容 v1/v2。
- 当前所有者负责内部提交与资源边界，内部完整发送主循环与单节点执行已接入。实际分支调度和排队、完整审批策略、转写、子 Agent 和前端发送／观察继续接线。

## 生成所属工具循环

- `chat/tool-cycle-runtime.ts`：`backend.chatTools` 为已接受生成创建内部工具循环作用域，固定生成绑定的 Agent 身份与版本，复用生产 VCP 解析、请求验证、参数提交、审批观察、结果呈现与格式化。实际权限和参数转换继续由 `BackendToolRuntime` 从保存态配置准入。
- `../tools/tool-calling/core/cycle.ts`、`request-executor.ts` 和 `protocols/vcp-protocol-core.ts` 为共享生产算法；原 `engine.ts`、`executor.ts` 和 `vcp-protocol.ts` 保留前端目录、客户端及日志薄适配。
- 内部 `submitOwnedAgent` 将会话／生成归属与任务回执一起持久保存，归属进入操作指纹；公开 Agent 命令继续只接收身份与工具参数。窗口刷新和后台重启保留原回执与归属。
- 待审批任务进入生成的 `waitingApproval`，并行任务按集合协调状态。审批继续使用已有持久请求与决策；调用方可提供现有仲裁入口，缺省保持待人工处理。完整规则／JEV／LLM／人工审批的后台策略与审计迁移继续施工。
- 父生成停止、编辑冲突或释放时，作用域显式取消所属任务，包括迟到的接受回执；兄弟生成和独立工具任务维持各自生命周期。`cancelAndDrain` 在任务状态结算后继续等待该任务的真实注册表调用租约，底层方法完成资源清理后再释放父作用域。
- 当前入口已由内部完整生成编排装配。公开发送、转写、完整审批策略、子 Agent、分支调度与前端观察继续按整体计划交接。

## 生产单节点与完整生成编排

- `chat/single-node-runtime.ts`：`runtime.chatSingleNodes` 将已接受生成接入生产 `executeSingleNode`，绑定保存态 Agent／用户档案／模型、完整上下文管道、模型服务、响应收尾与持久请求快照。新增 VCP 响应节点先注册归属，再追加正文及推理增量。
- 作用域的 `orchestrate()` 复用完整 `runChatOrchestration`，通过 `backend.chatTools` 执行模型→工具→模型循环；结束前排空会话维护、工具状态和增量保存。转写准备已装配内部资产任务所有者；审批策略回调继续作为显式必传依赖，后续由完整策略服务接管。
- 检查点先物化正文／推理缓冲并发布偏移，保持续写去重的进行态；终稿变换通过 `replaceOutput` 明确提交。请求诊断在成功、失败与取消路径排空后再释放作用域。
- 命名与压缩使用独立索引投影；保存回执推进的版本与内容编辑分别协调，接受后同步回执行会话。历史压缩摘要归会话维护，包含 assistant 角色摘要；生成流式输出清单仅持有本轮回复和工具节点。
- 取消及退出先同步收尾缓冲并捕获终态草稿，再取消请求和等待已受理提交，保留部分正文／推理。退出前完成的节点保留完成态；尚在执行的节点随生成标记中断。
- 当前为内部装配，公开聊天发送继续使用原调用路径。调度／排队、完整规则／JEV／LLM／人工审批策略、子 Agent、前端发送与重新观察继续施工。

## 请求快照记录

- `chat/request-snapshot-journal.ts`：会话仓储内的快照所有者，窗口和后台记录器共享捕获代次、重试序号、单次追加、usage 补全与清空。各会话串行接受操作，SQLite 原子更新记录和版本，清空通过操作回执支持重试。
- 公开入口为 `sessions.prepareSnapshotCapture`、`sessions.reserveSnapshotAttempt`、`sessions.saveSnapshotAttempt`、`sessions.clearSnapshots`，读取继续使用 `sessions.readSnapshots`。旧整文件写入入口已删除，客户端保留分析器投影与交互。
- 每个后台实例使用独立捕获身份；清空、单会话导入、删除、归档恢复和重启使旧捕获失效，迟到记录直接结束。归档合并保留被跳过会话的代次。旧 JSON 文件继续惰性迁移，清空可修复损坏记录。
- 复用生产请求投影、凭据清理及内容降级；最多保留 10 次、单次 1 MiB、会话 4 MiB。重试序号支持异步预约，模型网络观察继续即时返回；前端的浏览器 fallback 独立使用内存记录。

## 转写执行与结果发布

- `../tools/transcription/core/`：五类原生产转写算法与明确的图片、OCR、媒体、资产和请求端口。前端引擎使用薄适配器，DOM 与原生调用留在适配侧。
- `chat/transcription-runtime.ts`：内部 `runtime.chatTranscriptions` 从保存态配置和宿主资产元数据执行图片、音频、视频、PDF、DOCX，调用后台模型服务，按资产持有执行租约；取消与退出排空模型、图片／PDF、OCR、媒体和已受理发布。正文在 Bun 限量写入并原子替换，发布后的转写资产由原生目录持有。
- `chat/transcription-media-runtime.ts`：Bun 直接执行 FFmpeg 的检查、探测和转换；复用已有执行计划及受管进程所有者，校验资产根与真实祖先路径，固定作用域内程序来源。临时输出成功后替换成品，失败或取消清理临时文件，已有成品保持可用；同一真实输出路径并发写入返回冲突。
- 私有 `context.assets.publishTranscription` 发布当前资产的成功引用或终态错误，双宿主校验资产身份、固定目录与字段限额后复用已有资产更新入口和广播，保留更新的转写元数据。Tauri 等待 Catalog 实际写入与同步后确认，强制保存与普通防抖共用写锁。
- `../background-runtime/context/services.ts`：转写使用独立栅格作用域，借用应用持有的原生图片编解码与 PDF 子进程，复用原长图切分和模型尺寸限制；作用域取消后等待已受理的本地操作释放资源。
- `../background-runtime/context/ocr.ts`：Bun 直接持有 OCR 作用域。VLM 复用后台模型服务；系统 OCR 通过已有 N-API 绑定调用共享 Rust 实现，每轮识别独立取消；Tesseract 通过受管子进程运行已部署的离线 WASM、Node 线程脚本和语言文件；百度云与自定义 OCR 使用后台网络与代理设置。前端单图 VLM／云端协议复用 `smart-ocr/core/`。
- Tesseract 子进程最多同时两份，各自限制并发、输入、输出和时长；退出等待进程树清理。云端响应限量读取，凭据模板按字面值替换，错误提示保持可行动的服务信息。
- `chat/transcription-tasks.ts` 与 `transcription-journal.ts`：内部 `runtime.chatTranscriptionTasks` 持有 SQLite 任务、操作回执和受理配置快照，管理并发、启动间隔、超时、重试及取消排空；窗口观察与业务取消分别处理。退出保留排队任务，重启将未知识别标记中断；已接受的成功／失败发布继续重放，避免重复识别。记录保存失败停止新调度。
- `chat/transcription-preparation.ts`：内部发送准备从管线快照选择必要附件与四级回退模型，等待已有任务，合并同资产并发受理，确认终态后刷新资产映射。取消／超时只结束观察；已有错误与警告保留显式重试。依赖读取失败阻止发送，识别失败沿生产上下文降级。
- `../tools/llm-chat/core/transcription-policy.ts`：前端、发送准备与上下文读取共用必要性、使用策略与模型选择；发送作用域在准备后刷新元数据和衍生正文缓存，原始媒体快照保持。
- 插件 OCR 已通过私有 `aio-plugin-ocr` 工具与共享识别客户端接入后台图片／PDF 转写；扩展目录来自后台插件清单，保存的贡献身份、模型配置与语言沿生产管线解析。主发送已采用后台转写准备链，剩余公开入口随整体切换继续交接。

## 验证

`bun run test:backend-runtime` 使用独立 Node 测试配置，其中包含真实 Bun CJS Worker 的启动及重启恢复用例。

## 插件清单、保存态与执行所有者

- `plugins/catalog.ts`：读取安装目录及宿主指定的开发目录，返回数据型目录和逐项诊断。开发身份以 `-dev` 隔离；路径、读取限额与重复身份检查在后台执行。目录中的私密／内部默认值隐藏，专用配置快照返回完整 Schema。
- `plugins/management.ts`：持有插件配置及启停策略的读取、版本保存、文件锁、操作回执与退出排空。沿用既有配置位置，首次保存备份原始字节，默认值按当前 Schema 补齐，未知字段与私有状态保留。
- `../shared/runtime/plugins.ts`：`plugins.catalog/readSettings/saveSettings/readStates/saveStates` DTO。两宿主广播无载荷 `plugins://changed`；窗口 SDK 只提交命令，生产表单持有按插件隔离的编辑稿和未确认操作。
- `plugins/runtime.ts`：请求型、作业型 Sidecar、Native 动态库及 JavaScript 插件的后台所有者，按保存态注册通用工具工厂；常驻初始化、请求、恢复与进程树排空复用 `background-runtime/host/sidecars.ts`。Windows Job／POSIX 监督器在目标创建后报告就绪，并覆盖后台崩溃回收。进程及调用绑定后台代次，观察窗口刷新时继续运行。配置修订及停用等待原租约清理；通用工具可用策略在启动前生效。
- `../background-runtime/javascript-plugin-worker.ts`：每插件独立 Bun 进程加载入口与相对模块，持有 activate／deactivate 和业务导出。动态元数据经 `plugins/methods.ts` 收敛到工具目录与窗口投影；`plugins/context.ts` 将配置读写交权威仓储，提交回调先更新来源签名，再广播配置变更；运行时自写跳过自动重建，防止重启当前实例或反复重试失败激活。`host/plugin-storage.ts` 在受管插件进程内完成原子存储与大文件处理，正常退出等待排空。
- `../background-runtime/native-plugin-worker.ts` 与 `host/native-library.ts`：Native ABI 在每插件独立受管进程内执行，复用同一后台代际、进程树和工具租约。按清单加载当前平台库，逐次读取保存配置与公开环境，限量复制返回字节并释放分配；阻塞、崩溃、禁用及退出均确认物理收尾。构建将锁定 Koffi 及目标平台 N-API 放入共享 Bun 运行目录。
- `plugins/jobs.ts`：每插件串行 API v3 OCR 作业，关联进程代际、后台生成的 jobId、提交回执与主动终态；取消等待插件终态或确认进程树回收，异常保留部分结果。
- `plugins/ocr.ts`：私有 OCR 目录／就绪检查／识别门面，解析确切贡献、校验输入、执行宿主分批或插件整批，并规范化结果。结构化进度只保留在目标任务最新快照，事件环及广播只携带通知。
- `plugins.readRuntime/refreshRuntime` 返回运行投影与显式刷新结果，沿用空载荷变更事件。一次性调用读取后台插件配置与公开环境偏好；进程正文及输入跳过普通日志和请求摘要。开发／安装数据目录和 Broker 目标按来源隔离。
- `plugins/packages.ts`：后台包管理工具，复用共享 `host/plugin-packages.ts` 的 ZIP 校验、解包及串行队列；预检绑定整包及当前安装修订，写操作进入持久任务。完整暂存后与运行队列串行排空旧工厂，发布失败回滚旧目录；卸载经私有回收站端口。旧目录保存在 `backend/plugins/package-backups/`，配置、策略和私有数据独立保留。同清单替换通过目录身份更新来源修订。
- `plugins/package-store.ts`：持久保存目录身份及恢复决定，启动先恢复后扫描；清单和设置 Schema 读取与目录发布串行。安装保留已发布新包或恢复旧包，卸载通过独立暂存目录回收；普通回收失败持久记录回滚决定。来源冲突逐项发布故障，显式刷新重试；每插件保留最近两份自有旧包，历史备份与重定向来源保持原样。
- `../services/plugin-projection.ts` 与 `plugin-manager.ts`：窗口只观察清单／运行／保存态，调用提交后台；展示绑定实际运行来源和窗口 Pinia，读取失败保留旧列表，窗口离开只解除观察。OCR 窗口门面已收敛为共享任务客户端，图片及 PDF 转写复用同一服务；Native 与 JavaScript 窗口兼容适配也转发同一后台服务，旧动态库宿主与窗口 JS 导入执行已退出；聊天上下文处理器已交后台目录及生产管道，动态设置贡献继续交接，进度见整体实施计划第 81 节。

- 插件聊天处理器由 Worker 持有函数，后台缓存带注册身份的元数据并按保存顺序装入 `ChatPipelineRuntime`；预览与正式发送共用同一执行入口。`registry.runInServiceScope()` 使用现有资源租约等待实际收尾，旧进程代或旧注册身份的结果退出提交。
- `host/plugin-chat-transfer.ts` 通过限量临时文件交换可变消息、日志及数据型黑板，保留后台专属服务条目与只读身份快照。调用结束清理临时目录，后台首轮启动回收崩溃遗留；两个宿主的配置归档均跳过交换内容。

## 画布项目、文件与候选

- `canvas/files.ts` 持有既有画布的物理文本快照、目录树、SQLite 候选、写盘日志与接受回执。版本覆盖原字节、文件身份和纳秒时间；审批、用户保存与恢复均复核固定版本，重启按现场分类并保留待确认候选。
- `canvas/tool.ts` 注册 `web-canvas` 文件方法，复用持久任务和审批运行时；Agent 使用显式参数或保存的画布绑定。文件正文留在领域候选库，任务保存紧凑引用与版本，窗口按候选引用读取完整差异。
- `canvas/projects.ts` 与 `templates.ts` 接管模板资源、项目目录、索引及元数据修复，物理项目保持保存态，SQLite 持有迁移标记、操作日志与回执。创建先完成私有准备，删除保留完整恢复目录，旧索引与损坏元数据另存原字节。
- `canvas/checkpoints.ts` 在私有完整副本中完成 Git 提交或丢弃，由项目所有者复核版本后发布两侧目录；项目与文本文件共用串行队列。中断保留现场，后台恢复按物理结果分类，用户显式选择恢复版本。
- 双宿主 `canvas-files://changed` 发布无载荷失效通知。窗口持有创建与文件草稿，成功回执确认后更新投影；任务取消到达后仍向领域所有者确认接受结果。`canvas/runtime.ts` 以独立 SQLite 保存固定预览版本、错误与限量事件回执，窗口只采集和观察；`canvas-runtime://changed` 独立通知，后台 Agent 查询和上下文读取同一有效错误。统一归档继续施工，见[画布架构](../tools/web-canvas/ARCHITECTURE.md)及整体方案第 90 节。

## 网页引擎与正文解析

- `web-distillery/cookie-crypto.ts` 提供严格身份批次加密端口；系统凭证调用在正式独立 Worker 中执行，1 个活动进程、8 个接受量、30 秒含排队，取消与退出等待进程树清理。明文回退、部分结果和原生诊断经过固定领域错误隔离，已有密文保存要求读取既有密钥；凭证 Worker 与宿主原生库的资源根独立装配。

- `web-distillery/extraction.ts` 提供有界受管解析池；`../background-runtime/web-distillery/extraction-worker.ts` 使用独立惰性 DOM 和共享六阶段算法解析传入正文，页面执行与资源加载保持关闭。
- 每次请求复制数据型提取规则，内置程序化提取器按固定 ID 选择。池限 2 并发、32 项接受量，30 秒截止时间含排队；取消和退出等待物理进程收尾后归还槽位。输入／输出为 8／16 MiB，宿主环境采用白名单。
- `web-distillery/local.ts` 将原生 HTTP 与解析池装入 BackendServices 生命周期，反爬及 SPA 升级判断由统一后台执行入口使用。`../background-runtime/web-distillery/native.ts` 直接装配两宿主已有原生叶子，每作用域持有独立抓取／代理／身份状态，取消及退出等待原生收尾；释放故障停止新分配。
- 原生会话限 8 项、120 秒，解析与本地提取总接受量分别受池及领域限量约束。网络投影按会话固定，凭据与页面内容保持在执行链中，公开错误经安全映射。正式构建产物已在独立目录运行。`web-distillery/local.ts` 的内部浏览器入口已接共享页面动作、原生代理与正文解析，Electron 与 Tauri Windows／Linux 通过同一私有捕获／取消端口提供最多 4 个隔离页面；取消及后台代际恢复先关闭页面，再排空请求与代理。Tauri 构造时移除应用协议及 IPC handler，并在原生层关闭页面消息传输，Windows 等待独立 WebView2 进程退出并清理目录，Linux 终止页面进程并清理临时上下文。macOS 能力保持关闭。原生页面与平台边界见[整体方案第 94 节](../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#94-tauri-受管浏览器与双平台原生验证2026-11-09)。

- 受管浏览器在启动原生代理前，通过 Bun 专用原生命令固定目标来源与自定义请求头。文档、同来源资源及 API 共用该快照，代理结束清除请求配置。HTTP 和代理共用有界重定向发送器，跨来源剥离调用方请求头与身份字段，按每一跳目标重新选择固定网络投影或 loopback 绕过。Host、连接和分帧字段由传输层管理，见[整体方案第 103 节](../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#103-浏览器请求头与来源绑定代理会话2026-11-09)。

- `web-distillery/settings.ts` 管理偏好设置保存态，`../shared/web-distillery/settings.ts` 提供默认值、校验及直接 RPC 契约。旧文件首次保存前精确备份，未来字段原样保留；预期版本、操作身份与写入队列保护并发编辑和回执重试。窗口只保留可编辑投影，执行读取独立保存快照；密钥走直接配置 RPC，跨窗口事件仅作失效通知，详见[整体方案第 95 节](../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#95-网页偏好设置所有权与版本化窗口投影2026-11-09)。

- `web-distillery/recipes.ts` 接管站点配方文件，提供独立实体版本、兼容备份及幂等变更回执；`document-file.ts` 复用有界 UTF-8 读取、应用目录校验、文件锁与原子提交。配方匹配使用已接受快照，通过受管解析池执行正则／glob，30 秒总期限覆盖排队与启动，就绪后规则执行限 2 秒，资源清理先于槽位复用；匹配分支延迟初始化 DOM 依赖。窗口配方适配器只读取保存态、提交显式版本命令并保留编辑草稿，见[整体方案第 96 节](../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#96-站点配方版本仓储与受管匹配2026-11-09)。

- `web-distillery/cookie-profiles.ts` 管理既有身份文件的版本化 RPC：实体编辑版本、目录激活／导入版本、原始幂等回执和 usage 独立更新；首次变更精确备份，未来字段与其他身份密文保留，保存前预检现有密文。两宿主已接直接 RPC 与无载荷失效通知，窗口身份文件所有权已切换，编辑、抓取及快捷激活保留固定版本与原命令重试；执行匹配读取保存快照。相同普通解密批次在进行中合并，结果隔离返回，独立取消保持作用域边界，见[整体方案第 99 节](../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#99-cookie-窗口投影与身份文件交接2026-11-09)。
- `web-distillery/cloud.ts` 装配内部 Jina／DeepSeek 网页执行。偏好按操作读取保存快照，DeepSeek 复用渠道任务作用域的固定配置、密钥所有者、网络与请求头模板；共享纯协议保持 Search／Fetch 请求与结果契约。文本正文明确保持 raw，账号限流维持单次请求，正文限量 8 MiB。云端操作有界接受并随 BackendServices 退出排空，详见[整体方案第 100 节](../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#100-云端网页引擎与渠道请求作用域2026-11-09)。

- `web-distillery/execution.ts` 组合偏好、固定配方目录、一次身份选择、HTTP／浏览器回退及云端引擎；内容嗅探沿用同一目录快照。`tool.ts` 注册五个公开字符串方法与四个窗口结构化方法，复用持久任务、摘要、进度和取消排空；领域接受量为 32、整体期限为 300 秒，窗口观察分离保留已接受任务。工作台已通过 `useDistilleryTask` 提交结构化任务，Pinia／会话引用保存轻量观察、接受回执恢复与停止意图；页面停用分离观察，显式停止等待排空，正文按最后选择归属应用。窗口引擎与工具兼容执行入口已退出，人工配方编辑保留专属 iframe，见[整体方案第 102 节](../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#102-网页工作台任务投影与窗口执行退出2026-11-09)。
