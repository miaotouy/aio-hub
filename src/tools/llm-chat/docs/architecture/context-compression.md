# LLM Chat：上下文压缩

上下文压缩将较早的消息概括为摘要节点。原始消息保留在会话树中，后续模型请求沿摘要构建上下文；消息区以半透明遮罩显示被摘要覆盖的历史。

## 1. 执行与界面分工

- 共享算法位于 [`backend/chat/execution/context-compressor.ts`](../../../../backend/chat/execution/context-compressor.ts)，负责触发判断、范围选取、摘要材料、Token 统计及树变换。
- [`ChatMaintenanceRuntime`](../../../../backend/chat/maintenance-runtime.ts) 装配保存态 Agent、模型、附件、Token 与持久化端口，执行自动压缩，并为手动任务提供受管作用域。
- [`ChatCompressionRuntime`](../../../../backend/chat/compression-runtime.ts) 受理手动命令。操作身份、进度与终态保存在会话 SQLite 仓储，成功摘要与完成回执通过同一事务提交。
- 窗口的 [`backendCompressionManager`](../../stores/session/backendCompressionManager.ts) 负责命令提交、观察、显式取消和安全投影。[`useContextCompressor`](../../composables/features/useContextCompressor.ts) 仅为工具栏和消息菜单提供手动操作入口。
- [`agent-compaction-runtime.ts`](../../../../backend/chat/agent-compaction-runtime.ts) 接收 Agent 的现成交接，或复用当前组装请求生成内部交接；[`chat-orchestrator.ts`](../../../../backend/chat/execution/chat-orchestrator.ts) 在工具结算后提交、重建原生回放并续跑。树插入与原有压缩器共用 `compression-checkpoint.ts`，有效历史通过 `effectiveChatHistory()` 统一投影。

### 1.1 手动命令

`chat.submitCompression` 接收操作身份、会话 ID、保存版本、Agent 身份、窗口阅读路径，以及可选的“压缩到此处”边界。窗口先排空该会话保存队列，再提交命令。后台从仓储读取材料与配置；相同操作身份可恢复同一回执。

`chat.listCompressions` 指定会话时返回该会话任务历史；省略会话时返回各会话最新手动任务及当前后台的自动压缩快照。自动压缩的执行归属沿生成任务管理，展示快照保留在后台内存中。

`chat.cancelCompression` 按任务身份取消。窗口刷新、会话重载或关闭观察只释放本地等待和投影；后台任务继续执行。新窗口读取任务快照后恢复进度。应用退出时后台停止，重启后未完成的持久手动任务标记为中断，用户可重新发起。

### 1.2 投影与并发编辑

完成后，窗口读取已接受会话，通过仓储适配器的 `applyRuntimeSession` 更新消息树。投影前复检本地基线和对象身份；窗口已有新编辑时保留编辑，并提示先保存或导出后重新加载。相同任务在同一详情对象上只结算一次。

后台保存摘要时复检源消息和保存版本。压缩期间新受理的问题先落盘，摘要发布后衔接新增子节点；等待生成重新读取已接受树与摘要路径后继续。

## 2. 触发和范围

配置位于 Agent 的 `parameters.contextCompression`，编辑入口为 [`ContextCompressionConfigPanel.vue`](../../../agent-manager/components/parameters/ContextCompressionConfigPanel.vue)。

### 2.1 自动与手动触发

以下阈值与保护区说明适用于工具栏、消息菜单及原有维护路径。AIO 持有的工具循环及 VCP 托管流使用 §2.4 的回合内交接。

