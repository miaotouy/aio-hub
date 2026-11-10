# 调查笔记已知问题核验清单

> 状态：已完成首轮静态核验与相关单测，待按优先级修复和运行态验收
>
> 核验日期：2026-08-05
>
> 调查来源：`G:\BaiduSyncdisk\git\项目调查笔记`
>
> 影响范围：`src/tools/vcp-connector`、`src/tools/aio-file-operator`、`src/tools/data-filter`、`src/tools/tool-calling`、`src/tools/llm-chat`、`src/tools/agent-manager`、`src/llm-apis`、`src-tauri`

## 1. 文档定位

本文记录外部调查笔记中已抽样核验的问题、当前源码证据、风险边界和建议处理顺序。它是问题清单和修复后续验证，不意味着问题已经修复。

状态约定：

- `已确认`：当前源码中存在明确代码路径，必要时已做局部运行验证。
- `设计风险`：实现方式已确认，但实际性能或用户影响仍需运行态数据。
- `已修复/笔记过时`：调查笔记描述与当前源码不再一致，不应重复立项。
- `待验证`：仍缺少真实 Tauri、外部服务器或大数据量场景验证。

## 2. 待处理问题总表

| ID     | 问题                                                   | 状态                   | 风险 | 建议优先级 |
| ------ | ------------------------------------------------------ | ---------------------- | ---- | ---------- |
| KI-001 | VCP `internal_request_file` 绕过本地文件安全策略和审批 | 已修复，待运行态验收   | 高   | P0         |
| KI-002 | `data-filter` 自定义条件通过 `new Function` 执行脚本   | 已修复                 | 高   | P0         |
| KI-003 | Agent 可通过 `set_agent_field` 修改自身工具审批配置    | 已修复                 | 高   | P1         |
| KI-004 | 崩溃或强退后，残留 `generating` 消息节点缺少启动自愈   | 已修复，待真实数据验收 | 中   | P1         |
| KI-005 | 所有 API Key 不可用时仍回退到第一个 Key                | 已修复                 | 中   | P1         |
| KI-006 | 工具审批等待策略与生命周期清理                         | 已修复                 | 中   | P1         |
| KI-007 | VCP 未闭合请求块会终止后续扫描                         | 已修复，待运行态验收   | 中低 | P2         |
| KI-008 | 跨会话全文搜索每次遍历并读取全部会话文件               | 已确认，候选方案已比较 | 中   | P1         |

## 3. 问题详情

### KI-001：`internal_request_file` 绕过文件安全策略和审批

**状态：已修复，待真实 VCP/Tauri 运行态验收**

修复前链路：

1. `vcpNodeProtocol.handleExecuteTool()` 收到 `internal_request_file` 后提前进入专用分支；
2. 该分支位于普通工具注册、方法暴露名单和禁用规则校验之前；
3. 调用不会进入 `toolCallingStore` 审批流程；
4. 路径被直接传给 Tauri `read_file_as_base64`；
5. Rust 命令仅检查文件是否存在，随后直接 `fs::read`，没有目录白名单、敏感目录、大小或符号链接边界检查。

主要证据：

- `src/tools/vcp-connector/services/vcpNodeProtocol.ts`
- `src-tauri/src/commands/file_operations.rs`
- `src-tauri/src/commands.rs`
- `src/tools/vcp-connector/docs/internal-file-request.md`

风险边界：

- 不是本地聊天模型直接触发的普通 Agent 工具路径；
- 前提是 AIO Hub 作为分布式节点连接到 VCP 主服务器；
- 一旦服务器能够向节点发送对应 `execute_tool` 请求，当前节点没有逐次审批和路径限制。

#### 架构决策

不把整个 VCP 协议处理器移动到 `aio-file-operator`，采用“协议留在 VCP、文件能力下沉”的分层：

- `vcp-connector` 保留 `toolName`、`requestId`、`fileUrl` 解析和 VCP `tool_result` 包装；
- `aio-file-operator` 增加非 `agentCallable` 的安全原始文件传输服务；
- 服务复用 `aio-file-operator` 的配置、路径安全规则、大小限制和审计日志；
- 不直接复用现有 `read_file`，因为它返回解析后的文本，而 VCP 需要原始字节 Base64；
- 最终应由 Rust 命令原子完成真实路径解析、安全判断、大小检查和读取，降低检查与读取之间的竞态窗口。

