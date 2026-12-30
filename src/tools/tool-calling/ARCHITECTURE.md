# Tool Calling: 架构与开发者指南

> 生产链路：[聊天工具循环](../../backend/chat/tool-cycle-runtime.ts) 解析模型调用，[后台工具运行时](../../backend/tools/runtime.ts) 持有任务、审批和结果。可用方法从[服务装配](../../backend/services.ts)进入[后台发现目录](../../backend/tools/discovery.ts)。窗口的测试页面、任务卡和审批弹窗使用同一套后台服务。

本文档描述 `tool-calling` 模块的内部架构、设计理念与数据流，为后续开发和维护提供清晰指引。

## 1. 模块定位

`tool-calling` 是 AIO Hub 的**工具调用基础设施**。它为 LLM 智能体提供了一套完整的"感知工具 → 生成调用 → 解析执行 → 回注结果"闭环能力，使 LLM 能够在对话过程中主动调用系统中已注册的工具方法。

该模块同时提供了一个内置的**调试测试界面 (ToolCallingTester)**，用于在开发阶段验证工具发现、协议解析和方法执行的正确性。

## 2. 核心概念

### 2.1. 工具调用周期 (Tool Call Cycle)

一个完整的工具调用周期由三个阶段组成：

```
LLM 回复文本 ──→ [解析] ──→ ParsedToolRequest[] ──→ [执行] ──→ ToolExecutionResult[] ──→ [格式化] ──→ 注入上下文
```

1. **解析 (Parse)**: 从 LLM 的回复文本中提取结构化的工具调用请求块。
2. **执行 (Execute)**: 将解析出的请求路由到对应的工具方法并执行。
3. **格式化 (Format)**: 将执行结果格式化为协议规定的文本，回注到对话上下文中供 LLM 继续推理。

本地聊天回传给模型的工具正文单条最多 128 KiB，一批合计 256 KiB。后台任务保留原始结果。工具附件按 Base64 编码后的大小计算，单项最多 12 MiB，合计最多 16 MiB。资产库中的工具附件超限时，聊天保留工具回执和文件提示。用户上传的附件单独处理，详见[上下文管道](../llm-chat/docs/architecture/context-pipeline.md)第 5.2 节。VCP 分布式结果在节点出口限制文本和内联媒体。

当前回合的原生工具交互和声明纳入发送预算。模型与 Agent 均没有正数上下文上限时使用 32,000 输入 Token 的本地兜底。关闭自动裁剪后保留历史，发送前仍检查 Token 用量。

