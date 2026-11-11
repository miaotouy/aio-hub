# 聊天、Agent 与工具运行时后端技术债拆迁目标书

> 关联背景：[重构审查报告](./chat-agent-tool-runtime-backend-rebuild-review.md)（问题定位与行号证据参考）｜[主重构方案](./chat-agent-tool-runtime-backend-rebuild.md)
> 文档性质：**终态契约与拆除清单（全部范围与契约取舍已拍板定案）**

---

## ⚠️ 顶置执行准则（重塑式减法重构）

1. **禁止阶段性兼容与过渡胶水**：本次属于架构级减法清创，**改造过程中出现跨模块类型报错与测试断裂属于正常中间态**。严禁为了维持局部可编译或分步验收而保留旧函数签名、兼容重载、双轨分支、废弃字段或重导出马甲；所有调用方与测试断言直接一步对齐终态契约，以最终全量收口为唯一完成标准。
2. **禁止为旧防御契约保留僵尸代码**：凡原本用于验证“只读建锁”、“模型改名使导出作废”、“保存时二次重算全文”、“持久化 128 条幂等回执”、“孤立目录多步办证接管”等已废除机制的旧测试断言，随实现一并修改或删除。禁止新增临时验证 UI 或面向人类的装配探针。
3. **证据参考与全仓收口**：审查报告中的文件路径与行号供快速定位使用；拆除任一机制时须全仓检索同构残留与死引用，连同孤儿辅助文件、无用依赖一并清理。本文列出的文件清单是已核实的下限，检索到的同构项同样纳入。
4. **用户磁盘上的存量数据不属于“兼容胶水”**：准则 1 约束的是代码接口。已写入用户数据目录的旧格式内容按 §1.4 的规则一次性读取、剥离或原位保留，不得因为“禁止兼容”而读取失败或静默删除。

---

## 一、 单机存储、路径与历史留存终态

宿主进程采用唯一 `BackgroundRuntimeServices` / `BackendServices` 单后台实例模型（多窗口共享同一后台），以此物理边界收敛全部私有存储与路径操作。

### 1.0 数据根目录独占（单后台实例的唯一跨进程保证）

单实例插件只在安装版 release 构建注册（`src-tauri/src/lib.rs`）；便携模式、`--data-dir`、`AIO_DATA_DIR` 与 debug 构建均跳过它，两个宿主可以指向同一数据目录。撤除分散的磁盘锁之前，先建立这一条保证：

- **宿主在拉起后台前对数据根目录取得操作系统级独占文件锁**（句柄级，进程退出或崩溃时由系统自动释放，无心跳、无过期判定），持有至后台退出。所有宿主形态与全部数据目录来源走同一逻辑。
- **取锁失败即拒绝启动后台**，并向用户给出“该数据目录已被另一个实例使用”的可行动提示；不提供降级只读模式。
- 这是后台私有存储上保留的**唯一**跨进程互斥；§1.2、§3.1 的拆除均以它为前提，实施顺序上先于二者落地。

### 1.1 应用私有路径拼接与外部挂载兼容

- **词法级路径校验**：`src/background-runtime/host/application-files.ts` 中的 `applicationPath(root, relative)` 收敛为纯词法越界拦截与非法文件名／Windows 保留设备名校验（复用 `relativeApplicationPath()`），删除逐次调用的双重递归 `canonicalPath()`（`realpath` + `lstat`）。函数改为**同步**，全部调用点去掉 `await`；`root` 如需解析仅在启动阶段执行一次。
- **按相对路径来源分两类调用点**（全仓约 385 处、81 个文件，逐一归类）：
  - **固定路径**——相对路径由代码常量与后台生成的标识（UUID、哈希、已校验的实体 ID）拼成：使用词法 `applicationPath()`。
  - **外部内容决定的路径**——相对路径片段来自 Agent 工具参数、插件、压缩包条目、导入文件内的文件名或用户输入的名称（已知集中在 `canvas/`、`agents/private-assets.ts`、`plugins/`、`skills/skill-packages.ts`、`vcp/emoticons.ts`，以检索结果为准）：除词法校验外保留**域内包含检查**，即目标的真实路径必须落在所属数据子目录的真实路径之内。子目录本身是联接时照常放行，子目录内部指向域外的链接被拦截。该检查作为独立函数提供，不回流到固定路径调用点。
- **放行合法目录联接与符号链接**：允许用户通过 Windows Junction（`mklink /J`）或符号链接挂载 `AppData` 下的数据子目录（如 `assets`、`agent-manager`）及手动选择的外部导出目标目录（含 `src/backend/agents/exports.ts` 的 `direct()`）。
- **移除已打开数据库句柄上的重复路径重检**：删除 `SessionRepository.ready()`（`src/backend/chat/repository.ts`）及其他仓储在已持有 SQLite 连接或常规私有读写前后的 `.sqlite` / `-wal` / `-shm` / `-journal` 路径重检。

