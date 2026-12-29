# LLM Chat 上下文管道架构 (Context Pipeline Architecture)

## 1. 设计概述

LLM Chat 的上下文构建采用 **统一管道架构 (Unified Pipeline Architecture)**，将复杂的上下文组装流程整合为一个单一、可配置的处理器流水线。

这种设计的核心理念是 **"单一数据流"** 模型：

1.  **统一管道**：所有处理步骤（加载、转换、截断、注入、后处理、附件转换）都在同一个管道中按优先级顺序执行。
2.  **保留元数据**：在管道执行过程中，消息保持"中间格式"，包含原始附件引用，直到资源解析阶段才转换为最终发送格式。
3.  **灵活配置**：所有处理器都可配置、可排序、可启用/禁用，通过 `priority` 字段控制执行顺序。

## 2. 架构总览

### 2.1. 数据流向

以下 Mermaid 图展示了从用户输入到最终发送给 LLM 的完整流程（当前已实现架构）：

```mermaid
graph TD
    subgraph Input [用户输入层]
        A1(用户输入消息) --> A2{宏与附件处理}
        A2 --> A3[创建消息节点]
    end

    subgraph Pipeline [统一上下文管道]
        direction TB
        P1[1. 会话加载器<br/>priority: 100]
        P0[2. 异步任务处理器<br/>priority: 110]
        P2[3. 正则处理器<br/>priority: 200]
        P3[4. 转写与文本提取器<br/>priority: 250]
        P4[5. 世界书处理器<br/>priority: 300]
        P5[6. 注入组装器<br/>priority: 400]
        P6[7. 思绪处理器<br/>priority: 450]
        P7[8. 会话变量处理器<br/>priority: 500]
        P8[9. Token 限制器<br/>priority: 600]
        P9[10. 消息格式化器<br/>priority: 800]
        P10[11. Base64 资源解析器<br/>priority: 10000]
        P11[12. VCP 记忆与环境<br/>priority: 10100]

        P1 --> P0 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7 --> P8 --> P9 --> P10 --> P11
    end

    A3 --> Pipeline
    P11 --> Final((发送至 LLM))

```

### 2.2. 核心概念

| 概念                        | 说明                                                                                                |
| :-------------------------- | :-------------------------------------------------------------------------------------------------- |
| **PipelineContext**         | 在管道中流动的统一数据载体，包含消息列表、元数据和共享黑板                                          |
| **ContextProcessor**        | 负责单一功能的模块化处理单元，可配置、可排序、可启用/禁用。支持通过 `configFields` 自动生成配置界面 |
| **Infrastructure Services** | 如 `MacroProcessor`，作为基础能力被处理器按需调用，而非管道步骤                                     |
| **中间格式消息**            | 在管道中流动的消息，保持附件引用格式，直到资源解析阶段由 `asset-resolver` 转换为最终格式                |

### 2.3. 执行所有者与共享处理器

[后台管道执行器](../../../../backend/chat/pipeline/executeContextPipeline.ts) 接收当前上下文、已排序且启用的处理器列表和日志/错误呈现端口。后台 `ChatPipelineRuntime` 为新作用域读取已保存的配置快照，再装配所需处理器服务。诊断跟踪失败独立隔离；普通处理错误记录后继续，`ContextDependencyError`、`PresetConfigurationError` 和取消中止组装。

[后台处理器目录](../../../../backend/chat/pipeline/processors/)包含以下生产实现：

- `createSessionLoader`：分支历史、压缩隐藏、HTML 转 Markdown 与思考块保护、推理回放、VCP 历史和附件引用。HTML 转换缓存由工厂实例持有。
- `createRegexProcessor`：请求阶段全局/Agent/用户规则优先级、角色及深度过滤。全局规则读取本次 `PipelineContext.settings.regexConfig`。
- `createWorldbookProcessors`：完整扫描、递归、分组、概率与历史时序规则，返回世界书类与默认实例。
- `createVariableProcessor`：变量定义、最近快照恢复、运算边界、消息快照和内置替换。
- `createTokenLimiter`：预设优先、历史预算与部分保留、附件尺寸约束及回放状态丢弃记录。
- `createMessageFormatters`：Agent/模型规则合并、消息及附件来源保留和推理回放保护，并返回原公开格式化函数。
- `createAsyncTaskProcessor`：从执行所有者注入的任务读取器投影最新结果、进度、失败与资产 ID。
- `createInjectionAssembler`：预设组合、分组、模型匹配、宏、私有附件、锚点/深度注入及缓存稳定的运行时上下文布局。
- `createRecallProcessors`：原 Recall 信封解析、授权绑定、自动补位、检索请求与快照片段；检索服务通过端口提供。
- `createTranscriptionProcessor`：原虚拟文本、文件占位符、转写优先级、Office 文本/图片拆分及未转写附件保留。
- `createVcpContextProcessor`：在非 VCP 文本渠道遇到匹配的记忆指令时，将组装后的消息交给 VCP 处理。
- `createAssetResolver`：原图片缩放/分片、PDF 转图、音视频与文档编码、统计延后物化和本地媒体失败提示。