同步工具的对象结果可通过 `ToolResultWithLocalMedia.localMedia` 返回本地媒体路径引用；`ToolMethodResult` 信封也支持该字段。执行器将引用提取到 `ToolExecutionResult.localMedia`，并在 JSON 文本中保留其余返回字段。聊天编排器把引用保存到工具消息节点的 `localMedia`；发送时由统一媒体解析管道按需安全读取原文件。带媒体引用的工具消息在上下文中使用 `user` 角色，以兼容模型媒体输入。原生工具回放保留原始调用和结果，并在工具结果之后追加 `user` 媒体消息；本地文件、资产库和 VCP 媒体均沿用此路径，`receipt` 仅保留回执。VCP 分布式调用通过节点协议层安全读取引用，在同次 `tool_result.result.content` 中返回 data URL 媒体块，详见 [分布式媒体结果](../vcp-connector/ARCHITECTURE.md#242-分布式媒体结果)。

### 2.2. 协议 (Protocol)

协议定义了 LLM 与工具调用系统之间的**通信格式**。它决定了：

- 工具定义如何呈现给 LLM（Prompt 格式）
- 协议使用说明（Usage Instructions）
- LLM 如何表达调用意图（请求格式）
- 执行结果如何反馈给 LLM（结果格式）

当前实现了 **VCP (Variable & Command Protocol)** 协议，架构预留了多协议扩展能力。

### 2.3. 工具发现 (Tool Discovery)

桌面工具目录来自 `tools.list`，由 `src/services/tool-catalog.ts` 保存可丢弃的界面投影。发现服务只公开已运行服务的 `agentCallable` 方法，以及标记 `hasContext` 的扩展。展示名称、图标与版本可从本地展示注册补充。

聊天执行一批调用前，仅刷新该批引用工具的动态方法。任务提交时的定向刷新在任务写队列外执行，并纳入可取消查询的生命周期；接受前再次检查重复回执、工具可用状态，并读取当前保存的 Agent 权限。相同操作的回执查询会等待正在提交的请求，保持失败重试时的去重行为。

后台目录可携带数据型 `settingsFields`，Agent 工具配置区按字面字段名生成覆盖表单，继续保存到 `toolCallConfig.toolSettings`。全局配置通过 `tools.getToolSettings/saveToolSettings` 定向读写；字段和保存值由后台校验，执行优先级为服务默认值、全局保存值、Agent 保存值、显式参数。说明按文本展示，私密默认值通过专用设置响应提供。

工具启停使用独立队列串行应用，等待方法退出与资源释放时让出任务写队列，供其他任务完成、取消和审批落盘。配置提交基于当时最新的任务状态；遇到并发配置修改时返回版本冲突并恢复已保存的可用状态。启用配置保存完成前，调用仍遵循已保存的停用策略。配置恢复和数据库整理会拒绝与启停交叠。

VCP 分布式请求通过私有 `vcpTools.submit` 复用后台任务。后台解析别名与参数，检查保存态暴露配置，在领域审批后复查权限；任务记录 VCP 来源、接收端 origin 和独立总期限，服务端请求重试复用原回执。协议窗口展示后台审批并执行显式取消，细节见 [VCP 架构](../vcp-connector/ARCHITECTURE.md)。

### 2.4. 环境与工具上下文 (Context)

后台 `ToolService.getExtraPromptContext(settings, signal)` 提供实时上下文。前端通过 `tools.getContext` 读取；后台合并领域默认值、全局设置和本次扩展配置，并持有可取消租约。

后台方法的第二参数为 `ToolCallContext`，包含任务引用、执行信号、配置快照、进度回调和 `requestApproval()`。`submitAgent` 从 Bun 的 Agent 权威仓储解析身份、保存版本和知识库权限，冻结到接受快照后传入领域方法；已切换的服务为通用计算与显式审批的进程能力。知识库领域服务随后复用该上下文。

为了优化性能，系统将**工具定义**（静态）与**上下文**（动态）分离：

- `{{tools}}`：包含工具的 Schema 和用法，适合 Prompt 缓存。
- `{{tool_context}}`：包含实时的环境信息（由所有已启用的工具和环境扩展提供），建议放在 Prompt 末尾。

### 2.5. 配置 (ToolCallConfig)

工具调用的行为由 [`ToolCallConfig`](../../shared/agents/types.ts) 控制，该配置挂载在智能体 (ChatAgent) 上，支持以下维度：

| 字段                 | 类型                      | 说明                                                                    |
| -------------------- | ------------------------- | ----------------------------------------------------------------------- |
| `enabled`            | `boolean`                 | 总开关                                                                  |
| `approveAll`         | `boolean`                 | 不审批，授权与底层禁止检查仍生效 |
| `mode`               | `"auto" \| "manual"`      | 规则自动或手动，approveAll 优先                                |
| `toolToggles`        | `Record<string, boolean>` | 按工具 ID 的独立启用开关                                                |
| `autoApproveTools`   | `Record<string, boolean>` | 按工具 ID 的独立自动批准开关                                            |
| `defaultToolEnabled` | `boolean`                 | 未在 toolToggles 中指定的工具的默认状态                                 |
| `defaultAutoApprove` | `boolean`                 | 未在 autoApproveTools 中指定的工具的默认自动批准状态                    |
| `maxIterations`      | `number`                  | 最大迭代轮次（防止死循环）                                              |
| `timeout`            | `number`                  | 普通方法默认执行时长（ms），方法默认值和领域计时优先；旧值 0 使用 30 秒 |
| `protocol`           | `"vcp"`                   | 使用的通信协议                                                          |

请求、执行结果、审批安全上下文与协议接口归 `src/shared/tool-calling/{types,protocol}.ts`，Agent 的 `ToolCallConfig` 直接引用 `src/shared/agents/types.ts`，异步任务契约直接引用 `src/shared/runtime/async-task.ts`。工作台持有 Vue 适配、目录展示与人工操作。

## 3. 架构总览

```
tool-calling/
├── core/
│   ├── protocols/
│   │   └── vcp-protocol.ts         # VCP 协议实现
│   ├── discovery.ts                # 工具发现服务
│   ├── parser.ts                   # 解析器（协议委托 + 错误处理）
│   ├── request-executor.ts         # 共享提交、审批观察和结果呈现
│   ├── cycle.ts                    # 可注入的生产工具周期
│   ├── executor.ts                 # 前端后台客户端适配
│   └── engine.ts                   # 前端目录和周期适配
├── composables/
│   └── useToolCalling.ts           # Vue Composable 封装
├── components/
│   ├── DiscoveryPane.vue           # 工具库浏览面板
│   ├── ExecutorPane.vue            # 执行沙盒面板（主容器）
│   ├── ParserPane.vue              # 解析器验证面板
│   └── executor/                   # 执行器专用子组件
│       ├── ExecutionResultCard.vue # 结果展示卡片
│       └── ParameterForm.vue       # 动态参数表单
├── tool-calling.presentation.ts    # 工具 UI 注册
└── ToolCallingTester.vue           # 测试界面主组件
```

### 3.1. 分层架构

```text
页面／聊天适配 → 协议解析与目录投影 → 后台命令客户端
                                      ↓
                           Bun 任务接受与审批落盘
                                      ↓
                         注册表租约 → 领域服务执行
                                      ↓
                           快照／进度／结果 → 界面
```

`src/backend/tools/runtime.ts` 持有任务和审批，`registry.ts` 持有服务、工厂及资源。窗口结束观察后，后台继续持有已接受任务。主聊天生成由 `src/backend/chat/generation-runtime.ts` 受理，工具循环由 `tool-cycle-runtime.ts` 执行，窗口负责观察流式投影和提交控制命令。

`src/backend/chat/tool-cycle-runtime.ts` 已装配内部生成所属的工具周期。它与前端共用 `cycle.ts`、`request-executor.ts` 及 `vcp-protocol-core.ts` 的完整生产算法，目录、日志和任务客户端由各宿主注入。旧 `engine.ts`、`executor.ts`、`vcp-protocol.ts` 保留前端薄适配，现有调用入口延续原交互。

内部接受将会话／生成归属写入持久工具任务并参与操作指纹。父生成停止或释放时显式取消所属任务，等待迟到接受回执与真实调用租约收尾；窗口结束观察继续沿原任务生命周期处理。并行待审批任务共同决定生成的等待状态，决策仍走持久审批命令。完整聊天发送及规则／JEV／LLM／人工审批策略、审计已由同一后台执行；模型审批设置由下述版本化仓储提供保存态。

聊天工具节点中的调用在提交前使用 `pending`（排队中），节点保持执行态；收到后台 `waitingApproval` 回执后才投影为 `awaiting_approval`。同轮普通调用一起发起审批，已批准的后续调用在前序任务结束前保持排队。普通视图和紧凑视图的标题均显示当前状态，执行中附带转圈图标；展开列表按调用分别显示“执行中”“排队中”“等待确认”等状态，全部调用排队时整组显示“排队中”。

### 3.2. 审批模型配置

全局审批模型由 `src/backend/tools/approval-settings.ts` 统一保存，后台审批和窗口编辑读取同一仓储。`approvalSettings.read/save` 提供版本快照、幂等保存回执与冲突保护；`ApprovalModelSettings.vue` 为每个编辑器独立持有草稿，跨窗口通知只自动更新干净表单。保存后新审核读取新配置，进行中的审核保留原快照。历史文件备份、归档恢复、校验和退出排空沿共享文档所有者处理，详见[工具自动审批仲裁](../../../docs/architecture/tool-approval-arbitration.md)。

### 3.3. 历史异步任务

窗口时代的 `tool-calling/async-tasks.json` 由后台启动接管，完整校验后先在 `tool-calling/backups/` 保存原字节，再与迁移来源记录一并写入工具 SQLite。原任务 ID、结果、错误、进度与关联资产保留；等待／运行记录由后台恢复为中断。原文件保持只读，旧参数、日志及扩展字段留在精确保留的来源备份中。

迁入任务共用冷热归档、分页历史、定向读取及结果清理。重复来源读取优先保留现有回执和已清理标记；来源新增历史按身份合并，旧文件损坏、任务身份冲突或备份失败时，整批旧记录暂缓导入，后台任务页显示处理提示。已入库任务照常使用，修复来源后重启可再次导入。聊天卡片和沙盒结果卡片仅持有后台观察，离开卡片释放订阅；旧任务重新执行通过当前工具目录显式发起，沿现有权限和参数检查处理。

生产上下文按任务 ID 异步读取后台冷／热记录，识别 `_historyRole` 保留的原工具角色，并将结果资产加入该消息附件供后续转写与资源解析。前端 `asyncTaskStore` 为定向观察投影；旧 TaskManager、TaskStore、TaskExecutor、Registry、动作层与未使用监控组件已移除。

## 4. 核心层详解

### 4.1. 协议抽象 (`src/shared/tool-calling/protocol.ts`)

[`ToolCallingProtocol`](../../shared/tool-calling/protocol.ts) 接口定义了协议必须实现的三个能力：

```typescript
interface ToolCallingProtocol {
  readonly id: string;
  generateToolDefinitions(input: ToolDefinitionInput[]): string; // 生成工具定义 Prompt
  generateUsageInstructions(): string; // 生成协议使用说明（注入 Prompt）
  parseToolRequests(finalText: string): ParsedToolRequest[]; // 从文本解析请求
  formatToolResults(results: ToolExecutionResult[]): string; // 格式化执行结果
}
```

[`ToolDefinitionInput`](../../shared/tool-calling/protocol.ts) 携带工具 ID、显示名称和方法元数据列表，由发现服务提供。

### 4.2. VCP 协议 (`core/protocols/vcp-protocol.ts`)

VCP (Variable & Command Protocol) 是当前唯一实现的协议，采用**文本标记**方式通信，对 LLM 友好。

请求边界由共享 `vcp-request-scan.ts` 复用纯 Tokenizer 的严格模式，执行和聊天过程折叠读取同一结果。Markdown 围栏、行内代码、HTML `pre/code`、转义标记和工具结果正文保留字面含义。执行与展示通过共享 `vcp-fields.ts` 读取标准、ESCAPE、exp 和未闭合字段；执行侧继续校验必需参数，展示侧的模糊围栏恢复保持独立。

#### 4.2.1. 标记语法

VCP 使用以下标记对：

| 标记                                                                            | 用途                             |
| ------------------------------------------------------------------------------- | -------------------------------- |
| `<<<[TOOL_DEFINITION]>>>` / `<<<[END_TOOL_DEFINITION]>>>`                       | 工具定义块（注入 System Prompt） |
| `<<<[TOOL_REQUEST]>>>` / `<<<[END_TOOL_REQUEST]>>>`                             | 工具调用请求块（LLM 输出）       |
| `<<<[TOOL_RESULT]>>>` / `<<<[END_TOOL_RESULT]>>>`                               | 执行结果块（回注上下文）         |
| `<<<[VCP_TOOL_BATCH_START:<时间戳>]>>>` / `<<<[VCP_TOOL_BATCH_END:<时间戳>]>>>` | 服务端整轮工具返回隔离           |

#### 4.2.2. 参数编码

VCP 使用**中文书名号分隔符**编码键值对：

```
key:「始」value「末」
```

这种设计的优势：

- 避免与 JSON/XML 等常见格式冲突
- 支持多行值（值内可包含换行符）
- LLM 容易学习和生成

#### 4.2.3. 请求示例

**单次调用：**

```
<<<[TOOL_REQUEST]>>>
tool_name:「始」directory-tree「末」,
command:「始」listFiles「末」,
path:「始」src/tools「末」
<<<[END_TOOL_REQUEST]>>>
```

**批量调用（相同工具）：**

```
<<<[TOOL_REQUEST]>>>
tool_name:「始」directory-tree「末」,
command1:「始」listFiles「末」,
path1:「始」src/tools「末」,
command2:「始」readFile「末」,
path2:「始」src/main.ts「末」
<<<[END_TOOL_REQUEST]>>>
```

#### 4.2.4. 解析机制

解析器 ([`parseToolRequests()`](../../shared/tool-calling/vcp-protocol-core.ts)) 的工作流程：

1. **代码块隔离**：使用复合正则扫描全文，自动跳过 Markdown 代码块（` ``` `）和行内代码，防止解析到示例代码中的伪请求。
2. **块提取与坏块恢复**：定位非代码块区域的 `<<<[TOOL_REQUEST]>>>` ... `<<<[END_TOOL_REQUEST]>>>` 块；标准块在结束标记前遇到新的请求起始标记时会丢弃当前坏块并从新标记恢复扫描，避免把两个请求合并。`TOOL_REQUEST_ESCAPE` / `END_TOOL_REQUEST_ESCAPE` 归属转义字面量，独立出现时按普通文本保留；请求恢复仅以新的标准 `TOOL_REQUEST` 为起点。`「始ESCAPE」...「末ESCAPE」` 参数值转义围栏内的请求标记属于转义内容，扫描块边界时会整段跳过，不会触发坏块恢复（与 VCPToolBox `_findBlockEnd` 语义一致）。该边界规则由 [`findVcpBlockBoundary()`](../../utils/vcpBlockBoundary.ts) 复用到执行解析和富文本 Tokenizer。已定位结束标记时，候选起点只搜索其前方，并保留跨边界标记的完整匹配范围；先出现的 ESCAPE 值继续整段跳过后重新定位边界。
3. **参数提取** ([`parseSingleToolRequest()`](../../shared/tool-calling/vcp-protocol-core.ts))：
   - 使用正则 `([a-zA-Z0-9_-]+):\s*「始」([\s\S]*?)「末」` 提取键值对。
   - **转义还原**：完整提取 `「始ESCAPE」...「末ESCAPE」` 参数后，通过 `src/utils/vcpEscapedLiterals.ts` 还原转义请求标记与参数定界符，供执行和展示共用；保留原始请求文本。普通参数及 `exp` 参数沿用原值。
   - **容错处理**：检测未闭合的 `「始」` 标记并尝试提取。
   - **ID 转换**：将 `tool_name` 中的下划线 `_` 转回连字符 `-`（如 `directory_tree` -> `directory-tree`）。
   - **批量拆分**：识别带数字后缀的键（如 `command1`, `path1`），自动拆分为多个独立的 `ParsedToolRequest`。

真实 VCP 渠道复测时，可核对同一条响应里出现未闭合请求块后，合法后续请求仍会执行且显示对应结果。

#### 4.2.5. 工具定义生成

[`generateToolDefinitions()`](../../shared/tool-calling/vcp-protocol-core.ts) 为每个 `agentCallable` 方法生成一个定义块，包含：

- `tool_name`: 工具显示名称
- `command`: 方法命令名（优先使用 `protocolConfig.vcpCommand`，回退到 `method.name`）
- `description`: 方法描述
- `parameters`: JSON 格式的参数列表（含类型、必填、默认值等）
- `example`: 调用示例

#### 4.2.6. 服务端工具返回批次

VCPToolBox 的 `docs/TOOL_RESULT_BATCH_PROTOCOL.md` 定义整轮工具返回隔离格式：

```text
<<<[VCP_TOOL_BATCH_START:2026-10-30T11:16:59.391+08:00]>>>
工具结果与本轮摘要原文
<<<[VCP_TOOL_BATCH_END:2026-10-30T11:16:59.391+08:00]>>>
```

- 时间戳兼容毫秒精度的历史 `Z` 与正负 `HH:mm` 偏移，结束标记按原始字符串精确匹配。批次可以由外层 `ROLE_DIVIDE_USER` 包裹，也可独立出现。
- `src/utils/vcpToolBatch.ts` 统一识别批次边界。请求块中的标记归属请求参数，已闭合的单行行内代码中的标记归属代码示例；批次扫描跳过这些范围，再定位真实批次。独立批次优先于 Markdown 代码围栏识别，避免结果正文中的闭合围栏影响隔离。批次内部的角色、请求、旧结果框与其他时间戳批次标记均作为正文保留；仅匹配当前批次的结束标记。
- 执行解析前按批次范围屏蔽正文，保留偏移及换行，防止结果中引用的工具请求再次执行。缺少对应结束标记时，隔离范围延续至正文末尾。
- 富文本在 Markdown/HTML 分词前识别批次，以 `vcp_role` 的 `tool_batch` 变体显示整批原文；未完成批次保留待定状态。展示侧可将完整旧结果框与摘要投影为工具卡片，结果值采用文本插值；其他正文维持纯文本展示。历史和聊天节点保留完整原始边界。
- 聊天分段器增量累积旧式摘要，并在新批次完整闭合后投影工具元数据。服务端完整摘要按调用次数保留同名工具和隐藏结果，作为卡片总数与成功比例的依据；仅有旧结果框时回退到显式执行状态。摘要中的失败优先于结果框的传输成功，未知状态保留为已返回。卡片显示成功数/总调用数，结果正文内引用的摘要继续作为文本。
- AIO 本地结果汇总也使用该批次包装，生成时间戳时检查正文中的同名起止标记并避开碰撞。`findToolResultRegion()` 为执行、展示及历史 HTML 转换统一定位数据区；旧 AIO/VCP 汇总按类型配对嵌套，未闭合时保护至消息末尾。请求参数及单行代码中的标记保留为字面量。旧固定结束符仍存在孤立同名标记的歧义，新结果通过外层批次解决。
- 上游模型可见包装投影由 VCPToolBox 负责，AIO 消费并保存服务端原始协议。结果区保护处理正文中的协议误解析，数据区外的新调用继续接受后台权限和审批检查。

### 4.3. 工具发现服务 (`core/discovery.ts`)

`createToolDiscoveryService()` 提供界面目录投影，以及异步的已保存 Agent 上下文客户端。

#### `getDiscoveredMethods(filter?)` / `getDiscoveredExtensions()`

读取后台目录投影，筛选运行中的可调用方法与上下文提供者，补充本地展示图标、版本和后台工厂来源。连接错误保留既有投影供界面显示重试。

#### `generatePrompt({ agent, includeToolIds? })`

通过 `tools.describeAgent` 取得工具定义。Bun 按 Agent ID 读取当前保存的工具开关、方法开关和展示覆盖，结合本次注册表快照生成文本。显式引用缺失或停用的工具时返回错误；显式包含列表只影响定义展示，工具执行仍检查保存的开关和审批。

VCP 定义与使用说明的序列化位于无宿主依赖的 `core/protocols/vcp-definitions.ts`，后台发现与现有协议类复用同一实现。

#### `getAgentContexts({ agent, includeToolIds? })`

通过同一命令收集上下文。Bun 按已保存的工具／环境扩展开关去重选择服务，合并后台设置与 Agent 工具设置，运行带租约的提供者并返回 `<context_provider>` 文本。取消和退出沿后台作用域传播，提供者实际退出后释放资源。组装只选择当前已加载且可用的服务；保存的开关或 `tools`、`tool_context` 宏中引用了缺席的服务时，继续处理其余项。已选中的提供者实际读取失败或本次操作取消时，仍终止组装。目录接口显式查询不可用的服务、实际执行缺失或未授权的工具，分别按原契约返回错误。

Bun 内部的 `BackendToolDiscovery.createScope()` 将 Agent 和目录固定为一次组装的快照，可直接供后台宏使用。前端宏只通过客户端访问；图标和列表展示仍使用目录投影。

### 4.4. 解析器 (`core/parser.ts`)

[`parseToolRequests()`](core/parser.ts) 是一个薄封装层：

- 委托给协议的 `parseToolRequests()` 实现
- 添加统一的错误处理（解析失败时回退为空数组，不中断流程）
- 记录调试日志

### 4.5. 执行器 (`core/executor.ts`)

同轮普通请求由 `executeToolRequests()` 一起提交给 Bun，通用审批可逐个处理或批量处理。工具实际执行按请求顺序排队，前序请求被拒绝或校验失败时跳过该项。排队和等待审批期间暂停执行计时。一次性进程命令在自身审批后排队；会话 Shell 的审批依赖前序命令执行后的实际目录，随命令依次处理。

1. 为调用分配客户端 `operationId`；模型的 `request_id` 继续用于消息关联。复用同一请求对象重试时沿用回执，不同轮次独立提交。
2. 将 JSON 参数和已保存 Agent 标识提交给 `tools.submitAgent`；工具测试的显式用户操作走 `tools.submitUser`。
3. 后台按 Agent ID 读取最新已保存配置，校验工具可用性、方法开放、绑定和审批配置。聊天生成期间的修改从下一次工具提交生效，聊天循环也会在工具批次和续轮前重读编排设置。VCP 字符串按方法元数据转换为参数类型。
4. 后台在租约内生成常规审批。领域方法声明 `approval: "always"` 后自行生成精确权限请求；通用进程在此分支解析实际程序、参数及目录，再应用本机保存的智能体进程权限。
5. 客户端持续观察快照。审批回调带失效信号；另一窗口完成审批、任务结束或观察者离开时，当前提示失效。
6. 终态映射为协议结果；保留 `ToolMethodResult` 元数据、本地媒体和持久任务引用。后台领域错误通过 `ToolRuntimeError.code` 进入 `failureType`。

聊天中的工具状态投影跳过相同状态的重复通知，并在 50 毫秒窗口内合并整段会话的保存；保存期间的新状态合并到后续一次写入。批次结束或异常退出前等待待保存状态落盘，保存失败交回生成任务处理。后台工具任务的受理、审批与结果仍按各自回执及时保存。

一次性进程执行使用全局环境设置：显式 Shell 和 `cwd` 优先，其次是已保存的默认值与平台回退。Windows 自动模式优先 `pwsh`，缺少时回退 `powershell`；指定 `bash` 时自动查找 Git Bash 并跳过 WSL 启动器。权限独立保存在后台工具数据库，按本机 Agent 身份匹配一次性进程与会话 Shell 调用；恢复备份保留本机授权。显式允许或拒绝基于最终解析的可执行文件、参数或完整脚本、目录；用户在后台任务保存规则时，规则和审批决议在同一写入中提交。

[进程回执](../../backend/tool-calling/request-executor.ts)把退出码和标准错误放在标准输出前。命令非零退出或任务失败时，两路输出各自超过 4,096 字符就保留首尾，保留任务错误和会话状态。工具卡的「查看完整输出」按任务 ID 读取采集结果，原有进程采集上限仍生效。

`process.run` 按参数数组启动外部程序。`process.run_js` 在智能体的「进程与脚本」中单独启用后，可直接提交 JS/TS 正文，用于处理 JSON、文本和文件。后台用自身的 Bun 可执行文件启动独立进程，复用 `run` 的程序与参数精确匹配规则；审批展示完整代码和工作目录。`process.shell` 适用于 Shell 管道、Bash 脚本和 Windows 管理任务，一次性和会话 PowerShell 都以 UTF-8 处理控制台和原生命令管道输入。

`process.shell_session` 需要在保存态智能体上单独启用。共享后台以智能体和可信聊天会话标识持有内存态 PowerShell；同一会话串行完成解析、权限决定和执行。会话脚本按当前实际目录匹配 `shell` 规则，所有模式下拒绝优先。角色选择规则自动时，完全访问直接执行，逐次确认交给人工，按规则或沿用原审批时可由激进模式的 AI 审批处理权限请求。每段脚本单独保留任务回执。关闭、超时、运行中的取消或服务退出会回收所属进程树；目录、变量和函数随进程结束清除。

参数合并顺序为领域默认值 → 全局工具设置 → Agent 预设 → 显式参数，然后补齐方法参数默认值。配置在接受时捕获，待审批期间修改全局设置或 Agent 保持原调用含义；知识库权限从已保存 Agent 解析到 `ToolCallContext.agent`。同一操作的回执匹配早于 Agent 读取，删除 Agent 后仍可重取已接受任务。

`manual` 逐次人工确认，暂停 AI。仅 `auto` 使用放行规则、进程权限档位和配置的 JEV 或普通 LLM 仲裁。`approveAll` 优先于上述两档，跳过确认。进程始终在允许、询问或逐次确认前检查拒绝规则。文件工具在通用审批前预检路径，进入操作队列后按最新路径策略复核。聊天工具结果保存本次任务的 `approvalAudit`，展开详情时按该回执展示最终审批来源。

前端信号只结束观察。取消任务使用 `tools.cancel`；停止服务和宿主退出由后台结束租约与审批。旧前端预览 hook、`method.call`、TaskManager 提交与主窗口转发已退出此执行链；画布预览、文件提交与任务工作台均由对应后台所有者提供投影。

### 4.6. 引擎 (`core/engine.ts`)

[`processToolCallCycle()`](core/engine.ts) 编排完整的工具调用周期：

```typescript
async function processToolCallCycle(assistantText, options): Promise<ToolCallCycleResult> {
  // 1. 解析
  const parsedRequests = parseToolRequests(assistantText, options.protocol);
  if (parsedRequests.length === 0) return { hasToolRequests: false, ... };

  // 2. 执行
  const executionResults = await executeToolRequests(parsedRequests, { ... });

  // 3. 返回周期结果
  return { hasToolRequests: true, parsedRequests, executionResults };
}
```

[`formatResultsForContext()`](core/engine.ts) 将执行结果格式化为可注入上下文的文本（委托给协议实现）。

## 5. 组合层 (Composable)

### 5.1. `useToolCalling()`

[`useToolCalling()`](composables/useToolCalling.ts) 供窗口测试与预览调用；正式聊天在后台装配工具循环。窗口接口包括：

| 方法                                              | 说明                       |
| ------------------------------------------------- | -------------------------- |
| `processCycle(text, config, onBeforeExecute?)`    | 执行完整的工具调用周期     |
| `formatCycleResults(results, protocolId?)`        | 格式化结果为上下文文本     |
| `generateToolsPrompt({ agent, includeToolIds? })` | 生成工具定义 Prompt        |
| `getDiscoveredMethods(filter?)`                   | 获取已发现的可调用方法列表 |
| `hasToolCallingEnabled(config)`                   | 检查工具调用是否启用       |

内部维护了单例的 [`toolDiscovery`](composables/useToolCalling.ts) 服务和 [`defaultProtocol`](composables/useToolCalling.ts) 实例。

## 6. 与 LLM Chat 的集成

1. **准备工具**：[后台发现服务](../../backend/tools/discovery.ts) 过滤已注册方法与角色授权，提供本轮可用的方法。按渠道和角色配置生成原生函数声明，或为 VCP 文本协议提供工具说明。
2. **受理调用**：[聊天工具循环](../../backend/chat/tool-cycle-runtime.ts) 把模型的调用关联到发起它的会话与生成。[任务运行时](../../backend/tools/runtime.ts) 负责受理、审批、执行和返回结果；需要人工决定时窗口显示审批请求。
3. **继续回答**：[聊天编排](../../backend/chat/execution/chat-orchestrator.ts) 将工具结果写回对应分支，再决定是否开始下一轮模型请求。窗口根据后台投影显示进度与消息。

桌面聊天的「模型原生」覆盖 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 和 Gemini generateContent。后台从同一份已启用的方法目录生成函数声明，模型返回结构化调用后转入共用的审批与执行链。调用、结果和 Provider 重放数据成组保存在工具节点上；同一渠道和模型重新打开会话后按原顺序回传。启用方式及后续协议范围见[原生工具调用计划](../../../docs/Plan/native-tool-calling-adapter-and-orchestration-plan.md#第-1-批实现记录)。

本地工具的模块说明随本轮首个可用的原生函数发送一次，各方法保留自己的用途、示例和用户覆盖。Agent 编辑器预览与聊天共用[声明生成器](../../shared/tool-calling/native-declarations.ts)，把字符串字面量联合类型转为枚举、`string[]` 转为字符串数组，已声明的 `defaultValue` 写入参数 Schema。VCP 桥接方法按[桥接清单](../vcp-connector/ARCHITECTURE.md#232-桥接工具-vcp---aio)取短说明。

### 目录精简和脚本读取查询结果

后台和角色编辑器共用[方法筛选](../../shared/tool-calling/native-parameters.ts)、[原生目录](../../shared/tool-calling/native-directory.ts)和[动作映射](../../shared/tool-calling/native-actions.ts)。方法先按角色、可见范围和原开关筛选，再按 `methodDelivery` 划分。方法元数据 `nativeDirectory` 提供组名、默认投递方式和检索词。沿用 `workspace`、`shell_session`、`tasks`、`workflows` 和 `models`。缺省按需方法少于三个、全部方法缺省按需或角色只允许调用一轮时，直接平铺。显式按需优先于小目录优化。自定义说明默认常驻。VCP 桥接和外部插件使用各自的声明。

[`load_tools`](../../backend/chat/execution/native-directory.ts) 接受 `group`、`groups`、`methods` 和 `query`。精确组名、唯一方法名、中文显示名、完整标识和明确的用途别称可选中方法。只有部分词语匹配或多个方法并列时，回执列出当前授权内的候选和 `工具ID:方法名`，可再用 `methods` 选择。已声明和新加载的回执都给出本轮原生函数名。按需声明按目录顺序追加，合并动作共用一个函数名，重复选择复用已有声明，加载状态随本次生成结束。

一次选择同时包含明确方法和重名项时，目录先列出可调用的函数，再给出待确认的候选。只有处于当前授权范围内的条目才能参与匹配。显式指定未知方法时，整次选择仍按无效请求处理。

聊天运行时先加入[整理上下文与原文回读](../../shared/tool-calling/chat-runtime.ts)，再划分首轮和按需目录。开启任意一项或当轮提及其他会话时会提供相应方法，可能改变小目录的首轮回退结果。VCP 自动模式把这些方法计入本地工具能力。`search_sessions` 和 `read_session` 通过 `current` 读取已开启回读的当前会话各分支，或用[当轮提及短键](../llm-chat/docs/Plan/session-mentions-investigation.md)读取选定的外部路径。搜索、阅读和翻页共用同一次选择。本地文本投递将这两项并入 `{{tool_prompt}}` 和 `{{tools}}`，共用调用格式。按 ID 选择工具时用 `{{tools::chat-runtime}}` 获取已开启的运行时方法。合并搜索只有一个来源时由当轮绑定补齐来源，已失效的显式来源会报错。按需单独加载的来源保留原方法。编排优先使用已声明的 `search`，同名的独立方法用 `工具ID:方法名`。

同次投递且动作齐备时，素材保存、分组、删除与恢复、独立脚本、媒体模型查询和工作流查询按动作映射到原方法。局部授权、单独点名、说明覆盖或参数类型冲突时保留独立声明。历史原生调用按原方法和当前授权重新解析。合并入口拆开后，保留的动作仍可从历史重跑。工作流关键词唯一命中时，列表和参数查询各受理一次，执行工作流另行提交。

[多文件补丁与工具编排](../../backend/chat/execution/native-batch.ts)由聊天循环拆为独立任务，复用当前会话身份、授权、审批和取消。每步保存原方法、任务号、状态与审批来源。`apply_patch` 逐文件执行，见[文件工具](../aio-file-operator/ARCHITECTURE.md#52-写入与覆盖策略)。

角色开启 `nativeOrchestration` 且当轮已加载可编排的 AIO 内置方法时，原生目录提供 `orchestrate`。每次创建一个 [QuickJS WASM 上下文](../../backend/chat/execution/tool-script.ts)，通过 `await call(方法名, 参数对象)` 交换 JSON。方法名可用声明中的完整函数名、唯一短名或 `工具ID:方法名`。脚本显式返回结果，完整中间值留在子任务和本次计算中。宿主 JS、Shell 等需要单独的原方法权限。

VCP 桥接、外部插件和聊天运行时方法由模型在脚本外直接发起原生调用。[当轮方法绑定](../../backend/chat/execution/native-tools.ts)也用这些声明判断短名是否重名。误用直调方法时，回执给出当轮原生函数名。短名冲突时，回执按来源列出完整函数名和调用方式，合并搜索仍优先使用已声明的 `search`。模型可核对已派发步骤后继续。

每次最多 256 个子调用，入队时扣减，`remainingCalls()` 返回剩余额度。唯一工作流的自动详情查询也计一次。逐次 `await` 保持顺序，独立请求可用 `Promise.all` 或 `Promise.allSettled`，最多三路并发，有空位即补。脚本内存上限 64 MiB，栈 512 KiB，每段计算限 500 毫秒。工具沿用各自的执行时限，等待审批时暂停工具计时，父任务可随时取消。

主脚本返回后停止派发，已启动的任务按原规则收尾。仍有排队调用时，编排返回错误，正文和 `metadata.undispatched` 列出未派发总数、方法名及各方法次数。`metadata.steps` 只记录已派发的子任务。捕获 `Promise.all` 的首个错误后，如果脚本继续等待其他调用，调度器仍会按入队顺序补位。需要完整结果时用 `await Promise.allSettled(...)`。

普通业务失败以 Promise 拒绝返回，可读取错误的 `message`、`code` 和 `taskId`。审批拒绝、撤权、取消、超时或超限会停止后续派发，并向本次编排中仍在等待或运行的子任务发送取消信号。失败回执按方法和状态汇总已派发步骤，附最近的任务标识；完整记录见 `metadata.steps`。已成功操作继续生效。

[批量保存素材](../llm-chat/docs/architecture/agent-assets.md#同一素材库批量保存)支持两条路径。编排脚本在内存里整理查询结果，通过 `await call("save_asset", {action: "update", items})` 一次提交。工作区脚本生成 JSON 清单后，可以传 `sourceFile` 直接提交文件。每批最多 256 项，只计一次子调用，按动作检查 `update_asset` 或 `collect_asset` 的授权与审批。

### 工具投递与执行归属

**生成参数时的展示**：Chat Completions、Responses、Anthropic Messages 将调用增量交给聊天后台；Gemini generateContent 的 `partialArgs` 按路径生成可读预览，最终参数仍由协议解码器拼接。支持参数分片的 Gemini 端点可在额外请求体中设置 `toolConfig.functionCallingConfig.streamFunctionCallArguments: true`，工具选择和声明沿用本轮投递计划。上游只发完整调用时，窗口直接展示解析后的调用。预览与执行的交接见 [LLM Chat 多会话架构](../llm-chat/ARCHITECTURE.md#121-多会话架构与子管理器-multi-session-sub-managers)。

上下文预览和实际发送使用同一份工具投递计划。智能体可选「自动」「VCP 文本」「模型原生」。已有智能体未设置投递方式时沿用 VCP 文本。

- 「自动」根据解析出的工具执行归属、聊天协议续轮支持和模型工具能力选择原生调用，其余情况走文本路径。渠道显式声明优先；官方直连和 New API 默认由 AIO 执行，New API 按透明代理处理；旧 VCP 类型及同主机规则继续兼容，其余缺省渠道沿用 AIO 执行。设置页展示当前归属和判断依据。经 VCP 投递 AIO 文本定义时，预览和发送按当前分布式连接核对各实际候选渠道的地址，并逐项匹配本轮 AIO 工具 ID 和命令别名。缺少的方法会在发送前提示。VCP 桥接插件由上游提供，混合模式的原生调用由 AIO 本地执行。
- 「VCP 文本」通过提示词投递 AIO 方法。直连时 AIO 解析执行，经 VCP 时由服务端分派。
- 「模型原生」将勾选的 AIO 方法作为函数发送，AIO 按调用 ID 审批、执行、回填。经 VCP 的 Chat Completions 或 Responses 也支持此方式，角色预设中的 VCP 工具仍由服务端展开和执行。两边的工具可在同一轮对话中先后调用。

工具说明由各方法维护，聊天组装器只记录显式预设引用的诊断。文件工具在注册时合并为 `inspect`、`write` 和 `transfer` 等方法，原生与文本投递使用同一组参数。直连文本模式以已展开的工具定义为准。上下文分析和请求记录会提示生效预设中明确点名、当轮未投递的 AIO 方法，并标出需要检查的角色权限、参数声明或渠道。

Agent 可在原生投递时开启「合并搜索」（`toolCallConfig.semanticSearch`）。[搜索投影](../../shared/tool-calling/semantic-search.ts)按已选方法的 `searchBinding` 合并来源，保留自定义说明的独立入口。`search` 的 `query`、`limit` 映射到真实参数，`web`、`library` 只接受对应来源的高级选项。资料库名称通过授权目录解析，歧义和缺失范围在审批前返回错误。实际审批与执行沿用对应的业务方法，模型续轮和历史回放使用原函数、原始参数和调用 ID。详见[完整任务与多模型对照](../../../docs/Plan/semantic-tools-and-vcp-jev.md#跨工具的语义目录合并搜索已实施)。

开启 AIO 工具调用后，文本投递默认在历史前补齐工具说明和运行环境，空预设也适用。工具说明锚点、有效预设里的工具宏、手写 VCP 定义或请求示例优先。关闭 AIO 工具调用会保留方法勾选，只使用 VCP 自有工具时可以直接关掉开关。经 VCP 的「自动」在没有启用方法时也交给上游。AIO 收起本地工具宏与声明，预设中的上游占位符照常发送。VCP Chat Completions 支持展示及回放服务端转发的托管调用，虚拟渠道要求候选成员均为支持该协议的 VCP 渠道。[VCPToolBox 原生调用说明](https://github.com/lioensky/VCPToolBox/blob/2b84ff3e/docs/NATIVE_FUNCTION_CALLING.md)

VCP 记忆处理使用独立的 `isVcpRequestChannel` 请求路线判断。工具开关与执行归属继续决定工具投递；记忆由 VCP 服务端展开还是由 AIO 调用上下文桥，依据本轮请求经过的渠道确定。实际模型候选还将该判断传给自有 Responses 适配器，保留交错 system 消息位置。配置与实测记录见 [VCP 请求前记忆检索](../vcp-connector/ARCHITECTURE.md#aio-请求前记忆检索)。

## 7. 测试界面 (ToolCallingTester)

[`ToolCallingTester.vue`](ToolCallingTester.vue) 提供三个调试面板：

### 7.1. 工具库浏览 (DiscoveryPane)

- 调用 `discoveryService.getDiscoveredMethods()` 展示所有可被 Agent 调用的工具和方法
- 支持搜索过滤和排序（按名称/方法数量）
- 左侧网格 + 右侧详情侧栏的 Master-Detail 布局
- 可将选中的方法**加载至执行沙盒**

### 7.2. 执行沙盒 (ExecutorPane)

- 支持手动指定 `toolId_methodName` 或从工具库加载
- 双模式参数编辑：**表单模式**（根据参数元数据自动生成控件）和 **JSON 模式**（代码编辑器）
- 直接调用 [`executeToolRequests()`](core/executor.ts) 执行方法
- 展示执行结果（状态、耗时、返回值），保留最近 10 条历史

### 7.3. 解析器验证 (ParserPane)

- 提供文本输入区域，可粘贴包含 VCP 请求块的 LLM 回复
- 调用 [`parseToolRequests()`](core/parser.ts) 进行解析
- 可视化展示解析出的请求列表（工具名、参数）

## 8. 类型定义

### 8.1. 核心类型 (`types/index.ts`)

```typescript
// 解析后的工具调用请求
interface ParsedToolRequest {
  requestId: string; // 请求唯一 ID
  toolName: string; // 目标工具 ID
  command?: string; // 目标方法名
  rawBlock: string; // 原始请求块文本
  args: Record<string, string>; // 参数键值对
}

// 工具执行结果
interface ToolExecutionResult {
  localMedia?: LocalMediaReference[]; // 原文件的绝对路径和媒体元数据
  requestId: string; // 对应的请求 ID
  toolName: string; // 执行的工具 ID
  command?: string; // 执行的方法名
  status: "success" | "error" | "denied"; // 执行状态
  result: string; // 结果文本（成功时为返回值，失败时为错误信息）
  durationMs: number; // 执行耗时（ms）
}

// 完整周期结果
interface ToolCallCycleResult {
  parsedRequests: ParsedToolRequest[]; // 解析出的请求列表
  executionResults: ToolExecutionResult[]; // 执行结果列表
  hasToolRequests: boolean; // 是否存在工具调用请求
}
```

### 8.2. 协议类型 (`core/protocols/base.ts`)

```typescript
// 工具定义输入（由发现服务提供给协议）
interface ToolDefinitionInput {
  toolId: string;
  toolName: string;
  methods: MethodMetadata[]; // 来自 services/types.ts
}

// 协议抽象接口
interface ToolCallingProtocol {
  readonly id: string;
  generateToolDefinitions(input: ToolDefinitionInput[]): string;
  parseToolRequests(finalText: string): ParsedToolRequest[];
  formatToolResults(results: ToolExecutionResult[]): string;
}
```

### 8.3. 上游类型依赖

- [`MethodMetadata`](../../services/types.ts): 方法元数据（名称、描述、参数、agentCallable 标记等）
- [`MethodParameter`](../../services/types.ts): 方法参数定义（名称、类型、必填、默认值等）
- [`ToolRegistry`](../../services/types.ts): 工具注册接口（id、getMetadata 等）
- [`ToolCallConfig`](../../shared/agents/types.ts): 共享智能体工具调用配置

## 9. 扩展指南

### 9.1. 添加新协议

文本协议的数据契约见 [ToolCallingProtocol](../../shared/tool-calling/protocol.ts)，现有 VCP 的定义生成、调用解析和结果格式化在[共享协议实现](../../shared/tool-calling/vcp-protocol-core.ts)。增加协议时需检查[生产工具循环](../../backend/chat/tool-cycle-runtime.ts)如何选择和执行它，再接入窗口测试页。

### 9.2. 让工具方法可被 Agent 调用

1. 实现后台 `ToolService`，在 `src/backend/services.ts` 装配服务或工厂。
2. 方法以 `metadata` 和 `invoke(args, context)` 同时声明，并标记 `agentCallable: true`。
3. 在领域方法中校验取值与权限；需要确认时调用 `context.requestApproval()`。常规审批由运行时按配置生成。
4. 可选实现后台 `getExtraPromptContext()`，通过 `protocolConfig.vcpCommand` 定制协议命令名。
5. 页面注册放入 `.presentation.ts`，参考[工具注册指南](../../../docs/guide/tool-registry-guide.md)。

### 9.3. 注意事项

- 参数为 JSON。后台按已声明的 number、boolean、array、object 类型转换协议字符串，领域方法负责业务校验。
- 目录刷新使方法定义缓存失效；扩展上下文通过 RPC 动态读取。
- 操作标识由调用方持有，模型请求标识只负责展示关联。

## 10. 取消、审批和超时

- 统一层按方法 `defaultTimeoutMs`、Agent 默认调用超时、30 秒兜底的顺序选择预算，声明 `maxTimeoutMs` 时再施加硬上限。等待常规审批及领域审批时暂停预算。领域拥有完整时限时声明 `timeoutPolicy: "domain"`，与统一层默认值、硬上限互斥。
- 进程和会话 Shell 使用本次调用的 `timeoutMs`，默认 60 秒，参数范围 100 毫秒到 1 小时，按单次执行重新计时，排除排队与审批等待。普通插件默认 5 分钟，Skill 脚本默认 30 分钟，其他 Skill 方法默认 2 分钟。领域任务及分布式协议沿各自时限处理。
- 观察者通过 `signal` 退出轮询和提示。后台任务继续存活，重新连接可从 `listTasks`、`getTask`、`listApprovals` 对账。
- `tools.cancel` 显式取消后台任务；停用服务和退出宿主结束执行租约。工具响应 `context.signal` 后释放自身资源。受管进程使用 Job Object／进程组回收。
- 工具测试界面的“后台任务”页读取同一任务清单，可查看结果、批准、拒绝和取消；刷新页面后仍可处理原任务。完整任务归档与旧任务中心继续迁移。
- VCP 分布式节点与外置插件的后台装配继续按整体计划交接，其旧取消协议见 [VCP 架构](../vcp-connector/ARCHITECTURE.md)。

### Agent 资产描述任务

`agent-asset-descriptions.generate` 接入持久任务，后台独占文件读取、多模态准备、模型快照、双并发调度和资源收尾；`bindings` 提供保存态模型来源查询。两方法仅供用户操作，Agent 调用保持关闭。进度与结果按输入序号返回状态，输出沿窗口草稿写入保护应用，Agent 保存仍由编辑器显式提交。关闭窗口只结束观察，取消使用 `tools.cancel`，需等待物理收尾时使用 `tools.cancelAndDrain`。提示词通过版本化 `assetDescriptionSettings.read/save` 管理，设置失效复用 `tool-settings://changed`。

### Agent 导出任务

`agent-exports.export` 接入持久任务，后台按保存版本读取 Agent 与世界书快照，处理私有资源、ZIP／文件夹／配置／PNG 打包和外部文件发布。方法仅供用户操作，任务摘要关闭。窗口负责路径选择、预览输入与结果观察，关闭或刷新后仍可从任务详情查看输出路径；显式取消等待执行排空。文件与新目录发布复用文件替换日志，原文件、并发写入与未完成现场沿统一恢复入口处理。批量配置保留已完成路径，后续失败在任务详情说明。

### Agent 私有资产任务

`agent-assets.import/remove` 是用户专用持久任务。窗口将原生选择的文件按路径提交，剪贴板或拖放得到的内存文件先写入专用暂存，再将路径交给后台。后台负责导入命名、发布和删除，窗口按回执更新编辑状态；细节见[角色私有资产](../agent-manager/ARCHITECTURE.md#55-后台私有资源所有者)。

`agent-assets.restore` 提供独立的包内资源恢复任务，复用同一上传预留与持久任务边界。后台验证清单和输入范围，按显式资源字段选择成员，去重发布到新的批次目录，并返回目录及原值校验补丁。原配置和已有文件继续保留；窗口只把补丁应用到受理前快照。任务摘要关闭，取消排空后保留已发布资源，未完成现场复用文件恢复确认。普通导入与升级通过 `agent-imports.import` 统一编排，直接复用后台资源发布能力，配置补丁在后台应用。

`agent-imports.import` 是用户专用持久任务。后台校验整批目标保存版本及内容，完成配置迁移、分类和预设整理、私有资源发布、世界书同事务查重命名与创建，再等待 Agent 仓储保存回执。窗口仅解析输入、收集选择、上传和观察；刷新或关闭后受理批次继续执行。结果包含完成、失败及待处理项，部分保存失败或取消保留资源目录和新建世界书标识。任务摘要关闭，同时最多执行 2 批，单批 128 个 Agent／16 MiB 配置输入／256 MiB 资源；文件发布恢复复用共享日志与确认。

`agent-copies.copy` 接收源 Agent 标识及预期保存版本，后台读取保存态、生成显示名称、复制完整私有目录并等待新实体保存。方法仅向用户开放，请求摘要关闭；窗口保留原操作身份并等待持久回执，刷新后可在其他窗口查回任务。目录复制复用文件日志与资产修改车道，按源文件版本稳定读取并独占发布，根配置投影由仓储生成；显式私有引用重绑定到新实体，正文保持原文。发布后失败／取消保留目录及已保存结果，未完成现场沿统一文件恢复确认。

`agent-preset-assets.import` 为用户专用持久任务：基于保存版本读取宿主选择的随包资源，沿共享私有资产发布器本地化后等待仓储保存。窗口仅观察任务并加载结果，文件恢复现场沿共享任务确认；Electron 与 Tauri 打包均提供 `agent-presets` 资源目录。

Agent 仓储的保存、删除、外部配置刷新和后台任务写入统一在原子提交后广播变更；双宿主转发同一 `agents://changed` 失效事件。归档恢复在仓储准入释放后广播，Worker 就绪时补发。窗口按保存基线更新干净投影，保留草稿及其原版本；正式编辑器对远端更新／删除提供确认重新加载入口。权限解析和任务接收继续读取后台已保存实体。