### 1.2 统一轻量 JSON 持久化底座（收编全仓 17 处克隆）

- **唯一 JSON 读写原语**：基于“进程内 Promise 串行队列 + `stat.size <= limit` 精确校验后按实际大小读取 + 乐观 `expectedRevision` 比对 + 同目录临时文件 `writeAtomic`”提供单一轻量公共底座；各业务领域仅保留自身的 `normalize` 校验逻辑。
- **修订号来源**：设置类文档的修订号取**规范化后业务内容的摘要**（现有 `documentHash` 口径），不落盘、不依赖文件内私有字段，`generation` UUID 随之删除；内容回到相同值时修订号相同，视为无冲突。Agent、用户档案等实体沿用各自记录文件中的整数修订。
- **保留写入前的外部改动检查**：提交前比对读取时的原始字节，用户在应用外手改文件时返回冲突而非覆盖。
- **全面撤除跨进程文件锁**：移除后台全部 `proper-lockfile` 使用（消除只读查询创建 `.lock` 目录及 5s `utimes` 心跳副作用），互斥改由 §1.0 与进程内队列承担。范围为下列 21 个文件，清零后从 `package.json` 移除该依赖：
  - 下文“统一收编范围”中的 11 处手写样板与 `storage/json-document.ts`；
  - `agents/repository.ts`、`user-profiles/repository.ts`、`vcp/history.ts`、`vcp/emoticons.ts`、`plugins/repository-lock.ts`；
  - `repository-archive/files.ts`、`leases.ts`、`input-staging.ts`；
  - `src/background-runtime/host/configuration-storage.ts`（LLM 渠道配置与密钥状态）。已核实后台是真实宿主内的唯一写入方：聊天参数侧栏、VCP 连接器快捷配置、外部唤醒添加渠道、设置页、媒体生成与网页工具等全部入口统一经 `useLlmProfiles().saveProfile()` 提交后台 `configuration.save`（携带 `expectedRevision`），密钥状态经 `keys.call`；宿主原生端不写这些文件。窗口直接写文件的分支只在无宿主的纯浏览器回退下执行，不与后台共存。因此该锁可直接移除，保留现有修订比对。
- **撤除固定上限 Buffer 预分配**：移除 `Buffer.alloc(limit + 1)` 式的固定 1–4 MiB 零填充分配，改为按 `stat.size` 读取。已核实位置：`storage/json-document.ts`、`web-distillery/settings.ts`、`vcp/config.ts`、`file-operator/transfers.ts`，以及同构的 `host/task-record-storage.ts`、`host/context-file-policy.ts`、`skills/skill-files.ts`。
- **统一收编范围**：合并 11 处独立手写持久化样板（`transcription/settings.ts`、`web-distillery/settings.ts`、`vcp/settings.ts`、`file-operator/settings.ts`、`skills/settings.ts`、`chat/settings-repository.ts`、`chat/pipeline-settings.ts`、`recall/workspace.ts`、`startup/repository.ts`、`quick-actions/repository.ts`、`plugins/management.ts`）与 6 处重复状态包装（`tools/approval-settings.ts`、`agents/asset-description-settings.ts`、`chat/request-snapshot-settings.ts`、`assets/settings.ts`、`web-distillery/recipes.ts`、`web-distillery/cookie-profiles.ts`），删除纯重导出包装 `web-distillery/document-file.ts`。

### 1.3 清除无界备份碎片与持久化操作回执表

- **净化用户配置文件**：移除写入各 JSON 配置文件的 `__xxxBackend` 私有元数据块与 128 项 SHA-256 `operations` 回执数组；短期防重需求仅允许在后台内存维护有界轻量结构。
- **停止常规编辑永久全文备份**：移除 `AgentRepository`（`src/backend/agents/repository.ts`）与 `UserProfileRepository`（`src/backend/user-profiles/repository.ts`）在每次 `save()` / `refreshFile()` 时向 `repository-backups/<id>/<hash>.json` 永久追加全文备份的逻辑。一次性旧格式迁移备份保留；设置类仓储“首次接管旧文件时备份一次”的行为随 `__xxxBackend` 标记删除而一并取消（标记不存在后无法判定“首次”，不得退化为每次写入都备份）。
- **根治实体回执无界膨胀**：`AgentRepository`（`record.operations`）、`UserProfileRepository`（`state.operations`，含高频触发的 `markUsed()`）与 `WorldbooksRepository`（`src/backend/worldbooks/repository.ts` 的 `worldbook_operations` 表）中的操作回执改为后台内存有界结构，或在持久层严格有界裁剪；`markUsed()` 不再产生持久回执。

### 1.4 存量磁盘数据的处理规则

