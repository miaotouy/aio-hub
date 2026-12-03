# Token 限制器 (`token-limiter`)

源码：[`token-limiter.ts`](../../../../../backend/chat/pipeline/processors/token-limiter.ts)

## 基本信息

| 字段       | 值                                         |
| ---------- | ------------------------------------------ |
| 处理器 ID  | `primary:token-limiter`                    |
| 显示名称   | Token 限制器                               |
| 默认优先级 | `600`                                      |
| 默认启用   | 是                                         |
| 管道位置   | 注入、知识库、变量处理之后，消息格式化之前 |

## 职责

Token 限制器按当前请求预算和智能体配置裁剪旧历史。预设、注入及请求指定的必需历史优先保留，原生工具声明和历史中的完整协议交换也参与预算；最终请求另有容量校验。

Agent 的上下文上限可选择“跟随模型”（`maxContextTokens: 0`）或自定义正数。实际预算由 `resolveChatInputBudget()` 取模型 `tokenLimits.contextLength` 与自定义值中的较小值；缺少正数上限时使用 32,000 Token。界面显示当前生效值，模型切换保留自定义值，并实时更新有效预算和压缩百分比的换算值。

## 输入

- `context.messages`：已完成注入和变量替换的消息列表。
- `context.agentConfig.parameters.contextManagement`：
  - `enabled`
  - `maxContextTokens`
  - `retainedCharacters`
- `context.agentConfig.modelId`：Token 计算模型。
- 注入的 `getContextTokenCalculator()`：同时计算文本与附件占用。
- 请求预算中的 `requiredHistoryIds`、原生声明及限制前处理标记；协议交换随 `context.messages` 计量。

## 输出

- 覆盖 `context.messages` 为裁剪后的消息列表。
- 在 `context.sharedData.tokenLimiterStats` 写入统计信息，供预览界面展示。
- 在 `context.logs` 中记录跳过、警告或裁剪结果。

## 裁剪策略

1. 使用任务的 Token 服务计算文本、附件及原生工具交换，再计入原生声明。本轮与旧历史交换使用同一计量路径。
2. 从 `session_history` 中剔除请求指定的必需历史；合并消息递归检查来源。
3. 先汇总预设、注入和必需历史，给其余旧历史分配剩余空间。生产请求的必需材料超出预算时返回预算错误。
4. 从最新历史向前保留完整消息。第一条放不下的原生工具交换保持整体，停止继续保留更旧消息。
5. 普通超额消息可按 `retainedCharacters` 尝试保留开头，再计算截断结果的费用。有序内容块通过共享函数裁剪；携带精确回放材料时沿用保护策略。
6. 保持剩余消息的原始顺序，记录被裁剪的回放材料与统计。

自动裁剪关闭时保持输入，由最终请求容量校验判断；请求的限制前处理通过 `beforeLimit` 协调主动压缩。

## 统计字段

`tokenLimiterStats` 包含：

- `originalHistoryCount`
- `finalHistoryCount`
- `truncatedCount`
- `presetTokens`
- `historyTokens`
- `totalTokens`
- `savedTokens`
- `savedChars`
- `originalTotalChars`

## 维护注意事项

- Token 限制必须在变量替换和知识库替换后执行，否则预算会低估。
- 处理器保留原始消息顺序，而不是把预设和历史重新分组。
- 部分截断使用共享有序内容工具，保留非正文部分并重新计费；原生工具交换和推理回放有独立保护。
- `sourceType` 对裁剪策略很关键，新增处理器插入消息时应准确设置来源类型。
