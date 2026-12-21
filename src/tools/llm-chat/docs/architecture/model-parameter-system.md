# 模型参数配置系统 (Model Parameter System)

为了应对日益复杂的模型能力差异，系统构建了一套分层、动态且高度可扩展的参数配置引擎（核心类型定义见 [`shared/chat/llm.ts`](../../../../shared/chat/llm.ts) 中的 `LlmParameters`），实现了从基础采样、结构化输出、原生工具调用到多模态输出与上下文后处理的全方位控制。

## 1. 分层配置架构

### 1.1 基础采样参数 (Basic Sampling)

标准化的采样控制，如 `temperature`、`maxTokens`、`topP`、`topK`、`frequencyPenalty`、`presencePenalty`、`seed`、`stop`（停止序列）。

### 1.2 高级参数 (Advanced)

进阶控制选项，包括 `n`（响应数量）、`logprobs` / `topLogprobs`、`maxCompletionTokens`（替代 `maxTokens`，优先级更高）、`logitBias`（标记偏差）、`store`（蒸馏存储开关）、`user`（用户标识符）、`serviceTier`（服务层级 `auto`/`default`/`flex`）、`streamOptions`（流式选项，如 `includeUsage`）、`metadata`（请求级元数据键值对）。

### 1.3 思考能力 (Thinking)

标准化的推理能力控制体系。

- **统一抽象**: 将不同厂商（Claude, Gemini, DeepSeek 等）的推理参数抽象为统一的 `thinkingEnabled` (开关)、`thinkingBudget` (预算)、`reasoningEffort` (等级，主要用于 o 系列模型)，并通过 `includeThoughts`（Gemini）控制是否返回思考摘要。
- **智能适配**: 根据模型元数据 (`capabilities`) 自动渲染适配的 UI 控件（如滑块或下拉框）。
- **参数联动**: `buildThinkingBudgetPatch()` 按实际启用的输出字段联动 `maxCompletionTokens` 或 `maxTokens`，并按目标模型的输出上限裁剪预算。
- **思考解析**: 配合 `llmThinkRules`，系统可以精准提取并单独展示模型的推理过程，支持折叠和样式定制。

### 1.4 结构化输出 (Response Format)

- **`responseFormat`**: `{ type: 'text' | 'json_object' | 'json_schema', json_schema?: { name, schema, strict? } }`，用于约束模型输出为指定 JSON Schema 的结构化数据。

### 1.5 原生工具调用 (Native Tool Calling)

- **`tools`**: `Array<{ type: 'function', function: { name, description?, parameters?, strict? } }>`，向 LLM 声明可调用的函数列表。
- **`toolChoice`**: `'none' | 'auto' | 'required' | { type: 'function', function: { name } }`，控制工具选择策略。
- **`parallelToolCalls`**: `boolean`，是否允许模型在一次响应内并行返回多个工具调用。
- **注意**: 此处的原生工具调用参数与"工具调用系统"协同工作；具体注入哪些工具由 `toolCallConfig` 与上下文管道中的工具宏决定。

### 1.6 多模态输出 (Modalities)

- **`modalities`**: `Array<'text' | 'audio'>`，声明模型本次响应应输出哪些模态。
- **`audio`**: `{ voice, format }`，音频输出参数（voice 支持 `alloy`/`ash`/`ballad`/`coral`/`echo`/`fable`/`nova`/`onyx`/`sage`/`shimmer`；format 支持 `wav`/`mp3`/`flac`/`opus`/`pcm16`）。
- **`prediction`**: `{ type: 'content', content: string | Array<{ type: 'text', text }> }`，预测输出配置（Predicted Outputs），用于加速可预测内容的生成。

### 1.7 联网搜索 (Web Search)

- **`webSearchEnabled`**: `boolean`，统一的联网搜索开关，各 Provider 自动适配。
- **`webSearchOptions`**: OpenAI 高级配置，包含 `searchContextSize` (`'low' | 'medium' | 'high'`) 与 `userLocation`（含 `approximate.city/country/region/timezone`）。

### 1.8 上下文管理 (Context Management)

- **`contextManagement`**: `{ enabled, maxContextTokens, retainedCharacters? }`，允许为特定模型设置独立的上下文长度上限与截断时的头部保留字符数。
- **实时统计**：侧栏按当前会话、Agent 和实际选用的模型计算上下文。切换绑定时清空旧计数；同一绑定重试时保留上一次结果，并提示刷新错误。日志模块 `llm-chat/context-preview` 记录目标节点、模型绑定、执行的处理器、消息条数、预设和历史字符数与总 Token。手动分析与零值结果记入 INFO，常规自动统计记入 DEBUG。

### 1.9 上下文后处理管道 (Context Post-Processing) ★

