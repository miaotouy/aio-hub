# VCP 托管原生工具调用：桌面聊天适配调研

2026-11-26。范围：桌面聊天经 Chat Completions 接收 VCPToolBox 托管工具的流式回复。2026-11-27 已接入桌面聊天；下文保留改动前的复现，实施结果见文末。

## 一次请求在线上是什么样

依据：[VCPToolBox 协议说明](https://github.com/lioensky/VCPToolBox/blob/bae0965b/docs/NATIVE_FUNCTION_CALLING.md)、[发送端](https://github.com/lioensky/VCPToolBox/blob/bae0965b/modules/handlers/streamHandler.js)、[VCPChat 对接说明](https://github.com/lioensky/VCPChat/blob/ea8942cf/docs/VCHAT_HOSTED_FUNCTION_CALLING.md)。VCPChat `ea8942cf` 已把主聊天的分批与历史投影接入群聊。

- VCPToolBox 以 `VCP_FC_DEBUG=true` 启用服务端注入。请求省略 `tools`、`tool_choice`、`functions`、`function_call` 时，服务端才补 `vcptools`（开放参数对象）和 `tool_choice: auto`。客户端自己声明同名函数走透传，执行权归客户端。手动发 `tools: []` 也会阻止注入。
- 服务端还需 `VCP_FC_FORWARD_TO_CLIENT=true` 才会把托管调用转发到流里。它校验完整批次，在回执前发 `choices[0].delta.tool_calls`，`finish_reason: null`，该帧无响应 `id`。随后继续发已有的 VCP 回执和后续回复；一条 HTTP 流可含多批，每批的调用下标从零开始。这项转发默认关闭，仅覆盖流式 Chat Completions。
- VCPChat 在正文与回执之间插入只读调用段，保留原始调用 ID、函数名、参数字符串。客户端能看到哪些结果取决于服务端的回执展示设置。详情关闭时仍可保留调用参数；实际执行状态以回执为准。

## 改动前的 AIO 现场（2026-11-26）

用两批合成 SSE 喂给当前 `OpenAiCompatibleStreamDecoder(true)`：`A → call_1(index=0) → 回执一 → B → call_2(index=0) → 回执二 → C → [DONE]`。两批的函数名都是 `vcptools`。逐帧 `response-chunk` 均未携带调用数据；流末只产生一个 `tool-call`：ID 为 `call_2`，函数名为 `vcptoolsvcptools`，两份 JSON 参数首尾相接。这在解码器就能重现，无需启动 UI。尚未用真实服务端抓包验证 AIO。

- [OpenAI 兼容解码器](../../../../../packages/llm-core/src/providers/openai-compatible.ts)按整条流维护一张下标表；当前聚合适用于客户端执行的一轮原生 FC。只在消息组件读取最终 `response.toolCalls`，既找不到原位置，也救不回已合并的两批参数。
- [单节点执行器](../../../../backend/chat/execution/single-node-executor.ts)目前随「VCP 消息拆分」开启逐帧观察；默认关闭。[VCP 分段器](../../../../shared/chat/tool-calling/vcp-stream-segmenter.ts)从服务端回执提取工具名和状态。能看见回执卡片，与能看见模型给工具的参数是两件事。
- [执行编排](../../../../backend/chat/execution/chat-orchestrator.ts)按本轮工具计划启动本地原生续轮。应保留这个执行边界。给上游自管模式补一份本地声明会改变 VCPToolBox 对请求的判定。

## 桌面适配方案

1. **接收。** 对已决定由上游消费、且使用 VCP 托管协议的聊天请求开启只读 FC 观察；复用本轮渠道决定。拆分开关决定消息节点的组织方式；两种设置都应能接收调用帧。逐帧保留原始调用分片，桌面展示 choice 0，在该 choice 的同一批内按调用下标拼接；后续正文／回执或轮结束时提交并清空本批。托管调用走独立的展示数据，普通透明代理的本地原生调用仍走原聚合和执行链。
2. **显示与存档。** 用有序记录保存正文、调用批、服务端回执、续答。未拆分时在同一消息原位显示；拆分时挂到对应的助手段，现有工具结果节点继续呈现回执。原始 ID、函数名和参数落盘，显示名可以从 `vcptools` 的 `tool_name` 提取。没有结果的调用可查看参数，保留未闭合状态。
3. **下次发送。** 在[历史合并](../../../../shared/chat/tool-calling/vcp-history-replay.ts)把节点压成纯文本之前识别托管批次。发回支持该协议的渠道时，按 VCPChat 约定展开为 `assistant(tool_calls) → 每个原始 ID 一条 tool → user(可见批次回执)`；摘要只发一次。`tool` 使用上游约定的占位文案「原始结果保留上下文摘要」，真实逐调用结果由 VCP 持有。以匹配的批次结束标记及可选角色外壳闭合作为可回放条件；中断、分支截断时仅回放完整批次。预览和发送共用投影。旧文本历史沿用现有合并逻辑。

**中断后继续。** 现有纯文本模式开启消息拆分后，可以从中断处接着聊。托管 FC 适配也应保留当前分支上已经收到的正文和回执。例如第一批回执已收齐、第二段回复写到一半时中断，继续时应带上第一批和第二段已有的文字。上文的闭合条件只约束哪些调用可以作为原生 FC 历史发送。如果停在调用已到、回执未齐的位置，执行结果仍未知，AIO 应保留现场，续答时避免自动重试该调用。

这套投影解决续聊所需的上下文。占位 tool 消息与 VCP 当轮发给模型的真实结果可能不同，前缀缓存能否复用需单独评估，见[拆分历史与缓存调研](vcp-split-history-cache-investigation.md)。

首个验证样例用一条流就能串起来：第一批两个调用，第二批复用下标 0；检查直播、重开、下一请求中调用的次序及三个原始 ID，本地执行次数应为零。再在第一批发出、回执尚未收齐处中断，检查重发时没有悬空的 `tool_calls`。

## 施工补充（2026-11-27）

- 区分响应 `id` 与 `delta.tool_calls[].id`。解码器已接收缺顶层 `id`、`finish_reason: null` 的帧；托管模式下会把调用分片送到桌面观察器。连续两批复用下标时，同一下标出现不同的非空调用 ID 即提交前批。缺 ID 的后续参数仍拼到本批；单独的思考分片无需猜测批界。
- 续聊按本次实际渠道选择历史格式。普通直连只收文本，包括用户已经看见的回执；托管占位消息只随支持该协议的请求发送。
- 验证先用确定性的合成 SSE；真实抓包需要可用的测试服务与明确许可，再核对分片、回执位置。避免改动日用服务设置或读取连接凭证。
## 实施结果（2026-11-27）

桌面「上游自管」搭配 VCP 文本渠道和 Chat Completions 时启用。虚拟渠道的候选成员都使用该适配器时也可启用。调用批记录在助手节点 `metadata.hostedVcpBatches`，位置与有序正文／思考块关联；回执正文仍只存一份。历史投影核对服务端回执帧的长度、批次时间戳和角色外壳。遇到附件、图片引用或上下文处理改写正文时，该组沿用文本和附件投递，避免在展开调用时丢失材料。

后台集成样例使用合成 SSE，覆盖拆分开关、无正文先收到调用、并行调用、参数分片、同下标换 ID、回执截断和切回直连。通过保存后的会话生成下一次请求并检查实际发出的消息。另在隔离 Electron 窗口核对参数卡片位置和展开交互。真实 VCPToolBox 流量及前缀缓存命中仍待实测。
