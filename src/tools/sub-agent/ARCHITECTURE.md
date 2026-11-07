# Sub-Agent 与后台任务系统

> 状态：后台调度、任务中心与 Companion 投影已接线。最后更新：2026-11-08。
> 关联模块：`src/backend/sub-agents`、`src/backend/chat`、`src/background-runtime`、`src/shared/runtime/sub-agents.ts`、`src/services/backend-sub-agents-client.ts`。
> 总体施工：[聊天、Agent 与工具运行时重构](../../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md)。
> 专项设计：[伴生分栏](./docs/Plan/chat-companion-dock-slot.md)、[任务观察与介入](./docs/Plan/background-agent-observability-and-intervention.md)、[内置基线](./docs/Plan/builtin-baseline-subagent.md)、[工具审批仲裁](../../../docs/architecture/tool-approval-arbitration.md)。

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

任务中心、派发卡片、标题栏和 Companion 通过 `backend-sub-agents-client.ts` 消费后台快照。原 `sub-agent.registry.ts`、前端 `BackgroundTaskRegistry`、结果队列与审批桥保留为旧数据迁移和执行链清理来源，后续工作见第 7 节。

## 2. 数据与恢复

| 标识 | 用途 |
| --- | --- |
| `taskId` | 一次派发任务的观察与控制身份 |
| `conversationId` | 可继续使用的子对话句柄，绑定目标 Agent 与标准子会话 |
| `childSessionId` | 子会话消息树与生成队列所在会话 |
| `generationId` | 实际执行该任务的后台聊天生成 |
| `parentTaskId` | 多层派发关系，由父生成所属任务推导 |

任务及子对话分别保存在会话 SQLite 的 `sub_agent_tasks`、`sub_agent_conversations`。首次创建子会话与接受任务共用事务；生成使用确定的操作身份，回执丢失后可按操作关联找回。每次任务快照变化递增 `seq`。

任务使用 `BackgroundTaskSnapshot` 的数据结构，并增加 `generationId`。状态从共享生成投影：

```text
queued → running ↔ awaiting_approval
           └─ completed / failed / cancelled / interrupted
```

- `currentOperation` 从该生成所属的活动工具任务派生；摘要使用工具目录展示名。近期活动保留最近 8 条状态变化。
- 终态保留结果摘要或可行动错误，清除当前操作与审批关注标记。
- 重启先恢复共享生成，再关联任务。未完成生成按生成仓储的恢复结果结算；生成已完成、任务结算尚未落盘时，重新取得完成结果。
- 完成后待投递记录持续保存，启动及后续读取会尝试投递。父会话删除时记录为投递目标不可用，任务结果继续可查。
- 仓储整体导出使用 SQLite 备份，因此包含新增领域表。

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
- `get_task_status`：返回 `status` 信封中的任务状态。
- `get_task_activity`：返回活动及数量，默认最近 5 条、最多 8 条。
- `send_task_message`：追加指导。
- `cancel_task`：返回任务状态和是否发生取消，终态调用保持幂等。

`ask` 返回的 Agent 可读结果保留 `response`、Agent 身份及会话／任务句柄；工具执行信封的 `executionMetadata.backgroundTask` 提供自包含关系快照，供派发卡片降级展示。

### 4.1 同一子对话的顺序

短受理车道保护同一 `conversationId` 的追加顺序。实际推理交给共享生成队列，以 `chained` 模式沿子会话最新叶节点排队。子任务显式启动原生成，主聊天的手动排队偏好独立保留。

追加指导先占据受理车道，再等待当时已接受轮次结算，随后通过仓储幂等追加 user 消息。后来的 `ask` 排在该指导之后。追加指导本身只写消息，下一次 `ask` 使用新增上下文。旧 `delivery` 参数保留兼容。

### 4.2 取消、审批与结果投递

前台工具调用的取消传递给所属子生成；后台任务在接受后独立持有生命周期。后台取消复用共享生成取消与资源回收。

子生成的规则、JEV、LLM 和人工审批复用后台工具审批服务。任务投影展示审批等待与当前工具，人工决定通过公共工具审批命令处理，随后继续原生成。

后台终态通过确定的节点和操作身份，向持久父会话追加 `system_event` 消息。投递等待父会话活动生成释放，窗口加载状态不影响落盘。回执不确定或重启后重放同一投递操作，避免重复通知。

### 4.3 人工操作 RPC

`src/shared/runtime/sub-agents.ts` 定义客户端与五个公共方法：

- `subAgents.listTasks`
- `subAgents.getTask`
- `subAgents.getApprovals`（仅投影该子生成的工具审批及审计）
- `subAgents.cancelTask`
- `subAgents.sendMessage`（携带操作身份）

两种宿主使用同一 DTO 和后台分派；Agent 方法的访问约束在后台工具入口执行。

## 5. 内置基线

后台 `SubAgentBaseline` 静态装配随包的 `public/agent-presets/builtin-subagent/config.json`。`list_available_agents` 和 `ask` 按需检查稳定 ID `builtin-subagent`，缺失时保存完整实体。并发触发共享释出 Promise；实体已有的编辑和禁用状态保持有效；删除后下次需要时重新释出。

基线采用 emoji 图标和调用方模型继承。显式配置调用方模型继承的 Agent 可保存空逻辑绑定，禁用该 Agent 时仍可保存；主聊天执行与自身模型模式在运行前校验可用模型。基线与其他 Agent 一样由后台 Agent 仓储保存，用户可正常编辑。

## 6. 伴生视图的展示约束

现有展示交互继续保留，各窗口直接观察共享后台：

- `ChatArea.vue` 提供 `#chat-companion-dock-slot`，`CompanionSessionSheet.vue` 自行 Teleport。
- 工作区至少 840px 时在 360px～720px 偏好范围内调宽，为主聊天列保留 480px；空间不足回退画中画，恢复后沿用保存偏好。
- 消息列表与历史滚动容器在刷新详情时保持稳定。派发卡片的关系快照只用于降级展示，实时任务以后台快照为准。
- 子会话浏览复用 `MessageList` 的只读属性、菜单约束和事件边界。保留工具参数及结果展开，树编辑与发送由显式操作入口处理。

### 6.1 窗口投影与控制

`SubAgentTaskProjection` 只缓存后台快照。订阅共享一个轮询，最后一个订阅释放时停止轮询；重新打开视图可从后台恢复。快照按 `seq` 合并，命令回执优先于迟到列表。连接失败保留最近内容，任务中心提供错误提示和重试。

取消和追加指导直接调用共享后台。窗口中的不确定指导请求重试复用同一操作身份；成功后新的指导使用新身份。审批详情按子任务查询后台工具审批，用户决定提交给实际工具任务；仲裁等待、升级人工及结算历史均来自后台记录。

Companion 使用 `refreshObservedSession` 按会话 ID 读取后台并附着共享生成观察器。首次加载建立持久内容基线，后续版本通过只读投影就地更新，保留对象、未保存编辑与窗口阅读分支；位于末尾时跟随同一路径的新后继。主聊天选中态保持原样，分离组件沿同一入口读取，无须向主窗口请求子会话详情。显式打开子会话会按 ID 补载尚未进入本窗口索引的后台会话。

## 7. 后续交接

1. 备份并一次导入旧 `sub-agent/conversations.json` 与 `background-tasks/tasks.json`；新增记录以后台仓储为准，旧文件保留恢复入口。
2. 清理旧 Renderer 调度、基线释出和持久化所有者，补齐任务归档及保留策略。