`createContextProcessors` 要求显式提供全部处理器服务，通过 [执行列表](../../../../backend/chat/pipeline/processor-list.ts) 装配内置执行器；可序列化元数据统一位于 [处理器元数据](../../../../shared/chat/pipeline/processor-catalogue.ts)，处理器工厂复用同一份 ID、名称和默认值。后台按保存的开关与顺序生成本次执行列表。`service-ports.ts` 描述外部检索、任务、转写、媒体与宏服务契约。`model-match.ts`、`preset-attachments.ts` 分别保留原模型匹配和 Agent 私有附件映射，日志通过工厂注入。

后台为 Token 限制和格式化处理器注入本次构建的计数服务，复用文本缓存和长图分片计费。纯正则解析与有效图片尺寸计算位于 [共享正则规则](../../../../shared/chat/pipeline/regex.ts)、[图片尺寸计算](../../../../shared/chat/image-dimensions.ts)。

`PipelineContext.signal` 绑定执行所有者的生命周期。`executeSingleNode` 透传模型请求使用的同一信号，管道在处理器启动前、异步返回后和异常路径检查取消。停止后的运行随即退出后续管道阶段；预览调用可省略信号。

`runContextOperation` 在异步宿主服务派发前、完成后和异常路径检查信号；取消后的结果退出当前处理器，媒体和转写的普通失败回退保持原行为。正在执行的宿主服务仍需在自身实现中接入进程/网络取消，释放其资源。

`macro-engine/runtime/` 提供执行所有者隔离的注册表工厂、完整三阶段处理类及上下文/批量处理函数。原 `MacroRegistry` 入口传入 Vue 响应式 Map，原 `MacroProcessor` 入口传入全局注册表与现有错误服务；宏枚举和元数据位于纯 `definitions.ts`，原导出保留。`MacroContext.signal` 与管道相同，阻止迟到的宏结果进入后续阶段或执行跟踪。Renderer 继续通过原初始化函数注册全部内置宏；Node 宿主按能力注入完整服务后注册对应宏。

Node 测试直接装配全部处理器及核心/时间/变量/函数宏，将实际预设、世界书、Recall、任务、附件与本地音频结果送入原 OpenAI 兼容映射和 Node HTTP 传输。预算、Recall、转写及 Office 拆分使用显式夹具服务，音频使用实际临时文件字节。生产装配由 [`ChatPipelineRuntime`](../../../../backend/chat/pipeline-runtime.ts) 读取配置、插件目录与模型快照，创建宏、Recall、附件、Token 和媒体作用域，供生成、预览与统计使用。

### 2.4. 配置目录与保存所有者

- 窗口通过 `chat.readPipelineSettings` 获取目录、当前设置、默认值和版本，通过 `chat.savePipelineSettings` 提交操作身份、期望版本及开关／顺序。`contextPipelineStore` 仅持有这些可序列化投影。
- `ChatPipelineSettingsRepository` 沿用 `llm-chat/pipeline-settings.json`。首次后台保存前备份原文；保存使用跨进程锁、版本比较、原子替换及有界操作回执，重复命令可恢复原结果。已受理保存随后台退出排空。
- 0.7.1 写入的 `version: "1.0.0"` 配置在启用列表为空或全部 ID 都已失效时，沿用旧版的默认处理器。后台保存的显式选择始终含核心处理器，即使只勾选核心项，重启后也保持原选择。尚未注册的插件 ID 和文件扩展字段继续保留，窗口目录只展示当前可执行项。
- 加载无版本号或 `version: "1.0.0"` 的旧管道时，按会话加载器 → 世界书处理器 → 注入组装器修正相关项的先后关系，保留处理器开关及其他项的相对顺序。界面、预览与发送共用此结果；下次保存写入 `version: "1.1.0"`，此后的自定义排序按保存值执行。
- 保存后由宿主广播 `chat-pipeline://changed`。各窗口重新读取，读取中到达的通知补读；保存失败保留草稿和原操作身份，重试沿用该身份，显式重新加载取得最新保存态。
- 新后台作用域读取最新保存态，已运行作用域继续使用自己的快照。窗口旧插件注册入口提示在后台 JavaScript 插件的 `activate` 中注册，生产处理器由后台插件宿主持有。