建议新增内部接口：

```ts
readFileForExternalTransfer({
  path,
  source: {
    type: "vcp",
    serverId,
    requestId,
  },
}): Promise<{
  fileData: string;
  mimeType: string;
  size: number;
}>;
```

安全后续验证：

- [x] VCP 外部文件传输能力默认开启，并提供显式关闭开关；默认开启仅代表协议能力可用，不得绕过路径安全、审批、大小限制和审计。
- [x] 只接受格式正确的 `file://` URL，删除宽松字符串替换 fallback。
- [x] 解析后必须是本机绝对路径。
- [x] 使用真实路径校验，阻止 `..`、目录前缀碰撞和符号链接逃逸。
- [x] 白名单内可按配置允许；死区直接阻断；审批区必须本地确认。
- [x] 没有可用审批 UI、审批超时或窗口关闭时默认拒绝。
- [x] 审批 UI 展示服务器身份、完整路径、大小、MIME 和请求 ID。
- [x] 设置严格的单文件大小上限和并发/速率限制。
- [x] 审计日志记录来源、规范化路径、判断结果和文件大小，但不保存文件内容。
- [x] 增加 Rust 原子安全读取命令及路径穿越、符号链接、UNC、大小上限测试。
- [ ] 使用真实 Tauri WebView 和 VCP 测试服务器验证允许、拒绝、超时和断线场景。

### KI-002：`data-filter` 可执行调用方提供的 JavaScript

**状态：已修复**

`data-filter` 的 `custom` 操作符通过 `new Function("item", "value", ...)` 执行 `customScript`，而 `applyFilter` 同时标记为 `agentCallable: true`。当工具启用且调用被批准或自动批准时，模型生成的字符串会作为 JavaScript 执行。

主要证据：

- `src/tools/data-filter/logic/dataFilter.logic.ts`
- `src/tools/data-filter/data-filter.registry.ts`
- `src/tools/data-filter/__tests__/dataFilter.logic.test.ts`

处理后续验证：

- [x] 明确决定是否删除 Agent 调用中的 `custom` 操作符。
- [x] 若 UI 仍需脚本能力，将脚本模式与 Agent 工具入口分离。
- [x] Agent 路径只保留声明式操作符，禁止表达式访问全局对象和函数构造器。
- [x] 在参数校验层拒绝 `customScript`，而不是只依赖 Prompt 约束。
- [x] 增加恶意表达式、全局对象访问和构造器逃逸回归测试。

### KI-003：Agent 可修改自身审批配置

**状态：已修复（保留配置编辑能力，安全字段强制独立确认）**

`set_agent_field` 的保护字段不包含 `toolCallConfig`，因此可以修改：

- `toolCallConfig.mode`
- `toolCallConfig.defaultAutoApprove`
- `toolCallConfig.autoApproveTools`
- `toolCallConfig.autoApproveMethods`
- `toolCallConfig.toolToggles`

执行器会实际读取这些字段决定是否自动批准。攻击链的前提是 `set_agent_field` 本身已经被自动批准，或用户先批准了这次配置修改。

主要证据：

- `src/tools/agent-manager/services/agentManagementService.ts`
- `src/tools/llm-chat/llm-chat.registry.ts`
- `src/tools/tool-calling/core/executor.ts`
- `src/tools/agent-manager/types/agent.ts`

处理后续验证：

- [x] 保留 `toolCallConfig` 的 Agent 编辑能力，但对影响启用、自动批准和权限覆盖的路径强制本地独立确认，不受当前自动批准配置影响。
- [x] 安全相关配置修改必须经过受信任 UI 的独立确认。
- [x] 禁止工具静默修改自己的启用、自动批准和权限覆盖项。
- [x] 对安全配置修改增加独立确认和审计记录。
- [x] 增加“修改自身工具策略”回归测试。

### KI-004：启动时不修复残留的 `generating` 节点

**状态：已修复，待真实数据根验收**