- **`contextPostProcessing`**: `{ rules: ContextPostProcessRule[] }`，对最终发送给 LLM 的消息列表执行格式转换的规则列表，按数组顺序依次执行。
- **`ContextPostProcessRule`**: `{ type: string, enabled: boolean, [key]: any }`，`type` 对应 `core/pipeline/formatter-catalogue.ts` 中的格式化子规则 ID（如 `post:merge-system-to-head`、`post:merge-consecutive-roles`、`post:ensure-alternating-roles`、`post:convert-system-to-user`），允许处理器扩展自有配置项（如分隔符、用户占位符等）。
- **协同关系**: 与 priority 800 的 `message-formatter` 配套使用，由各 Agent / 模型默认值合并决定具体启用哪些规则。详见 [`context-post-processing.md`](./context-post-processing.md)。

### 1.10 图片压缩 (Image Compression) ★

- **`imageCompression`**: `{ enabled, maxDimension?, format: 'original' | 'jpeg' | 'webp', quality }`，发送前对图片附件进行用户侧压缩与尺寸缩放，节省 Token 与带宽。`quality` 为 0.1~1.0 的有损质量参数（对 `original` 无效）。详见 [`image-compression.md`](./image-compression.md)。

### 1.11 上下文压缩 (Context Compression)

压缩配置位于 `contextCompression` 字段，允许按 Agent/Session 进行精细化控制。详见 [`context-compression.md`](./context-compression.md)。

### 1.12 厂商专属配置 (Provider Specific)

- **Gemini**: `safetySettings` 数组，按 `HARM_CATEGORY_*` 维度配置安全过滤阈值（`BLOCK_NONE` / `BLOCK_ONLY_HIGH` / `BLOCK_MEDIUM_AND_ABOVE` / `BLOCK_LOW_AND_ABOVE` / `OFF` 等）。
- **Claude**: `stopSequences`（Claude 专用停止序列数组）、`claudeMetadata`（`{ user_id? }`，附加在请求中的元数据）。

### 1.13 自定义参数 (Custom)

`custom: { enabled: boolean, params: Record<string, any> }`，允许用户直接透传任意非标准 API 参数，并提供 UI 开关，确保对新模型特性的零日支持。

## 2. 显式启用列表 (Enabled Parameters)

通过 `enabledParameters: Array<keyof Omit<LlmParameters, 'custom'>>` 显式声明本次请求要发送的参数白名单。当存在此字段时，只有列入白名单的字段会被实际发送给 LLM API；不存在时回退到旧行为（发送所有非 `undefined` 的参数）。这避免了因隐式默认值污染请求体而引发的兼容性问题。

## 3. 动态能力适配 (`ModelParametersEditor`)

共享编辑器位于 [`ModelParametersEditor.vue`](../../../agent-manager/components/parameters/ModelParametersEditor.vue)，由 [`parameterConfigs`](../../../../shared/chat/parameter-config.ts) 驱动单条参数控件，分组、搜索元数据和模型可见性规则集中在 [`parameterEditorConfig.ts`](../../../agent-manager/components/parameters/parameterEditorConfig.ts)。

智能体完整设置页提供「模型参数」「上下文」两页：前者承载模型选择、基础参数、高级参数、安全设置、特殊功能与自定义参数，后者承载上下文管理、压缩、后处理与图片压缩。聊天侧边栏保留全部原有分组和操作入口。两个入口通过 [`useAgentModelContext`](../../../agent-manager/composables/useAgentModelContext.ts) 解析目标智能体的模型、渠道和 Token 上限，并复用同一套参数控件与预算联动。

- 编辑页将 `parameters` 深拷贝到表单草稿，点击保存或切换编辑对象时写入智能体；跨页编辑保留启用列表、嵌套配置和隐藏参数。
- 侧边栏即时写入当前智能体。`toolDisplay` 与 `visualGuideline` 随智能体编辑页加载、保存。展示偏好在「回复呈现」和「工具与方法」编辑。
- 编辑页分组默认展开并独立管理折叠状态；侧边栏沿用聊天 UI 的折叠偏好。`groups` 属性控制展示分组，`presentation` 区分两个入口。
- 上下文统计通过 `externalStats` 由侧边栏传入；共享编辑器直接消费输入数据。完整设置页只展示配置。
- 搜索按所选模型能力筛选参数，定位限定在当前编辑器内并展开目标分组。旧的角色设定模型定位入口转到模型参数页。

### 3.1 参数分组动态过滤

每个参数携带 `group: "basic" | "advanced" | "special"` 与 `supportedKey` 字段，由共享的 [`isEditorParameterVisible()`](../../../agent-manager/components/parameters/ModelParametersEditor.vue) 与 `getSupportedParameters(providerType)` 联合裁剪——某 `supportedKey` 在该 Provider 上为 `false` 时整条参数隐藏，从而避免给不支持的 Provider 展示无用项。