### 2.5. 插件处理器

`BackendPluginRuntime` 缓存每个 JavaScript 插件代的注册目录，执行函数留在插件进程。新管道作用域捕获同一份目录和函数代理，管道配置仓储合并内置与插件元数据，生成保存态开关与排序。目录变更使旧编辑版本失效，暂时不可用的选择在保存时保留。

插件函数通过通用服务租约调用，取消与换代等待受管进程树排空。消息、日志与数据型共享黑板通过临时文件交换；后台服务对象留在原作用域。结果在验证全部可变数据、取消状态和注册身份之后提交，异常转为上下文依赖错误并中止模型请求。详见 [插件扩展指南](../../../../../docs/guide/llm-chat-plugin-guide.md)。

## 3. 统一管道设计

统一管道负责将原始数据组装成最终发送给 LLM 的上下文。下文优先级描述默认顺序；实际执行按后台保存的顺序分配优先级：

### 3.1. 执行顺序

1.  **加载会话历史** (priority: 100)：从会话树中提取活动分支，转换为中间格式消息（保留附件引用），支持 HTML 到 Markdown 的转换。这是管道的起点。
2.  **异步任务处理** (priority: 110)：检测工具调用节点中的异步任务，从后台工具任务仓储获取最新状态，并动态替换或增强节点内容。必须在消息加载后执行。
3.  **正则处理** (priority: 200)：**就地修改**消息内容，应用基于角色和深度的正则替换规则。
4.  **转写与文本提取** (priority: 250)：对音视频/图片附件进行转写，或直接读取文本附件内容并插入消息，以便后续 Token 计算。
5.  **世界书处理** (priority: 300)：执行 SillyTavern 风格的世界书关键词匹配与注入。
6.  **注入与组装** (priority: 400)：处理 Agent 预设消息（骨架、深度注入、锚点注入），执行宏处理，并与历史消息精密组装。
7.  **思绪处理** (priority: 450)：解析 Recall 信封并执行已授权的思绪召回。
8.  **会话变量处理** (priority: 500)：解析消息中的 `<svar>` 标签，维护变量状态快照，并执行 `$[...]` 变量替换。
9.  **Token 限制** (priority: 600)：**此步骤发生在注入与变量替换之后**。限制器计算所有消息的 Token 占用，优先保留预设消息，截断多余的历史消息（支持部分截断保留开头）。
10. **消息格式化** (priority: 800)：应用模型特定的格式化规则（合并 System、合并连续角色、转换 System、确保角色交替等）。
11. **Base64 资源解析** (priority: 10000)：将剩余的二进制附件引用转换为 LLM 最终发送格式。

12. **VCP 记忆与环境** (priority: 10100)：按渠道、环境宏与记忆指令决定是否提交已组装消息。

### 3.2. 内置处理器

以下是系统内置的核心处理器，按默认优先级排序：

| ID                            | 名称              | 职责                                                                | 优先级 |
| :---------------------------- | :---------------- | :------------------------------------------------------------------ | :----- |
| `primary:session-loader`      | 会话加载器        | 加载会话历史为中间格式消息（保留附件引用），支持 HTML→Markdown 转换 | 100    |
| `async-task-processor`        | 异步任务处理器    | 检测工具调用节点中的异步任务，并注入最新状态到上下文中              | 110    |
| `primary:regex-processor`     | 正则处理器        | 对历史消息应用正则规则（支持角色过滤和深度限制）                    | 200    |
| `transcription-processor`     | 转写与文本提取器  | 对音频/视频/图片转写，及读取文本附件内容，插入消息以便 Token 计算   | 250    |
| `primary:worldbook-processor` | 世界书处理器      | 执行 SillyTavern 风格的世界书关键词匹配与注入                       | 300    |
| `primary:injection-assembler` | 注入组装器        | 处理预设、注入、宏，并与历史消息组装。支持模型/渠道匹配规则         | 400    |
| `primary:recall-processor`    | 思绪处理器        | 解析 `【recall::key=value】` 并执行已授权的思绪召回                 | 450    |
| `primary:variable-processor`  | 会话变量处理器    | 处理 `<svar>` 标签并维护变量状态快照，执行 `$[...]` 替换            | 500    |
| `primary:token-limiter`       | Token 限制器      | 根据预算截断历史消息（优先保留预设消息，支持保留截断消息开头）      | 600    |
| `message-formatter`           | 消息格式化器      | 负责合并 System、合并连续角色、转换 System、确保角色交替等          | 800    |
| `asset-resolver`              | Base64 资源解析器 | 将剩余的二进制附件引用转换为最终发送格式（结构化对象或 Base64）     | 10000  |
| `primary:vcp-context-processor` | VCP 记忆与环境 | 按条件处理组装后的消息 | 10100 |