当前僵死节点修复依赖 `generatingNodes.size` 从大到小变化。应用重启后运行时集合从空集合开始，加载会话详情时也没有重置落盘节点的 `generating` 状态，因此崩溃或强退期间写入的状态可能长期残留。

主要证据：

- `src/tools/llm-chat/stores/llmChatStore.ts`
- `src/tools/llm-chat/stores/session/sessionLifecycleManager.ts`

处理后续验证：

- [x] 加载当前会话和按需加载其他会话时统一修复残留生成状态。
- [x] 有正文的节点转为 `complete`，空正文节点转为 `error` 并写入“生成意外中断”。
- [x] 修复后同步消息数量、更新时间并持久化。
- [x] 增加模拟重启加载的单元测试。
- [ ] 使用真实数据根验证崩溃恢复和多会话按需加载。

### KI-005：全部 Key 不可用时回退首 Key

**状态：已修复**

`pickKey()` 在没有可用 Key 时返回 `profile.apiKeys[0]`，导致已知不可用的凭据继续收到请求。“全部熔断”当前不是硬隔离。

主要证据：

- `src/composables/useLlmKeyManager.ts`
- `src/composables/__tests__/useLlmKeyManager.test.ts`

处理后续验证：

- [x] 区分“全部被用户禁用”和“全部暂时熔断”。
- [x] 全部被用户禁用时直接返回配置错误，不得请求。
- [x] 全部熔断时直接失败，并在存在自动恢复时间时返回最近恢复时间；不自动强制探测。
- [x] 不静默回退到已知坏 Key。
- [x] 增加全部禁用、全部熔断、自动恢复和最后一个可用 Key 的测试。

### KI-006：审批等待策略与生命周期清理

**状态：已修复**

原问题是 `toolCallingStore.requestApproval()` 创建的 Promise 仅在批准或拒绝时结束，且缺少会话删除、窗口关闭或连接断开清理。首轮修复曾增加硬编码 60 秒强制超时，但这会在用户暂时离开时自动拒绝工具，并让聊天编排继续向模型提交拒绝结果，产生非用户主动触发的后续模型调用。

当前策略改为：默认一直等待人工审批；用户可在聊天工具栏设置中主动开启“工具审批超时”，并设置 5 秒至 24 小时的等待时间。无限等待只取消定时拒绝，不取消生成中止、会话删除、窗口关闭和 VCP 断线等生命周期清理。受外部协议固定响应窗口约束的调用（例如 VCP `execute_tool` 内的文件传输审批）可显式指定协议超时，并在 UI 中显示对应倒计时。

主要证据：

- `src/tools/llm-chat/stores/toolCallingStore.ts`
- `src/tools/llm-chat/composables/chat/useToolCallOrchestrator.ts`
- `src/tools/tool-calling/core/executor.ts`
- `src/tools/vcp-connector/services/vcpNodeProtocol.ts`

处理后续验证：

- [x] 审批请求支持可选超时时间和 `AbortSignal`。
- [x] 默认关闭审批超时并一直等待人工处理；提供“工具审批超时”开关与 5 秒至 24 小时的等待时间设置，开启后超时自动拒绝并从 `pendingRequests` 中移除。
- [x] 开关变化会同步作用于当前跟随默认策略的待审批请求；调用方显式指定的超时不受全局开关影响。
- [x] 会话删除、生成中止、窗口关闭和 VCP 断线时清理对应请求。
- [x] UI 在无限等待时展示“等待人工审批”，启用超时时展示剩余时间和自动拒绝说明。
- [x] 增加无限等待、动态开关、显式超时、取消、批量审批与断线清理测试。

### KI-007：未闭合 VCP 请求块终止后续扫描

> 2026-10-30 协议核对更新：可执行入口统一为标准 `TOOL_REQUEST`。`TOOL_REQUEST_ESCAPE` 属于参数转义字面量，独立出现时保留为文本；ESCAPE 参数提取后还原其中的转义标记。下文关于“块级转义请求”和其恢复点的记录属于早期实现，现行规则见工具调用架构 §4.2.4。

**状态：已修复，待运行态验收**

修复前，解析器发现缺少 `END_TOOL_REQUEST` 时执行 `break`。这会保留此前已经解析的请求，但放弃扫描文本中的其余内容。

主要证据：

