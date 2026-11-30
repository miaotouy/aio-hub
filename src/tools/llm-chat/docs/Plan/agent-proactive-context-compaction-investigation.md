# Agent 主动压缩上下文与任务交接调研

> 日期：2026-11-30
> 更新：2026-12-01
> 状态：概念调研；§7 记录 AIO 接线缺口，§8 补充八个本地项目的源码对照与首期收敛建议。
> 范围：桌面聊天中，由 AIO 持有工具循环的 Agent 主动提交交接、后台提醒与压缩后自动续跑。

## 1. 结论

建议提供聊天运行时内置工具 `context_compact(handoff)`，让当前 Agent 在原上下文仍完整时，把交接正文写进工具参数。后台提交摘要，切换当前分支的有效上下文，再自动继续同一个生成任务。

接近容量限制时，后台给模型提供用量和准备交接的提醒；Agent 也可以在阶段完成、历史冗长时主动调用。容量兜底仍由后台负责。模型自觉压缩与后台自动压缩共用提交和续跑流程。

缓存收益主要发生在生成交接这一步。主动工具可以省去独立摘要请求；后台也可以保留正常请求的系统指令、工具定义和历史消息，在末尾追加交接要求，让独立请求复用已有前缀。后者已有 DeepSeek Harness、OpenCode 的本地源码实例（§8）。两条路径共用“接收现成摘要、提交、重建请求”的入口。切换成摘要以后，历史前缀已经变化，对应部分需要重新建立缓存，收益按实际读写量观察。

本轮对照后，建议先落定有效历史、回合内边界和生成所有者内的提交能力，再接内部交接请求与主动工具。容量兜底可以先复用同一提交入口，产品目标仍是当前任务自动衔接。

## 2. Claude Code 可以确认的做法

以下依据 Anthropic 公开文档，访问日期为 2026-11-30。文档会持续更新，具体内部 Prompt 和私有实现保持未确认状态。