> **设计要点**：
>
> 1. **宏处理** (`macro`)：不是独立的管道处理器，而是被 `injection-assembler` 等按需调用的基础能力。
> 2. **Token 限制器位置**：优先级为 600，在 `injection-assembler` (400) 和 `variable-processor` (500) 之后执行。这确保了限制器能准确计算所有已注入消息（预设、深度注入、变量替换后内容）的 Token 占用，从而精准控制总长度。
> 3. **变量处理器**：在 Token 限制之前执行，确保被替换进去的变量内容也能被正确计入 Token 预算。
> 4. **资产解析延迟**：`asset-resolver` 排在 Token 裁剪和消息格式化之后（10000），确保 Base64 大数据不会干扰前面的文本处理和 Token 计算逻辑。

## 4. 核心处理器详解

### 4.1. 会话加载器 (Session Loader)

**职责**：

- 从会话树状结构中提取当前活动分支的线性历史记录
- 处理上下文压缩（过滤被压缩节点）
- 支持 HTML 到 Markdown 的转换以节省 Token
- 处理待发送消息预览（Pending Input）

**关键特性**：

- **压缩感知**：自动识别并隐藏被压缩的节点
- **HTML 优化**：对较旧的消息进行 HTML→Markdown 转换，保留最近 N 条消息的原始格式
- **Markdown 后处理**：清理 turndown 输出中的冗余结构（空行、注释、空链接等）
- **图片库引用**：历史消息与待发送预览共用附件清单，按原附件位置向模型提供图片 `asset_id`，转写保留引用。Chat 只把实际纳入请求的图片附件元数据授权给本轮生图工具；正文和临时转换结果不授予权限。
- **生成图片**：工具消息保留图片资产引用以展示成品。自动回送按接收模型与转写策略选择原图、转写或回执；关闭时保留有序结果 ID，续轮和历史重建均跳过原图与转写。
- **Tool 角色转换**：根据配置将 tool 角色转换为 user 角色

### 4.2. 世界书处理器 (Worldbook Processor)

**职责**：

- 实现 SillyTavern 风格的世界书系统
- 支持关键词匹配、递归、Sticky、Cooldown 等高级特性
- 处理包含组（Inclusion Groups）和权重竞争

**关键特性**：

- **扫描缓冲区**：模拟 ST 的扫描机制，支持深度扫描和全局字段匹配
- **激活逻辑**：支持 Constant、Delay、Cooldown、Sticky、Selective 等多种激活条件
- **递归注入**：支持多轮递归扫描和延迟递归层级
- **位置注入**：支持 BeforeChar、AfterChar、Depth、Outlet 等多种注入位置
- **角色过滤**：支持基于 Agent 名称和标签的过滤器

### 4.3. 注入组装器 (Injection Assembler)

**职责**：

- 处理 Agent 预设消息的分类和组装
- 执行宏处理
- 实现深度注入和锚点注入
- 支持模型匹配规则

**关键特性**：

- **消息分类**：将预设消息分为骨架、深度注入、锚点注入三类
- **高级深度配置**：支持单点（"5"）、多点（"3, 10, 15"）、循环（"10~5"）和混合语法
- **模板锚点**：支持可渲染内容的锚点（如 user_profile）
- **模型匹配**：支持基于正则表达式的模型/渠道匹配规则，动态启用/禁用预设消息
- **宏处理**：在注入前处理所有宏占位符

### 4.4. Recall 处理器与 Knowledge 目录宏

Recall 保留独立的被动召回 processor。共享信封 tokenizer 只登记 `recall` namespace，并跳过 `sourceType === "session_history"`；处理器校验参数、授权、默认值和请求构造。

- Recall 接受 `collection`、`preset`、`profile`、`limit`、`min-score`、`when`、`gate-tags`、`gate-tags-json`、`every-turns`、`entries`，目标是 `recallConfig` 中启用的集合 ID。`limit` 范围为 1 至 100，实际数量还受候选预算和命中条件限制。
- 标签默认按英文逗号分隔，旧值 `gate-tags=rust%2Casync` 仍表示两个标签。单个标签含英文逗号时改用 URL 编码的 JSON 字符串数组 `gate-tags-json`，两种参数互斥。
- `{{recall}}` 生成 Recall 信封，`{{recall_list}}` 只展示启用集合。显式空门控随预设实际投递后暂停相应集合的自动补齐。锚点缺席时沿用集合默认触发条件。缓存优化拆出的工具环境也随原工具说明的锚点投递。
- 按每条原消息中的信封位置一次替换全部结果。条目里的模板符号和占位符示例按原文保留。
- Knowledge 不注册检索信封或 processor。`{{knowledge_list}}` 只在宏阶段原位展开 `knowledgeAccess` 授权目录，不检索，也不在宏缺失时自动注入。
- 未授权 Recall ID、重复 key、非法值与历史位置参数只产生结构化诊断，不触发检索。
- Knowledge 的主动工具和上层 `mixed` 编排必须显式执行，并保留独立权限、来源和分域分数语义。