- **配置文件中的 `__xxxBackend` 块**：读取时忽略，下一次写入时自然剥离；不单独触发全量重写，不因该块存在而报错。
- **实体记录中已累积的 `operations`**：下一次写入时按新上限裁剪或清空。
- **已存在的 `repository-backups/` 与各 `backups/` 目录**：属于用户数据，停止追加后**不自动删除**；在 §3.1 的恢复弹窗中作为“遗留备份目录”列出路径与占用大小，由用户决定清理。
- **进行中的旧恢复记录与 `{ archived: true }` 墓碑**：状态机删除后不再解释这些记录。对应目录按“遗留目录”展示；旧日志库文件计入已知私有临时文件，可由一键清理移除。活跃私有输入的所有权保护继续生效。

---

## 二、 服务停启所有权、导出契约与同机传输终态

### 2.1 工具停启状态唯一化与资源代际恢复

- **注册器独占停启状态**：经 `ToolRegistry` 统一调度的服务由注册器独占维护 `running / stopping` 状态、取消传播与调用租约排空。移除 `src/backend/chat/branch-exports.ts` 自行维护的 `stopping` 标志，移除 `AgentCopies`（`agents/copies.ts`）、`AgentImports`（`agents/imports.ts`）、`AgentPresetAssets`（`agents/preset-assets.ts`）中重复镜像的 `closing` 标志及仅维护该标志的空壳生命周期钩子。
- **文件工具资源可重入启停与回滚**：重构 `src/backend/file-operator/runtime.ts`、`src/background-runtime/documents/legacy-text.ts`、`src/backend/file-operator/transfers.ts` 及 `src/backend/services.ts` 中的资源持有方式，确保文件工具在“停用后再启用”以及“停用后设置落盘失败触发可用性回滚”两条路径下，均持有全新或有效可用的旧格式文档读取能力与文件外传能力（消除已 abort `AbortController` 复用与 `FILE_TRANSFER_STOPPED` 假活故障）。
- **解耦轻量有界文件读取**：抽出带路径授权与大小上限的文件字节读取能力供文件工具、会话导入、快捷操作导入共同复用，消除会话导入与快捷操作导入各自实例化完整文件工具服务的嵌套构造。

### 2.2 会话／分支导出契约统一与死链移除

- **统一“预览冻结、直接落盘”契约**：
  - **完整会话导出**（`src/backend/chat/exports.ts`）：预览阶段生成并固定导出正文，保存阶段直接写出该冻结产物；移除保存时的二次全文重算、全文 SHA-256 比对及因渠道／模型显示名变更使已生成预览失效的限制。
  - **分支导出**（`src/backend/chat/branch-exports.ts`）：保留预览冻结正文直接落盘；移除保存阶段的 `checkSources()` 来源版本新鲜度阻断，消除预览与保存链路中额外两次丢弃正文的 `SessionRepository.exportSessions()` 整会话快照物化（预览阶段如需核对仅查轻量标识／修订），删除 `reserve()` 中紧随 `frozen()` 之后的不可达条件分支。
- **预览产物接管与任务受理同生命周期**：将分支导出冻结产物的占用从描述性的 `summarizeRequest()` 钩子中剥离，并入正式任务受理生命周期（优先复用操作身份），确保受理回执写入失败、调用前取消及 `cancelAndDrain()` 等所有未进入 `invoke()` 的路径均立即释放占用，消除 `BRANCH_EXPORT_BUSY` 泄漏与前端重试身份错位。
- **导出发布脱离重型替换日志**：会话导出、分支导出、快捷操作导出、Agent 导出统一采用“同目录临时文件写入 + `rename` 原子发布”，脱离 `FileReplacementJournals`（`file-operator/transfer.ts`、`transfer-journal.ts`）与原生插件 ACL／扩展属性捕获状态机。具体契约：
  - 保留目标并发修改检查，写入或发布失败时旧文件原样保留。
  - **覆盖已有同名文件时不继承旧文件的 ACL、备用数据流与扩展属性**：导出物是应用生成的新产物，按目标目录的默认权限落盘。
  - 临时文件使用可辨识的应用前缀命名，任何失败路径在 `finally` 中删除；进程崩溃可能在用户目录残留一个临时文件，不为此维护持久日志。
  - `FileReplacementJournals` 与元数据保留继续服务文件工具的复制、移动、原子编辑以及全量恢复的文件替换，这些路径不在本条范围内。
- **移除窗口端旧导出损坏残留链**：彻底删除 `src/tools/llm-chat/composables/features/useExportManager.ts` 及其在 `useSessionManager.ts`、`sessionLifecycleManager.ts`、`llmChatStore.ts` 中的失配包装与暴露；原旧导出测试中仍有价值的排版、来源名称、附件替换与角色筛选断言归并至共享排版或后台导出测试。同步清理死引用：`useSessionManager.test.ts` 中的 mock，以及 `src/tools/llm-chat/ARCHITECTURE.md`、`docs/architecture/composables-reference.md`、`docs/Plan/virtual-text-attachments.md` 中的相关描述。

### 2.3 同机私有资产交付直通

