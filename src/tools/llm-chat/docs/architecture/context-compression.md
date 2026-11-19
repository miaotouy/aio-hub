# LLM Chat：上下文压缩

上下文压缩将较早的消息概括为摘要节点。原始消息保留在会话树中，后续模型请求沿摘要构建上下文；消息区以半透明遮罩显示被摘要覆盖的历史。

## 1. 执行与界面分工

- 共享算法位于 [`core/execution/contextCompressor.ts`](../../../../backend/chat/execution/context-compressor.ts)，负责触发判断、范围选取、摘要材料、Token 统计及树变换。
- [`ChatMaintenanceRuntime`](../../../../backend/chat/maintenance-runtime.ts) 装配保存态 Agent、模型、附件、Token 与持久化端口，执行自动压缩，并为手动任务提供受管作用域。
- [`ChatCompressionRuntime`](../../../../backend/chat/compression-runtime.ts) 受理手动命令。操作身份、进度与终态保存在会话 SQLite 仓储，成功摘要与完成回执通过同一事务提交。
- 窗口的 [`backendCompressionManager`](../../stores/session/backendCompressionManager.ts) 负责命令提交、观察、显式取消和安全投影。[`useContextCompressor`](../../composables/features/useContextCompressor.ts) 仅为工具栏和消息菜单提供手动操作入口。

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

- `enabled` 控制该 Agent 的压缩功能。
- `autoTrigger` 默认开启。后台生成链在发送准备和回复完成后的维护阶段检查自动压缩。
- `triggerMode` 支持 `token`、`count` 和 `both`；`both` 使用 OR 关系。
- Token 阈值 `tokenThreshold` 默认为 80000，数量阈值 `countThreshold` 默认为 50；所有自动模式先满足 `minHistoryCount`（默认 15）。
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
| `request-failed` | 摘要请求或保存失败；展示重试提示，后台记录诊断。                             |
| `cancelled`      | 用户取消或作用域结束；保留原始上下文。                                       |

## 4. 节点与展示

摘要沿用 `ChatMessageNode`，元数据包含 `isCompressionNode`、`compressedNodeIds`、`originalTokenCount` 和 `originalMessageCount`。

摘要正文保持原样存储。会话加载器在 HTML 转换后添加 `[上下文摘要]` 标识和成对 Markdown 围栏，围栏长度超过正文中的最长连续反引号，保留摘要内代码块以及角色合并后的内容边界。

- [`MessageList.vue`](../../components/message/MessageList.vue) 根据当前路径汇总被遮罩的节点，并提供“压缩到此处”。
- [`ChatMessage.vue`](../../components/message/ChatMessage.vue) 通过 `isCompressed` 呈现历史遮罩。
- [`CompressionMessage.vue`](../../components/message/CompressionMessage.vue) 展示摘要和统计，默认折叠，支持展开和编辑。侧栏和标题控制展开，右侧电源按钮控制是否将摘要用于上下文；只读会话也可展开查看。
- [`ContextCompressionTask.vue`](../../components/message/ContextCompressionTask.vue) 展示运行、取消或失败状态；运行时可显式取消，展开失败卡片可查看可行动的错误。

施工记录见[整体重构计划](../../../../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md#57-手动压缩窗口交接与统一任务观察2026-11-08)。
