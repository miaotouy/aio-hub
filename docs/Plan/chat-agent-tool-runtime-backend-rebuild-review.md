# 聊天、Agent 与工具运行时后端重构施工审查

> 审查日期：2026-11-11。
> 对应方案：[聊天、Agent 与工具运行时整体后端重构](./chat-agent-tool-runtime-backend-rebuild.md)。
> 状态：2026-11-12 已完成拆迁目标书范围内的调整与验证，正式回归及最终结果见 §6.15—§6.18。下文审查结论保留为实施前证据；当前契约以[拆迁目标书](./chat-agent-tool-runtime-backend-rebuild-demolition-spec.md)和主方案 §3／§4 为准。
> 后续状态：A—D 已完成；2026-11-12 主人确认 E 按 Windows／Linux 已交付范围收口，并撤回特殊存储扩展。当前范围及后续专项统一读取[主方案 §4](./chat-agent-tool-runtime-backend-rebuild.md#4-本轮交付范围与后续安排)，调整结果见主方案 §202。

## 1. 审查结论与覆盖范围

后台所有权的主方向与方案一致。窗口自动注册已转为展示装配，聊天生成、工具任务和子 Agent 已由共享后台持有。现有成果继续保留，后续重点是明确完成范围、同步当前进度，并收缩恢复外围流程。

首轮核对覆盖方案至 §166，前次调查复核 §167 分支导出及配置仓储。本轮继续核对文件工具的停启与设置回滚、任务执行前取消、窗口导出残留，以及三个 Agent 服务的生命周期标志；方案当前仍以 §167 为末批。下文分别标明可复现缺陷、契约取舍和静态简化项。

进一步调查确认：生命周期重复维护已引入实际故障。分支导出重新启用后仍拒绝预览，受理失败或执行前取消都会遗留预占；文件工具重新启用及设置回滚后，目录显示可用，内部文档读取器和文件外传所有者仍已关闭。现有相关测试通过，这些跨层失败链路仍需补齐。

结论分为五类：

- **可复现缺陷与功能误伤**：分支导出及文件工具的停启、回滚未恢复内部可用性；摘要钩子预占在受理失败或执行前取消后继续占用预览；`applicationPath()` 强制校验 `realpath` 一致性，直接阻断用户通过目录联接（Junction）／符号链接挂载的数据子目录或导出目录；`AgentRepository` 与 `UserProfileRepository` 每次保存均无限追加全文历史备份与操作回执，无淘汰上限。
- **单机架构下的虚空防御**：单实例 Bun 后台在 18 个模块中叠加跨进程 `proper-lockfile`（含只读查询建锁与 5s 心跳）及 `process.kill(pid, 0)` 存活探测；`SessionRepository.ready()` 在已持有 SQLite 句柄的情况下，每次操作仍对数据库及 `-wal/-shm/-journal` 重复执行 4 次递归 `realpath` 校验；配置文件塞入 128 条网关级幂等回执指纹。
- **严重冗余与屎山堆积**：`repository-archive/` 膨胀至 477 KB（含 905 行恢复弹窗、三类孤立目录接管、救援副本二次合成归档与独立 Worker `VACUUM`）；配置／实体 JSON 持久化底座在全仓克隆 17 份；`JsonDocumentFile` 每次读取固定分配 4 MiB 零填充 Buffer；`RepositoryImportStaging` 每次串行操作反复开关 SQLite 充当单列 JSON 记事本；同机 IPC 手搓 Base64 分块断点续传协议；`BackendServices` 堆积 36 个位置参数与半截 12 层嵌套 `try/finally`。
- **范围与分层偏移**：独立工作台和恢复维护流程持续扩展；后台及共享模块仍依赖工具目录内的业务实现；窗口旧导出整链损坏残留。
- **待确定的契约**：完整会话导出重算全文，分支导出冻结全文后仍要求来源保持最新；两套预览语义与附带状态需要统一取舍。

## 2. 施工范围与进度

### 2.1 核心调用链逐渐扩展到独立工作台

方案 §1.1 将附件、转写、OCR 等按聊天实际依赖接入，独立工具页面按需评估；网页能力优先交接 Agent 所需的抓取、正文提取和受管浏览器，独立工作台及额外流程另排。

后续 §102 已迁移网页工作台，§145—149 又覆盖独立转写任务、结果编辑、删除协调及历史正文回收。这些工作具有实际价值，其中部分涉及共享资产生命周期，但方案尚未清楚区分必要依赖与新增交付范围。

建议固定一份有限的剩余施工清单，每项注明其阻塞本轮交付的原因。新发现的外围增强单独排期，避免“其余窗口业务继续迁移”持续扩大完成边界。

### 2.2 三个暂缓工具通过保留例外进入后台目录

当前源码实际状态如下：

| 工具             | 后台状态                                   | Agent 入口                   |
| ---------------- | ------------------------------------------ | ---------------------------- |
| `data-filter`    | 注册 `applyFilter`、`filter`、`filterText` | `applyFilter` 标记为可调用   |
| `json-formatter` | 注册格式化方法                             | `formatJson` 标记为可调用    |
| `text-diff`      | 注册文件读取、补丁生成等方法               | `generatePatch` 标记为可调用 |

证据：[后台实现](../../src/backend/tools/builtins.ts)、[方法声明](../../src/backend/tools/builtin-descriptors.ts)、[装配入口](../../src/backend/services.ts) 中的 `createBuiltinTools()`。

三项来自 2026-11-07 首批接线。方案 §1.1 明确保留已有后台接线、暂停新增迁移和专项扩展；最早提交的方案中已经有该条款。筛选自定义表达式仍返回 `SCRIPT_RUNTIME_PENDING`。本次核查未发现其他暂缓工具被整工具注册到后台；OCR、Token 等核心调用所需底层能力单独抽取，按原方案判断。

主人本次重申了开工前“筛选等可由 Shell／脚本完成，无需专用后台工具”的取舍。当前保留例外与这一口径存在差异，仅凭文档和提交无法确认例外当时的授权情况。

建议优先评估撤下筛选和 JSON 格式化的专用后台注册及 Agent 入口，保留页面所需纯算法。文本差异区分独立工作台与文件安全编辑依赖，后者继续复用。实际调整时同步修改保留条款，并处理已有 Agent 绑定的可行动提示。

### 2.3 当前进度摘要已落后于施工记录

方案 §3“当前接线断点”仍将配方匹配启动预算和 Linux 新请求配置运行态列为继续施工事项；§104 已记录就绪协议与执行预算落地，§105 已记录 Linux 正式集成验证。

§83 曾要求将核心尾项明确到实际所有者，后续仍反复使用“剩余适配器”“其余窗口业务”“整体体积及平台事项继续核对”等开放式描述。

建议根据当前源码重写 §3、§4：当前状态只保留现行事实，完成项从剩余清单中移除，历史过程保留在各批次记录中。

### 2.4 所有权迁移与源码分层尚未同步完成

方案 §2 将 `src/tools/` 定位为工作台、输入适配、订阅和命令客户端。当前后台仍从工具目录引用生产上下文处理器、管线执行、预设附件解析和宏实现；新增共享导出模块也从工具目录引用运行时函数。

证据：[后台上下文装配](../../src/backend/chat/pipeline-runtime.ts)、[共享会话排版](../../src/shared/chat/session-reading.ts)。类型引用与纯函数复用本身不构成窗口执行所有权回迁，本次也未据此确认核心运行故障；需要处理的是目录职责和依赖方向。

建议把该项列为分层尾项：纯算法归共享层，业务执行核心归后台。若长期保留工具目录内的 headless core，应明确其边界并同步目标分层说明。

## 3. 防御性冗余与收缩建议

### 3.1 历史救援工作副本再次进入完整恢复流程

方案 §130—138 形成了“保留现场、另存核对、移交清理、历史工作目录再归档、再次核对及清理”的多阶段流程。

在 `tidyRetainedRecovery()` 中，原现场完成移交清理后，历史工作目录被包装成 `synthetic` 现场，再次调用 `exportRetainedRecovery()`、`finishRetainedRecovery()` 和 `clearScratch()`。每个历史副本再次引入操作身份、阶段记录、续作和清理回执。该流程通过 `workspaceSource IS NULL` 排除派生归档，并将计划限制在最多 64 个原工作目录；当前问题是有限的单层再归档仍承担完整生命周期成本。

证据：[历史工作目录整理](../../src/backend/repository-archive/retained-storage.ts)、[另存实现](../../src/backend/repository-archive/retained-export.ts)、[清理实现](../../src/backend/repository-archive/retained-cleanup.ts)。

这里的保护对象已延伸到救援流程自身的历史工作副本、传输记录和来源信息。建议优先收缩这项功能：保留原始数据、必要救援副本及恢复记录；确认归属的私有临时文件走统一清理；未知文件原位保留并提示检查。历史工作目录的再次归档和移交降为维护功能，或撤出本轮交付。

实施时先缩减流程及其状态，再清理随流程产生的代码。现存清理动作仍依赖副本与身份检查，单独移除这些检查会增加误删风险。

### 3.2 孤立目录发现扩展成完整接管子系统

当前分别覆盖未登记恢复工作目录、未登记导入暂存和旧平铺传输目录。这些来源可以登记为保留现场，再进入另存、核对、移交和清理流程。

证据：[孤立工作目录](../../src/backend/repository-archive/retained-orphans.ts)、[孤立输入目录](../../src/backend/repository-archive/input-orphans.ts)、[旧传输目录](../../src/backend/repository-archive/legacy-transfers.ts)、[恢复协议](../../src/shared/runtime/repository-archive.ts)、[恢复检查界面](../../src/views/Settings/general/RepositoryRecoveryDialog.vue)。

发现遗留目录具有维护价值。当前缺少使用频率与维护成本数据，完整接管是否继续阻塞本轮交付，应作为范围取舍确认。可考虑普通界面保留发现、路径和容量展示、打开目录，完整接管进入维护模式。未知文件继续保留，私有输入的既有所有权与存活检查继续有效。

### 3.3 孤立目录登记连续遍历三次

`retainOrphanWorkspace()` 在同一调用中依次执行：

1. `inspect()` 得到 `reviewed`。
2. `inspect()` 得到 `stable`。
3. 检查私有所有者。
4. `inspect()` 得到 `confirmed`。
5. 核对最终目录和父目录身份。

证据：[目录登记实现](../../src/backend/repository-archive/retained-orphans.ts) 中的 `retainOrphanWorkspace()`。

`inspect()` 会递归遍历目录、读取元数据并计算检查令牌，单次最多检查四万个条目。中间的 `stable` 是明确的合并候选：所有者检查之后已经完整复查，提交前还有路径身份核对。额外遍历增加文件系统调用，也无法封闭最后一次检查之后的外部修改窗口。

建议合并为目的清楚的接管前检查与提交前确认，保留所有者检查和路径身份保护；结合现有目录替换及并发变化回归确认行为。

### 3.4 普通会话导出采用偏重的精确预览契约

§166 的完整会话导出绑定精确会话版本，预览生成全文 SHA-256，保存时重新生成全文并比较摘要。关联渠道或模型显示名称变化也使预览失效。现有测试明确保护了这一行为。

证据：[导出实现](../../src/backend/chat/exports.ts)、[现有导出回归](../../src/backend/chat/exports.test.ts)。

这项设计的必要性取决于产品契约。普通阅读型导出若允许保存最新状态，精确一致性会增加全文计算和重新预览成本；若要求逐字保存所见内容，可固定一次后台生成的产物，再保存该产物。

建议先确认以下取舍，再修改实现和相关测试：

- 精确预览：固定生成产物，保存相同内容，减少完整会话保存时的重复生成。
- 最新保存态：保存时生成一次，界面清楚说明导出来源。

目标文件并发修改保护、原子发布及失败保留旧文件继续保留。§167 的独立复核结果见下文；分支导出包含动态上下文，冻结正文有明确用途，完整会话导出的重算方案仍需单独取舍。

### 3.5 [P1] 额外停机标志使重新启用和设置回滚失效

**已复现，属于防御状态造成的功能缺陷。**

分支导出在 `preview()` 中检查自己的 `stopping`，在 `dispose()` 中将其设为 `true`，但 `initialize()` 只重建清理定时器。工具注册器另有完整的停启状态，重新启用时会再次初始化同一服务实例，额外标志一直留在停机态。

两条正式后台调用路径均已复现：

1. 保存工具设置停用分支导出，再保存设置启用。目录显示已启用，预览返回 `RUNTIME_STOPPED`。
2. 停用操作已执行，随后设置落盘失败；运行时将可用性回滚为启用，原设置也保持原值，预览仍返回 `RUNTIME_STOPPED`。

证据：[分支生命周期](../../src/backend/chat/branch-exports.ts) 的 `preview()`、`initialize`、`dispose`；[工具停启](../../src/backend/tools/registry.ts) 的 `startEntry()`、`stopEntry()`；[设置应用及回滚](../../src/backend/tools/runtime.ts) 的 `saveSettings()`。相邻 [Agent 复制服务](../../src/backend/agents/copies.ts) 会在初始化时复位同类标志。

当前生产预览入口由注册器统一执行，注册器已拒绝停用阶段的新调用，并传播取消、等待调用排空。优先评估撤掉分支服务重复维护的停机判定；若确有独立生命周期需求，初始化必须恢复可用状态。这里应修正状态所有权，继续叠加“检测后重启服务”等补偿会扩大维护面。

### 3.6 [P1] 摘要钩子预占把受理落盘失败变成持续忙碌

**已复现，额外接管状态缺少失败释放路径。**

分支保存方法在 `summarizeRequest()` 中调用 `reserve()`，预占冻结正文。任务运行时随后才写入受理回执。若这次写入失败，保存方法尚未进入 `invoke()`，其中释放预占的 `finally` 也不会执行。

实际链路：

1. 生成有效预览，提交保存，受理回执写入失败。
2. 查询原操作，确认任务回执为空。
3. 界面再次保存会重新生成 `handoffId`；后台发现旧预占，返回 `BRANCH_EXPORT_BUSY`。
4. 用原 `handoffId` 重试可以成功，证明问题来自遗留占用。界面的正常重试路径未保留该身份；旧预占可持续至十分钟超时清理。

证据：[预占及释放](../../src/backend/chat/branch-exports.ts) 的 `summarizeRequest`、`reserve()` 和保存方法 `finally`；[受理顺序](../../src/backend/tools/runtime.ts) 的 `submit()`；[窗口重试输入](../../src/tools/llm-chat/components/export/ExportBranchDialog.vue) 的 `handleExport()`；[任务客户端](../../src/services/backend-task-client.ts) 的 `executeBackendTask()`。

本轮还复现了落盘成功后的同类泄漏：在任务受理后、方法调用前取消任务，再等待 `cancelAndDrain()` 完成，原预览用新接管身份保存仍返回 `BRANCH_EXPORT_BUSY`。诊断只在注册器执行入口暂停以固定时序，继续使用正式受理、取消及排空接口。调用前的取消检查会跳过整个 `invoke()`，其中的 `finally` 无法接管摘要钩子的资源。

防止关闭窗口释放已受理产物有真实用途，当前做法把它塞进了描述性摘要钩子。建议将接管与受理结果放进同一明确的生命周期，覆盖受理失败和所有执行前终止路径，受理成功后由任务持有；优先复用现有操作身份。只给 `commit()` 加失败释放仍会遗漏执行前取消。撤掉这条责任错位后再精简 `handoffId`、预占超时及相关补偿，避免用更多缓存状态修补受理边界。

### 3.7 [P2] 已冻结正文仍被来源更新阻止保存

**过约束候选，是否保留取决于产品契约。**

分支预览已经缓存正文及摘要；保存发布的也是这份冻结正文。但保存前仍通过 `checkSources()` 要求会话、预设 Agent 和上下文 Agent 保持原版本。会话继续生成、其他分支更新或 Agent 后续编辑，都可能使已经展示的产物无法保存。

证据：[分支保存](../../src/backend/chat/branch-exports.ts) 中 `checkSources()` 与 `output.publish(Buffer.from(entry.content, "utf8"))`；[既有回归](../../src/backend/chat/exports.test.ts) 已明确要求旧来源版本保存失败。

这里维护了两个目标：“保存所见快照”与“来源始终保持最新”。冻结正文已经承担前者；来源版本检查额外引入拒绝、刷新、再次生成及再次接管。来源更新也不会改写缓存中的正文。若产品要求保存预览快照，可撤去保存时的来源新鲜度要求，保留预览身份、产物有效期和外部目标检查；若要求来源变化即作废，应先明确用户价值，再保留这项限制。

现有测试证明当前限制会执行；用户是否需要该限制仍需判断。修改契约时同步迁移对应断言，避免让历史测试固化额外失败条件。原文档中配置编辑的版本冲突保护继续保留，编辑会写回原数据，与保存已有产物的语义不同。

### 3.8 [P2] 来源校验重复物化整会话快照

**已测得重复工作，可在保持版本契约时单独简化。**

一次普通 Raw 分支导出调用三次 `SessionRepository.exportSessions()`：预览开始一次、预览冻结前一次、保存时一次。后两次只需核对来源，却仍返回整会话。

仓储的 `snapshot()` 会解析完整 `document_json`，携带整树及历史，扫描叶节点并排序。即使只导出一个短分支，校验成本也随完整会话增长；后两次得到的正文快照直接丢弃。

证据：[重复调用](../../src/backend/chat/branch-exports.ts) 的 `render()`、`checkSources()`；[快照实现](../../src/backend/chat/repository.ts) 的 `exportSessions()`、`snapshot()`。临时诊断经正式预览及保存链路确认调用数为 2 + 1。

建议初次读取保留正文快照，后续来源确认只查询标识、修订及存在状态。若采用冻结后直接保存的契约，保存阶段的来源读取可以随之退出。该项可复用仓储现有修订信息，继续加摘要、第二份缓存或整树哈希会增加重复工作。

### 3.9 [P2] 配置与实体 JSON 持久化底座在全仓克隆 17 份

**前次排查低估了扩散规模：同构持久化样板遍布 17 个仓储模块。**

目前同时存在两组大规模克隆：

- **未接入公共文件层（11 处独立手抄）**：[转写设置](../../src/backend/transcription/settings.ts)、[网页设置](../../src/backend/web-distillery/settings.ts)、[VCP 设置](../../src/backend/vcp/settings.ts)、[文件工具设置](../../src/backend/file-operator/settings.ts)、[技能设置](../../src/backend/skills/settings.ts)、[聊天设置](../../src/backend/chat/settings-repository.ts)、[上下文管道设置](../../src/backend/chat/pipeline-settings.ts)、[召回工作区](../../src/backend/recall/workspace.ts)、[启动项仓储](../../src/backend/startup/repository.ts)、[快捷操作仓储](../../src/backend/quick-actions/repository.ts)、[插件管理](../../src/backend/plugins/management.ts) 均各自手写队列、磁盘文件锁、`fs.open` 循环分块读取、损坏检查、`backups/` 旧字节归档、外部变更检查、原子写入及退出排空。
- **已接入公共文件层但重复维护状态协议（6 处 + 1 处重导出马甲）**：[审批设置](../../src/backend/tools/approval-settings.ts)、[资产描述设置](../../src/backend/agents/asset-description-settings.ts)、[请求记录设置](../../src/backend/chat/request-snapshot-settings.ts)、[资产管理设置](../../src/backend/assets/settings.ts)、[网页配方](../../src/backend/web-distillery/recipes.ts)、[Cookie 身份](../../src/backend/web-distillery/cookie-profiles.ts)（经仅 272 字节的重导出马甲 [document-file.ts](../../src/backend/web-distillery/document-file.ts)）逐份复制 `__xxxBackend` 私有字段解析、修订哈希、指纹比对、冲突判定、`generation` UUID 和 128 项 `operations` 回执切片。

建议统一收敛为单一轻量 JSON 读写原语（进程内串行队列 + `stat.size` 精确读取 + 乐观修订比对 + `writeAtomic`），只保留各领域独立的 `normalize` 校验函数，删除散落在十余个目录下的同构持久化样板与多余包装文件。

### 3.10 [P3] 预览接管包含当前顺序下无法到达的检查

**静态可证明的冗余。**

`reserve()` 先调用 `frozen()`，后者同步执行 `prune()`；清理逻辑会删除所有满足 `released && !reservation` 的缓存项。因此，`frozen()` 成功返回的条目，随后紧接着执行的 `if (entry.released && !entry.reservation)` 永远为假。两步之间没有 `await` 或外部回调。

证据：[分支缓存](../../src/backend/chat/branch-exports.ts) 的 `prune()`（193—204 行）、`frozen()`（206—215 行）与 `reserve()`（216—233 行）。

该分支可以随生命周期简化一起删除，或只在一个位置决定“已关闭”的提示。为命中它而直接改写内部缓存、绕过 `prune()` 的测试会制造生产路径之外的场景。

### 3.11 [P1] 文件工具重启复用已永久关闭的资源所有者

**已复现，说明停启错位已扩散到分支导出之外。**

后台装配时，文件工具持有一个 `LegacyDocumentText`，并追加共享 `FileTransferRuntime.method`。工具 `dispose()` 会关闭两者：前者永久中止自身 `AbortController`，后者将 `stopping` 设为 `true`。文件工具没有重建两者的初始化逻辑；注册器重新启用时复用原服务对象。

两条链路已经验证：

1. 旧格式文档读取和文件外传初始可用；停用再启用文件工具后，目录显示启用，普通文本读取成功，DOC 读取在进入转换器前失败，文件外传返回 `FILE_TRANSFER_STOPPED`。
2. 文件外传初始成功；停用后工具设置落盘失败。设置和目录均回滚为启用，文件外传继续返回 `FILE_TRANSFER_STOPPED`。

证据：[装配及释放](../../src/backend/services.ts)（572—597 行）、[文件工具资源](../../src/backend/file-operator/runtime.ts)（148、659—668 行）、[旧格式读取器](../../src/background-runtime/documents/legacy-text.ts)（22、35—36、115—118 行）、[文件外传](../../src/backend/file-operator/transfers.ts)（174、438—444 行）。

`LegacyDocumentText` 持有转换及清理任务，`FileTransferRuntime` 持有文件描述符、租约和限流状态，关闭及排空有实际用途。修复应让工具的每次启用取得可用资源，并保证失败回滚恢复同一套能力；仅清掉布尔标志会留下已中止的控制器。按现有初始化／释放钩子明确资源代际即可，额外增加健康探测、自动重启协调器会扩大实现。

相邻的会话和快捷操作导入还各自构造完整文件工具充当读取器，附带整套方法描述与文档转换生命周期。会话导入实际只调用 `readFileBytes()`，快捷操作导入直接调用内部 `read_file.invoke()`。后续可抽出已有授权和有界读取能力供三处复用，减少嵌套服务；完整路径授权、版本检查与审批继续沿用。

### 3.12 [P2] 窗口旧导出整链残留，包装契约已经失配

**已确认残留及签名失配；当前仓库未发现正式界面消费者。**

完整会话和分支对话框已调用后台客户端，但旧 `useExportManager` 仍保留窗口排版、附件读取、请求集合和关闭取消逻辑，并经 `useSessionManager → sessionLifecycleManager → llmChatStore` 继续暴露。全仓检索包含桌面、移动端和测试，调用只见该链的内部转发及两份导出测试。

这层兼容还已损坏：旧实现要求 `(index, detail, currentActivePath)` 并返回 `Promise<string>`，生命周期包装仍按 `(detail, activePath)` 两参数调用，声明返回 `string`；中间通过 `as any` 掩盖类型差异。现有测试直接调用三参数实现，绕开了失配包装，因此继续维护旧实现也未保护暴露的契约。

证据：[旧实现](../../src/tools/llm-chat/composables/features/useExportManager.ts)（41—206 行）、[无类型导出](../../src/tools/llm-chat/composables/session/useSessionManager.ts)（435—437、476 行）、[失配包装](../../src/tools/llm-chat/stores/session/sessionLifecycleManager.ts)（1284—1291 行）、[Store 暴露](../../src/tools/llm-chat/stores/llmChatStore.ts)（479、967 行）。

建议随迁移收尾一起移除这条残留导出、转发和挂载。活动路径确有后续产品需求时，复用后台分支导出的已保存版本与目标消息入口。原测试中仍有价值的来源名称、附件替换及角色筛选断言归并到现有共享排版／后台测试；无需为这条未发现消费者的旧包装补一套兼容层及专用测试。该项是静态维护问题，当前证据未显示正式导出入口因此报错。

### 3.13 [P3] 三个纯任务适配器重复镜像注册器停机状态

**在当前生产装配及调用顺序下，停机判断无法命中。**

`AgentCopies`、`AgentImports`、`AgentPresetAssets` 都复制同一模板：`closing = false`、执行前判断、初始化复位、释放时置为 `true`。三者的初始化／释放钩子都只负责这个标志，私有执行方法只由已注册方法进入，当前生产装配没有绕开注册器的调用。

注册器在进入方法前检查 `running` 并持有调用租约；停用时先将状态改为 `stopping`、取消作用域，等待已有调用排空，最后才执行服务 `dispose()`。因此，这三个标志变为 `true` 时已有调用已经退出，新调用也已被注册器拒绝；再次启用又先复位标志。

证据：[注册及停启](../../src/backend/tools/registry.ts) 的 `startEntry()`、`stopEntry()`、`withLease()`；[纯复制适配器](../../src/backend/agents/copies.ts)（37、58、205—210 行）、[导入适配器](../../src/backend/agents/imports.ts)（153、245、408—413 行）、[预设适配器](../../src/backend/agents/preset-assets.ts)（111、131、265—270 行）。

建议删除这三处重复标志和只维护标志的钩子。导入／预设的并发计数、目录操作队列、取消信号与提交后保留结果各有实际作用，继续保留。该结论仅适用于这三个经注册器进入的适配器；文件外传、文档转换及拥有独立入口的资源所有者按 §3.11 处理。

### 3.14 [P1] `applicationPath()` 高频递归 `realpath` 校验造成严重 I/O 税并误杀合法目录联接

**全仓高频调用的路径函数将“防御私有目录内符号链接”推向极端，既拖慢热路径又破坏桌面端常见用法。**

`applicationPath(root, relative)` 每次拼接应用数据路径时，都会调用两次递归 `canonicalPath()`（逐级执行 `fs.realpath` 与 `fs.lstat`），并强制要求目标真实路径等于 `path.join(realRoot, relative)`。这带来两类直接问题：

1. **误伤合法软链与目录联接（Junction）**：桌面端用户常通过 `mklink /J` 将体积庞大的 `AppData/.../assets`、`agent-manager` 或子目录迁移至大容量磁盘。一旦子目录存在合法重定向，`applicationPath()` 立即抛出“应用路径包含重定向链接”；同理，[Agent 导出](../../src/backend/agents/exports.ts) 的 `direct()` 也会拒绝用户手动选择的符号链接／联接挂载目录。私有数据目录只需在相对路径层拦截 `..`、空字节与 Windows 保留设备名（`relativeApplicationPath()` 已完成），外部进程若已具备写入用户 `AppData` 的权限，无需借助符号链接即可直接修改配置与二进制。
2. **已打开数据库句柄上的无效重复系统调用**：[SessionRepository.ready()](../../src/backend/chat/repository.ts)（186—198 行）在进程早已持有 `this.db` SQLite 句柄后，仍在**每一次**会话读取、列表查询、流式生成 checkpoint 与快照读写前，对 `.sqlite`、`-wal`、`-shm`、`-journal` 并发调用 4 次 `applicationPath()`（8 次递归 `realpath`）；诸多设置仓储在单次 `document()` 读取前后也重复调用 `applicationPath()`。已打开的文件描述符不受后续路径字符串重命名影响，Windows 下活跃 WAL/SHM 亦由操作系统文件句柄锁定，此类毫厘级重检无法拦截真实风险，只会持续放大磁盘元数据 I/O。

证据：[应用路径实现](../../src/background-runtime/host/application-files.ts)（18—41、68—82 行）、[会话仓储热路径](../../src/backend/chat/repository.ts)（186—198 行）、[导出目录拦截](../../src/backend/agents/exports.ts)（195—200 行）。

建议将 `applicationPath()` 退回纯词法安全拼接（复用 `relativeApplicationPath()` 校验越界与非法文件名，必要时在启动阶段解析一次 `root`），移除已打开数据库与常规私有读写前后的递归 `realpath` 重检；符号链接边界检查仅保留在面向不可信外部路径或 Agent 沙箱文件工具（`FileSecurity`）的入口。

### 3.15 [P1] 单实例后台叠加 18 处跨进程磁盘文件锁（含只读路径建锁）与固定上限 Buffer 预分配

**防御单实例架构下不存在的“多后台并发写库”，并在每次轻量读取中产生磁盘写操作与数兆内存清零。**

[worker.ts](../../src/background-runtime/worker.ts)（112—155 行）与 [services.ts](../../src/backend/services.ts)（155 行）明确每个宿主进程只装配唯一一个 `BackgroundRuntimeServices`／`BackendServices` 实例，多窗口共享同一后台，进程内 Promise 串行队列已保证互斥。但当前实现仍在 18 个后台模块中引入跨进程 `proper-lockfile`：

1. **只读查询触发磁盘建锁与心跳**：`JsonDocumentFile.read()`、`TranscriptionSettingsRepository.read()` 等只读入口均经过 `serial()`，每次读取几百字节的设置都会在磁盘上执行 `mkdir`、创建 `.lock` 目录、启动 5 秒周期的 `utimes` 心跳定时器，读完再删除 `.lock`。打开设置界面并发读取多个配置项时，磁盘凭空产生大量锁目录创建与删除操作；目录只读时连纯查询也会失败。
2. **幻觉式跨进程抢占检测**：[leases.ts](../../src/backend/repository-archive/leases.ts)（46—52 行）与 [input-staging.ts](../../src/backend/repository-archive/input-staging.ts)（46—52、199—203 行）额外通过 `process.kill(pid, 0)` 检测“另一个后台进程是否仍在处理同一暂存记录”。在宿主单后台实例模型下，非崩溃运行期不存在第二个后台实例争抢私有暂存库。
3. **无视文件实际大小的固定上限内存分配**：[JsonDocumentFile.document()](../../src/backend/storage/json-document.ts)（48—56 行）在已经执行 `handle.stat()` 获知精确字节数的情况下，仍固定执行 `Buffer.alloc(this.limit + 1)`（默认分配并清零 **4 MiB + 1B**；[网页设置](../../src/backend/web-distillery/settings.ts) 63 行、[VCP 配置](../../src/backend/vcp/config.ts) 101 行、[文件外传配置](../../src/backend/file-operator/transfers.ts) 128 行各固定分配 **1 MiB + 1B**）。一次普通配置保存执行两次 `document()` 即白白分配并零填充 **8 MiB** Buffer。

建议在单后台实例内移除配置与私有仓储上的 `proper-lockfile` 磁盘锁（多开互斥由宿主应用单实例锁统一负责，同进程并发由内存队列串行化），删除只读路径的一切磁盘写副作用，并将文件读取改为在校验 `stat.size <= limit` 后直接使用 `fs.readFile` 或按 `stat.size` 分配内存。

### 3.16 [P1] 永久累积的全文备份碎片、无界操作回执字典与配置文件元数据污染

**防御性历史留存缺少淘汰回收机制，长期运行会持续侵占磁盘与膨胀实体文件。**

核查全仓 `backups/` 与 `operations` 写入路径，确认三处只增不减的膨胀源：

1. **每次编辑保存均生成永久全文备份（无清理逻辑）**：与 `JsonDocumentFile` 仅在首次接管无元数据旧文件时备份一次不同，[AgentRepository](../../src/backend/agents/repository.ts)（225—230、616、726 行）与 [UserProfileRepository](../../src/backend/user-profiles/repository.ts)（260—264、621 行）在**每一次** `save()` 和 `refreshFile()` 时，都会将上一次的 `agent.json`／`profile.json` 按 SHA-256 写入 `agent-manager/repository-backups/<id>/<hash>.json` 与 `user-profiles/repository-backups/<id>/<hash>.json`。全仓检索未见任何数量上限或过期清理实现，用户高频微调提示词会产生海量永久备份文件。
2. **实体操作回执永久无界增长**：设置类仓储对 `operations` 做了 `.slice(-128)` 截断，但 [AgentRepository](../../src/backend/agents/repository.ts)（612、695、735 行）的 `record.operations` 字典、[UserProfileRepository](../../src/backend/user-profiles/repository.ts)（575 行）的 `state.operations` 字典，以及 [WorldbooksRepository](../../src/backend/worldbooks/repository.ts)（629 行）的 `worldbook_operations` 表**均无任何淘汰截断**。尤其每次聊天使用档案都会触发 `userProfiles.markUsed()`，往 `state.operations` 永久写入一条操作指纹与回执，导致单文件状态随日常使用无限膨胀。
3. **本地 IPC 过度引入网关级持久化幂等表**：桌面端窗口与本地 Bun 后台通过进程间管道／IPC 通信，不存在公网弱网网关的跨重启自动重放风暴。在十余个用户可直接查看的 JSON 配置文件中硬塞 `__xxxBackend` 私有字段及 128 条 SHA-256 指纹回执，严重污染配置文件可读性。

建议删除常规编辑保存时的全文备份写入（仅保留一次性旧格式迁移备份或有限环形备份），清理 JSON 配置文件中的持久化 128 项回执数组（确需短期防重可在后台内存维护轻量 LRU），并为 `AgentRepository`、`UserProfileRepository`、`WorldbooksRepository` 补齐历史回执裁剪与旧备份回收。

### 3.17 [P2] 导入暂存将 SQLite 当作单列 JSON 文件每次开关连接

**数据库原语被降格为每次请求重建表结构的重型锁记事本。**

[RepositoryImportStaging.serial()](../../src/backend/repository-archive/input-staging.ts)（72—122 行）在进程内队列和 `proper-lockfile` 锁内部，每次调用都重新执行 `openSessionDatabase("journal.sqlite")`，运行 `CREATE TABLE IF NOT EXISTS inputs(operation_id TEXT PRIMARY KEY, record TEXT NOT NULL)` 与孤立表建表语句，读写单列序列化 JSON 字符串后，在 `finally` 中立即 `db.close(true)`。在此之前还对 `-wal`、`-shm`、`-journal` 逐个调用 `applicationPath()`。

若保留该暂存记录，应改为单一长生命周期连接或直接合并至现有后台工具／恢复状态库，避免每次查询或状态推进都承担完整的 SQLite 打开、Schema 检查、WAL 映射与关闭开销。

### 3.18 [P2] 同机桌面端为内存 Blob 手搓 Base64 分块断点续传协议

**同机文件导入被包装成弱网网关式的分块重传与双重重编码校验。**

[agentPrivateAssetClient.ts](../../src/tools/agent-manager/services/agentPrivateAssetClient.ts)（52—119 行）与 [AgentPrivateAssets](../../src/backend/agents/private-assets.ts)（155—220 行）在桌面端前端与同机 Bun 后台之间实现了一套完整的分块上传状态机：前端将 `File`/`Blob` 按块切片、经 `String.fromCharCode` 循环拼串后 `btoa` 编码，逐块调用 `beginUpload`／`appendUpload`／`discardUpload`；后台维护最多 4 路并发配额池与 120 秒超时清理，对每块执行正则校验、`Buffer.from(data, "base64")` 解码、`bytes.toString("base64") !== data` 反向重编码一致性核对，以及 SHA-256 分块重传幂等校验。

客户端本身已支持 `{ kind: "path", path }` 本地路径直传（79 行）。对于原生文件选择器来源，直接传递本机绝对路径即可由后台 `fs.copyFile` 处理；对于剪贴板粘贴或拖拽产生的内存小体积媒体，单次二进制／临时文件落盘即可完成交付，无需维护跨 IPC 的 Base64 断点续传协议。

### 3.19 [P2] 恢复子系统演变为 477 KB 状态机与 905 行专业运维界面

**个人桌面软件的导入中断清理被过度设计为多级取证公证流水线。**

`src/backend/repository-archive/` 当前包含 31 个文件（477.41 KB），配套 [RepositoryRecoveryDialog.vue](../../src/views/Settings/general/RepositoryRecoveryDialog.vue) 达 905 行（32.16 KB）。当配置导入中断或存在历史临时目录时，普通用户面对的是“采纳当前文件并保留现场（`reviewToken`）→ 确认原实例退出并登记三类孤立目录 → 强制另存副本并核对 `parentIdentity` 与清单 → 移交清理原目录 → `tidyRetainedRecovery` 二次合成归档 → [storage-worker.ts](../../src/backend/repository-archive/storage-worker.ts) 拉起独立 `worker_threads` 执行 `VACUUM` → 留存 `{ archived: true }` 永久墓碑栅栏”的复杂流程。

同理，[file-operator/transfer.ts](../../src/backend/file-operator/transfer.ts)（48.63 KB）与 [transfer-journal.ts](../../src/backend/file-operator/transfer-journal.ts)（48.23 KB）将常规导出（会话导出、分支导出、快捷操作导出、Agent 导出）全部纳入重型 SQLite 替换恢复日志、父目录锚点核对与原生插件（`knowledge-addon.node`）ACL／扩展属性捕获链路。创建新导出文件只需同目录临时文件写入后 `rename` 原子替换，无需背负整套崩溃取证状态机。

建议将恢复界面大幅瘦身为面向普通用户的两步操作：**“展示未完成导入／遗留备份目录大小与路径 + [打开文件夹查看] + [一键清理临时文件]”**；移除二次合成归档、孤立目录办证式登记与普通新文件导出的重型替换日志接入。

### 3.20 [P3] `BackendServices` 巨石构造函数与半截 12 层嵌套 `try/finally`

**装配入口可读性与关闭异常隔离失衡。**

1. [services.ts](../../src/backend/services.ts)（197—269 行）构造函数堆叠了 **36 个位置参数**（大量同类型的可选发布回调与端口函数），顺序极易错位且难以维护，应改为单一具名配置对象（Options Bag）。
2. `shutdown()`（1785—1858 行）前半部分手写了 **12 层深度的嵌套 `try { ... } finally { ... }`**，而第 1840—1857 行末尾关闭 18 个仓储／设置服务时却退化为裸写的顺序 `await` 链——一旦 `repositoryFiles.close()` 等前置步骤抛错，后续十余个服务的关闭与排空将被直接跳过。应统一替换为平铺的关闭辅助函数（逐项捕获异常并汇总首个错误），消除深层缩进金字塔并补齐末尾关闭保证。

## 4. 继续保留的必要保护与收缩原则

以下机制对应真实的数据、安全或并发风险，应在瘦身时保留：

- 有副作用长任务的持久受理、崩溃后中断结算与取消后等待子进程／句柄排空。
- 多窗口并发编辑同一会话、智能体或设置时的乐观版本冲突保护（`expectedRevision` CAS）。
- Agent 文件工具（`FileSecurity`）的沙箱白名单／黑名单边界、符号链接越界拦截与敏感操作人工审批。
- 覆盖用户既有重要文件前的同目录临时文件写入与 `rename` 原子替换。
- 跨 SQLite 数据库全量备份／恢复时的一致快照与写入暂停屏障。

明确应当撤除的“虚空防御”与过度工程：

- **撤除单实例进程内的跨进程磁盘锁（`proper-lockfile`）与 `process.kill(pid, 0)` 探测**，改用宿主单实例保证 + 进程内队列互斥，彻底消除只读路径的磁盘建锁副作用。
- **撤除私有路径拼接与已打开 SQLite 句柄上的高频递归 `realpath` 检查**，恢复用户对 `AppData` 子目录及外部导出目录使用合法目录联接（Junction）／符号链接的能力。
- **撤除每次编辑永久追加的全文备份与无界 `operations` 历史字典**，停止向用户配置文件写入百余条幂等哈希垃圾。
- **撤除救援工作目录二次合成归档、孤立目录多阶段登记接管及同机 Base64 分块续传协议**，用最小直观的临时文件清理和本机路径／单次交付替代。

## 5. 建议处理顺序

1. **先修功能缺陷与泄漏（P1）**：修复 §3.5、§3.6、§3.11 的停启／回滚失效与预览预占泄漏；处理 §3.14 `applicationPath()` 误杀目录联接与会话库热路径 `realpath` 风暴；止住 §3.16 `AgentRepository`／`UserProfileRepository`／`WorldbooksRepository` 的无界备份与无界 `operations` 增长。
2. **拆除跨进程锁与内存浪费（P1—P2）**：移除 §3.15 单实例后台的 18 处 `proper-lockfile`（尤其只读路径建锁）与固定 1–4 MiB `Buffer.alloc` 预分配；收敛 §3.9 的 17 份 JSON 持久化克隆；简化 §3.17 `RepositoryImportStaging` 反复开关 SQLite 的实现。
3. **砍掉死代码与过度协议（P2—P3）**：移除 §3.12 窗口旧导出损坏链路、§3.13 纯适配器无效停机标志、§3.10 不可达分支、§3.18 同机 Base64 分块上传状态机，并平铺重构 §3.20 `BackendServices` 构造参数与 `shutdown()`。
4. **收缩恢复子系统与导出契约（范围确认后执行）**：按 §3.1—3.3、§3.19 将 477 KB 恢复接管流水线与 905 行弹窗收缩为直观的遗留目录查看与一键清理，普通文件导出脱离重型崩溃恢复日志；确认 §3.4、§3.7—3.8 导出预览契约并同步更新原方案 §3、§4。

## 6. 核查记录

### 6.1 首轮核查

首轮已对照方案、后台装配、前端入口和相关提交历史。当时运行的四个既有测试文件共 58 项通过，覆盖工具运行时、生成会话所有权、子 Agent 和完整会话导出：

- `src/backend/tools/__tests__/runtime.test.ts`
- `src/backend/chat/generation-session-runtime.test.ts`
- `src/backend/sub-agents/runtime.test.ts`
- `src/backend/chat/exports.test.ts`

这组结果对应当时覆盖至 §166 的源码快照。

### 6.2 进一步调查（覆盖至 §167）

本轮运行三份既有测试共 24 项，以及四项临时诊断，全部通过：

- `src/backend/chat/exports.test.ts`：10 项，完整会话与分支导出。
- `src/backend/repository-archive/orphans.test.ts`：8 项，目录变化、活跃私有所有者与接管边界。
- `src/backend/chat/request-snapshot-settings.test.ts`：6 项，冲突、失败重试、恢复与退出。
- 临时诊断：受理失败后的遗留预占、分支导出的三次整快照读取、服务停用再启用、设置落盘失败后的可用性回滚。缺陷诊断以断言当前错误结果复现问题，测试通过表示复现成立。

首次执行 24 项既有测试与前两项诊断；补充停启调查后单独运行全部四项诊断。临时文件及配置位于 `.tmp/backend-rebuild-review/`，运行入口为 `bun run test:run --config .tmp/backend-rebuild-review/vitest.config.ts`；诊断代码仅用于本次调查。

本轮只修改评审文档。原方案已有的审查入口保持原样，业务代码和正式测试保持原样；验证覆盖后台调用与故障注入，真实窗口及前端构建留待实施改动时执行。运行时出现既有原生组件 dead-code 和 Node SQLite 实验性提示。

### 6.3 本轮追加调查

运行两份既有测试共 11 项，以及三项临时诊断，均通过：

- `src/backend/file-operator/legacy-documents.test.ts` 与 `src/backend/file-operator/transfers.test.ts`：11 项既有回归。
- `.tmp/backend-rebuild-review/round2.test.ts`：两项诊断，覆盖文件工具重新启用及停用落盘失败回滚。文档测试只替换外部转换器，文件服务、读取器、格式核对、提取、注册器与任务持久化均走真实实现；文件外传使用正式分块客户端。
- `.tmp/backend-rebuild-review/round2-branch.test.ts`：仅运行新增的执行前取消诊断，其他四项旧诊断跳过。通过正式受理、取消和排空接口观察遗留占用，未改写内部缓存。

入口分别为 `bun run test:run --config .tmp/backend-rebuild-review/round2.config.ts`，以及 `bun run test:run --config .tmp/backend-rebuild-review/round2-branch.config.ts -t 'accepted save cancelled before method invocation'`。临时诊断断言当前错误结果，表示问题已复现；实施时应改为期望行为的正式回归。

旧导出消费者和三个适配器的停机判断经源码调用链核对。本轮仍只修改本评审文档，原方案既有改动保留，业务代码及正式测试保持原样；原生组件 dead-code 和 Node SQLite 实验性提示与前次相同。

### 6.4 全仓屎山堆积、克隆扩散与虚空防御专项排查

针对 `src/backend`（3.94 MB）、`src/background-runtime`（646 KB）、`src/shared`（524 KB）及关联前端视图展开横向源码审计，重点核查重复造轮子、单机架构错位防御与无界资源积累：

- 全仓检索 `proper-lockfile`、`Buffer.alloc`、`operations.length`、`FileReplacementJournals`、`repository-backups`、`/backups/` 与 `beginUpload` 调用链。
- 核实单实例宿主边界（`src/background-runtime/worker.ts`），确认 18 个模块存在跨进程文件锁冗余、只读路径建锁及 `JsonDocumentFile` 固定 4 MiB 零填充分配（§3.15），并将 §3.9 的 JSON 持久化克隆计数修正为 17 处。
- 核实 `applicationPath()` 与 `SessionRepository.ready()` 热路径递归 `realpath` 开销及对 Windows Junction／符号链接的误伤（§3.14）。
- 核实 `AgentRepository`、`UserProfileRepository`、`WorldbooksRepository` 存在无淘汰上限的每次保存全文备份或 `operations` 回执累积（§3.16）。
- 核实 `RepositoryImportStaging` 逐次开关 SQLite（§3.17）、同机私有资产 Base64 分块续传（§3.18）、`repository-archive` + `RepositoryRecoveryDialog.vue` 过度取证化流程（§3.19），以及 `BackendServices` 36 参数构造函数与 `shutdown()` 嵌套结构缺陷（§3.20）。

### 6.5 清创实施首批回归转正（2026-11-11）

首批运行 6 个相关后台测试文件、55 项通过；原生独占锁 2 项主测试通过（子进程入口单独标记忽略并由主测试启动）。

- 分支导出停用再启用、停用设置落盘失败回滚：正式覆盖位于 `src/backend/chat/exports.test.ts`，验证重新生成预览并按预览正文保存。
- 文件工具相同两条路径：正式覆盖位于 `src/backend/file-operator/transfers.test.ts`，复用真实注册器、持久任务和文档读取器，仅替换外部转换器，验证旧格式正文及文件外传继续可用。
- 关闭失败隔离：`src/backend/services.test.ts` 验证前置服务关闭抛错后，后续仓储和运行时仍完成关闭，最后报告首个异常。
- 宿主数据目录所有权：`src-tauri/src/data_directory_lock.rs` 覆盖进程间排他、进程终止后释放及独立数据目录并行。

其余受理占用、冻结导出、路径联接和恢复流程的临时诊断仍待随对应实现转正；调查目录在全部转正后统一删除。当前后台构造接口已将实有的 39 个位置参数全部迁移为具名配置，关闭流程改为平铺异常隔离。

### 6.6 路径联接回归转正（2026-11-11）

路径层已拆分同步词法拼接与外部名称的域内包含检查，固定私有读写和 SQLite 伴生路径的递归重检退出。正式覆盖分布于 `storage/application-paths.test.ts`、`chat/repository.test.ts`、`agents/private-assets.test.ts`、`canvas/files.test.ts`、`repository-archive/files.test.ts` 和两类导出测试；插件与表情测试同步改用域内放行、域外拦截的契约。相关集成 7 个文件、91 项通过，插件／表情重跑 3 个文件、28 项通过；Electron 宿主相关 8 个文件、60 项通过。

挂载域与文件授权使用同一物理路径，导出目录联接在身份复核后允许发布。其余导出受理、冻结正文与恢复流程的临时诊断继续随实现转正。

### 6.7 JSON 持久化首批收编（2026-11-11）

17 处目标中已有 11 处接入共享文件事务或通用设置仓储；私有配置块、代际 UUID、磁盘回执与首次接管全文备份在这些领域退出。正式新增 `storage/json-document.test.ts` 验证纯读、旧私有块自然剥离、原始字节外部冲突、实际大小边界和关闭排空；领域测试改为内容修订及活跃所有者内存重试契约。Cookie 增补重复加密后的内容修订稳定性。Skill 联合文件回滚继续保留，公共读写统一排队。

其余 6 处仓储及实体回执／备份、分散文件锁仍待收口；其后继续导出、同机文件交付、恢复与依赖清理。

本批相关验证：后台 32 个文件／186 项、窗口 9 个文件／32 项、Electron 4 个文件／64 项通过；前端和 Electron 类型检查、Vite 构建与平台隔离检查通过。

### 6.8 VCP 设置与执行侧读取收编（2026-11-11）

VCP 的连接／分布式设置及执行侧权限读取共用文件队列，固定上限 Buffer、分散锁、私有代际与磁盘回执退出。恢复期间的外传权限读取保持等待，完成后读取新配置。17 处仓储累计收编 12 处；本批后台 6 个文件／42 项、窗口 1 项、前端／Electron 类型检查、Vite 构建和平台隔离检查通过。

### 6.9 JSON 仓储全量收编（2026-11-11）

列出的 17 处仓储全部接入统一 JSON 底座。最后五处覆盖文件工具配置／业务审计、Recall 工作区、启动任务、快捷操作及插件管理；旧私有块、设置代际、磁盘保存回执与首次接管备份退出，真正旧格式迁移仍保留原字节。启动执行身份和 Recall 模型资产身份作为业务数据继续保留。

正式回归覆盖纯读、内容修订、归档冻结／校验、旧格式读取、失败重试、清空审计和后台进程重启。插件设置与包发布改为进程内命名队列；分散文件锁仍余 9 处生产实现，实体历史与导出／恢复收敛继续施工。

本批相关验证：后台 14 个文件累计 161 项通过（跨模块批次的旧设置重放断言修正后单独重跑通过）；窗口 3 个文件／10 项、Electron 2 个文件／14 项通过。前端和 Electron 类型检查、Vite 生产构建、平台隔离检查通过。

### 6.10 实体历史与常驻文件收敛（2026-11-11）

实体编辑回执按持久层最多 64 项裁剪，使用时间更新改为内存重试；常规编辑与外部刷新退出全文备份。删除 Agent、用户档案、VCP 历史／索引、渠道和 Electron 会话文件的六处生产锁，剩余三处位于恢复模块。渠道事务端口直接移除检查回调。VCP 私有块按目标书规则忽略并在普通写入剥离，消息顺序和索引来源保留为明确业务字段；真正旧 URL 索引迁移备份继续保留。文件外传复用设置读取队列，技能与请求记录退出固定上限 Buffer。

关闭回归发现初始化未完成便退出会提前关闭归档服务，现先等待装配再关闭归档，已受理公共 RPC 排空继续验证。详见目标书同日施工记录。

### 6.11 冻结导出与旧窗口链退出（2026-11-11）

完整会话／分支保存直接消费预览产物，来源版本和显示名称变动保持已有预览有效。分支的两次额外整会话快照退出，所有普通导出改为生成文件发布器；Agent 文件夹也使用相邻暂存后原子发布。任务输入占用从描述摘要迁入受理生命周期，按 taskId 持有并覆盖接受失败、调用前取消与物理排空。旧窗口排版与转发链已移除，有效行为测试迁至共享层；真实文件工具及配置恢复继续保留元数据日志。

本批验证：后台整合回归 6 个文件／61 项、导出发布与输入生命周期 2 个文件／15 项通过，任务运行时回归通过，共享排版与窗口调用 3 个文件／14 项通过；前端与 Electron 类型检查、Vite 生产构建、平台隔离和改动文件 ESLint 通过。真实窗口导出交互留在最终宿主验收中一并走查。

### 6.12 同机素材路径交付（2026-11-11）

Agent 私有素材、恢复资源和多 Agent 导入统一路径交付，窗口内存输入一次写入专用暂存。后台通过受理生命周期持有与异步清理，启动清扫先于窗口写入；外部来源保持只读。目录加入宿主导出排除与恢复保护，有界资源读取查询继续保留。

本批验证：私有素材最终回归 1 个文件／27 项、Agent 导入／复制／预设资产相关整合批次 4 个文件／57 项、窗口与资源读取 3 个文件／9 项、恢复路径保护 1 个文件／22 项、Electron 配置归档与文件门面 2 个文件／9 项通过；通用任务运行时回归通过。前端与 Electron 类型检查、Vite 构建、平台隔离及改动文件 Oxlint 通过（归档模块原有一条 no-this-alias 警告）。真实宿主交互留在最终走查。

### 6.13 暂缓工具下架（2026-11-12）

JSON 格式化、数据筛选和文本差异的专用后台与旧 Agent 注册链退出；工作台直接使用共享纯算法及平台文件能力。存量 Agent 绑定得到明确调整提示。旧协议测试退出，通用查询生命周期使用独立测试服务，真实 Worker 改用文件工具验证任务和保存态 Agent 契约。

本批验证：通用工具运行时与保存态发现 2 个文件／34 项、真实 Bun Worker 1 个文件／22 项、工作台算法 3 个文件／29 项通过；前端与 Electron 类型检查、Vite 构建、平台隔离和改动文件 Oxlint 通过。真实 Worker 用例原先选择应用根目录被现有文件策略拒绝，已改用明确授权的 workspace，保持实际公开行为验证。

### 6.14 执行核心归位与恢复流程收敛（2026-11-12）

两批共迁移 129 个实际模块，后台执行进入 backend，共享算法和默认值进入 shared；旧路径删除，所有调用直接更新。TypeScript 导入语法扫描静态导入／导出、动态导入及测试 mock，backend、shared、background-runtime 对 tools 的值引用为 0。纯类型引用列为后续分层工作。两批迁移的后台、窗口及算法回归共 463 项通过，类型、构建与平台隔离通过。

恢复流程删除旧现场接管、合成归档、历史整理、墓碑和独立存储 Worker。长期连接和内存消费计数保护导入至物理排空，原生生产者存活探测保留；文件工具及实际全量恢复继续保留原子替换与回滚。界面展示目录占用并提供打开和保守清理，未知内容及历史备份原位保留。恢复相关 9 个文件／167 项通过，真实 Electron 清理与目录打开已走查。

### 6.15 临时诊断转正与删除（2026-11-12）

§6.5／§6.6 的待转正记录现已完成。原调查目录 `.tmp/backend-rebuild-review/` 中 10 个临时文件已物理删除。正式回归按终态行为保留：

- `src/backend/chat/exports.test.ts`：分支停用再启用、设置保存失败回滚、受理失败与执行前取消释放、冻结正文及轻量来源读取。
- `src/backend/file-operator/transfers.test.ts`：文件工具重启后文档读取与文件外传、停用设置保存失败后的资源恢复。
- `src/background-runtime/host/application-files.test.ts`、`src/backend/file-operator/selected-output.test.ts` 及实体仓储回归：合法挂载目录与外部导出目录、域内链接放行、域外链接拦截。
- `src/backend/services.test.ts`：关闭故障隔离，后续仓储与运行时继续排空。
- `src-tauri/src/data_directory_lock.rs`：独立数据目录并行、跨进程独占及进程退出后释放。

旧锁、保存复算与历史接管的断言随废除契约退出；算法排版和业务一致性验证沿正式模块继续。

### 6.16 整合回归与原生素材入口（2026-11-12）

后台整合 130 个文件／1226 项通过、1 项子进程测试入口跳过。并发和执行预算调整的实际经过见拆迁目标书最新记录，生产契约及正式断言保持原样。三层对 tools 的值引用为 0，276 处纯类型引用作为后续分层事项。

最终走查补齐了工具栏原生文件选择的路径直通和资产工作区粘贴；取消或编辑器切换后的选择结果丢弃。现有 useAgentAssetsManager 与 agentPrivateAssetClient 共 13 项通过，Windows Electron 已验证原生选择／取消、系统剪贴板导入、暂存释放和资产列表保存。

### 6.17 双宿主走查与完成边界（2026-11-12）

Windows Electron 与 Tauri 均完成素材原生选择／取消、剪贴板图片导入及编辑器保存。两宿主的会话四格式、分支三格式均在正式窗口取得冻结预览，经正式保存客户端覆盖已有目标，逐字比对通过且发布暂存已释放；这组验证直接提交保存目标路径。恢复目录展示、打开及保守清理沿用 §6.14 的真实 Electron 结果。

Electron 持有同一目录时，第二个 Electron 及 Tauri 均显示可行动的占用提示，确认后退出。Tauri setup 的 blocking_show 改为异步提示及确认退出，后台始终在成功取锁后装配；最初隐藏原生窗口的验证启动参数已纠正，结果以可见交互走查为准。修改后 Tauri 编译、命令检查与锁回归通过，原有两项 dead_code 编译警告保留。

最终语法扫描保持三层对工作台值引用为 0、276 处纯类型引用；临时诊断转正与删除已完成。主方案 §3／§4 已同步完成状态和后续边界，两个隔离调试实例正常退出，安装版应用保留。

### 6.18 外部复核四项补正（2026-11-12）

已确认并修复窗口素材的未受理暂存残留、Tauri 取锁前 Deep Link 注册副作用、世界书导入回执无限追加及私有资产重复 closing 标志。两处实体仓储同构检索共清理 16 个同步 safe 调用上的多余 await，Agent 架构文档的旧分块输入说明同步更新。

暂存清理仅在提交失败且查回无任务时触发，外部来源保留；任务已受理或查询失败时仍由后台及启动清扫承担输入收尾。任务查询等待已排队受理写入，防止预留期间过早返回空回执。worldbook_imports 在接受导入事务内裁剪到最近 64 条，等价内容导入、近期重试和目录版本沿原契约保留。

后台 5 个文件／85 项、窗口 2 个文件／12 项通过，类型、Vite 构建、平台隔离、Tauri 编译及命令检查通过。真实 Windows 冲突启动显示占用提示并正常退出，注册表 aiohub 协议关联前后完全一致，后台目录未创建。详细经过见拆迁目标书本日补正记录。

### 6.19 应用专用生成暂存收缩（2026-11-12）

当前复核确认，专用暂存的逐块授权和全文回读主要承担同账户程序篡改临时文件的对抗保证，超出日常编辑所需。已移除该保证，保留用户目标冲突、权限、取消和短写保护；部分写入失败清理自己持有的暂存。相关 5 文件 78 项通过、4 项平台跳过。临时配置快照及普通单文件事务继续按主方案 §203 后续记录收缩。

### 6.20 临时快照退出持久结算（2026-11-12）

临时配置快照已移除磁盘租约台账，保留内存活动表、期限和传给原生归档的后台代次凭据。检查保持纯内存，重启后统一中断并回收旧私有快照。跨重启精确还原临时导出结算的契约退出，相关历史台账测试同步移除；真实后台退出、归档完成凭据及清理边界继续验证。当前实现及结果见主方案 §204。

### 6.21 单文件编辑与复杂恢复分离（2026-11-12）

普通编辑已退出搬运事务，采用相邻暂存和原子替换，保留目标版本及必要元数据。单文件编辑的失败路径保持原目标，内存登记暂存和新建空目录供清理；复杂目录／文件搬运及全量恢复继续持有日志。现行范围见主方案 §205，历史记录中的普通编辑持久恢复说明按该节更新。

### 6.22 会话仓储同步路径调用收尾（2026-11-12）

复核发现会话仓储仍有 12 处 `await this.safe(...)`，包装函数已同步返回路径。现已移除这些冗余等待，实际文件操作的异步等待保持。会话仓储及会话导出 34 项回归通过，格式与差异检查通过，定向 Oxlint 无错误。此次为语法收尾，当前交付范围保持，实施记录见主方案 §206。
