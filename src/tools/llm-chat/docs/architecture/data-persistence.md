# 数据持久化 (Data Persistence)

会话与智能体的权威内容由共享 Bun 后台持有，桌面宿主提供 IPC 和原生能力。前端按需读取轻量索引与完整实体，并各自保存编辑草稿和阅读状态。

## 1. 会话仓储 ([`SessionRepository`](../../../../backend/chat/repository.ts))

- **权威存储**：`{appConfigDir}/llm-chat/session-repository.sqlite`。Bun 使用内置 SQLite、WAL 和 FULL 同步；内容、派生索引、请求诊断、删除标记及操作回执在同一事务接受。列表只读取 `index_json`，按需读取完整消息树。
- **命令与版本**：`sessions.save`、`mutateTree`、`updateIndex`、`delete` 和 `refreshFile` 携带操作标识及预期版本。旧版本返回冲突并保留窗口草稿；相同命令重试取得原回执。前端适配器仅在收到该草稿自己的回执后推进版本，其他窗口的新读取保持独立。确认丢失时先重试原命令，再提交后续编辑；收藏夹单独串行并校验版本。
- **完整性与删除**：后台检查消息树连通性、父子关系和循环，计算有效消息数。删除保留 tombstone，迟到保存和历史文件扫描均沿用删除状态。`sessions.importSession` 承接用户显式导入，可恢复已删除的备份 ID，并推进版本；普通保存维持严格的删除边界。
- **阅读状态**：窗口标签对应各自的 localStorage 槽，保存当前会话、活动叶节点及记忆子分支。分支切换历史和阅读链接从共享内容中剥离；读取树时再应用当前窗口偏好。共享显示 Agent 从完整树的最新助手消息派生。
- **新会话**：待发会话沿用 `new-session-draft.json` 的稳定身份和草稿配置。首条消息提升为正式会话时等待仓储接受，再更新当前窗口选择并清理草稿恢复记录。输入草稿继续沿用专用服务。请求诊断快照改为仓储 RPC，延迟迁入旧文件；删除会话时同步清空可读记录并拒绝迟到写入，显式恢复开启新的记录基线。
- **历史迁移**：首次初始化备份原始索引及详情，读取主索引／备份／遗留临时索引、收藏夹与未收录详情；重建冗余子链接并把孤立消息接回根节点。迁移标记、内容及元数据统一提交，旧文件保留。不可读源记录为可查询问题，并复制到隔离目录；显式协调只导入新 ID，已有权威记录和删除标记优先。
- **外部编辑**：打开文件通过 `sessions.materialize` 生成 `session-exports/{id}.json`，携带该文件的保存版本。未导入的外部修改继续保留；显式重新加载调用 `refreshFile`，版本冲突时提示合并修改。搜索直接读取已接受的 SQLite 行。
- **导入导出**：会话 JSON、ZIP 备份和原始数据导出移除本地仓储版本。全配置 ZIP 通过 Bun 的 `VACUUM INTO` 获取一致快照，随后清理传输文件；恢复经后台事务导入，合并时保留本机已有 ID，覆盖时使既有编辑版本失效并保留删除及回执记录。传输目录和 SQLite 临时日志由归档入口过滤。恢复优先于历史 JSON 提取，避免旧源抢先迁入。
- **生成事件与完整输出**：活动生成保留最近 256 条流事件，终态事务释放本次事件；快照、完整输出投影与接受回执继续持久保存。终态前游标通过完整投影对账，覆盖最终正文变换。历史终态事件在仓储初始化时一次性清理；SQLite 空闲页复用及显式文件整理沿现有维护入口。
- **传输边界**：完整会话走有界 JSON RPC，宿主与 Worker 的单帧上限为 128 MiB；宿主发送前检查大小并返回可处理错误。更大的文件需先拆分会话；树编辑提交显式命令，返回已接受完整投影；生成检查点继续使用整树保存。

```text
{appConfigDir}/llm-chat/
├── session-repository.sqlite  # 权威内容、索引、回执、删除标记
├── new-session-draft.json     # 待发会话身份与配置
├── session-backups/           # 历史原文及外部导入原文
├── sessions-corrupt/          # 不可读历史详情副本
├── session-exports/           # 用户显式编辑文件
├── session-transfer/          # 配置备份的临时快照
├── sessions-index.json        # 历史迁移来源
└── sessions/                  # 历史详情迁移来源
```

## 2. 智能体仓储 ([`AgentRepository`](../../../../backend/agents/repository.ts))

- Bun 持有 `agent-manager/repository/` 内的权威配置、索引投影与操作回执；编辑器保存、删除和显式文件刷新均携带操作标识和预期版本。列表返回不可读实体与投影问题。
- `agent-manager/agents/{agentId}/agent.json` 及历史索引作为迁移来源保留。私有头像和 `assets/` 保持原有 Agent 目录；迁移备份源文件并补齐旧目录资产。旧头像协议继续解析到迁移后的路径。
- 前端 `useAgentStorage` 调用仓储 RPC，配置草稿各自持有版本。工具准入按已保存 Agent 解析权限，接受后冻结本次配置。
- Agent 私有资产结构详见 [`agent-assets.md`](./agent-assets.md)。

## 3. 多会话架构与子管理器 (Multi-Session Sub-Managers)

窗口持有当前会话、输入草稿和阅读路径；Bun 持有已受理的生成。以「发送后切到另一个会话」为例：

1. 窗口的 [sessionGenerationManager](../../stores/session/sessionGenerationManager.ts) 捕获目标会话、角色和分支，提交生成命令。后台接受后，窗口按本次发送快照清理草稿。
2. [ChatGenerationRuntime](../../../../backend/chat/generation-runtime.ts) 受理生成、调度队列；[工具循环](../../../../backend/chat/tool-cycle-runtime.ts) 使用这次生成的归属处理调用和审批，消息树与进度通过后台仓储保存。
3. 切换页面只改变窗口观察的会话；回到原会话后可重读后台状态。用户点「停止」由[窗口运行态管理器](../../stores/session/sessionRuntimeManager.ts)路由到对应生成。窗口重连、应用重启和主动取消是不同的生命周期，详见[发送与观察流程](../../ARCHITECTURE.md#5-数据流发送一条新消息)。

## 4. 请求记录与采集设置

- **采集配置**：Bun 的 `RequestSnapshotSettingsRepository` 持有 `llm-chat/request-snapshot-settings.json`，通过 `snapshotSettings.read`／`snapshotSettings.save` 提供请求记录与文本预览开关。两项默认开启，已保存的选择继续生效。缺失字段采用默认值，读取过程保持原文件；首次接受保存前备份完整旧字节，保留未知兼容字段。损坏文件保留原样并返回可处理错误。
- **保存与投影**：保存携带预期修订与操作身份，串行校验并原子发布；重复命令返回原回执，旧修订提示重新加载。`request-snapshot-settings://changed` 由两种宿主广播。分析器先订阅再读取，干净投影跟随已保存配置；未保存编辑和待确认命令保留原修订。保存错误在设置面板内展示，可重试原命令或重新加载。
- **正式执行**：生产单节点执行从同一后台仓储读取采集设置；窗口草稿在保存接受后才进入新请求。关闭记录时跳过新的诊断采集，已保存的会话记录继续由 Session 仓储管理。
- **备份与恢复**：采集设置加入通用配置文件归档作用域，导入期间排空文件操作并校验还原内容，恢复后广播失效通知。后台退出等待文件队列收尾。