- **废除同机 Base64 分块断点续传协议**：移除 `src/tools/agent-manager/services/agentPrivateAssetClient.ts` 与 `src/backend/agents/private-assets.ts` 中的切片 `btoa` 编码、`beginUpload / appendUpload / discardUpload` 分块状态机、并发配额池、120s 超时清理、`Buffer` 反向重编码一致性核对及分块 SHA-256 重传校验；`AgentAssetSource` 的 `upload` 形态随之删除，只保留 `path`。
- **统一交付通道为“本机路径”**：
  - 本机文件选择器来源直接传递本地绝对路径，由后台执行复制。
  - 内存 `Blob`、剪贴板媒体及导入时在窗口内拼出的资产包（`restoreAgentPrivateAssets`、`agentImportClient`，上限 256 MiB）：窗口通过平台文件门面一次性写入应用数据目录下的专用暂存子目录，再以路径提交。
  - 暂存文件的清理归后台：消费完成或失败后删除位于该暂存子目录内的来源文件，后台启动时清空该目录；该目录之外的来源路径一律只读不删。

---

## 三、 恢复子系统降维、工具边界与总装配终态

### 3.1 `repository-archive` 恢复流水线与界面大幅瘦身

- **移除取证式多阶段恢复与二次合成归档**：删除 `src/backend/repository-archive/` 中将已移交历史救援目录包装为 `synthetic` 现场再次执行导出／核对／清理的 `tidyRetainedRecovery()` 流程、独立 Worker `VACUUM`（`storage-worker.ts`）及 `{ archived: true }` 永久墓碑栅栏；删除未登记恢复目录、未登记导入暂存、旧传输目录的多阶段办证式接管子系统及 `retainOrphanWorkspace()` 连续三次四万条目遍历。
- **清理针对“另一个后台”的进程探测**：在 §1.0 成立后，记录中属于其他后台实例的所有者必然已退出，直接按中断处理。据此移除 `leases.ts`、`input-staging.ts`（`backendPid`）与 `file-operator/transfer-journal.ts`（`ownerAlive()`）中对后台进程的 `process.kill(pid, 0)` 探测。
- **保留对原生解包方的存活判定**：`input-staging.ts` 中的 `record.pid` 指向宿主侧的解包进程，后台崩溃重启而宿主仍在解包是真实场景；这一处探测保留，作为“活跃私有输入所有权保护”的依据。
- **导入暂存记录的连接**：若保留导入暂存记录，将其从每次调用重复打开／建表／关闭 `journal.sqlite` 改为单一长生命周期连接或直接并入既有后台状态库。
- **极简用户恢复弹窗**：将 `src/views/Settings/general/RepositoryRecoveryDialog.vue` 重写收缩为面向普通桌面用户的直观操作：**展示未完成导入／遗留备份目录的路径与占用大小 + `[打开文件夹]` + `[一键清理已知私有临时文件]`**（保留活跃私有输入的所有权保护，未知外部文件原位保留并提示用户自行查看）。§1.4 列出的遗留备份与旧恢复目录在此统一呈现。

### 3.2 后台工具边界、目录分层与总装配收口

- **下架暂缓工具的后台注册**：从 `src/backend/tools/builtins.ts`、`builtin-descriptors.ts` 及 `services.ts` 的 `createBuiltinTools()` 中撤除 `data-filter` 与 `json-formatter` 的专用后台工具注册及 Agent 可调用入口（保留前端工作台所需的纯函数算法）；`text-diff` 仅保留文件安全编辑依赖的底层补丁能力，撤除多余独立暴露，并为存量绑定了已下架工具的 Agent 提供清晰的可行动提示。
- **扶正模块依赖方向**：`src/backend/`、`src/shared/`、`src/background-runtime/` 对 `src/tools/` 的**值引用清零**——纯算法、排版函数与默认值常量下沉至 `src/shared/`，后台业务执行核心归位至 `src/backend/`。当前约 150 处后台引用与 40 余处共享层引用中，运行时函数与常量（如 `chat/pipeline-runtime.ts` 的处理器、`shared/chat/session-reading.ts` 的排版函数、`shared/chat/settings.ts` 的默认设置）全部纳入本轮。**纯类型引用（`import type`）本轮不强制搬迁**，作为分层尾项登记在主方案中；完成标准为上述三个目录对 `src/tools/` 只剩 `import type`。
- **`BackendServices` 装配与关闭平铺**：将 `src/backend/services.ts` 构造函数的 36 个位置参数重构为单一具名配置对象（Options Bag）；将 `shutdown()` 中的 12 层嵌套 `try/finally` 与末尾裸顺序 `await` 链统一替换为平铺式异常隔离关闭流程（确保任一服务关闭抛错均不影响后续全部仓储与运行时的关闭排空，最后汇总抛出首个异常）。
- **回归转正与文档状态同步**：将 `.tmp/backend-rebuild-review/` 下复现缺陷用的临时诊断转化为验证终态正确行为的正式回归测试，物理删除 `.tmp/backend-rebuild-review/` 目录，并在审查报告 §6 注明诊断已转正及对应的正式测试位置；按最终源码事实重写 `docs/Plan/chat-agent-tool-runtime-backend-rebuild.md` 的 §3、§4 现行状态与完成边界。

