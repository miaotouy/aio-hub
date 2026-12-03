# Agent 主动压缩上下文与任务交接调研

> 日期：2026-11-30；更新：2026-12-03
> 状态：本地首期与 AIO 单侧 VCP 容量压缩已实施，真实模型持续工具任务联调待补。
> 范围：桌面聊天的模型主动交接、容量提醒、自动压缩与同一任务续跑。现行设计见[上下文压缩架构](../architecture/context-compression.md#24-agent-回合内交接)。

后续改造见[截点异步整理、模型跟随与请求前缀复用方案](./context-compaction-async-cutoff-plan.md#9-实施记录与接续范围)：2026-12-03 已接入本地后台预生成、手动模型跟随与共用请求组装。原软提醒由静默后台整理接替；VCP 托管回执继续沿完整批次中止后整理。下文保留同步交接的设计与历史验证记录，现行行为以上下文压缩架构为准。

## 1. 当前结论与覆盖范围

主动工具 `context_compact(handoff)` 让模型在原上下文完整时自行选择工作边界、写出交接，后台直接保存正文并继续当前任务。容量提醒和强制交接负责兜底；阈值触发可能打断施工，模型自主选择交接时机仍是产品目标，效果取决于模型能力。

实现按**谁持有下一轮模型请求**区分。文本与原生只是调用格式，VCP 文本也可以由 AIO 本地执行。

| 路径 | 循环归属 | 当前压缩方式 |
| --- | --- | --- |
| `local_native`、`local_text` | AIO | 模型主动交接、软提醒、容量触发的内部摘要 |
| `vcp_mixed` | AIO 执行原生调用，VCP 执行文本调用 | AIO 原生 `context_compact` 走本地交接；VCP 流增长走批次中止后压缩 |
| `vcp_distributed_text` | VCP | 客户端判断容量，预约并中止旧流，保存后压缩、重发 |
| `upstream_managed` | 上游 | 物理 VCP Chat Completions 流沿同一容量交接路径；覆盖只使用上游工具的请求 |

VCP 流式容量交接依赖既有能力头；非流式沿发送前、完成后的检查处理。VCP 自管循环中途的软提醒与模型主动文本压缩工具留待明确需求后安排。两端专用压缩协议已撤回，当前范围为 AIO 单侧接线。

## 2. 已确定的运行契约

### 2.1. 主动交接与保存边界

智能体启用上下文压缩后，AIO 持有循环的路径从首轮稳定声明 `context_compact(handoff)`；`autoTrigger: false` 保留主动工具，关闭提醒与容量交接。工具绑定当前生成所有者，范围由后台选择，参数只需交接正文：

- 用户目标、已确认范围、约束、最新修正与已撤回方案。
- 已完成工作、关键结果和决定依据。
- 当前进度、下一步、待办、阻塞和待用户回答的问题。
- 继续工作所需的文件、符号、资源引用与必要命令。

交接记录可验证的状态与结论，凭据、私有推理和重复日志沿用既有信息边界。

控制调用独占一批。混批时，业务工具照常结算，压缩返回独占重试说明。成功摘要覆盖有效前段直到控制调用及其结果，继承旧摘要的覆盖集合；原始节点保留，交接参数随控制调用退出有效回放，避免重复发送正文。

摘要、成功结果与树关系由当前生成所有者一次保存。loader、输入保护和提交范围使用同一有效历史投影；摘要承接回合保护，并附最近一条真实用户要求原文。连续压缩时，旧摘要覆盖的原始历史继续隐藏。

提交后刷新有效路径，从历史加载兼容当前模型的原生交互，继续同一生成任务。本轮原生交互与已保存历史共用加载路径，深度注入随续轮更新位置。工具调用与结果保持配对；provider 推理状态沿既有兼容规则处理。用户插话已受理时优先处理，已提交摘要留在原分支，任务迭代和取消语义延续。

### 2.2. 容量提醒与内部摘要

容量判断接在完整请求组装后、裁剪或预算拒绝前，计量包括媒体、注入、工具声明与历史中的原生协议交换。缓存命中 Token 同样占上下文；服务端 Usage 与本轮组装增量结合使用。

- **软提醒**：取配置 Token 阈值与可用容量 65% 的较小值，每个压缩周期一次。提醒复用安全末端定位，落在完整工具结果之后，启用条件独立于缓存优化开关。
- **容量交接**：可用容量 85% 时，由当前任务模型生成同步内部摘要；数量模式同时遵守数量阈值与最小历史数量。每轮普通请求最多一次，提交后重建历史再继续。
- **摘要请求**：复用本轮原结构消息与工具声明，末尾追加交接要求，正文独立接收，隔离普通回复节点和业务工具执行。经 VCP 时在首条 system 消息加入 `[[VCPToolUse=Forbidden]]`，同时禁用原生调用。
- **失败**：空正文、工具调用、截断、拒绝、取消或保存失败均保留原历史。单批结果已越过可用于交接的容量时，保存结果并提示手动压缩，采用明确停止策略。

配置的独立摘要模型继续用于原有手动压缩，容量交接使用当前任务模型。界面沿用整理进度、取消入口与可行动错误；预算、范围和缓存细节进入分析器与开发记录。

### 2.3. VCP 托管循环的容量压缩

VCP 在一次 HTTP 请求内持有自己的消息数组并持续执行工具。本地写入摘要后，服务端仍可能用旧数组续轮，因此必须先结束旧请求，再以摘要历史重发。

```text
客户端结合最近输入／输出 Usage 与后续正文增长估算容量
  → 达到 85%，通过 prepare_handoff 提前预约
  → 收到完整工具批次与分隔帧，调用 /v1/interrupt
  → 确认中止、旧流结束、历史写入完成
  → 当前生成所有者生成并保存摘要
  → 从有效摘要路径发新请求，继续同一任务
```

该流程复用 [`vcp-stream-handoff.ts`](../../../../backend/chat/vcp-stream-handoff.ts) 与 `x-vcp-tool-loop-handoff: 1`。两秒预约窗口只争取停止时机，摘要在旧流结束后处理；预约 ACK 本身无法证明旧循环已停。中止失败时继续旧请求，用户插话优先，每个新请求可重新触发容量交接。

批次观察独立于显示拆分和 AIO 业务工具开关。容量估算受客户端可见内容与供应商 Usage 限制；关闭详细结果时，AIO 收到的工具摘要可能少于服务端实际输入，见 [VCP 可见结果边界](../architecture/vcp-response-segmentation.md#可见结果边界)。

### 2.4. 代码入口与实施时解决的缺口

| 入口 | 职责 |
| --- | --- |
| [`context-compressor.ts`](../../../../backend/chat/execution/context-compressor.ts) | 压缩范围、摘要生成与树变换 |
| [`maintenance-runtime.ts`](../../../../backend/chat/maintenance-runtime.ts)、[`compression-runtime.ts`](../../../../backend/chat/compression-runtime.ts)、[`compression-journal.ts`](../../../../backend/chat/compression-journal.ts) | 自动／手动维护作用域、受理、取消与提交 |
| [`chat-orchestrator.ts`](../../../../backend/chat/execution/chat-orchestrator.ts)、[`single-node-runtime.ts`](../../../../backend/chat/single-node-runtime.ts) | 生成所有者内交接、刷新历史与续跑 |
| [`request-budget.ts`](../../../../shared/chat/request-budget.ts)、[`token-limiter.ts`](../../../../backend/chat/pipeline/processors/token-limiter.ts) | 输入预算、有效回合保护与容量边界 |
| [`tool-plan.ts`](../../../../backend/chat/execution/tool-plan.ts)、[`injection-assembler.ts`](../../../../backend/chat/pipeline/processors/injection-assembler.ts) | 控制工具声明与提醒注入 |

早期调研确认了四个关键缺口：原始祖先路径与实际发送历史的保护起点不同；仅刷新树会残留内存回放；公开手动压缩入口拒绝生成中的调用；旧容量入口未接生产统计，节点 Token 字段也有差异。实施由上述统一投影、生成所有者提交和真实发送预算接线解决。摘要节点继续用 `isCompressionNode`、`compressedNodeIds` 替代有效历史，原节点供用户展开或停用摘要后查看。

## 3. 缓存收益与观测

主动调用直接保存模型已写出的交接，可省一次摘要请求。后台独立交接也能保留原系统指令、工具定义和消息前缀，在末尾追加要求；采用兼容渠道、模型和实际前缀时仍有缓存复用机会。

| 阶段 | 成本与缓存边界 |
| --- | --- |
| 主动工具交接 | 正常请求携带完整历史，只增加交接输出和提交处理 |
| 内部摘要请求 | 增加一次请求和摘要输出；原前缀兼容时可命中缓存 |
| 提交摘要后的首轮 | 历史前缀已改变，被替换的消息部分需要重新缓存；工具和系统前缀可能复用 |
| 后续循环 | 在新摘要前缀上积累缓存收益 |

运行时动态块每轮重组，其之前的前缀才是稳定复用边界。收益用真实上游读写 Usage、延迟和总成本确认，本地前缀比较只提供结构证据。独立摘要模型还需比较单价和输出长度，主模型自写的总价未必更低。

观测复用[上下文变化与缓存分析](./context-change-cache-analysis-investigation.md)及[缓存优化](./context-cache-auto-optimization-investigation.md)。下一轮由交接与近期消息承接任务状态；会话导出服务当前为 `agentCallable: false`，Agent 全文回查仍需专门入口。

## 4. 调研依据

### 4.1. Claude Code 与 Anthropic 公开文档

访问日期为 2026-11-30；以下为当时公开说明，具体内部 Prompt 和私有实现保持未确认。

| 依据 | 可确认内容与借鉴 |
| --- | --- |
| [How Claude Code works](https://code.claude.com/docs/en/how-claude-code-works)、[Hooks](https://code.claude.com/docs/en/hooks) | 接近容量时自动总结；用户可用 `/compact`；提供区分 manual／auto 的压缩前后事件。公开依据尚不足以确认模型自主 compact 工具。 |
| [Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) | 摘要承接新窗口，保留架构决策、未解决问题和实现细节，原始日志按需回查。 |
| [Compaction overview](https://platform.claude.com/docs/en/build-with-claude/compaction)、[按需压缩](https://platform.claude.com/docs/en/build-with-claude/compaction-on-demand) | 区分自动、按需和后台压缩，可保留近期消息尾部；这些是 Claude API 能力。 |
| [Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)、[压缩与推理状态](https://platform.claude.com/docs/en/build-with-claude/compaction-thinking-blocks) | 缓存依赖工具、系统和消息前缀；自有摘要无法获得签名压缩块保留 thinking 的能力。第 3 节收益判断为基于公开规则的推断，待真实 Usage 验证。 |

### 4.2. 本地同类项目源码

2026-12-01 读取八个现有 checkout，未更新仓库；检查时均无已跟踪文件改动。下列提交与日期为本地快照，链接固定到对应提交，OpenCode 使用本机 fork。

| 项目／快照 | 关键结论与源码 |
| --- | --- |
| DeepSeek Harness `4b399c39a6`／2026-11-22 | [摘要器](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/compaction/compaction-basic/src/summarizer.ts)保留原结构前缀并追加交接要求；[区间提交](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/compaction/compaction-basic/src/region.ts)按有效历史和配平边界替换，检查缩减；超限恢复有界，截断摘要失败。 |
| OpenCode fork `142b69fc58`／2026-11-22 | [压缩服务](https://github.com/miaotouy/opencode-fork/blob/142b69fc58797e5251a436db95bc8f68b2cfe668/packages/core/src/session/compaction.ts)复用正常请求材料，Usage 加增量估算，空间不足再降级；支持内存预生成与超限后逐级缩减，但增加候选过期、尾部追赶和取消成本。 |
| Pi `997d31f`／2026-10-05 | [coding-agent](https://github.com/earendil-works/pi/blob/997d31f286afd924f87bed0f6457efa18683ddd9/packages/coding-agent/src/core/compaction/compaction.ts)支持长回合内部切分及工具配对；[durable](https://github.com/earendil-works/pi/blob/997d31f286afd924f87bed0f6457efa18683ddd9/packages/durable/src/harness/compaction.ts)支持宿主提供现成摘要、由生成所有者提交。默认摘要重新包装历史，缓存设计另行判断。 |
| Cherry Studio `ade182ee18`／2026-11-12 | [Pi 扩展](https://github.com/CherryHQ/cherry-studio/blob/ade182ee18c4e0ea8e2742f05ddd5f88f2973169/packages/agent-runtime-pi/src/compaction.ts)复用边界、宿主生成摘要，失败显式取消；[持久化聊天投影](https://github.com/CherryHQ/cherry-studio/blob/ade182ee18c4e0ea8e2742f05ddd5f88f2973169/src/main/ai/streamManager/context/compaction.ts)在摘要中保留附件 handle 和归档输出路径。 |
| Kilo Code `b857bc0649`／2025-10-30 | [`condense(message)`](https://github.com/Kilo-Org/kilocode/blob/b857bc0649d7adf023f91c6f78c67777504452a2/src/core/tools/condenseTool.ts)接收完整交接并预览，但接受后另发摘要请求，最终保存第二次结果；快照无法确认所有轮次默认开放。AIO 采用直接保存参数的契约。 |
| TauriTavern `85dc9908`／2026-11-09 | [会话压缩](https://github.com/Darkatse/TauriTavern/blob/85dc99089e3fcc9d3a0aafc085564bd642895261/src-tauri/crates/tt-application/src/services/agent_runtime_service/session_context.rs)克隆原请求追加交接，工具调用留在内部，截断失败；按完整工具组缩减，提交前重建计量，循环内替换后续跑。 |
| Snow CLI `b3f0522e`／2026-11-11 | [自动压缩](https://github.com/MayDay-wpf/snow-cli/blob/b3f0522edc8545784f6220bda66bf36a7301281a/source/hooks/conversation/core/autoCompressHandler.ts)接在工具结算后、待处理消息前，保留目标原文并迁移新会话。AIO 借鉴任务要求承接，沿用现有树。 |
| CodexPlusPlus `c9806f8c`／2026-11-18 | [代理压缩兼容](https://github.com/BigPizzaV3/CodexPlusPlus/blob/c9806f8c4d76a46c399fe8f76e2cbd8889f6a5ac/crates/codex-plus-core/src/protocol_proxy/local_compaction.rs)补回摘要请求缺少的工具、instructions 和缓存参数，设置禁用调用；原 input 保持原样。前缀一致性与真实缓存 Usage 分开观测。 |

这些实现分别支持原前缀交接、回合内边界和现成摘要提交。模型触发时机、摘要生成者与历史提交者需要分别确认；AIO 采用共享提交入口和同步交接。

### 4.3. VCP 缺口与方案收敛（2026-12-02）

首期遗漏了 VCP 后端执行文本工具的实际路径。复核 VCPToolBox 主树 `93a77ce3`、回调专项树 `77220614`（均含本地修改）后，确认四处断点：声明未投递；通用分布式目录缺少聊天运行时方法；VCP 请求内部继续使用旧历史；AIO 缺少压缩后接续分支。仅增加注册无法完成交接。请求回调租约已有身份基础，但角色回调能力无法证明压缩支持。

曾提议在 VCP 增加能力协商、独占控制识别、结构化归还和流式／非流式完成信号，让模型提交的完整 `handoff` 回到 AIO 保存。**该两端方案已撤回**：VCPToolBox 专用压缩模块、Handler 分支、能力查询及配套文档／测试已撤掉；AIO 同步移除专用请求／响应字段与文本声明扩展。相邻原生工具修复和其他改动保留。

收敛依据来自本机 VCPChat `47bef6d1`，所查文件与提交一致：

- `modules/chat/contextCompactionService.js`：发送前在配置容量 85% 判断；流中根据有效历史、累计正文和最近 Usage 估算，达到配置上限设置需求。
- `modules/services/toolLoopHandoff.js`、`modules/renderer/mainChatStreamConsumer.js`：合并压缩与用户消息需求，预约后在完整回执处中止，旧流保存后才生成摘要和接续。中止回执与旧流终态共用三秒期限，超时可本地取消收尾，服务端停止仍取决于中止结果。
- `modules/chatManager.js`、`modules/services/topicMessageAdmission.js`：独立摘要模型生成 checkpoint；保存后有用户消息则优先接续，否则内部发起继续任务。群聊与 sidechat 排除在所查主聊天流程外。

VCPChat 的触发来自宿主容量判断，摘要采用专用提示词。它证明现有预约和中止接口足以承接容量压缩；AIO 复用这条路径，保持自己的摘要树与生成任务，无需迁入整套队列和持久化协议。

## 5. 实施与验证记录

以下为既有实施记录，本次文档精简未重跑运行时验证。

| 阶段 | 已完成验证 |
| --- | --- |
| 2026-12-01 本地首期 | 后台 37 项；生产请求链路 17 项；原有压缩、加载和注入 59 项通过。覆盖取消、截断、空摘要、保存失败、预算恢复次数、并发节点、连续两次主动压缩、混批、原生各协议续轮和用户插话。 |
| 2026-12-02 AIO 单侧 VCP | VCP 54 项回归通过；AIO 四个相关测试文件 163 项通过，补充无 Usage 正文增长与轮次上限后，6 个容量交接场景定向通过。覆盖文本托管、混合、只用上游工具、连续压缩、关闭拆分、中止拒绝、保存后摘要及内部工具禁用。 |
| 检查与构建 | 两期类型检查与 Vite 生产构建通过；首期差异格式检查通过，Vite 保留既有依赖与大分块提示。 |

源码接线与离线模拟传输已验证。下一步补真实日用 VCP 服务和模型的持续工具任务联调，观察自主交接质量、摘要后任务连续性、真实缓存读写量与延迟。

后台预生成已进入[截点异步压缩方案](./context-compaction-async-cutoff-plan.md)，当前运行实现保持同步交接。Agent 历史全文回查与跨重启恢复继续作为后续候选。