**桌面记忆回合**。Recall 和本地 VCP 上下文桥通过 [MemoryTurnCache](../../../../backend/chat/context-utils/memory-turn-cache.ts) 识别同一回合，按会话、智能体版本、渠道、模型和截至最近一次真实用户输入的分支路径及内容匹配。两者各自保留最近 8 个正式回合和 8 个预览目标，当前工具循环持有本轮结果。预览可以查看正式结果，草稿的召回只供预览。后台重启或记录淘汰后按当前配置重新召回。

- 工具续轮、补答、续写、同一问题下的助手分支沿用回合。插话入树、新用户发言或编辑原问题时重新召回。转换成 User 的工具结果、VCP 回执和压缩摘要沿用原回合。
- 两个处理器根据[同一条用户消息](../../../../backend/chat/context-utils/memory-turn.ts)定位。开启自动上下文动静分离时，自动 Recall 在该消息之前；关闭时按配置放在历史前方或本轮用户之前。历史尾部的 VCP 记忆位于本轮工具记录之前。手写 Recall 占位符原位替换，VCP 的显式深度和特定消息锚点按预设定位。
- 每次组装先检查 Recall 集合绑定，再按绑定、召回设置和占位符原文复用展开结果。召回查询、关键词扫描和轮数判断以本轮用户输入为界。主动检索工具和实时工具环境仍按请求运行。

### 4.5. Token 限制器 (Token Limiter)

**职责**：

- 根据预算截断历史消息
- 优先保留预设消息
- 支持部分截断保留开头

**位置**: Token 限制器 ([`token-limiter.ts`](../../../../backend/chat/pipeline/processors/token-limiter.ts)) 位于注入组装器之后（`priority: 600`）、消息格式化之前运行。这意味着它能感知到所有将被发送的消息（包括刚刚注入的预设、档案、Recall 结果、会话变量替换结果）。

**预算与裁剪**：

- 当前请求预算包括正文、附件、原生工具声明及历史中的协议交换。本轮原生工具交换与已保存历史共用加载和定位路径，调用与结果以完整区段进入注入组装。请求标记的必需历史通过 `requiredHistoryIds` 及合并来源识别，与预设和注入一起优先保留。
- 旧历史从新到旧保留。遇到原生工具交换且整段放不下时停止向前保留；其协议交换保持整体。
- 配置 `retainedCharacters` 后，可尝试保留首条超额历史的开头；有序内容块通过共享截断函数处理，精确回放材料沿用保护规则。截断后的消息重新计费。
- 生产请求中，必需材料已超出预算时返回可行动的预算错误。自动裁剪关闭时保留原历史，由最终请求校验判断容量。
- `tokenLimiterStats` 记录历史裁剪与节省信息；回放信息被丢弃时记录对应原因。详细输入与算法见[Token 限制器](./context-processors/token-limiter.md)。

### 4.6. 会话变量处理器 (Variable Processor)

**职责**：

- 解析消息中的 `<svar>` 标签并维护变量状态。
- 实现变量快照机制，支持在分支切换和压缩后恢复状态。
- 执行内置替换符 `$[...]` 的动态渲染。

**关键特性**：

- **标签解析**：支持 `<svar name="path" op="+" value="1" />` 语法。
- **快照回溯**：从后往前寻找最近的消息元数据快照 (`sessionVariableSnapshot`) 作为计算起点。
- **持久化**：在检测到变更或节点被压缩时，将当前状态快照存入消息元数据。
- **内置函数**：支持 `$[svars::table]` 等内置格式化函数，将所有可见变量渲染为表格或列表。

### 4.7. 消息格式化器 (Message Formatter)

**职责**：

- 应用模型特定的格式化规则。
- 支持 Agent 和模型的配置合并。

**子处理器**：