---

## 四、 严禁破坏的安全与一致性承重墙

以下机制对应真实风险，重构瘦身过程中必须完整保留：

1. **有副作用长任务的持久受理与排空**：持久受理记录、进程崩溃后的中断结算，以及取消任务后等待子进程与底层句柄彻底排空。
2. **多窗口乐观并发控制**：并发编辑同一会话、智能体、用户档案或设置时的 `expectedRevision` 版本冲突拦截（CAS）。
3. **Agent 文件沙箱安全边界**：`FileSecurity` 面向不可信外部路径与 Agent 工具调用的白名单／黑名单校验、符号链接越界拦截及敏感操作人工审批；以及 §1.1 中“外部内容决定的路径”的域内包含检查。
4. **原子覆盖保护**：覆盖用户既有重要文件前的同目录临时文件写入与 `rename` 原子替换（写入失败保留原文件）；文件工具复制、移动、原子编辑的权限与扩展属性保留。
5. **全量备份一致性屏障**：跨 SQLite 数据库执行全量备份或恢复时的一致快照与写入暂停屏障。
6. **数据根目录独占**：§1.0 的宿主级独占锁是撤除其余跨进程防御的前提，不得弱化为心跳式或可降级的实现。

---

## 五、 终态验收

以最终全量收口为准，全部通过才算完成：

- **检索清零**（`src/` 范围，测试文件同样计入）：`proper-lockfile`；`beginUpload` / `appendUpload` / `discardUpload`；`useExportManager`；`tidyRetainedRecovery`；`__` 前缀的 `Backend` 元数据键的写入；对后台进程的 `process.kill(pid, 0)`（仅余 §3.1 保留的一处）；`src/backend`、`src/shared`、`src/background-runtime` 对 `src/tools/` 的值引用。
- **脚本**：`bun run check:frontend`、`bun run build:vite`、`bun run check:platform-isolation`、`bun run test:backend-runtime`，以及受影响窗口端模块的相关 `bun run test:run` 用例；宿主原生端有改动时追加 `bun run check:backend:compile` 与 `bun run check:tauri-commands`。
- **正式回归覆盖的行为**（由临时诊断转正）：分支导出停用再启用后可预览；设置落盘失败回滚后分支导出与文件工具均可用；受理失败与执行前取消后原预览可用新身份保存；文件工具重启后旧格式文档读取与文件外传可用；数据子目录为联接时读写正常，域内指向域外的链接被拦截。
- **真实窗口走查**：第二个实例指向同一数据目录时被拒绝并有提示；恢复弹窗的目录展示、打开文件夹与一键清理；Agent 资产的文件选择与剪贴板粘贴导入；会话与分支导出覆盖已有文件。

---

## 六、实施记录

### 2026-11-11：数据目录所有权、工具资源与总装配

已落地：

- Tauri 与 Electron 共用 `src-tauri/src/data_directory_lock.rs` 的句柄级排他锁；Electron 由现有原生扩展导出同一实现。宿主在启动后台和原生仓储前取锁，关闭排空后释放；锁文件 `.aiohub-data.lock` 始终原位保留，并列入两个宿主的归档排除路径和后台恢复保护路径。
- 文件工具每次启用重新构造旧格式文档读取器与文件外传资源；后台注册器负责调用取消、租约排空和设置失败后的重启回滚。分支导出、Agent 复制／导入／预设资产，以及会话／快捷操作导入导出的重复停启标志已删除。
- `file-operator/file-access.ts` 提供共享的路径授权、人工审批、大小限制与读取前后版本核对；会话和快捷操作导入直接复用字节读取器，文件工具也调用同一授权读取实现。
- `BackendServices` 改为单一具名配置对象，正式调用方与测试装配全部直接迁移；关闭流程按依赖顺序逐项隔离异常，完成全部关闭后抛出首个异常。
- 首批相关后台回归 6 个文件、55 项通过，覆盖文件工具、分支导出的停用再启用和设置落盘失败回滚，以及关闭异常后后续所有者继续排空。临时诊断的其余项目仍待转正，完成后统一移除调查目录。

实际差异与运行记录：