- `enabled` 控制该 Agent 的压缩功能。
- `autoTrigger` 默认开启。后台生成链在发送准备和回复完成后的维护阶段检查自动压缩。
- `triggerMode` 支持 `token`、`count` 和 `both`；`both` 使用 OR 关系。
- Token 阈值单位由 `tokenThresholdMode` 选择：`absolute` 使用 `tokenThreshold`（默认 80000）；`percentage` 使用 `tokenThresholdPercent`（默认 80，范围 1–100），按当前模型上限与 Agent 自定义上限中的较小值换算。两者都未知时，基数使用 32,000 Token。旧配置继续使用固定 Token 数，切换单位分别保留输入值。
- 数量阈值 `countThreshold` 默认为 50；维护路径的所有自动模式先满足 `minHistoryCount`（默认 15）。
- Token 阈值按截断前上下文判断，管线统计包含已节省的 Token；限制后的计数保持低位时仍可触发压缩。
- 工具栏手动压缩跳过自动阈值，仍遵守启用状态与保护区。消息菜单“压缩到此处”以选中消息为显式边界。
- 运行中的同会话压缩由后台协调，窗口重复点击合并等待。同一操作丢失受理响应时，窗口按操作身份查询回执。

### 2.2 模型和提示词

默认复用当前 Agent 的模型，也可通过 `modelBinding` 指定压缩模型。摘要生成和摘要 Token 统计使用同一模型绑定。

- `summaryPrompt` 用于首次压缩，支持 `{context}`。
- `continueSummaryPrompt` 用于连续压缩，支持 `{previous_summary}` 和 `{context}`。
- 摘要材料包括正文、虚拟文本、附件文本与已保存转写。连续压缩使用当前路径最近的有效摘要作为前情材料。
- 工具栏动态压缩开关保存到 Agent 配置，后台下一次作用域读取保存态配置。

### 2.3 计数与树变换

- `countUnit` 支持按消息条数或用户回合计数，默认为消息条数。
- 用户回合从用户消息开始，包含后续助手回复和工具结果，直到下一条用户消息。原生工具调用与 VCP 拆分回复采用相同分组；旧压缩后开头的助手／工具片段单独成组。
- `protectRecentCount` 默认保留最近 10 个单位；`compressCount` 默认每次压缩最早的 20 个可见单位。范围排除 system 消息、摘要节点和已被摘要覆盖的节点。
- 用户回合模式的数量触发、最小历史数量、保护区和压缩量均按回合计算；Token 阈值保持 Token 计数。
- 两种方式的数量设置分别记入 `countsByUnit`，切换时恢复相应设置。
- 摘要生成与统计完成后插入完整节点，调整父子关系并保存。连续压缩将原摘要一并纳入遮罩，后续请求使用最新摘要。

### 2.4 Agent 回合内交接

按工具循环归属处理。AIO 持有的 `local_native`、`local_text` 和 `vcp_mixed` 中的 AIO 原生调用，在本地轮次边界压缩并继续。VCP 托管的循环沿用 VCPChat 的预约、中止、保存、摘要和新请求接续流程，由 AIO 完成压缩。

AIO 工具循环开启工具调用和上下文压缩后，从首轮稳定声明 `context_compact(handoff)`。原生名称为 `context_compact`；本地文本协议使用 `tool_name: chat-runtime`、`command: context_compact` 和完整 `handoff`，正文含协议字面量时使用既有 ESCAPE 围栏。方法只在当前生成中执行，目录预览与声明使用同一份定义。

Agent 可在阶段完成时独占调用，提交目标、范围、最新修正、已完成工作、当前进度、下一步及资源引用。混批中的业务工具继续执行，压缩结果要求独占重试。成功摘要覆盖到控制调用及结果，并继承以前摘要的隐藏集合；最近真实用户要求原文附在交接后。成功结果与摘要由生成所有者一起保存，新回复挂在摘要下面，原始调用留在树中。

`autoTrigger: false` 保留主动工具。开启自动触发时，发送前按完整上下文计量，包含注入、附件、工具声明与历史中的原生协议交换。Token 触发值与维护路径共用 `resolveCompressionTokenThreshold()`，百分比按有效上下文预算换算；生成交接时预留输出额度，阈值最多取可用输入容量。固定 Token 配置继续保留原有 85% 容量保护线，并在配置阈值更低时提前交接。AIO 提供主动工具时，软提醒取实际触发值和可用容量 65% 的较小值，每个压缩周期一次。`count` / `both` 同时沿用数量阈值与最小历史数量；回合内 Token 容量检查独立于最小历史数量。