### 3.2 思考能力控件三态切换

所有思考参数共享 `supportedKey: "thinking"`，最终控件类型完全由模型 `capabilities.thinkingConfigType` 决定（支持以下控件模式）：

- `"switch"` → 仅显示 `thinkingEnabled` 开关，不暴露任何细粒度控件；
- `"budget"` → 显示 `thinkingEnabled` 开关，并在 `thinkingEnabled === true` 时**追加显示 `thinkingBudget` 滑块**；
- `"effort"` → 隐藏开关，显示 `reasoningEffort` 下拉，选项由 `capabilities.reasoningEffortOptions` **动态注入**（前面加一条 `"默认" → ""` 兜底，见 [`processedConfigs`](../../../agent-manager/components/parameters/ModelParametersEditor.vue)）；
- `"none"` 或缺省 → 整组思考参数都不显示；
- `includeThoughts`（Gemini 思考摘要回传）单独走 `supportedKey: "thinkingConfig"` 检查 Provider 支持，与上述三态正交。

### 3.3 思考参数的生效计算与输入区快捷编辑

输入区、生成请求与上下文统计共用 [`parameter-config.ts`](../../../../shared/chat/parameter-config.ts) 中的 `resolveEffectiveThinking()`。调用方传入原始 Agent 参数、会话覆写、请求级 `ThinkingOverride`、目标模型和渠道；解析顺序为自定义参数、请求覆写、会话/Agent、渠道模型 `defaultThinking`、服务端默认。继承值受当前白名单与目标模型能力限制；越界等级回落默认，持久化原值继续保留。模型级 `customParameters` 按实际发包语义参与计算：抽象字段低于显式请求值，原生协议字段覆盖适配器生成值，同名字段由 Agent/会话自定义参数覆盖。自定义参数接管时，控件展示实际值并提示到参数面板或渠道模型设置调整。`applyThinkingOverride()` 根据同一结果构造请求副本并同步白名单。

常规输入区编辑通过 `useChatParameterActions` 写入 Agent，同时清理当前会话冲突字段并修正启用列表。分离窗口由主窗口代理，并在接受回执中返回 Agent 和会话参数投影。挂载临时模型时，快捷编辑写入会话草稿的 `temporaryThinking`；更换或清除模型会清空该覆写。`reasoningEffort: ""` 与 `thinkingEnabled: null` 表示跳过继承、恢复模型或服务端默认。消息换模型重试沿用继承与目标清洗，并支持请求级 `thinkingOverride`。

底栏根据模型能力显示等级轨道、预算面板或开关按钮。开关支持右键恢复默认；自定义参数接管时展示实际值与调整提示。渠道模型编辑器可设置 `defaultThinking`，该偏好独立于能力元数据；Anthropic 适配层透传 `thinkingConfigType`，让自定义模型别名在默认等级下继续发送 adaptive thinking。

预算编辑与后台默认预算共用 `buildThinkingBudgetPatch()`：按目标模型路由解析实际协议，优先使用该协议支持且已启用的 `maxCompletionTokens`，否则使用 `maxTokens`，尝试为思考后回答预留 4096 tokens。接近模型输出上限时先裁剪输出与预算，至少预留 1024 tokens。共享编辑器在同一次编辑中提交预算、输出上限与启用字段；用户主动降低输出上限时，同步降低过大的预算。

### 3.4 `maxTokensLimit` 动态计算

输出预算上限取 `OUTPUT_TOKEN_INPUT_MAX`（128K，即 131,072）与模型 `tokenLimits.output` 的较小值；模型未声明输出限制时使用 128K。`maxTokens` 与 `maxCompletionTokens` 共用动态上限，输出限制变化时同步裁剪草稿中的超限值；上下文管理预算单独跟随上下文窗口。提示词优化、命名、翻译、OCR、附件转写与摘要预算的控件遵循同一规则，具体模型配置变化时重新计算。

通用聊天、智能体、翻译、OCR 和转写的新建默认输出预算统一为 `DEFAULT_MAX_OUTPUT_TOKENS`（65,536），标题等短任务沿用各自预算。发送前按 128K 与物理目标模型的 `tokenLimits.output` 裁剪两种输出预算，虚拟渠道的每个成员独立执行此约束。

### 3.5 采样参数与推理模式

新建智能体和通用聊天默认省略温度，协议构建层也将省略值交给服务商默认值。显式配置通过模型发现的 `supportedFeatures.parameters` 与共享兼容规则过滤；编辑器隐藏当前模式下受限的参数，并保留原有配置值供后续模型使用。

共享规则区分 OpenAI o 系列、GPT-5 初代、后续 GPT 推理等级以及 Claude 思考模式。支持采样的非推理模式保留显式温度。兼容过滤覆盖 Chat Completions、Responses 和 Anthropic 原生请求，最终请求体合并后再次处理已知冲突字段。