- 当前构造函数实为 **39** 个位置参数；目标书 §3.2 的 36 是审查时的统计。已全部迁为具名字段。
- Electron 原生扩展的实际 `DataDirectoryLock` 绑定已验证拒绝重复取锁，并能在显式释放后重新取锁。
- Windows 上 `fs2` 的锁争用错误码与 `ErrorKind::WouldBlock` 的映射存在差异，使用 `fs2::lock_contended_error()` 对照原生错误码，确保正确提示目录占用。跨进程拒绝、进程强制退出后的锁释放、独立目录并行均已通过原生回归。
- `bun run check:frontend` 默认 4 GiB Node 堆发生内存不足；设置 `NODE_OPTIONS=--max-old-space-size=12288` 后通过。Vite 构建、平台隔离检查、Electron 类型检查和 Tauri 编译检查已通过。
- `bun run check:tauri-commands` 当前失败于既有扫描范围和命令签名问题：后台文件工具测试中的 `invoke("read_file"/"write_file"/...)` 被当成 Tauri 调用；符号链接迁移工具的 `operationId`、系统脉搏的 `subscriptionId` 与原生命令签名存在差异。此次没有新增 Tauri command；这些问题留待最终验证时据源码事实处理。

后续沿终态契约继续：同步词法路径与域内包含检查、统一 JSON 持久化及撤锁、冻结导出与受理接管、同机资产路径交付、恢复子系统瘦身、工具下架与依赖方向清理。全部终态验收完成前保持施工状态。

### 2026-11-11：同步私有路径与挂载目录边界

已完成 §1.1 的路径分类与调用迁移：固定私有路径使用同步 `applicationPath()`；外部名称使用独立的 `containedApplicationPath()`，导入的应用相对路径按顶层数据目录确定挂载域。Agent 私有资产、画布、插件、Skill、旧文档转换、表情扫描及配置归档等调用已按名称来源调整。SQLite 已持有连接上的伴生文件重复重检已删除。

- 实施前实际检索为 360 个直接调用、74 个文件，包含 Electron 和脚本；目标书中的 385／81 为调查时统计。已清除直接 `await applicationPath(...)`，新增域内包含检查独立承担外部名称校验。
- 挂载目录的物理路径用于文件授权和恢复事务，避免词法路径与真实路径混用；选择的外部导出目录允许联接，并在发布前核对目录身份。导出发布仍待按 §2.3 从重型替换日志收敛。
- 正式回归覆盖挂载的数据根／子目录、已打开的 SQLite、Agent 资产导入读取、画布编辑、配置恢复、两类外部导出目录，以及域内链接和越界链接。旧的“所有链接一律拒绝”断言已改为域内放行、域外拦截。
- 路径首批 180 项中 176 项通过；3 项旧链接契约和 1 项并行负载下的插件夹具超时经修正／重跑后，相关 28 项全部通过。补充集成 7 个文件、91 项通过。前端与 Electron 类型检查、Vite 生产构建、平台隔离检查通过。Electron 相关 8 个文件、60 项通过；其测试装配复用真实原生元数据 ABI，归档遍历同步支持挂载数据目录并拦截越界／循环链接。

JSON 持久化、冻结导出与受理接管、同机文件交付、恢复流程、工具下架和依赖清理继续施工。

### 2026-11-11：JSON 持久化底座与首批领域收编

已收编目标书列出的 17 处中的 11 处：审批模型、Agent 描述、请求记录、资产管理、网页配方、Cookie 身份，以及转写、网页偏好、Skill、聊天和上下文管道设置。

- `JsonDocumentFile` 采用具名配置，按实际文件大小有界读取；读取保持纯读，文件级 Promise 队列协调读写、恢复与关闭。正常提交先核对原始字节，再同目录原子替换；外部损坏、空白调整和超限改写均保留现场并返回冲突。
- 已迁移领域退出 `proper-lockfile`、私有 `__*Backend` 块、代际 UUID、磁盘回执和首次接管全文备份。旧私有块读取时忽略，普通写入自然剥离；已有备份目录保持原位。内存重试记录限 64 项，重启后的旧命令重新按内容修订判断。
- 设置修订统一取规范化业务内容摘要。同内容恢复到相同修订；配方忽略创建／更新／用量时间，Cookie 忽略使用／编辑时间并对解密后的规范化内容取摘要，重复加密产生不同密文时修订仍相同。密钥与密文继续保留原有安全处理。
- `JsonSettingsRepository` 承担通用设置保存；领域仅提供规范化和必要的嵌套字段合并。Skill 文件／环境与配置联合发布仍共用原有回滚集合，文件底座负责提交前冲突检查；旧文档重导出文件 `web-distillery/document-file.ts` 已删除，所有引用直接迁移。

实际契约调整：

- 上下文管道的显式空列表按核心处理器选择读取，缺失字段才使用默认值；私有块退出后，读取逻辑统一由业务字段确定。处理器名称变化保持设置修订，处理器增删导致规范化选择变化时要求重新加载。
- 聊天工具栏的旧窗口偏好导入条件改由业务布局是否完整决定；完整已保存布局直接生效。
- Skill 的事务内读取旧测试改为检查磁盘旧字节与回滚后的公共读取；同文件公共读取遵循统一队列，避免在提交回调内递归等待自身。