1.  **合并 System 消息到头部** (`post:merge-system-to-head`, priority: 810)：将所有 system 消息合并为一条。
2.  **合并连续相同角色** (`post:merge-consecutive-roles`, priority: 820)：合并连续出现的相同角色消息。
3.  **转换 System 为 User** (`post:convert-system-to-user`, priority: 830)：将 system 角色转换为 user。
4.  **确保角色交替** (`post:ensure-alternating-roles`, priority: 840)：强制实现 user 和 assistant 的严格交替。

**配置合并策略**：默认状态 → 模型规则覆盖 → Agent 规则覆盖。

### 4.8. Base64 资源解析器 (Asset Resolver)

**职责**：

- 将中间格式消息中的附件引用转换为最终发送格式
- 处理图片、文档、音频、视频等多种类型

**关键特性**：

- **PDF 智能转换**：如果模型不支持原生 PDF 但支持视觉，自动将 PDF 转换为图片序列
- **格式适配**：根据模型能力选择合适的发送格式（base64 或结构化对象）
- **错误处理**：单个附件失败不影响其他附件的处理

## 5. 中间格式消息与资产解析

### 5.1. 中间格式消息

在管道执行过程中，消息保持"中间格式"，其特点是：

```typescript
interface ProcessableMessage {
  role: "system" | "user" | "assistant" | "tool";
  // 内容可以是纯文本，或包含附件引用的特殊结构
  content: string | LlmMessageContent[];
  // 附件引用信息（在 asset-resolver 之前保留）
  _attachments?: Asset[];
  // 来源类型标识
  sourceType?:
    | "session_history"
    | "agent_preset"
    | "depth_injection"
    | "anchor_injection"
    | "merged";
  // 来源 ID（用于追溯）
  sourceId?: string;
  // 其他元数据...
}
```

管道契约见 [PipelineContext](../../../../shared/chat/pipeline/types.ts)，中间消息见[共享上下文类型](../../../../shared/chat/context.ts)。

### 5.2. Base64 资源解析器 (`asset-resolver`)

`asset-resolver` 处理器的职责（处理二进制附件及无正文媒体请求兼容）：

1.  **识别附件引用**：扫描所有消息的 `_attachments` 字段，找出剩余的二进制附件（文本类型的附件已在 `transcription-processor` 中被消费）。
2.  **转换为最终格式**：根据模型能力和设置，将附件引用转换为：
    - 对于图片：转换为 `{ type: "image", imageBase64: "..." }` 格式（项目内部统一格式）。
    - 对于文档/音视频：转换为 `{ type: "document" | "audio" | "video", source: { type: "base64", media_type: "...", data: "..." } }` 结构化对象。
    - 历史附件和工具回执沿用资产 ID 与路径。读取旧索引时按实际轨道校正音视频类型，内嵌封面仍按音频处理。Responses 通过本地引用按需读取资产库视频，纯音轨直接进入音频输入。
    - Gemini 的 MP4、AAC、WebM 音频和部分网关容易漏读的格式，以及 Responses 的 Matroska 等容器，由 FFmpeg 把本轮副本转成 MP3。转换完成后清理临时文件，资产库保留原件。
3.  **更新消息内容**：工具附件读取或转换失败时，回执后附上文件名和失败阶段。将转换后的结构化内容追加到消息的 `content` 字段。
4.  **记录转换日志**：在 `PipelineContext.logs` 中记录转换详情。

「聊天设置 → 通用设置 → 媒体附件消息补充占位文本」默认开启，沿用 `requestSettings.imageOnlyMessagePlaceholder` 配置键及用户已有选择。资源解析完成后，若 `user` 消息仅含图片、音频、视频、文档及空白文本，则在最前面按最终内容类型补充 `[图片]`、`[音频]`、`[视频]` 或 `[文档]`；混合附件按出现顺序合并标签，同类标签去重。已有正文或转写文本时保持原样，附件全部解析失败时跳过补写；已结构化媒体和 PDF 转图片同样适用。占位文本只写入管道消息，会话记录保持原样。

上下文分析器直接读取本次完整管道生成的最终 `content`，按原附件分组，用紧凑缩略图依次显示切片、缩放压缩后的图片和 PDF 转图结果，图片可放大浏览，并展示实际解码尺寸、格式及字节大小；音视频和原生文档沿用最终媒体内容预览。解析器在完整预览中通过 `_attachmentPreviews` 记录原附件名称与最终内容位置，位置在占位文本补齐后确定，媒体字节只存于消息内容。文件名显示于组标题，「查看原附件」入口提供原文件卡片和尺寸对照；已有处理结果的原附件收进该入口，其他附件继续使用小卡片。转写与文本提取结果显示于消息正文。图片处理继续复用后台现有结果内存池；被动统计沿用元数据估算。