- `src/tools/tool-calling/core/protocols/vcp-protocol.ts`

已复现场景：

- 两个完整请求块：两个均被解析；
- 第一个完整、第二个未闭合：仅返回第一个并记录 warning；
- 未闭合块之后即使存在完整请求块，修复前不会继续扫描。

已完成的修复后续验证：

- [x] 工具执行仅在最终 assistant 文本解析；流式渲染只更新展示状态。
- [x] 最终文本中，标准块在自己的结束标记前遇到新的请求起始标记时丢弃坏块，并从新标记恢复扫描。
- [x] 转义块只以新的 `TOOL_REQUEST_ESCAPE` 作为同级恢复点，保留其内部允许的标准请求嵌套。
- [x] 执行解析器和富文本 Tokenizer 复用同一个块边界恢复工具，避免展示和执行不一致。
- [x] 增加坏块前后合法块、嵌套转义、转义坏块恢复和代码围栏回归测试。

#### 2026-08-13 补充调查：同类起始标记会造成“请求块合并”

已确认这不只是“未闭合后停止扫描”的可用性问题。当前实现从起始标记后用 `indexOf(endMarker)` 寻找**第一个**同类结束标记，未先检查是否出现了新的同类起始标记。因此，前一个块缺少自己的结束标记、后面跟着一个完整同类请求块时，后一个块的结束标记会被前一个块消费，二者被当作一个请求解析。

复现输入（标准块）：

```text
<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始」first block is not closed
<<<[TOOL_REQUEST]>>>
tool_name:「始」mock-sync「末」,
command:「始」echo「末」,
message:「始」valid-after-bad「末」
<<<[END_TOOL_REQUEST]>>>
```

修复前结果：只产生一条请求，`rawBlock` 覆盖两个块；外层的 `tool_name` / `command` 会保留，`message` 会跨越内层起始标记并截到内层的 `tool_name` 值前。若外层的工具和方法恰好存在，该合并产物仍被标为 `isValid: true`，后续 `processToolCallCycle()` 可进入审批和执行链路。这是错误调用风险，不应仅以 warning 或跳过后续文本处理。

影响链路：

1. `VcpToolCallingProtocol.parseToolRequests()`（`src/tools/tool-calling/core/protocols/vcp-protocol.ts`）负责最终 assistant 文本的执行前解析；`useToolCallOrchestrator` 在单轮响应完成后以该文本预解析并执行。
2. `Tokenizer`（`src/tools/rich-text-renderer/parser/Tokenizer.ts`）也以相同的“起始标记 + 第一个结束标记”方式构造 `vcp_tool` 节点，因此 UI 最终呈现同样会合并；流式期间 `StreamProcessorV2` 的数量计数会把这类文本长期留在 pending 区，流结束后才按合并块落定。
3. 对于“起始块之后没有任何对应结束标记”的原始场景，执行解析器仍会在 `break` 处放弃后续扫描；对于块级转义请求，不能把其中的普通 `TOOL_REQUEST` 当作恢复点，因为该嵌套是协议允许的。

已实施的修复语义：

- 工具执行继续只在最终文本上进行；流式渲染不得触发执行。
- 标准块在自己的结束标记之前遇到标准或转义请求起始标记时，判定当前块损坏，丢弃它并从新标记继续扫描。
- 块级转义块只把新的 `TOOL_REQUEST_ESCAPE` 视为同级恢复点；内部普通 `TOOL_REQUEST` 仍作为转义内容保留。
- 执行解析器与富文本 Tokenizer 通过 `src/utils/vcpBlockBoundary.ts` 复用边界恢复规则。

已覆盖的自动化测试：

- 损坏标准块前后各有合法标准块，只保留合法块；
- 损坏块级转义块后跟合法转义块；
- 合法转义块内嵌标准请求块，不触发错误恢复；
- 执行解析器既有的代码围栏伪标记回归测试。

仍待真实 Tauri/LLM 运行态验收：

- 流式响应在坏块恢复后的视觉过渡；
- 真实模型输出的复杂参数内容中意外包含 VCP 起始标记时的用户体验。

### KI-008：跨会话搜索缺少索引

**状态：已确认，需设计索引方案。**