其余 6 处手写仓储（VCP、文件工具、Recall、启动任务、快捷操作和插件管理）、实体备份／回执与其余分散文件锁仍继续施工，整体目标尚未完成。

本批验证：后台相关 32 个文件、186 项通过；窗口相关 9 个文件、32 项通过；Electron 相关 4 个文件、64 项通过；前端与 Electron 类型检查、Vite 构建、平台隔离检查通过。此前技能事务回调内公共读取造成的自等待，以及 Cookie 规范化字段顺序导致的修订不一致，均已修正并通过回归。

### 2026-11-11：VCP 设置与执行侧权限读取

VCP 连接和分布式设置迁入统一底座，累计收编 12／17 处。两份文件维持独立业务内容修订；恢复依序持有同一文件队列，执行侧 `readVcpDistributedConfig()` 同步接入有界纯读与队列，删除其原有固定 1 MiB Buffer 分配和重复读取实现。该领域旧私有状态、文件锁、代际与接管备份写入退出。

设置文件错误统一采用 `VCP_SETTINGS_*`，执行侧权限文件错误保留 `VCP_CONFIG_*`；业务配置校验继续由 `readVcpConfig()` 负责。真实外传权限在配置恢复完成后生效，正式回归补齐恢复期间的读取阻塞。

VCP 相关后台 6 个文件／42 项、窗口 1 项通过；前端与 Electron 类型检查、Vite 构建、平台隔离检查通过。

### 2026-11-11：剩余五处 JSON 仓储收口

文件工具、Recall 工作区、启动任务、快捷操作和插件管理已迁入共享底座，目标书列出的 17／17 处收编完成。文件读写、原始字节冲突检查、普通原子发布、有限内存重试与关闭排空共用实现。插件设置与包发布改由进程内命名队列协调，原 settings／packages 所有者文件锁和逐配置文件锁退出。

实际结构与契约调整：

- 文件工具的安全日志、旧日志导入摘要和任务清空游标属于业务数据，现以明确的 `audit` 字段与配置一起原子发布，避免拆为两份文件后再引入联合恢复机制。审计内容限 100 条，任务清空边界继续持久保存。旧 `__fileOperatorBackend` 块遵循 §1.4 整体忽略；其中旧清空位置随之退出，独立的历史日志文件保持原位，可重新投影。旧日志的一次性原字节迁移备份继续保留。
- 执行侧文件安全策略复用相同的 JSON 文件队列与有界读取；配置恢复期间等待文件作用域释放后读入新权限。新增文件工具归档校验与冻结入口；异步归档业务校验现在被底座完整等待。
- Recall 查询仅投影缺失的旧聊天缓存字段，原文件保持原样；普通保存写入完整规范化配置后，旧缓存文件的变化无需再次迁入。设置修订取有效配置内容；Embedding 资产代次继续作为模型资产身份保留，模型切换才更新该业务身份。默认值和资产代次函数迁至 `shared/recall/`，相关调用直接迁移。
- 启动任务查询改为纯读，启动或首次编辑时才保存默认任务及一次性旧格式迁移。执行 ID、状态和连续失败策略保留；编辑修订只描述启用／失败策略内容，不再落盘 UUID 修订。进行中的执行被用户手动重置后，以内存执行身份阻止迟到结果覆盖重置；该集合随实际执行结束清除。归档恢复后的中断结算移至恢复作用域退出时，公共查询保持纯读。
- 快捷操作库改存 `{version, sets}`；旧 `repository.records`、旧索引／组文件只作为存量读取输入，保存时落为当前格式。读取默认组或旧库均保持纯读，真正旧索引迁移时才保存原字节备份。逐组修订及顺序摘要按业务内容计算，更新时间变化保持修订；导出调用方同步接受摘要版本。已清空库继续保持为空，配置包仍按组身份合并。
- 插件内容修订与 Schema 修订分开；配置项定义变化通过独立 Schema 校验提示重新加载。旧私有块、保存回执和首次接管全文备份退出；插件运行时的业务私有配置值、未知字段及启停策略继续保留。重试只在当前仓储所有者存活期间复用成功结果，重启后的旧命令按当前内容判断冲突。

跨模块回归同步清除了旧锁过期模拟、损坏私有块必须拒绝和重启后设置磁盘回执重放断言；后台持久任务的跨进程受理回执继续验证。

分散文件锁剩余 9 处生产实现（含 Electron 会话文件持久化），以及实体备份／回执、冻结导出、同机文件交付、恢复流程、工具下架与依赖清理继续施工。整体目标尚未完成。

本批相关验证：后台 14 个文件累计 161 项通过（跨模块批次的旧设置重放断言修正后单独重跑通过）；窗口 3 个文件／10 项、Electron 2 个文件／14 项通过。前端和 Electron 类型检查、Vite 生产构建、平台隔离检查通过。


### 2026-11-11：实体历史、渠道队列与 VCP 常驻文件收敛