VCP 流内使用最近一轮输入／输出 Usage 与其后新增正文估算容量，达到发送准备阶段算出的同一 Token 触发值时，通过既有交接接口预约，在完整工具批次边界中止。中止确认、旧流结束、保存排空后，强制生成一次摘要再续跑；已受理用户插话优先。这条路径适用于文本托管、混合模式中的 VCP 续轮及只使用上游工具的请求，独立于界面拆分显示。每个新请求重新观察容量，可在持续任务中再次压缩。中止失败时继续旧响应；非流式沿发送前和回复完成后的压缩检查处理。

内部交接保留已组装消息、原生调用配对及工具声明，末尾追加交接要求，单独接收摘要正文。原生发送层显式禁用调用；经 VCP 时把既有 `[[VCPToolUse=Forbidden]]` 直接拼入首条 system 正文，字符串与文本块均保持原格式，VCP 消费标记后恢复原消息前缀；开头没有 system 时补入控制消息。交接为空、截断、拒绝、取消或保存失败时保留源历史。该请求使用当前模型，参与已有请求日志和 Usage 观察；配置的独立摘要模型和模板继续服务于原有维护路径。

每次发送准备最多交接一次，成功后从摘要路径加载有效历史并继续同一生成；本轮原生交换沿用历史加载路径。单批输出已超出交接请求容量，或整理后仍接近上限时，保留结果并提示手动压缩。真实缓存收益按供应商 Usage 观察。

## 3. 等待、取消与失败

消息先受理并保存，等待中的助手显示准备状态。压缩完成后，发送、续写、重新生成和工具循环刷新路径，再继续模型请求。

- “停止生成”取消当前消息的等待，保留已受理用户消息；独立手动压缩仍由后台持有。
- “取消压缩”中止对应摘要任务，等待生成沿原始上下文继续。后台隔离迟到结果，资源端继续由原作用域排空。
- 回复后的自动压缩独立收尾，其他会话可继续发送。
- 删除或恢复会话会终止旧任务所有权并隔离迟到回调；普通阅读路径切换和窗口重载保留后台任务。

`CompressionResult.failureReason` 区分以下结果：

| 原因             | 含义与反馈                                                                   |
| ---------------- | ---------------------------------------------------------------------------- |
| `not-needed`     | 功能关闭、阈值未达或可压缩历史不足；自动检查静默跳过，手动入口提示历史不足。 |
| `request-failed` | 摘要请求或保存失败；通过 `error` 传递实际原因，后台记录诊断。                 |
| `cancelled`      | 用户取消或作用域结束；保留原始上下文。                                       |

摘要模型返回空内容按请求失败处理，源历史继续保留。手动与自动任务快照、输入栏和消息列表定点压缩共用结果中的错误摘要；准备阶段失败也展示任务卡片，展开可查看详情。

## 4. 节点与展示

摘要沿用 `ChatMessageNode`，元数据包含 `isCompressionNode`、`compressedNodeIds`、`originalTokenCount` 和 `originalMessageCount`。

摘要正文保持原样存储。会话加载器在 HTML 转换后添加 `[上下文摘要]` 标识和成对 Markdown 围栏，围栏长度超过正文中的最长连续反引号，保留摘要内代码块以及角色合并后的内容边界。

- [`MessageList.vue`](../../components/message/MessageList.vue) 根据当前路径汇总被遮罩的节点，并提供“压缩到此处”。
- [`ChatMessage.vue`](../../components/message/ChatMessage.vue) 通过 `isCompressed` 呈现历史遮罩。
- [`CompressionMessage.vue`](../../components/message/CompressionMessage.vue) 展示摘要和统计，默认折叠，支持展开和编辑。侧栏和标题控制展开，右侧电源按钮控制是否将摘要用于上下文；只读会话也可展开查看。
- [`ContextCompressionTask.vue`](../../components/message/ContextCompressionTask.vue) 展示运行、取消或失败状态；运行时可显式取消，展开失败卡片可查看可行动的错误。

后台压缩、任务观察和取消见[后台压缩服务](../../../../backend/README.md#压缩与会话命名)。