2026-11-11 已统一由 Bun 读取 Agent 与 Session 权威仓储，双宿主旧扫描入口已撤下。当前仍按实体读取和匹配，搜索成本随数据量增长，索引方案继续保留为待办。请求作用域的取消、并发及结果限额见聊天搜索架构。

当前实现：

- `src/backend/chat/search-runtime.ts`
- `src/backend/chat/search-match.ts`

下方压测保留迁移前 Rust 文件扫描实现的数据，仅用于历史量级参考。

#### 2026-08-13 压测记录

以本机现有用户数据规模为基准，先做了匿名统计：`2,150` 个会话 JSON、总计 `153.27 MiB`，平均 `73.00 KiB`、P95 `214.01 KiB`、最大 `3.82 MiB`；共约 `21,455` 个消息节点（平均 10 个、最大 172 个）。随后在隔离目录构造了同等量级语料：`2,150` 个会话、`148.99 MiB`、每会话 10 个分支节点，并用 Rust 临时基准程序复刻当前命令的关键路径——`WalkDir` 收集路径、`tokio::fs::read_to_string`、正则预过滤、`PartialSession` 反序列化、节点字段检查、`buffer_unordered(50)`、结果上限和取消令牌。基准程序未写入仓库，运行后已删除。

冷/热缓存未作严格隔离；下面的完成时间因此仅用于量级判断。该基准也没有包含 `extract_context` 的 grapheme 偏移计算、Channel 传输和前端排序，命中结果的真实端到端耗时只会更高。

| 场景                                           | 首批结果延迟 |    完成延迟 |      扫描文件 | 结果 | 结论                                                         |
| ---------------------------------------------- | -----------: | ----------: | ------------: | ---: | ------------------------------------------------------------ |
| 高频命中（每 10 个会话 1 个命中，`limit=100`） |     34.73 ms | 2,048.22 ms | 1,049 / 2,150 |  100 | 达到结果上限后才取消，仍读取约半数语料。                     |
| 尾部单命中                                     |  4,574.38 ms | 4,617.00 ms | 2,150 / 2,150 |    1 | 用户要到完整扫描接近结束才看到第一个结果。                   |
| 无命中                                         |            — | 4,644.06 ms | 2,150 / 2,150 |    0 | 每次查询均读取并检查全部会话。                               |
| 无命中后 50 ms 取消                            |            — |    64.12 ms |    51 / 2,150 |    0 | 取消能快速停止后续调度，但已发出的约 50 个并发读取仍会完成。 |

同一进程的四次搜索累计逻辑读取量约为 `388,962,934` bytes（约 `371 MiB`）；采样到的峰值工作集约 `13.4 MiB`、私有页约 `9.3 MiB`。磁盘读取计数受 Windows 文件缓存影响，不能据此拆分单次真实物理 I/O，但确认了读取量随扫描文件数线性增加。

#### 2026-08-14 候选索引对比测试

在隔离临时目录重新构造了 `2,150` 个会话、每会话 `10` 个节点的 JSON 语料，实际大小 `147.51 MiB`。以 `cargo run --release` 运行临时 Rust 基准程序；会话候选命中后均重新读取原始 JSON 并做大小写不敏感的字面量校验，避免仅把索引召回当作最终结果。程序和语料在运行后均已删除，未加入仓库。

比较对象如下：

- **当前扫描基线**：复刻 `WalkDir`、`tokio::fs::read_to_string`、大小写不敏感 Regex 预过滤、命中 JSON 反序列化和 `buffer_unordered(50)`；仅测 Session，不含 Agent、上下文提取、Channel 与前端排序。
- **SQLite FTS5**：使用仓库已存在的 `rusqlite`（运行时 SQLite `3.51.3`）创建 contentless FTS5 表，启用 `trigram case_sensitive 0 remove_diacritics 0` 与 `contentless_delete=1`，索引只保存可检索文本而不复制会话原文；候选 rowid 再映射回对应会话文件验证。已确认该 SQLite 构建具备 FTS5 和 trigram tokenizer，能匹配不少于 3 个字符的英文子串和中文短语。
- **自定义增量倒排原型**：以 `BTreeMap<三元字符, 有序会话 ID 列表>` 保存倒排表，并保存每个会话的三元字符集合以支持替换删除；序列化为 JSON 只用于测量原型的持久化体积和加载时间，**不是**可直接采用的生产格式。