| 能力           | 官方公开信息                                                                                                                                                                                                                                              | 对本方案的意义                                                                                  |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| 自动压缩       | [How Claude Code works](https://code.claude.com/docs/en/how-claude-code-works) 说明接近上下文限制时总结会话；保留用户请求和关键代码信息，早期细节可能丢失                                                                                                 | 后台判断容量并安排总结，有公开依据                                                              |
| 手动压缩       | 同页说明用户可执行 `/compact`，附加需要保留的信息                                                                                                                                                                                                         | 用户入口与模型可调用工具是两种接口；本次未找到足以确认 CC 提供模型自主 `compact` 工具的公开依据 |
| 压缩事件       | [Hooks](https://code.claude.com/docs/en/hooks) 提供 `PreCompact` 和 `PostCompact`，区分 `manual`、`auto` 触发                                                                                                                                             | 可以借鉴压缩前后运行时事件，事件本身无法证明工具由模型主动选择                                  |
| Agent 工程实践 | [Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) 介绍让模型总结接近容量的会话，再用摘要启动新的上下文窗口；CC 摘要关注架构决策、未解决问题与实现细节                      | 交接应面向下一步工作，原始日志可以保留供按需回查                                                |
| API 压缩       | [Compaction overview](https://platform.claude.com/docs/en/build-with-claude/compaction) 区分自动、按需和后台压缩；[Compaction on demand](https://platform.claude.com/docs/en/build-with-claude/compaction-on-demand) 支持自行决定时机并保留较新的消息尾部 | 可以借鉴流程；这些是 Claude API 能力，不能直接当作 AIO 多渠道已具备的功能                       |

用户描述的整体流程与 CC 的自动压缩接近。将“提交交接并压缩”开放为模型工具，是 AIO 可以在其上增加的控制方式。

## 3. 仓库当前实现

### 3.1. 已有能力

- [`context-compressor.ts`](../../../../backend/chat/execution/context-compressor.ts) 已提供阈值判断、压缩范围、摘要生成与 `compressNodes()` 树变换。
- [`maintenance-runtime.ts`](../../../../backend/chat/maintenance-runtime.ts) 持有自动压缩及其作用域；[`compression-runtime.ts`](../../../../backend/chat/compression-runtime.ts) 和 [`compression-journal.ts`](../../../../backend/chat/compression-journal.ts) 处理手动压缩的受理、取消与提交。
- [`chat-orchestrator.ts`](../../../../backend/chat/execution/chat-orchestrator.ts) 每轮请求前等待正在执行的压缩，并重新获取路径；[`single-node-runtime.ts`](../../../../backend/chat/single-node-runtime.ts) 负责刷新生成所有者的会话。
- 摘要通过 `isCompressionNode` 和 `compressedNodeIds` 替代有效路径中的历史，原始节点继续保留，已有 UI 支持展开和停用摘要。
- [`request-budget.ts`](../../../../shared/chat/request-budget.ts) 和 [`token-limiter.ts`](../../../../backend/chat/pipeline/processors/token-limiter.ts) 已提供模型/Agent 输入预算、当前回合保护、工具声明和原生交互的预算处理。
- [变化与缓存分析](./context-change-cache-analysis-investigation.md) 及 [缓存优化](./context-cache-auto-optimization-investigation.md) 已有实发投影、来源与服务端 Usage，可直接用于观测。

### 3.2. 与目标的差距

当前 `generateSummary()` 把选中消息变成带角色标签、序号和分隔线的大段文本，再包装为 `messages: [{ role: "user", content: prompt }]` 发出。即使选中同一模型，这种请求也与正常聊天的历史结构不同，难以复用那段聊天历史的缓存前缀。

现有默认摘要 Prompt 已涵盖用户请求、技术背景、当前工作与后续步骤。首期可以沿用这些内容要求，重点修改交接的生成位置和提交方式。

现有按消息/用户回合选取和保护历史的方式，适合多轮聊天。长时间工具循环可能只有一个用户回合，主动压缩需要明确回合内的完整交互边界。无指定节点的 `manualCompress()` 遵守保护区；传入明确节点时会跳过保护区、按该边界选取候选。两者仍受 `enabled` 总开关控制。主动提交现成摘要与生成期保存还需要独立接线。

原生工具循环还维护 `nativeReplay` 和 `nativeReplayNodeIds`，并在每次请求末尾追加 `nativeReplay`。只插入摘要、刷新消息树，会让已压缩的调用记录继续从内存进入请求。已有 `replayThroughHistory` 路径可复用：切换该标志并清空内存回放和 ID 集合，由 session-loader 沿新有效路径加载匹配当前模型的 `nativeToolExchange`。无需另写逐项剪裁算法，预算保护与回放兼容条件仍需对齐。

`ToolCallContext` 已包含后台赋予的 `chatSessionId`，但它单独无法描述本次分支、当前生成节点和压缩后续跑位置。需要使用当前生成所有者的范围绑定这项能力。

## 4. 建议流程

```text
后台更新本轮上下文预算
  → 正常工具循环中，Agent 可主动提交交接
  → 接近软阈值时，在安全末端提醒准备交接
  → Agent 调用 context_compact(handoff)
  → 同批工具全部结算并保存
  → 后台确认压缩边界，提交摘要
  → 刷新有效路径和原生工具回放
  → 使用摘要与近期历史继续当前任务
```

### 4.1. 工具契约

候选参数只保留 `handoff: string`。Agent 负责描述：

- 用户当前目标、已经确认的范围和约束。
- 已完成的工作、关键结果和决定依据。
- 当前进行到哪里，下一步具体做什么。
- 重要文件、符号、资源引用及必要命令。
- 仍需跟进的任务、错误、阻塞与待用户回答的问题。
- 用户最新修正与已撤回的方案。

交接写可验证的工作状态和结论。私有推理、凭据和重复日志沿用现有信息边界处理。

压缩范围由后台根据当前分支与完整工具交互边界选择。调用者无需填写会话 ID、节点 ID 或版本。工具结果返回实际压缩状态；编排器在摘要成功提交以后才切换上下文。

该能力由聊天运行时绑定到当前生成所有者。工具声明可以复用现有发现和协议转换，但执行要进入拥有当前分支的编排器，避免任意全局工具任务通过一个会话 ID 修改聊天状态。

首期建议覆盖 AIO 消费调用的原生工具与本地文本工具。上游持有完整循环的 VCP 场景，须另行明确当前分支与请求所有者的回调契约，再接入同一提交能力。

### 4.2. 容量感知和提醒

模型通常无法自行准确获知实际输入用量和上下文容量；后台应提供本轮估算、有效容量、预算来源，以及何时需要交接。

提醒可复用现有运行时环境块的安全末端定位算法，但当前 `getRuntimePlacement()` 受默认关闭的 `contextCacheOptimization.enabled` 控制。容量提醒需使用独立启用条件，提取定位能力后复用，保持系统说明与工具 Schema 稳定。在每个新压缩周期接近阈值时提示一次。当前环境块只参与本次请求，下一轮重新组装，因此它之前的前缀才是稳定收益边界；避免把它描述为严格追加式缓存。

软阈值要早于强制处理点，预留交接输出、下一批工具结果和估算误差的空间。优先沿用现有输入预算与容量配置，根据所选模型安排余量。固定的 80,000 Token 对大小不同的模型意义不同，首期阈值应结合容量使用。

压缩算法提供把 `savedTokenCount` 与 `totalTokenCount` 相加的入口，但生产 `single-node-runtime.createScope()` 未传入 `getContextStats`。回退读取的节点 `metadata.tokenCount` 与普通消息保存的 `contentTokens` 也未对齐，当前入口无法作为可靠容量信号。需从真实发送管线接入消息、附件、工具声明和回放的预算估算，兼顾裁剪前规模与发送后校验；缓存命中的 Token 仍占上下文。服务端 Usage 可能缺失或只反映上一轮，需与当前组装增量结合使用。

容量逼近强制处理点且 Agent 尚未调用时，后台可在仍容得下的完整上下文末尾追加专用交接请求，让当前模型生成交接，再进入相同提交步骤。普通工具在此阶段暂停执行；保留原有工具定义以维持前缀，具体调用约束由适配器能力决定。

该请求应复用本轮已准备的发送材料，追加交接要求后单独接收正文；生成过程与正常回复节点分开。独立请求仍有缓存复用机会，前提是渠道、模型和实际前缀兼容。保留工具声明只服务于前缀稳定；交接阶段输出的业务工具调用应留在内部处理，避免落入普通工具执行队列。适配器支持时可设置禁用调用参数，仍需处理上游忽略参数、只返回工具调用或交接输出被截断的结果。

如果当前上下文已超出可用容量，继续完整发送也会失败。单批工具结果可能直接跨越余量；当前回合保护还可能使裁剪无法释放空间。此时如何利用工具执行前的可发送上下文生成交接、再保留最新工具结果，或采用已有独立摘要路径，需要明确契约；笼统沿用裁剪无法保证恢复。详见 §7。

### 4.3. 压缩边界与自动续跑

首期采用同步交接：工具调用完成、摘要保存以后，继续下一轮模型请求。它足以满足自动衔接；后台提前生成摘要并追赶新增消息会增加额外请求和合并逻辑，后续有延迟数据再评估。

以下是目标约束，生成期接线和边界取舍见 §7：

- 同批并行工具结算后再选边界，保持 `tool_use` 与 `tool_result` 配对。保留最近完整调用组，或完整概括已经结算的组。
- 交接参数本身也占据工具调用历史，保留它和新增摘要会重复发送正文。原先“混批后保留整批”的建议撤回，需先确定控制调用如何退出有效回放，再决定混批支持范围。
- 历史摘要、被压缩前段和保留尾部分清范围。交接可记录当前任务状态，尾部保留最新原始证据，避免反复复制大段输出。
- 同步重置或重建 `nativeReplay` / `nativeReplayNodeIds`，下一请求中的历史必须与摘要替换结果一致。
- 保留调用配对与保留 provider 推理状态分别处理。自写摘要会改变历史前缀；对依赖原前缀的 reasoning artifact，沿用现有兼容处理并检查其有效性。[Anthropic 推理状态说明](https://platform.claude.com/docs/en/build-with-claude/compaction-thinking-blocks)指出，自有摘要无法获得其签名压缩块对 preserved thinking 的保留能力。
- 沿用现有保存、刷新、取消和所有者检查。失败或取消保留原始历史，当前任务按实际状态继续或结束。
- 用户在过程中追加的消息继续按既有队列衔接；下一轮包含用户最新要求。压缩操作保持在原生成任务内，保留任务级迭代与取消语义。

普通任务状态沿用已有压缩展示，仅呈现“正在整理上下文”“整理后继续”等状态和可行动错误。范围、预算和缓存诊断进入分析器与开发记录。

## 5. 缓存收益如何判断

[Anthropic Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) 以请求前缀为基础，工具、系统指令和消息都会影响命中。结合按需压缩的历史替换规则，可以判断：重新拼接摘要与原始消息尾部会改变消息前缀，原消息缓存通常无法继续使用，工具和系统前缀保持相同时仍可能复用。这是基于公开规则的推断，具体收益需要实发 Usage 确认。

| 阶段                   | 预期收益和条件                                                                                     |
| ---------------------- | -------------------------------------------------------------------------------------------------- |
| Agent 主动输出交接参数 | 原请求本来就携带完整上下文；可以省一次重新包装历史的摘要请求，当前聊天请求仍按已有缓存规则运行     |
| 后台独立请求交接       | 复用系统指令、工具定义和原始消息前缀，末尾追加交接要求，也可能命中缓存；仍有额外请求与摘要输出成本 |
| 提醒后再请求交接       | 历史和工具定义保持稳定、仅末尾追加或变化时，之前的前缀可能命中；还受渠道、TTL 和当前动态块影响     |
| 摘要提交后的第一轮     | 工具和系统前缀可能继续命中；被摘要替换的消息部分需要重新缓存                                       |
| 后续普通循环           | 在新摘要前缀上重新积累缓存收益                                                                     |

因此，目标是降低交接成本、保持任务连续执行。缓存无法保存被移出有效上下文的工作状态；当前由交接与近期历史承接。原始节点可供用户查看，现有会话导出服务标记为 `agentCallable: false`；Agent 按需回查尚需专门入口，首期不能依赖这一能力。用户配置独立摘要模型时，还需比较模型单价、输出长度和延迟，主模型自写的总成本未必更低。主动压缩工具应从启用功能后的首轮稳定声明，避免临近容量才改变工具 Schema。

## 6. 实施建议与验证重点

1. 从当前压缩器拆出“选范围、提交现成交接、树变换”的可复用入口。先明确有效历史中的任务承接、长回合内部边界与生成所有者内的提交，沿用持久化和 UI。
2. 在编排器增加内部交接请求：复用本轮发送材料、末尾追加交接要求，提交成功后刷新路径和原生回放。接入真实输入预算与有界的超限处理。
3. 接入当前生成范围内的 `context_compact(handoff)` 与容量提醒，主动工具直接提交收到的正文。首期优先评估独占调用并压缩到控制调用边界，细节见 §8.7。
4. 用既有上下文分析器对照重新包装历史的独立摘要、复用原前缀的后台交接、主动提交交接、提醒后交接，结合真实 Usage 看成本与延迟。

行为验证集中在长工具回合压缩后继续执行、原生调用配对及已压缩输出退出回放、并行工具与新用户消息保留、失败取消保留源历史。缓存命中率通过真实上游读写量观测，本地前缀比较只提供结构证据。

本轮未修改运行时代码；实现阶段按项目要求执行相关类型检查、构建和行为验证。

## 7. 外部审查复核与待补契约（2026-11-30）

对照外部审查重新核对真实调用链。本轮仅修正文档事实和标记设计缺口，范围保持在主动压缩调研。

### 7.1. 确认需要补齐的接线

1. **摘要和控制调用的拓扑**。当前 `compressNodes()` 把摘要插在最后一个被压缩节点后。若此前选定的旧前段后面保留业务尾部，最新 `context_compact` 参数仍会留在摘要之后，交接正文重复。把后代 ID 加到更早摘要的隐藏集合也会改变现有范围语义。需要选定“压缩到本次控制调用并由摘要承接全部进度”，或“控制调用仅作运行态记录、旧前段摘要加业务尾部”的一种明确契约。后者还需决定控制调用的持久化展示和回放过滤。首期可优先评估独占压缩调用，混批时保留业务结果并拒绝本次压缩，避免提前承诺兼容混批。原始历史保留要求继续适用。
2. **容量来源和介入位置**。生产未接 `getContextStats`，原生调用回复还跳过回复后 `checkAndCompress`。真实管线有 Token 估算，但 `token-limiter` 或最终校验可能在 `executePipeline()` 返回之前抛错。因此需在裁剪与超限异常之前取得预算，并在工具结算后纳入新结果；只加一个管线返回后的回调覆盖不全。估算与上游实际 Usage 分开记录。
3. **回合保护与任务承接**。`executionNodes.getNodePath()` 只按启用状态取祖先，保留被摘要覆盖的原始用户节点；session-loader 才按 `compressedNodeIds` 过滤发送历史。故预算扫描通常仍找到原 User，并把其后的摘要与工具尾部继续列为必需。需按有效压缩边界重新确定当前任务的必需上下文，同时保留明确任务内容和完整工具配对。仅保留原始 User 无法自动缩短保护范围；仅修改摘要角色也需检查对普通用户回合计数、注入锚点和后续压缩的影响。
4. **生成期提交**。公开手动入口在 queued/running/waitingApproval 时拒绝压缩，不能直接从工具调用它。生成内已有维护保存接入 `owner.persistSession()`，三方合并允许无冲突字段、追加及部分移除，并非一概禁止改树；并发新子节点的转接仍需在当前生成所有者内处理，不能只调用 `compressNodes()` 就视为提交完成。
5. **内部交接请求**。`executing` 在单次请求 `finally` 中释放，工具轮次之间顺序发请求通常不会触发重入锁。真正要隔离的是普通执行器的公开流式节点、delta 与回复收尾副作用。强制交接宜使用编排器内部模型请求，复用已准备的请求材料和取消范围，单独接收摘要。无需为此新增通用请求或恢复协议。
6. **工具目录和文本协议**。当前声明、校验与执行共用后台目录，`tool-cycle-runtime` 会从 registry 刷新 catalog，再校验后提交工具任务。运行时控制方法需要把声明、预览、校验和执行接到同一作用域入口。文本协议的定界符和模型遵从问题需单独定义；强制阶段可采用专用摘要正文返回方式，避免依赖模型必然输出文本工具调用。原生与 local_text 的首期覆盖范围以该契约为准。
7. **插话优先级**。现有 `claimToolHandoff()` 表示用户插话让位。压缩相关代码建议使用 `compactionSummary` / `continuationSummary` 命名，降低混淆。插话已受理时应优先处理用户输入；已成功提交的摘要继续有效，尚未开始的强制交接避免抢先发出，不能先切换旧分支再遗漏 `pendingBranch`。

### 7.2. 外部审查中需要收敛的断言

- “无 User 导致预算扫描退到 0”的因果链与当前完整祖先路径不符；实际风险是有效发送历史与原始路径的保护起点不同。具体 Provider 是否报 400，还取决于适配结果与协议规则，当前源码复审无法据此作跨模型断言。
- 非连续隐藏不会必然使 session-loader 失效：它先收集整条祖先链上的隐藏集合，再过滤节点。但这种结构会扩展摘要范围语义、影响展示与后续选择，首期应保持摘要覆盖祖先区段的清晰约定。
- “复走 executeSingleNode 必撞互斥锁”只在重入时成立；顺序请求的主要问题是公开节点副作用。
- 回放切换与清空集合的意见是现有能力的具体复用方式，原文要求清理内存的方向正确。
- 指定节点的手动压缩会绕过保护区，原文已经更正；范围选择与生成中提交仍是独立问题。

以上修订确认方案有实现路径，但尚需先确定 §7.1 的接口和范围，再进入运行时代码施工。

## 8. 本地同类项目源码对照（2026-12-01）

### 8.1. 调研口径与快照

本轮读取本机已有 checkout 的源码与直接调用，未更新这些仓库。下表日期为各仓库 HEAD 提交日期；它们反映本地版本，尤其 Kilo Code 快照较早。八个仓库在检查时均无已跟踪文件改动。下文链接固定到本轮读取的提交，OpenCode 使用本机配置的 fork 来源。

| 项目             | 本地 HEAD / 提交日期      | 与本方案直接相关的实现                                         |
| ---------------- | ------------------------- | -------------------------------------------------------------- |
| OpenCode fork    | `142b69fc58` / 2026-11-22 | 原前缀摘要请求、后台预生成、Usage 加增量估算、超限后缩减       |
| Pi               | `997d31f` / 2026-10-05    | coding-agent 的回合内切分；durable 的生成所有者与摘要提交      |
| DeepSeek Harness | `4b399c39a6` / 2026-11-22 | 步间压缩、原前缀摘要、有效历史区间替换、工具配对边界           |
| Kilo Code        | `b857bc0649` / 2025-10-30 | `condense(message)` 声明、用户预览，以及另发摘要请求的执行差异 |
| Cherry Studio    | `ade182ee18` / 2026-11-12 | Pi 摘要扩展；持久化聊天的摘要边界与资源引用保留                |
| Snow CLI         | `b3f0522e` / 2026-11-11   | 工具结算后压缩、当前需求原文保留、新会话承接                   |
| TauriTavern      | `85dc9908` / 2026-11-09   | 原请求末尾交接、完整工具组、压缩后请求重建与续跑               |
| CodexPlusPlus    | `c9806f8c` / 2026-11-18   | 代理层补回摘要请求缺少的工具与上下文字段                       |

本轮核对的入口中，Kilo 提供最接近 `context_compact(handoff)` 的模型工具形状，但其执行没有直接保存工具参数。Pi 的扩展钩子可以提供现成摘要；这属于宿主扩展接口。DeepSeek Harness、OpenCode、TauriTavern 的主线则由运行时发起交接请求。模型主动触发、谁生成摘要、如何提交历史应分别判断。

### 8.2. DeepSeek Harness：独立交接也能保留原前缀

源码：[摘要请求](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/compaction/compaction-basic/src/summarizer.ts)、[区间选择与提交](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/compaction/compaction-basic/src/region.ts)、[自动触发](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/compaction/compaction-basic/src/index.ts)、[工具配对边界](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/packages/compaction/compaction/src/tool-pairing.ts)。

- `buildSummarizationInput()` 取有效历史开头的 system、已记录的工具声明与选中区间的原结构消息；`summarizeWithLlm()` 只在末尾追加 user 交接指令。默认摘要目标优先采用最近成功回复对应的路由，也允许配置独立摘要目标。采用同一路由与相同前缀时，这种独立请求具备缓存复用条件；切换摘要模型后需重新判断。
- `agent/pre-step` 检查压力，模型切换还有请求阶段检查；上游明确报上下文超限时另走有限次数恢复。普通压力按模型容量、输出预留与压缩余量计算，默认窗口比例为 0.8，阈值还会受余量约束。
- `selectCompactableRange()` 从有效历史尾部按预算保留消息，再把边界向前移动到工具调用已配平的位置。校验同时检查区间起点与终点，允许在同一个用户回合内部选择已结算区间。
- 摘要先包装成带来源的 user checkpoint，估算其完整包装长度，确认比替换区间更小，再追加摘要记录和 `surfaceOp: replace`。原日志继续保留，模型读取替换后的有效历史；选中区间外新增的节点可以继续保留。
- 超限后的恢复只有在有效历史确实发生缩减后才安排重试，默认一次；取消优先。摘要达到输出上限会作为失败处理，避免把截断交接提交成完成状态。

对 AIO 最直接的借鉴是“原结构消息加末尾交接要求”和“按有效历史选范围”。它的事件日志与 surface 协议属于自身架构；AIO 可以沿用已有摘要节点与隐藏集合，先把 loader、预算、回放统一到同一有效边界。

### 8.3. OpenCode：先生成摘要，到阈值再切换

源码：[压缩服务](https://github.com/miaotouy/opencode-fork/blob/142b69fc58797e5251a436db95bc8f68b2cfe668/packages/core/src/session/compaction.ts)、[生成循环](https://github.com/miaotouy/opencode-fork/blob/142b69fc58797e5251a436db95bc8f68b2cfe668/packages/core/src/session/runner/llm.ts)、[历史投影](https://github.com/miaotouy/opencode-fork/blob/142b69fc58797e5251a436db95bc8f68b2cfe668/packages/core/src/session/history.ts)。

- `summarize()` 通过正常请求准备路径取得 system、tools 与消息，再追加交接要求。上下文仍放得下时优先保留完整请求；空间不足才去掉保留尾部、改成文本记录并缩减。原前缀路径与降级路径有明确次序。
- `estimatePrompt()` 使用最近同 provider 成功回复的 Usage，加上该回复后尚未计量的消息和本地工具结果；无有效 Usage 时估算整个请求，覆盖 system 与工具声明。缓存读写 Token 也计入容量。请求形状兼容性还有更严格检查，因此这种锚点仍需随模型、Agent 与变体变化复核。
- `precompute()` 在临近阈值前对旧前段后台生成摘要，先留在内存；真正到阈值才提交。它用 `firstID`、`keepID`、尾部规模及失败次数判断候选能否继续使用。该版本默认开启后台预生成，代码提前量为 60,000 Token，小窗口另有限制。
- 文本摘要的保留尾部通过 `metadata.keepID` 引用，历史读取时重新组装为 checkpoint 中的近期文本。原生压缩则保存 provider 返回的替换窗口。不能据此假定两条路径都逐条原样保留 provider 工具或推理消息。
- 上游拒绝超限后才进一步缩减，目标依次降到首次拒绝规模的 85%、70%、50%、35%，耗尽后返回失败。生成循环提交压缩后重新加载上下文，再发模型请求。

它说明后台提前交接有可行实现，也显示其额外成本：候选过期、后台调用计费、尾部追赶与取消管理。AIO 首期维持 §4.3 的同步交接，后续有等待时间数据再评估预生成。

### 8.4. Pi 与 Cherry Studio：回合内切分和现成摘要入口

源码：Pi [coding-agent 压缩器](https://github.com/earendil-works/pi/blob/997d31f286afd924f87bed0f6457efa18683ddd9/packages/coding-agent/src/core/compaction/compaction.ts)、[会话接线](https://github.com/earendil-works/pi/blob/997d31f286afd924f87bed0f6457efa18683ddd9/packages/coding-agent/src/core/agent-session.ts)、[durable 压缩任务](https://github.com/earendil-works/pi/blob/997d31f286afd924f87bed0f6457efa18683ddd9/packages/durable/src/harness/compaction.ts)；Cherry [Pi 摘要扩展](https://github.com/CherryHQ/cherry-studio/blob/ade182ee18c4e0ea8e2742f05ddd5f88f2973169/packages/agent-runtime-pi/src/compaction.ts)、[持久化聊天摘要投影](https://github.com/CherryHQ/cherry-studio/blob/ade182ee18c4e0ea8e2742f05ddd5f88f2973169/src/main/ai/streamManager/context/compaction.ts)。

- Pi coding-agent 的 `findCutPoint()` 可以在长用户回合中的 assistant 边界切开，工具结果与对应调用一起保留；`isSplitTurn` 把回合前段单独交给摘要。已有旧历史时，会分别生成历史摘要与回合前段摘要后合并。它直接覆盖 AIO 当前“一个 User 后面全是受保护工具循环”的缺口，具体分段生成次数可按 AIO 的成本要求简化。
- 默认 `generateSummaryWithUsage()` 把消息序列化进 `<conversation>`，使用专用摘要上下文。Pi durable 的默认摘要也重新包装消息，并设 `cacheRetention: "none"`。这两处可参考边界与状态管理，缓存策略应参考 §8.2、§8.3。
- `session_before_compact` 能返回 `summary`、`firstKeptEntryId`、`tokensBefore` 等现成结果；会话随后追加压缩记录并刷新模型上下文。`willRetry` 与待处理消息共同决定是否继续，压缩完成本身不会无条件再造一个用户请求。
- Pi durable 的 `beforeCompact` 也能直接提供摘要。生成任务拥有的阻塞压缩由该生成任务提交；会话后台压缩经写入受理入口，在边界安置或判为过期。这支持 AIO 把提交放在当前生成所有者内，避免从全局工具直接绕进手动维护入口。
- Cherry 的 Pi 扩展复用边界准备结果，宿主只负责生成摘要；宿主失败会显式取消，避免再意外回落到 Pi 默认摘要器。其独立持久化聊天路径以最深 `compactionSummary` 替换前缀，并在合成摘要中保留已折叠附件的 handle 和已归档工具输出的路径，让现有读取工具仍有可用参数。

Cherry 的资源清单只补已折叠前缀的引用，后来新增资源留在后续消息，有助于摘要前缀保持稳定。AIO 当前没有相应 Agent 历史回查入口；首期仍需由交接保留继续任务所需的文件和资源引用，未来接回查时再落实可读能力。

### 8.5. Kilo Code：工具声明与实际保存存在差异

源码：[命令注入的工具说明](https://github.com/Kilo-Org/kilocode/blob/b857bc0649d7adf023f91c6f78c67777504452a2/src/core/prompts/commands.ts)、[`condenseTool`](https://github.com/Kilo-Org/kilocode/blob/b857bc0649d7adf023f91c6f78c67777504452a2/src/core/tools/condenseTool.ts)、[实际摘要生成器](https://github.com/Kilo-Org/kilocode/blob/b857bc0649d7adf023f91c6f78c67777504452a2/src/core/condense/index.ts)。

`/smol` 注入的说明要求模型调用 `condense(message)`，其中 `message` 就是模型写出的完整交接；工具会展示预览并等用户反馈。但接受分支调用 `summarizeConversation(history, api, systemPrompt, ...)` 再发一次摘要请求，最终保存第二次生成的 `messages`，并未把预览参数作为最终摘要直接提交。该快照也不能证明工具默认在所有轮次向模型开放。

实际摘要器更换为摘要 system prompt，保留第一条消息、摘要和末尾固定数量消息，还会检查新上下文是否缩小。这个实现可借鉴工具参数形状；AIO 的主动提交入口应直接采用收到的交接正文，否则会重复生成，交接预览与实际接续内容也可能不同。

### 8.6. 另外三个实现的补充价值

**TauriTavern**：[会话压缩](https://github.com/Darkatse/TauriTavern/blob/85dc99089e3fcc9d3a0aafc085564bd642895261/src-tauri/crates/tt-application/src/services/agent_runtime_service/session_context.rs)、[工具循环](https://github.com/Darkatse/TauriTavern/blob/85dc99089e3fcc9d3a0aafc085564bd642895261/src-tauri/crates/tt-application/src/services/agent_runtime_service/loop_runner.rs)。`summarize_session_context()` 克隆当前请求并在末尾追加交接要求，保留原工具声明；模型若仍调用工具，则禁用调用再尝试，交接阶段的调用不会进入普通业务执行。摘要请求超限时，逐步去掉旧的完整工具组后重建；摘要输出截断则报错。提交前先用摘要加保留组重建请求并计量，确认可继续才写入记录。`session_context()` 按最新摘要和 `kept_from_seq` 恢复有效历史，循环内替换请求继续，原会话记录保留。其“旧工具组可从摘要输入移除”会牺牲证据细节，AIO 需明确恢复策略后再采用。

**Snow CLI**：[自动压缩接线](https://github.com/MayDay-wpf/snow-cli/blob/b3f0522edc8545784f6220bda66bf36a7301281a/source/hooks/conversation/core/autoCompressHandler.ts)、[摘要输入](https://github.com/MayDay-wpf/snow-cli/blob/b3f0522edc8545784f6220bda66bf36a7301281a/source/utils/core/contextCompressor.ts)、[会话承接](https://github.com/MayDay-wpf/snow-cli/blob/b3f0522edc8545784f6220bda66bf36a7301281a/source/hooks/conversation/useCommandHandler.ts)。自动压缩接在工具执行后和待处理消息前，返回重载后的消息给当前循环。标准摘要路径把历史改成文本记录，省去工具结果正文，保留最近调用链；随后创建带 `compressedFrom` 的新会话，并迁移 TODO、goal 等状态。它还把初始需求、当前需求和 goal 原文直接放进接续消息。AIO 可借鉴“任务要求由宿主提供可核对原文”，沿用当前树结构即可；新增会话 ID 会带来额外迁移成本。

**CodexPlusPlus**：[本地压缩请求处理](https://github.com/BigPizzaV3/CodexPlusPlus/blob/c9806f8c4d76a46c399fe8f76e2cbd8889f6a5ac/crates/codex-plus-core/src/protocol_proxy/local_compaction.rs)、[实验范围说明](https://github.com/BigPizzaV3/CodexPlusPlus/blob/c9806f8c4d76a46c399fe8f76e2cbd8889f6a5ac/docs/local-compaction-cache.md)。这是代理层的压缩缓存兼容功能：从同会话最近请求记录工具、instructions 与缓存参数，在摘要请求缺少这些字段时补回。当前 `input` 保持原样；补回非空工具后设置 `tool_choice: none`。代码同时记录历史前缀是否一致，文档把该检查与供应商真实缓存 Usage 分开。它印证工具声明也是需要关注的前缀差异；AIO 本身拥有完整请求材料，可在编排器直接复用，省去代理识别与字段猜补。

### 8.7. 对 AIO 首期方案的收敛建议

以下为本轮形成的候选契约，进入施工前仍需对齐 §7.1 的实际接线：

1. **共用提交，分开生成**。提交入口接收现成 `compactionSummary` 与编排器绑定的范围。主动工具直接交正文，容量兜底由内部交接请求生成正文。首期可保留现有独立摘要器作为显式降级路径，两种摘要请求的成本分别观测。
2. **优先评估独占控制调用，覆盖到调用结束**。要求 `context_compact` 独占一批；与业务工具混批时，业务工具按既有流程结算，本次压缩返回需独占重试。成功路径将该分支有效前段直到控制调用及其结果一起纳入覆盖范围，摘要放在已结算边界之后，原始调用留在历史。这样可沿用祖先区段语义，也能让参数正文退出下一轮回放。实际隐藏集合须包含此前有效摘要所覆盖的节点，防止旧历史重新出现；成功状态、摘要和范围随同一次所有者保存提交。
3. **把长回合内部边界接通**。后台交接可采用“摘要加近期完整工具组”；主动调用可采用上一项的整体交接。预算保护从有效摘要边界承接当前任务，继续使用现有用户输入队列处理最新修正。Pi 的 split-turn 和 DeepSeek 的配平区间证明回合内切分可行，AIO 需要在自己的原始路径与发送投影之间补齐对应关系。
4. **失败处理围绕已经发生的风险**。工具结果增长可能一次跨过阈值，故在下一轮裁剪前计量；只有完成有效缩减才重试原请求，次数有界。对空摘要、截断输出、取消和提交失败保留原上下文。摘要已经生成但仍放不下时，明确采用既有独立摘要或停止并提示用户；具体降级取舍继续留在 §7，避免反复重发同一个超限请求。
5. **原始目标与资源引用跟着任务走**。压缩后可附上当前明确目标和最近有效用户修正的原文，来源使用现有任务及队列状态；已撤回要求以最新状态为准。继续工作所需的资源路径和句柄写入交接。摘要节点角色、预算锚点和展示一起确定，单改角色无法解决长回合保护。
6. **先同步交接，再按数据决定优化**。本轮范围继续限于主动压缩调研及共享提交设计。后台预生成、完整历史回查、跨重启恢复和上游持有循环的 VCP 接线分别保留为后续候选；当前证据足以支持轻量同步方案。

本轮仅更新调研文档。证据来自上述本地源码检查，缓存命中、摘要质量和任务接续效果尚需实现后的真实请求验证。


人：主动摘要工具的目的是留给施工中它模型自己的自主性，但这个确实看模型的驾驭能力了，自动触发时另用相同模型起个摘要请求确实可以但机制上来说还是落在阈值触发上，可能打断当前施工