聊天附件按原文件大小读取，单文件读取和上下文快照缓存的上限均为 64 MiB。普通附件转为 Base64 后直接交给协议适配层，发送时仍受模型上下文和渠道请求大小限制。工具自动回传的媒体单独计算大小。

分析器遇到单文件读取或快照总量超限时，保留该附件的元数据参与估算，继续处理其余附件。分析器顶部可展开查看超限文件和原因。

VCP 后续合并文本或追加媒体后，沿用原有媒体对象重新计算附件内容位置，保持原附件分组与最终消息一致。

### 5.3. 配置合并策略 (Agent 与模型的协同)

为了兼顾灵活性与一致性，处理器配置采用两级合并策略，遵循 **"Agent 优先，模型兜底"** 的原则。

**合并逻辑**:

在执行管道之前，会进行以下合并：

1.  **加载模型配置**: 获取当前模型定义的默认处理器配置列表（包含启用状态和参数）。
2.  **加载 Agent 配置**: 获取当前 Agent 定义的处理器配置列表（包含启用状态和参数）。
3.  **执行合并**:
    - 如果某个处理器仅在模型配置中存在，则直接使用模型配置。
    - 如果某个处理器仅在 Agent 配置中存在，则直接使用 Agent 配置。
    - 如果某个处理器在两者中都存在（ID 相同），则**Agent 配置完全覆盖模型配置**。这是为了确保 Agent 的特定需求（如特定的 Prompt 风格）总是优先于模型的默认行为。

通过这种方式，模型可以携带一套"最佳实践"的默认处理器配置，而 Agent 依然拥有最终的决定权。

## 6. 接口定义

### 6.1. PipelineContext

```typescript
export interface PipelineContext {
  readonly signal?: AbortSignal;
  // --- 核心可变数据 ---
  /**
   * 当前正在构建的消息列表。
   * 处理器可以直接修改此数组（增删改）。
   */
  messages: ProcessableMessage[];

  // --- 只读元数据 ---
  readonly session: ChatSession;
  readonly userProfile?: UserProfile;
  readonly agentConfig: ChatAgent; // 完整的智能体配置
  readonly settings: ChatSettings; // 全局聊天设置
  readonly capabilities?: ModelCapabilities;
  readonly timestamp: number;

  // --- 共享黑板 (Shared Blackboard) ---
  /**
   * 用于处理器之间传递临时数据。
   * 例如：图像分析器提取的描述可以存放在这里，供后续的 Prompt 处理器读取。
   */
  sharedData: Map<string, any>;

  // --- 日志记录 ---
  /**
   * 处理器可以记录处理日志，用于调试和可视化展示。
   */
  logs: Array<{
    processorId: string;
    level: "info" | "warn" | "error";
    message: string;
    details?: any;
  }>;
}
```

### 6.2. ContextProcessor

```typescript
export interface ContextProcessorDescriptor {
  /** 唯一标识符 (例如: 'primary:session-loader') */
  id: string;

  /** 显示名称 (例如: '会话加载器') */
  name: string;

  /** 描述信息 */
  description: string;

  /**
   * 执行优先级 (数字越小越靠前)
   * 目录提供默认顺序，后台按保存顺序分配执行优先级。
   */
  priority: number;

  /** 图标 (Lucide 图标名或 URL) */
  icon?: string;

  /** 是否为系统核心处理器（主管道始终启用） */
  isCore?: boolean;

  /** 默认启用状态 */
  defaultEnabled?: boolean;

  /**
   * 配置组件 (可选)
   * 如果处理器有自定义配置，可以返回一个 Vue 组件名称
   */
  configComponent?: string;

  /**
   * 配置字段定义 (可选)
   * 用于自动生成简单的配置 UI，无需编写自定义组件
   */
  configFields?: ProcessorConfigField[];
}

export interface ContextProcessor extends ContextProcessorDescriptor {
  execute(context: PipelineContext): Promise<void>;
}

export interface ProcessorConfigField {
  key: string;
  label: string;
  type?: "text" | "number" | "boolean" | "select";
  placeholder?: string;
  default?: any;
  options?: { label: string; value: any }[];
}
```

## 性能与统计调度

分词器冷加载使用 `bun run perf:context:cold`。

### 性能复用与统计调度约定