缓存状态未严格隔离，耗时应只作同轮相对比较，不能与 `2026-08-13` 的扫描绝对时间横向相减。结果如下：

| 场景                                      | 当前扫描：首批 / 完成 / 读取文件 | SQLite FTS5：首批 / 完成 / 读取文件 | 增量倒排原型：首批 / 完成 / 读取文件 | 结果与含义                                                                                                               |
| ----------------------------------------- | -------------------------------- | ----------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| 高频命中（`frequentneedle`，`limit=100`） | 1.63 ms / 27.65 ms / 986         | 0.78 ms / 35.51 ms / 100            | 0.34 ms / 35.20 ms / 100             | 两种索引均避免读取前 986 个会话；但本原型为核对 100 条命中顺序读取原 JSON，完整耗时仍受结果详情读取影响。                |
| 尾部中文唯一命中（`尾部唯一命中词`）      | 43.34 ms / 43.34 ms / 2,150      | 0.65 ms / 0.66 ms / 1               | 0.32 ms / 0.32 ms / 1                | 两种索引都消除了尾部命中的全量文件扫描。                                                                                 |
| 无命中（`不存在的索引基准词`）            | — / 39.17 ms / 2,150             | — / 0.23 ms / 0                     | — / <0.01 ms / 0                     | 两种索引均可在不读取 Session JSON 的情况下拒绝不存在的三元字符。                                                         |
| 两字符中文（`尾部`）                      | 42.29 ms / 42.57 ms / 2,150      | 43.77 ms / 44.00 ms / 2,150（回退） | 42.85 ms / 42.86 ms / 2,150（回退）  | FTS5 trigram 和三元倒排都不能直接召回少于 3 字符的查询；为保持当前语义，原型只能回退扫描，因此这一缺口不能带入正式方案。 |

构建与增量写入的同轮数据：SQLite FTS5 初建 `4.21 s`，contentless 数据库 `58.77 MiB`；自定义倒排初建 `8.24 s`，JSON 原型 `2.94 MiB`，反序列化加载 `23.22 ms`。连续替换 100 个文档的 CPU 路径为 SQLite FTS5 `111.90 ms`、自定义倒排 `387.38 ms`。构建和更新测试为隔离纯算法吞吐而设置了 SQLite `journal_mode=OFF`、`synchronous=OFF`，所以**不能**把这组写入数字作为可崩溃恢复的持久化延迟；正式实现必须在 WAL、原子提交、失败恢复条件下重新验收。

本语料的大段内容高度重复，因而自定义倒排的 `2.94 MiB` JSON 文件会明显受益；真实用户文本的词汇多样性更高时，体积、内存和更新成本可能上升，不能据此推断其生产空间优势。反之，FTS5 原型已经使用 contentless 表，`58.77 MiB` 不包含一份 Session 原文副本。

**本轮结论**：SQLite FTS5 trigram 已证明可直接处理当前最痛的尾部命中和无命中，并且在初建、替换写入上优于这个自定义原型；自定义倒排虽然体积更小、单条稀有命中更快，但还缺少成熟的二进制格式、并发/原子更新、损坏恢复和高多样性语料证据。后续设计应以 SQLite FTS5 为首选实施对象，同时为 1～2 字符查询设计补充索引或可接受的受限语义，不能保留全量扫描回退作为常规路径。

#### 调查结论与后续验证

- [x] 构造了与当前本机数据规模相当的会话语料；语料分支数固定为 10，覆盖高频命中、尾部命中、无命中与取消场景。
- [x] 记录了首批结果、完成时间、扫描量、进程逻辑读取量、内存采样和取消响应。
- [x] 证明无索引方案在约 150 MiB / 2,150 会话数据上已超过可接受的跨会话搜索等待量；不应继续把它仅视为理论设计风险。
- [x] 完成 SQLite FTS5 trigram 与自定义增量三元倒排原型的同规模比较；SQLite FTS5 是后续设计的首选候选，但两者均暴露了 1～2 字符查询的索引缺口。
- [ ] 设计并评审 SQLite FTS5 持久化索引：明确 1～2 字符策略、`exact` / `and` / `or` 查询编译、中文与大小写语义、会话/Agent 的写入、删除、导入、迁移、损坏重建和取消语义。
- [ ] 为候选实现设定端到端门槛并复跑相同语料；至少验证尾部单命中与无命中均不再线性读取全部会话文件。
- [ ] 真实 Tauri WebView 验收：当前 WDIO 嵌入式 WebView2 在本机启动后出现 `0x80010108` 断连，无法作为本轮 IPC/前端 Channel 压测载体；待该环境问题排除后补录真实首批渲染和前端排序耗时。