### 3.6 厂商专属配置的条件渲染

- **Gemini `safetySettings`**: 由 [`showSafetySettings`](../../../agent-manager/components/parameters/ModelParametersEditor.vue) 计算属性控制——`supportedParameters.safetySettings === true` 或 `getModelFamily(modelId, providerType) === "gemini"` 任一成立即显示 [`SafetySettingsPanel`](../../../agent-manager/components/parameters/SafetySettingsPanel.vue)。
- **Claude `stopSequences` / `claudeMetadata`**: 这两个参数**不走单独的厂商面板**，而是在 [`ALL_LLM_PARAMETER_KEYS`](../../../../shared/chat/parameter-config.ts) 白名单中作为标准参数与 `temperature` 等并列；UI 显示与否完全由 `enabledParameters` 白名单和参数表的 `supportedKey` 共同决定，没有专门的"Claude 配置区"。

### 3.7 `enabledParameters` 白名单 UI

**没有独立的"启用列表编辑器"面板**，而是把启用/停用开关直接内嵌到每个 [`ParameterItem`](../../../agent-manager/components/parameters/ParameterItem.vue) 的右上角 `el-switch`（受 `hideSwitch` 控制，少数固定项如 `maxContextTokens` 隐藏开关默认启用）。状态由 [`isParameterEnabled()`](../../../agent-manager/components/parameters/ModelParametersEditor.vue) 与 [`toggleParameterEnabled()`](../../../agent-manager/components/parameters/ModelParametersEditor.vue) 双向管理，开关切换会立刻把 key 加入 / 移出 `enabledParameters` 数组；最终发送给 LLM 时由 [`buildEffectiveParameters()`](../../../../shared/chat/parameter-config.ts) 严格按白名单过滤。

### 3.8 `enabledParameters` 智能初始化

首次加载或外部 `modelValue` 变化时，[`initLocalParams()`](../../../agent-manager/components/parameters/ModelParametersEditor.vue) 会检测 `enabledParameters` 字段——不存在则取所有"已有非 undefined 值且不属于 custom"的 key 自动构造白名单，兼容旧版未带白名单的 Agent 配置，避免在升级后误把已设值的参数置为"未启用"。

## 4. 推理状态精确回放 (Reasoning Artifacts)

针对 DeepSeek、Gemini 和 OpenAI Responses 等提供商专属的推理状态，系统引入了统一的推理状态回放机制：

- **数据与展示分离**: 引入 `LlmReasoningArtifact` 类型，将不透明的 API 推理状态（如 Gemini 的 `thought` 签名 parts、OpenAI 的 `response.output`）与用于展示的 `reasoning` 内容块分离。
- **精确回放**: 在多轮对话或工具调用时，上下文处理器会保护 `reasoningArtifacts` 不被合并、转换或截断，确保其能被原样回传给 API。
- **安全降级**: 当触发 Token 限制或上下文压缩导致 artifact 被迫丢弃时，系统会记录警告并向用户展示对应的丢弃状态提示。

## 5. 空回复诊断系统 (Empty Response Diagnostics)

当 LLM API 响应成功但未返回任何可见文本时，系统通过 `emptyResponseDiagnostics` 模块进行启发式扫描与诊断：

- **诊断时机**: 工具循环结束后的最终回复才检查空正文。VCP 中间助手分段、已发起工具请求的分段，以及交由 AIO 执行的原生工具调用轮次跳过诊断；执行器显式传递轮次状态，分段响应清理工具字段后仍保留这一判断。
- **启发式扫描**: 递归扫描响应对象，过滤掉已知的元数据字段（如 ID、模型、结束原因等），寻找隐藏的非空 string 字段、未展示的工具调用或拒绝字段。
- **元数据存储**: 诊断出的异常信息存储在消息节点的元数据（`metadata.emptyResponseDiagnostic`）中，避免污染后续的 LLM 对话上下文。
- **UI 友好展示**: 在消息元数据区域直观展示诊断报告，并提供一键复制功能，方便用户排查 API 异常。

## 6. 运行时元数据边界 (Runtime Metadata Boundary)

模型元数据在模型创建、导入、刷新或显式应用预设时**物化写入模型对象**，运行时直接读取模型/渠道自身的持久化快照，不把可变的全局规则目录合并回既有聊天配置。这一约束适用于：

- 请求执行器构造的执行 Agent 快照与消息元数据（含 `modelIcon` 图标快照）。
- 上下文预览构建器（`buildPreviewDataFromContext`）读取的模型名称、图标与视觉 token 成本。
- 话题命名等旁路 LLM 请求的模型能力判断。

全局规则目录仅用于模型新建、导入、刷新与预设应用等写入路径。
