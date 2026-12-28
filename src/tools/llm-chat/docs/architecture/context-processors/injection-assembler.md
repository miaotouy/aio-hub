# 注入组装器 (`injection-assembler`)

源码：[`injection-assembler.ts`](../../../../../backend/chat/pipeline/processors/injection-assembler.ts)

## 基本信息

| 字段       | 值                               |
| ---------- | -------------------------------- |
| 处理器 ID  | `primary:injection-assembler`    |
| 显示名称   | 注入组装器                       |
| 默认优先级 | `400`                            |
| 默认启用   | 是                               |
| 管道位置   | 世界书之后，知识库和变量处理之前 |

## 职责

注入组装器把智能体预设消息、历史消息、深度注入、锚点注入和宏处理结果组装成最终的高层消息骨架。

它是上下文结构成形的核心阶段：前面的处理器主要修改历史消息或追加局部注入，到了这里会根据预设锚点重新排布上下文整体顺序。

## 输入

- `context.messages`：已加载并经过前置处理的历史消息。
- `context.agentConfig.presetMessages`：智能体预设消息。
- `context.agentConfig.modelId`、`context.sharedData.model`、`context.sharedData.profile`：用于模型/渠道匹配规则。
- `context.toolDelivery` 提供本轮工具条件，`context.sharedData.activatedWorldbookEntries` 提供显式世界书锚点的条目。
- `context.sharedData.anchorDefinitions`：锚点注册表，决定模板锚点是否需要渲染自身内容。
- `context.userProfile`、`context.timestamp` 等宏上下文数据。

## 输出

- 覆盖 `context.messages` 为组装后的最终消息顺序。
- 为预设和注入消息补充：
  - `sourceType`
  - `sourceId`
  - `sourceIndex`
  - `_originalContent`
  - `_timestamp`
  - `_userName`
  - `_userDisplayName`
  - `_userIcon`
  - `_name`
- 在 `context.logs` 中记录组装后的消息数。

## 关键流程

1. 根据消息启用状态、模型规则和工具条件筛选活动预设。工具条件的跳过原因进入上下文预览和实发快照。
2. 开启 AIO 工具调用后，默认在历史前展开 `{{tool_prompt}}` 和 `{{tool_context}}`。存在工具说明锚点归属，或有效预设中已有工具宏、手写 VCP 定义或请求示例时，由预设自行安排。原生投递收起文本定义和协议说明，上游自管和关闭状态收起所有 AIO 工具宏。
3. 对活动预设消息执行宏处理，结果放入 `processedContents`。
4. 按注入策略将预设消息分类为：
   - 骨架消息 `skeleton`
   - 深度注入 `depthInjections`
   - 锚点注入 `anchorInjections`
5. 通过共享预设核心 `assembleHistoryInjections()`，在同一份原始历史上计算深度与动态消息锚点边界，统一排序后插入。
6. 再围绕 `chat_history` 和其他占位锚点组装骨架、锚点前后注入和历史。关闭「会话历史」后，桌面端仅把本轮输入及续跑所需消息放在该卡的位置，并跳过世界书的 `@Depth` 条目。预设中配置的深度与动态锚点按本轮保留的消息计算位置。
7. 启用 `parameters.contextCacheOptimization.enabled` 时，自动工具说明保持 System，自动运行环境使用本轮输入附近的 User 参考数据块；Recall 处理器复用相同安全落点。目标缺失或工具结果待完成时沿用原保底路径。
8. `timeWindowMinutes` 独立控制预设时间宏窗口；先换算虚拟时间，再冻结展示时间，原始 `timestamp` 保留真实值。

## 视觉化指南的配色位置

桌面聊天仅在默认 `{{visual_guideline}}` 实际进入请求、且预设未显式放置 `{{visual_theme}}` 时自动附加配色。取值来自本次请求的窗口快照，缺少颜色时省略对应项。自动配色块放在历史及深度注入之后、手动设置的历史后锚点之前；续写时保留末尾的 Assistant 前缀。摘要组装和没有配色的请求跳过自动块。

自动块使用独立的 User 参考数据，避免渠道把动态 System 内容提到请求头部。`_preserveMessageBoundary` 保留它与用户输入的边界，`_summaryTransient` 使它跳过摘要和「最后一条用户消息前」的召回定位。手动放置的宏沿用该预设的角色和合并设置。详见[视觉化输出指南](../../../config/visualGuideline.md)。

## 深度注入语法

高级深度配置 `depthConfig` 支持：

- 单点：`5`
- 多点：`3, 10, 15`
- 循环：`10~5` 或 `10:5`
- 混合：`3, 10~5`

旧格式 `depth` 仍被兼容。

## 维护注意事项

- 显式 `type` 决定策略；旧数据按 `depth/depthConfig > anchorTarget > default` 推断。
- 锚点消息本身可能只是占位符；只有 `anchorDefinitions` 标记为模板锚点且内容不是旧固定占位文本时，才渲染骨架消息自身内容。
- `sourceIndex` 基于完整预设列表计算，不能只用活动列表，否则预览和定位会错位。
- 宏处理只针对活动预设消息执行，但分类要使用完整预设列表，才能保留禁用消息对锚点位置的影响。

## 动态消息锚点与边界

桌面与移动共用 `packages/agent-preset-core/src/injection-anchors.ts`：

| 目标             | 匹配                            |
| ---------------- | ------------------------------- |
| `last_user`      | 最后一条原始 User 历史消息      |
| `last_assistant` | 最后一条原始 Assistant 历史消息 |
| `last_message`   | 最后一条有效历史消息，包含 Tool |

- 仅 `sourceType: session_history` 参与目标查找；待发送预览输入以该来源加入，因此与发送后的节点使用同一规则。
- `session-loader` 保留 `_historyRole`。转为 User 展示的工具结果仍按 Tool 定位，其他注入同角色消息保持独立。
- 所有深度点基于插入前的历史长度计算。多个深度钳制到头部时也共享同一边界；动态与深度注入统一按 `order` 升序、预设原顺序排列。
- 原生工具循环每次续轮都从当前分支加载已完成的调用与结果，参与深度和动态锚点定位。兼容的原生调用与结果合为一个受保护历史槽位，发送时在该位置展开；深度 `0` 和 `last_message` 后置注入跟随最新结果，时间宏按本次请求重新展开。前缀可复用到注入实际落点之前；System 头部合并和 Provider 指令抽取仍会影响最终位置。
- Assistant 及后续连续 Tool 构成完整区段。落在区段内的 before 动态注入前移到调用前；after 动态注入和深度注入后移到结果后。无结果或并行结果尚未齐全的调用，尾部注入跳过；结果身份通过 `toolCall` / `toolCalls` 与 `toolCallsRequested` 对应。
- 缺失目标跳过；`context.logs` 提供带预设名称的说明，`sharedData.historyInjectionDiagnostics` 保留 `sourceId`、`target`、`reason` 与调整前后边界。原因包括 `target_missing`、`tool_chain_relocated`、`tool_results_pending`。
- `AnchorDefinition.kind` 区分结构占位符、动态消息目标和来源锚点。编辑器只自动补齐结构占位符。作者可添加或删除工具说明与世界书来源锚点。来源落位及模板约定见[预设消息设计](../../../../../../docs/Plan/agent-preset-conditional-messages.md)。

该处理器输出组装阶段的位置。后置 System 头部合并、连续角色合并及 Provider 顶层指令抽取仍按现有配置执行，最终物理位置以发送前预览及协议投影为准。