## 4. 已修复或笔记过时的条目

这些条目不应按当前描述重复立项，但可保留回归测试。

### CLOSED-001：Azure Provider 可配置但没有运行时 Adapter

**当前结论：笔记过时。**

当前 Adapter 表已经注册 `azureOpenAiAdapter`，并存在 Azure URL、鉴权和请求转换测试。

证据：

- `src/llm-apis/adapters/index.ts`
- `src/llm-apis/adapters/azure/`

回归后续验证：

- [x] Azure Adapter 已注册。
- [x] Azure 工具测试通过。
- [ ] 真实 Azure 渠道连接仍需具备凭据的环境验证。

### CLOSED-002：VCP Bridge 不支持方法级禁用

**当前结论：笔记过时。**

当前 UI 可以按 `toolName:command` 写入 `disabledBridgeToolIds`，`VcpBridgeFactory` 会把禁用列表传给 `VcpToolProxy`，代理构建时过滤对应命令。

证据：

- `src/tools/vcp-connector/components/distributed/BridgedToolsList.vue`
- `src/tools/vcp-connector/services/VcpBridgeFactory.ts`
- `src/tools/vcp-connector/services/VcpToolProxy.ts`

### CLOSED-003：普通请求不区分错误类别，参数错误也会累计熔断

**当前结论：原描述已部分修复。**

当前统一请求路径使用 `key-health-policy` 分类错误。认证、限流和暂态故障分别处理，参数、配置、模型不可用等错误采用 `record-only`，不计入熔断阈值。

证据：

- `src/llm-apis/key-health-policy.ts`
- `src/composables/useLlmRequest.ts`
- `src/llm-apis/__tests__/key-health-policy.test.ts`

仍需关注：

- [ ] Provider 返回的非标准错误是否可能被误分类为暂态故障。
- [ ] 所有 Key 不可用后的首 Key 回退仍由 KI-005 跟踪。

## 5. 已执行验证

首轮核验已执行以下相关测试：

```text
src/llm-apis/adapters/azure/__tests__/utils.test.ts
src/composables/__tests__/useLlmKeyManager.test.ts
src/tools/tool-calling/__tests__/tool-calling.test.ts
src/tools/llm-chat/stores/session/__tests__/sessionManagers.test.ts

4 个测试文件，35 项测试通过。
```

另执行：

```text
src/tools/data-filter/__tests__/dataFilter.logic.test.ts

1 个测试文件，16 项测试通过。
```

现有测试通过只表示当前既有行为未回归，不意味着上述安全和边界问题已被覆盖。KI-001、KI-003、KI-004 和 KI-006 仍需要新增专项测试或真实运行态验证；KI-008 已完成基准核验，后续需要对候选索引方案做专项回归和真实 Tauri WebView 验收。

## 6. 建议处理顺序

1. **先处理 KI-001**：切断 VCP 远端任意路径读取，在保持文件读取能力默认开启的前提下，补齐关闭开关、白名单、审批、大小限制和审计。
2. **随后处理 KI-002**：从 Agent 工具入口移除动态 JavaScript 执行能力。
3. **同步处理 KI-003 与 KI-006**：固定安全配置修改边界，并为所有审批增加超时和生命周期清理。
4. **处理 KI-004 与 KI-005**：修复聊天恢复和多 Key 失败语义。
5. **处理 KI-007**：补齐解析器坏块恢复策略和回归测试。
6. **KI-008 进入 P1 设计阶段**：候选对比已完成；以 SQLite FTS5 为首选，先补齐短查询策略、写入同步、重建和端到端性能门槛，再实施。
