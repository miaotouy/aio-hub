# 会话加载器 (`session-loader`)

源码：[`session-loader.ts`](../../../../../backend/chat/pipeline/processors/session-loader.ts)

## 基本信息

| 字段       | 值                                                         |
| ---------- | ---------------------------------------------------------- |
| 处理器 ID  | `primary:session-loader`                                   |
| 显示名称   | 会话加载器                                                 |
| 默认优先级 | `100`                                                      |
| 默认启用   | 是                                                         |
| 管道位置   | 第一阶段，负责把会话树转换为后续处理器可消费的线性消息列表 |

## 职责

会话加载器是上下文管道的入口。它从 `context.detail` 的树状会话结构中抽取当前活动分支，过滤被上下文压缩节点隐藏的历史节点，然后生成 `ProcessableMessage[]` 写回 `context.messages`。

它还负责以下早期规范化：

- 将较旧的 HTML 消息按设置转换为 Markdown，当前目标模型的 token 数减少时采用转换结果。
- 在 HTML 转换后为压缩摘要添加标识和成对 Markdown 围栏，围栏长度超过正文中的最长连续反引号，保留摘要内代码块及角色合并后的边界。
- 根据智能体工具调用设置，把 `tool` 角色转换为 `user` 角色。
- 追加待发送消息预览 `pendingInput`，让预览模式能看到尚未正式入库的用户输入。

## 输入

- `context.detail`：当前会话详情，包含 `nodes`、`activeLeafId` 和压缩节点元数据。
- `context.settings.contextOptimization`：控制 HTML 到 Markdown 的转换开关与最近保留条数。
- `context.agentConfig.toolCallConfig.convertToolRoleToUser`：控制 tool 角色是否降级为 user。
- `context.agentConfig.llmThinkRules`：共享转换器按标签名保留 `<think>` 等旧式思考块。
- `context.sharedData.pendingInput`：预览模式下的待发送文本与附件。

## 输出

- 覆盖 `context.messages`。
- 每条消息会尽量保留：
  - `role`
  - `content`：字符串或选中的有序部分
  - `reasoningArtifacts`：原生回传状态；适配器按目标协议使用
  - `sourceType: "session_history"`
  - `sourceId: node.id`
  - `_attachments`
  - `metadata`
- 在 `context.logs` 中记录加载结果或缺失 `detail` 的告警。

## 关键流程

1. 从活动叶子节点向根节点回溯，先收集启用的压缩节点所覆盖的 `compressedNodeIds`。
2. 再次回溯活动分支，跳过根节点和被压缩隐藏的节点，得到线性历史。
3. 处理 tool 角色转换，选择历史正文及工具流程所需的思考块；保留附件和可能需要回传的原生状态。
4. 对较旧且无独立 reasoning、无原生回传状态的正文调用 `shared/content-transform`。只转换混合内容中的 HTML，保留外围 Markdown、代码、公式、严格工具协议和旧思考标签；使用注入的当前目标模型 tokenizer 比较转换前后成本，减少时采用结果，计算失败时保留原文。
5. 略过筛选后的空节点。仅含回传状态的节点由目标适配器作最终投影。VCP 渠道按配置恢复各段围栏。
6. 将待发送输入追加为虚拟 `session_history` 消息。

## 维护注意事项

- 这是唯一应该从会话树批量重建 `context.messages` 的内置处理器。后续处理器默认基于它产出的线性数组进行增删改。
- HTML 转 Markdown 只处理较旧消息，最近消息保留原格式，避免破坏用户正在查看的富文本结构。
- 思考块保护依赖标签名列表；新增思考格式时，优先通过 `llmThinkRules` 配置，不要硬编码到转换逻辑。
- 工厂缓存只保存转换字符串（最多 256 项、输入输出合计 8 Mi 字符），每次构建重新判断资格和当前模型成本。后台运行时与窗口兼容装配均注入已有 token calculator。
- `_attachments` 必须保留到后续处理器，文本附件由 `transcription-processor` 消费，二进制附件由 `asset-resolver` 最终解析。