Agent、用户档案与世界书按 §1.3 允许的持久层裁剪方案实施：每份实体回执集合严格保留至多 64 项，下一次普通写入同时裁掉旧库累积的记录。保留窗口内的编辑请求支持重启重放；用户档案的使用时间更新仅保留 64 项内存重试记录，保持编辑修订稳定。Agent／用户档案常规保存、投影补写与外部刷新停止追加全文备份，真正旧格式迁移的原字节备份及已有目录保留。

本批再删除六处生产文件锁：Agent、用户档案、VCP 历史、VCP 表情包索引、渠道文件存储和 Electron 会话文件持久化。渠道结构／凭据与密钥状态分别使用进程内命名队列，全部事务端口和调用方直接删除锁检查回调；凭据暂存修订与结构发布配对、预期修订比对继续保留。Electron 会话文件保持逐路径队列、原子发布和会话删除标记。

检索发现 VCP 常驻文件也有同构私有元数据，随本批扩展收口：

- 历史的 `__vcpRuntimeBackend` 整块忽略，下一次普通写入剥离；消息顺序保存在明确的业务 `sequence` 字段，清空重试仅限当前所有者的 64 项内存。旧文件首次读取按消息数量建立起始顺序，旧私有块内的清空回执退出。停止仅为首次接管历史而生成备份。
- 表情包索引的 `__vcpEmoticonsBackend` 同样忽略，目录来源摘要保存为 `source` 业务字段。真正旧 URL 索引转为相对路径时仍保留一次原字节备份；普通扫描沿原字节冲突检查和取消边界发布。
- 文件外传权限读取复用 VCP 设置文件队列，恢复期间等待同一作用域；请求记录与技能文本按实际文件大小分配读取缓冲，读取中增长、截短或修改返回可重试错误。

实际回归还发现初始化未完成便退出时，归档服务会先被关闭，令已受理 RPC 的装配失败。关闭顺序调整为先等待装配结束，再关闭归档服务并继续排空其他所有者。

现余三个生产 `proper-lockfile` 实现，均在 `repository-archive`：文件恢复、快照租约与导入暂存；随恢复降维继续清理。导出、私有资产路径交付、恢复界面、工具下架与依赖方向仍在施工，整体目标尚未完成。

本批相关验证：后台 10 个文件累计 82 项通过；Electron 6 个文件／55 项通过。前端与 Electron 类型检查、Vite 生产构建、平台隔离检查通过。静态检查通过，仅有三个沿用的 Promise 集合展开提示。日志位于 `.tmp/backend-demolition/` 的 `entity-*`、`owner-read-*`、`channel-queue-*`、`host-queue-*` 与 `task-record-reader-*`。真实窗口走查尚待后续整体收口。


### 2026-11-11：冻结导出、任务输入所有权与轻量发布

完整会话与分支预览统一使用有界冻结产物：每个服务最多 8 项／128 MiB，单项 64 MiB，保留 10 分钟。完整会话保存契约直接改为预览身份、摘要及目标路径；分支删除独立 handoff 身份，预览和保存两侧都退出额外来源快照复算。来源会话、Agent 或渠道／模型显示名变化后，已生成预览继续按原字节保存。窗口选项变化或关闭会释放预览，已受理任务持有至结束。

增加明确的任务输入占用钩子 `reserveRequest`，由任务受理分配的真实 taskId 持有，在接受记录写入前执行，写入失败立即释放；关闭中断、调用前取消、执行返回及物理调用排空均释放。原 `summarizeRequest` 只返回描述信息。受理失败和取消回归均使用同一预览、新操作身份成功重试，原操作的持久回执继续独立重放。

会话、分支、批量会话 ZIP、快捷操作和全部 Agent 导出退出 `FileReplacementJournals`。共享生成文件发布器使用 `.aiohub-export-<uuid>.tmp` 同目录暂存，检查目录和目标版本后原子 rename；异常和取消清理暂存，保留旧目标。Agent 文件夹同样先在相邻目录写完后发布，批量配置继续返回已保存路径及部分失败。新增目录及文件采用目录默认权限。文件工具和真实配置恢复的元数据保护日志继续保留。

旧窗口导出管理实现及三层转发暴露已删除。有效来源名称、角色筛选、管道消息与附件替换回归迁至共享排版测试，后台回归覆盖冻结字节、接受重试、调用前取消、实际暂存取消和发布失败。旧导出的重型恢复状态机断言随实现退出；对应架构文档已更新。

整体目标继续进行，后续为私有资产本机路径交付、恢复降维及剩余三处文件锁、工具下架和后台依赖方向清零。

本批验证：后台整合回归 6 个文件／61 项、导出发布与输入生命周期 2 个文件／15 项通过，任务运行时回归通过，共享排版与窗口调用 3 个文件／14 项通过；前端与 Electron 类型检查、Vite 生产构建、平台隔离和改动文件 ESLint 通过。真实窗口导出交互留在最终宿主验收中一并走查。
