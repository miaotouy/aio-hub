# Sub-Agent 与后台任务系统

> 状态：后台调度、任务中心、Companion 投影、历史迁移、基线补全与备份恢复已接线，旧 Renderer 执行及持久化所有者已移除。实现基线：2026-11-19。
> 关联模块：`src/backend/sub-agents`、`src/backend/chat`、`src/background-runtime`、`src/shared/runtime/sub-agents.ts`、`src/services/backend-sub-agents-client.ts`。
> 后台仓储：[共享后台子 Agent 说明](../../backend/README.md#子-agent-历史与归档)。
> 专项设计：[任务观察与介入](./docs/Plan/background-agent-observability-and-intervention.md)、[内置基线](./docs/Plan/builtin-baseline-subagent.md)、[工具审批仲裁](../../../docs/architecture/tool-approval-arbitration.md)。
> 交互方案：[子会话交互改进](./docs/Plan/subagent-interaction-redesign-2026-11-19.md)（承接 [Chat 工作区结构](../../../docs/architecture/llm-chat-ui-structure.md)；当前展示架构仍以正文为准）。
>
> 外部执行扩展已接入开发版。各下游的实测范围见[工作台实施计划](../../../docs/Plan/external-agent-workbench.md)。

## 1. 所有权与装配

Tauri、Electron 共用 Bun 中的 `SubAgentRuntime`。后台工具目录登记 `sub-agent`，生产聊天工具循环直接调用该服务。窗口负责提交人工操作和展示任务；已接受子生成由后台生成运行时持有。

```text
主聊天 ChatGenerationRuntime
  └─ 后台工具任务（保存态 Agent + 后台生成归属）
       └─ sub-agent / SubAgentRuntime
            ├─ SubAgentJournal：任务、子对话与投递状态
            └─ ChatGenerationRuntime：子生成、工具循环与审批
                 └─ SessionRepository：标准子会话消息树
```

`BackgroundRuntimeServices` 装配完整聊天能力时注册子 Agent 服务。注册入口使用延迟取得的运行时，首轮上下文发现即可取得工具元数据。退出时先停止子任务观察和受理，再由共享生成所有者结算活动生成与资源。

任务中心、派发卡片、标题栏和 Companion 通过 `backend-sub-agents-client.ts` 消费后台快照。任务受理、调度、审批和投递统一由后台持有；`services/background-tasks` 保留窗口与后台共用的数据契约。旧任务及续聊文件由后台迁移入口读取。

### 外部 Agent

同一个 `sub-agent` 工具可派发到已获授权的外部会话。`ExternalAgentRuntime` 持有派工回执，按关联会话、任务和原生轮次核对结果。Codex 会话由原生执行者持有。Claude Code、Antigravity 和 DSH 的受管会话由后台调度，停止与续聊按各自适配器的能力执行。`generationId` 仍专指 AIO 生成。

共享 Codex 会话的「中断后发送」等待目标原生轮次确认中断，再使用现有队列派发草稿。相同发送操作重试时复用已保存的回执。

工作台通过同一条共享 Codex 订阅接收审批、当前轮次状态和公开的回复文本增量。后台按原生轮次和消息维护临时预览，消息结束后从原生日志读取完整内容。关联已有会话时先查询当前轮次的状态和标识，时间线从关联位置开始。

Chat 的任务卡带会话关联和任务 ID，可直接打开工作台。归属明确的结算结果追加到来源分支，通知已打开的 Chat 刷新。关闭工作台后，后台继续观察。原生端独立发起的轮次和工作台手动发出的消息留在各自会话。授权与原生审批的分工见[调度设计](../../../docs/design/agent-orchestration-and-external-runtimes.md)。

Antigravity 的 ACP 表单问题随当前轮挂起，Chat 任务卡显示「等待回答」，用户在工作台提交或跳过。后台按会话、当前轮和问题 ID 路由回答。停止轮次会取消待回答项，轮次结束后提交的回答会返回已失效。

Claude Code 与 Antigravity 通过 ACP 发到工作台的权限请求使用同一份下游审批策略，默认逐项确认。模型审核沿用已配置的审批模型渠道，下游放行条件和阈值由工作台设置保存。

## 2. 数据与恢复

| 标识             | 用途                                                |
| ---------------- | --------------------------------------------------- |
| `taskId`         | 一次派发任务的观察与控制身份                        |
| `conversationId` | 可继续使用的子对话句柄，绑定目标 Agent 与标准子会话 |
| `childSessionId` | 子会话消息树与生成队列所在会话                      |
| `generationId`   | 实际执行该任务的后台聊天生成                        |
| `parentTaskId`   | 多层派发关系，由父生成所属任务推导                  |

任务及子对话分别保存在会话 SQLite 的 `sub_agent_tasks`、`sub_agent_conversations`。首次创建子会话与接受任务共用事务；生成使用确定的操作身份，回执丢失后可按操作关联找回。每次任务快照变化递增 `seq`。

子对话绑定保留首次派发的父会话、父任务和创建标题。会话目录随索引投影这些字段及最新任务；派发提交后通知桌面窗口刷新目录。左栏用归属关系显示会话树，状态提示仍取活动任务。完整子会话通过主区只读查看，任务操作在右栏标签处理。

### 2.1 子会话导航

> 以下为当前行为。常规侧栏与 Mini 列表打开时定位到当前层级的目标见[交互方案 §2.3](./docs/Plan/subagent-interaction-redesign-2026-11-19.md)；[共享顶层会话工作区](../../../docs/Plan/chat-session-workspace.md#子会话共享顶层工作区)仍在设计中。

- 点击子会话时，主区保留根会话，右栏定位所选子会话的最新任务。父会话已删除或没有归属时，子会话显示在顶层。
- 同一父会话下优先显示运行中的子会话，其余按最近活动排序；较长列表按组展开。搜索命中子会话时保留祖先路径，退出搜索恢复原展开状态。
- 子会话标题以首次派发为默认值，手动改名后显示新名；Agent 改名不改变既有标题。收藏、重命名、删除只作用于当前行。清理空会话跳过子会话，批量管理可按主、子会话筛选。

### 2.2 任务状态与恢复

任务使用 `BackgroundTaskSnapshot` 的数据结构，并增加 `generationId` 和任务首行预览 `requestPreview`。状态从共享生成投影：

```text
queued → running ↔ awaiting_approval
           └─ completed / failed / cancelled / interrupted
```

- `currentOperation` 从该生成所属的活动工具任务派生；摘要使用工具目录展示名。近期活动保留最近 8 条状态变化。
- 终态保留结果摘要或可行动错误，清除当前操作与审批关注标记。
- 重启先恢复共享生成，再关联任务。未完成生成按生成仓储的恢复结果结算；生成已完成、任务结算尚未落盘时，重新取得完成结果。
- 完成后待投递记录持续保存，启动及后续读取会尝试投递。父会话删除时记录为投递目标不可用，任务结果继续可查。
- 仓储整体导出使用 SQLite 备份，导出前把已结算审批审计写入任务快照；恢复到独立数据目录后仍可读取来源、证据、风险、置信度、原因与时间。
- 导入事务在生成记录恢复后接入任务和续聊关系。完整恢复中断本地活动任务并替换续聊索引，保留本地任务身份与回执；合并恢复只接入实际导入的子会话，保留本地任务及其父会话。缺少两张领域表的旧备份可继续导入，身份冲突或损坏记录使本次导入回滚。
- 恢复递增任务序号并更换内部 epoch。生成受理与投影、指导追加和结果投递校验该版本；指导检查与消息写入、结果追加与投递结算分别共用事务。窗口收到过期指导错误后可显式重试原操作。
- 活动推理在恢复时中断；已有完成／取消／失败的生成结果补齐任务终态。待投递结果仅在父会话也被恢复时继续补发。固定结果消息身份去重，恢复版本对应独立投递回执，父会话回滚后仍能补发一次。导入完成主动协调后台资源及投递。

## 3. 模型、身份与派发深度

`SubAgentConfig` 定义在 `src/shared/agents/types.ts`：

- `enabled` 控制是否允许被调用；默认关闭。
- `modelBindingMode`：`inherit_caller` 继承父请求的逻辑 Profile/Model；`prefer_self` 使用目标自身保存绑定。
- `maxDelegationDepth` 默认 1，目标配置限制在 1～3。
- `isBuiltinBaseline` 用于基线标识；`onlySubVisible` 控制主聊天 Agent 列表可见性。

调用身份来自已接受后台工具任务。后台生成归属提供本次实际采用的逻辑模型、派发深度、父会话和父任务关系。直接 Agent 工具调用使用保存态调用 Agent 的模型绑定。工具参数无法指定这些归属信息。

模型解析核心 `core/modelResolver.ts` 是纯函数，由后台保存配置与前端兼容包装共同使用。缺失、删除或禁用的绑定返回配置错误；渠道候选、虚拟渠道及回退仍由渠道管理负责。目标 Agent 版本与模型引用在子生成受理时冻结，排队期间沿用已接受快照。

Agent 可读取和控制自己创建的任务及其后代。人工操作可访问全部本地任务。自调用允许创建独立分身，由深度限制约束；当前子生成向自身车道追加指导或取消自身的循环等待会返回可行动错误。

## 4. 工具与命令契约

后台工具保留以下方法及 VCP 名称：

- `list_available_agents`：按需释出基线并列出允许被调用的 Agent。
- `ask({ agentId, message, conversationId?, mode? })`：默认 `foreground` 等待结果；`background` 在子生成受理后返回任务与会话句柄。
- `get_task_status({ taskId, activity? })`：省略 `activity` 时返回原有状态结构。内置任务的 `status` 为任务快照，外部任务的 `status` 为派发回执，有结果时同层返回 `summary`。传入 `activity` 时，同层增补 `count` 和 `activities`，条数向下取整并限制在 1–8，实际返回可用的最近活动。
- `get_task_activity({ taskId, limit? })`：兼容旧调用，返回 `taskId`、`state`、`count`、`activities`，外部任务有结果时同层返回 `summary`。默认最近 5 条，条数取整和范围与 `activity` 一致。
- `send_task_message({ taskId, message })`：内置任务等待已受理轮次结束后写入指导，供下一次 `ask` 使用。外部任务把消息排入下轮队列并返回新任务句柄。内置任务的顺序见下方 4.1。
- `cancel_task`：返回任务状态和是否发生取消，终态调用保持幂等。

`ask` 返回的 Agent 可读结果保留 `response`、Agent 身份及会话／任务句柄；工具执行信封的 `executionMetadata.backgroundTask` 提供自包含关系快照，供派发卡片降级展示。

角色将 `list_available_agents` 设为按需，同时开启名单查询和 `ask`，且名单查询按规则免审批时，原生 `ask` 可附带至多四名可派遣内置搭档的 ID、名称和简述。名单较大或需要查外部执行者时，按需加载名单。执行派工时继续核对目标是否可用。

模型工具目录按状态查询和活动查询分别判定授权。两项均授权、投递方式一致且保留原说明时，目录合并为一个带可选 `activity` 的 `get_task_status` 入口；仅授权状态查询时展示只收 `taskId` 的 `get_task_status`，仅授权活动查询时展示 `get_task_activity`。

### 4.1 同一子对话的顺序

短受理车道保护同一 `conversationId` 的追加顺序。实际推理交给共享生成队列，以 `chained` 模式沿子会话最新叶节点排队。子任务显式启动原生成，主聊天的手动排队偏好独立保留。

追加指导先占据受理车道，再等待当时已接受轮次结算，随后通过仓储幂等追加 user 消息。追加指导只写入消息，后续派发与人工续聊使用新增上下文。旧 `delivery` 参数保留兼容。

「发送并继续」通过 `subAgents.continueConversation` 提交操作 ID、来源任务、子对话、子会话和正文。后台核对绑定与任务归属，复用派发受理流程解析目标 Agent 和模型，沿最新上下文创建新任务。回执含新任务 ID 与是否排队，重试复用操作 ID。人工任务保留父级关系，结果在子会话中查看。派发与追问均使用 `user` 输入角色，`metadata.origin` 记录实际发起人，主 Agent 派遣与人工追问分别署名。

### 4.2 取消、审批与结果投递

前台工具调用的取消传递给所属子生成；后台任务在接受后独立持有生命周期。后台取消复用共享生成取消与资源回收。

子生成的规则、JEV、LLM 和人工审批复用后台工具审批服务。任务投影展示审批等待与当前工具，人工决定通过公共工具审批命令处理，随后继续原生成。

后台终态通过确定的节点和操作身份，向持久父会话追加 `system_event` 消息。新派发的后台任务保留派单时的父消息节点。投递等待父会话活动生成释放，沿该节点的单一后续路径追加；后续路径再次分叉时挂在分叉点。原派单节点已删除时，结果留在任务中心。旧任务缺少派单位置时只向单线父会话补发。窗口加载状态不影响落盘。回执不确定或重启后重放同一投递操作，避免重复通知。

### 4.3 人工操作 RPC

`src/shared/runtime/sub-agents.ts` 定义客户端与公共方法：

- `subAgents.ensureBaseline`（按需释出内置基线）
- `subAgents.listTasks`
- `subAgents.taskHistory`（可按 `childSessionId` 分页）
- `subAgents.getTask`
- `subAgents.clearTaskResult`
- `subAgents.getApprovals`（仅投影该子生成的工具审批及审计）
- `subAgents.cancelTask`
- `subAgents.sendMessage`（仅补充下轮要求）
- `subAgents.continueConversation`（受理下一轮生成）

两种宿主使用同一 DTO 和后台分派；Agent 方法的访问约束在后台工具入口执行。

## 5. 内置基线

后台 `SubAgentBaseline` 静态装配随包的 `public/agent-presets/builtin-subagent/config.json`。`list_available_agents` 和 `ask` 按需检查稳定 ID `builtin-subagent`，缺失时保存完整实体。并发触发共享释出 Promise；实体已有的编辑和禁用状态保持有效；删除后下次需要时重新释出。

基线采用 emoji 图标和调用方模型继承。显式配置调用方模型继承的 Agent 可保存空逻辑绑定，禁用该 Agent 时仍可保存；主聊天执行与自身模型模式在运行前校验可用模型。基线与其他 Agent 一样由后台 Agent 仓储保存，用户可正常编辑。管理面板调用 `subAgents.ensureBaseline` 后刷新保存态列表；错误由操作界面呈现。后台内部 `AgentRepository.materializeMissing` 对已有实体保持原样，删除后重释出时保留旧回执并递增版本，普通保存继续执行版本校验。Token 参数随母版释出。

## 6. 伴生视图的展示约束

`CompanionSessionPanel` 接收明确的来源主会话、子会话与任务身份，多个实例分别保留阅读位置：

- `ChatSidePane` 在组件树内直接承载子会话标签；`CompanionSessionHost` 只按当前窗口目标显示显式 PiP。内容通过 `useCompanionSessionContent` 复用读取与订阅。
- 功能区按实际工作区宽度调宽，为聊天列保留 480px；窄窗在工作区内覆盖显示。浮动显示与停靠操作移交同一描述及阅读位置，原内容实例随呈现位置释放。
- `useChatPanelActions` 统一承接标题栏、派遣卡片和任务中心。标签按来源主会话分组，以子会话身份去重，任务 ID 作为独立定位保存；指定任务通过关联生成的 `nodeIds` 选择对应消息路径。
- 消息继续复用 `MessageList` 的只读属性、菜单约束与工具结果展开。关闭内容释放该视图订阅，后台任务继续由共享运行时管理。
- 工作区分离与回收通过上游 `WORKSPACE_UI` 状态保持标签集合与激活视图；PiP 目标窗口关闭后移回上游浮动宿主。
- 标签按子会话分页切换历史任务。结果按该次生成的最终回复节点解析附件与工作区文件。审批区与任务中心共用 `SubAgentApprovals`，操作提交到实际的工具任务。当前路径存在同任务的终态派发卡时，主聊天合并重复完成提示，保留原始投递消息。
- `useCompanionReply` 按子会话维护发送状态。草稿复用 Chat 输入存储的独立键，分离窗口经主窗口读写。发送受理后只清除对应草稿，阅读位置与新任务入口独立。

### 6.1 窗口投影与控制

`SubAgentTaskProjection` 只缓存后台快照。订阅共享一个轮询，最后一个订阅释放时停止轮询；重新打开视图可从后台恢复。翻页记录缓存在当前窗口，当前详情、消息卡片和 Companion 按订阅声明的任务 ID 补读。快照按 `seq` 合并，命令回执优先于迟到列表。连接失败保留最近内容，任务中心提供错误提示和重试。

取消和追加指导直接调用共享后台。窗口中的不确定指导请求重试复用同一操作身份；成功后新的指导使用新身份。审批详情按子任务查询后台工具审批，用户决定提交给实际工具任务；仲裁等待、升级人工及结算历史均来自后台记录。

Companion 使用 `refreshObservedSession` 按会话 ID 读取后台并附着共享生成观察器。首次加载建立持久内容基线，后续版本通过只读投影就地更新，保留对象、未保存编辑与窗口阅读分支；位于末尾时跟随同一路径的新后继。主聊天选中态保持原样，分离组件沿同一入口读取，无须向主窗口请求子会话详情。显式打开子会话会按 ID 补载尚未进入本窗口索引的后台会话。

## 7. 历史文件迁移

会话仓储初始化时在旧会话内容之后迁移 `sub-agent/conversations.json` 与 `background-tasks/tasks.json`。现存文件先备份到 `sub-agent/legacy-backups/`，任务、句柄与一次迁移标记共用事务；原文件保留，已有后台记录优先。备份失败时等待权限或目录修复后重启重试；损坏数据与缺失子会话进入会话仓储诊断，原文可用于人工恢复。

迁入任务使用独立的历史记录类型。旧终态保留结果、错误、身份和审批；活动状态统一转为中断，递增一次序号并清除当前操作及待审批。运行时只观察这些保存态记录，追加指导和续聊由显式人工操作或新的 Agent 调用驱动。有效快照可补回被旧索引裁剪的子对话关系；续聊仍校验目标 Agent 与派发归属。仅剩索引、缺少派发记录的历史关系保留供人工读取，Agent 续聊返回归属错误。任务详情合并历史审批和当前后台结算。

## 8. 后续交接

1. 完善终态任务归档及保留策略。