- `getContextTokenCalculator(context)` 在 `sharedData` 中保存本次构建的文本计数作用域；限制器、格式化、预览与最终计数共享计算结果。文本缓存按模型及分词器身份区分，注册表变化失效，单个构建最多保留 8192 项 / 8Mi 字符。媒体成本按当前附件与缩放选项计算。开启 `requestSettings.longImageSlicing` 后，scope 的媒体计数入口先取得共享切分方案，按每片尺寸累计；资产物化复用请求内同一方案，再执行模型安全缩放及 Agent 压缩。被动统计只读取已缓存方案，待准备长图继续标记为估算。
- 分词器引擎合并同 profile 的在途加载；缓存或注册表代际变化后，旧加载停止回填。
- 分词器引擎还按实际 profile 与文本复用成功分词的原始计数，供后续发送、预览和统计共享，上限 8192 项 / 8Mi 字符。置信度与校准参数逐次应用，注册表、资产读取入口变更或清理缓存时释放计数；失败计算可重试。附件成本继续按本次配置计算。
- 后台图片服务在进程内跨构建复用成功的缩放、压缩结果和图片尺寸，按图片内容 SHA-256、尺寸限制、格式与质量区分，上限 256 项 / 64MiB，按最近使用淘汰，服务关闭时释放。池中保留独立编码字节与尺寸，调用方取得副本；每轮仍通过当前附件读取和权限检查取得源字节。文件内容或处理参数变化后重新计算，取消与失败保留重试机会。长图分析和切片生成沿用现有请求内方案，Base64 每次生成。
- 自动统计串行执行并合并最新请求；监听源变化立即使旧结果失效，发送结束撤销待执行防抖，作用域销毁后停止排队与回写。
- 世界书在本次扫描缓冲内按深度与字段开关复用原文及小写文本；新增递归内容后失效。缓冲上限 64 项 / 8Mi 字符，预留原文与小写两份成本。
- HTML→Markdown 的纯文本转换结果按原文与思考标签规则进行有界复用，上限 256 项 / 输入输出合计 8Mi 字符。转换开关与最近消息保留范围逐次判断，节点元数据与附件逐次投影。
- 正则编译结果只在本轮构建内复用，逐条替换前重置 lastIndex；规则按现有优先级、角色和深度顺序执行。

2026-12-09 使用 Bun 1.4.4、GPT-4o 词表复查文本计数：每轮新建请求缓存、保留历史并追加一条消息，后续 5 轮取中位数。100 条约 7.9 万字符由 30.7ms 降至 1.2ms；1000 条约 79.3 万字符由 357.3ms 降至 5.4ms，各轮 Token 总数一致。这组数据只覆盖文本分词，词表已预热；1000 条首次计数由 309.3ms 增至 355.0ms，收益集中在后续构建对历史文本的复用。完整上下文仍包括配置读取、宏、召回与附件处理。

同日使用日用 Tauri 的三条真实会话副本，沿最长已完成分支追加一条短消息，通过 `executeSingleNode` 运行至 `beforeRequest`，对照组仅关闭上述引擎原始计数缓存，后续三轮取中位数。组装后约 82.6 万字符的样本，管道耗时由 1372.7ms 降至 14.7ms，首次仍需 1347.4ms；包含探针会话加载、scope 准备和释放的总耗时由 1428.7ms 降至 77.1ms。含两张图片、约 4.6 万字符的样本由 1633.1ms 至 1621.4ms，其中附件解析约 1612ms、图片缩放压缩约 1232ms。约 169.6 万字符的样本计得 672525 Token，超过配置的 524288 上限，17.9ms 为组装并执行预算拒绝的耗时。测试沿用已保存转写，关闭请求快照记录，未发送模型请求；三个样本均走当前会跳过本地 VCP 记忆桥的文本通道分支。外层复用预览入口准备绑定，测试总耗时包含探针开销；动态宏未冻结，两组总 Token 相差 1。

随后启用图片结果内存池，使用同一会话副本和发送边界探针复查：两张图片样本的后续三轮管道中位数由 1621.4ms 降至 146.6ms，附件解析由 1612.0ms 降至 132.7ms，缩放压缩入口由 1232.2ms 降至 3.7ms，尺寸读取由 291.5ms 降至 3.8ms。最终消息数、字符数与总 Token 保持一致。缓存后的首次管道仍需 3403.4ms，收益来自同进程后续构建的复用；长图分析与切片生成仍按本次配置执行。

### VCP 记忆与环境

`primary:vcp-context-processor` 默认在消息格式化与附件解析后运行。按 `isVcpRequestChannel` 判断请求路线：走 VCP 时保留指令；普通渠道通过后台任务 `vcp:VCPContextBridge/ResolveContext` 一次处理选中的系统环境模板和记忆指令，回填整组消息及 Base64Memo 图片。AIO 的上下文预算按原配置执行。使用方法与失败处理见 [VCP 连接器架构](../../../vcp-connector/ARCHITECTURE.md#aio-请求前记忆检索)。
