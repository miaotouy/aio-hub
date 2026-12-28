# LLM API 系统架构

本文档系统性地介绍 AIO Hub 的 LLM API 调用体系。系统由应用配置/编排、应用 Facade、共享 Provider Core 与平台 Transport 组成；桌面和移动共享协议语义，但保留各自运行时边界：

```
┌──────────────────────────────────────────────────────┐
│                   预设层 (Preset)                    │
│  llm-presets/ — 41个预设模板（快速创建渠道）         │
├──────────────────────────────────────────────────────┤
│                 渠道管理层 (Channel)                 │
│  useLlmProfiles.ts  — 渠道 CRUD / 持久化             │
│  useLlmKeyManager.ts — 多 Key 轮询 / 熔断/恢复       │
│  useLlmRequest.ts    — Renderer 服务适配             │
├──────────────────────────────────────────────────────┤
│              应用 Facade 层 (Desktop/Mobile)         │
│  Profile/Key/元数据映射、回调兼容、错误与日志接入    │
├──────────────────────────────────────────────────────┤
│            @aiohub/llm-core (Shared Core)            │
│  canonical DTO / Provider Adapter / 执行器 / fixture │
├──────────────────────────────────────────────────────┤
│                 平台 Transport 层                    │
│  Desktop Bun Node HTTP / Mobile Native HTTP           │
└──────────────────────────────────────────────────────┘
```

---

## 输出预算与采样兼容

共享核心通过 `output-tokens.ts` 提供通用输出默认预算（65,536）、输出预算上限（128K，即 131,072）与裁剪函数。桌面和移动端在选定物理模型后，取 128K 与模型 `tokenLimits.output` 的较小值，裁剪 `maxTokens`、`maxCompletionTokens`；未知输出限制时使用 128K。新默认值仅影响新建与缺省配置。

两端请求入口读取 `supportedFeatures.parameters`，过滤模型未声明支持的采样字段。`sampling-compatibility.ts` 补充已知模型及推理模式约束，协议层在合并额外参数后清理冲突字段。OpenAI 新模型的 Chat Completions 输出预算映射到 `max_completion_tokens`；Responses 使用 `max_output_tokens`。

协议层省略调用方未提供的温度。Gemini 的可选输出预算交给服务端默认值，Anthropic 的必填 `max_tokens` 在缺省时使用共享预算。新建通用聊天与智能体仅设置输出预算，显式温度按目标模型能力生效。

Anthropic Messages 在 Opus 5.5 或启用思考时，将强制工具选择（指定工具或 `required`）转换为 `auto`，保留客户端工具定义、提示词及并行设置，`none` 保持禁用。兼容处理作用于合并额外参数后的最终请求体，Vertex Anthropic 复用同一构造器。结果消费方继续校验工具名和参数。

## 工作台专用结果

`LlmRequestOptions.textResult` 用名称、字符串字段和语义描述声明正文结果；`jsonResult` 为非流式结构化结果提供 JSON Schema，由调用方校验领域值。桌面入口在渠道选定物理模型后，通过 `src/llm-apis/text-result.ts` 应用契约：可用时使用专用提交工具，强制选择受目标适配器兼容规则约束，其余使用 JSON Schema、JSON 模式或提示 JSON。现有工具声明、思考模式及显式上游工具消费配置参与选择；VCP 的客户端工具透传可使用专用提交工具。专用结果统一使用聊天协议，虚拟渠道仍由渠道层选择候选。

提交规则默认合入系统消息，原提示词中的正文或数组要求作用于结果字段。上下文摘要设置 `preserveMessagePrefix`，将提交规则追加在末尾，保留冻结上下文的缓存前缀。工具路径只提取指定工具参数；JSON 路径读取完整对象并校验正文字符串。格式无效、拒答或输出截断会返回失败。正文里的换行、代码、标签和说明性句子按原文保留。

OpenAI Chat Completions、Responses、Anthropic Messages（含 Vertex 转接）与 Cohere 解码器通过 `tool-call-delta` 交付工具名称和参数片段。桌面适配器将片段接到 `onResponseChunk.toolCallDeltas`，专用结果层匹配提交工具后，实时解码目标字符串，分别交给正文与响应分段回调；结束时校验完整结果并补齐尚未交付的尾部。跨片段的转义、换行和 Unicode 保留。Gemini 与 Vertex 流式专用结果沿用 JSON 正文，以保持逐段显示；非流式请求继续按模型能力选择提交工具。提示词优化开启流式预览，完整结果通过校验后才提供应用操作。

接入范围包括资产描述、图片／音频聊天／视频／PDF／DOCX 转写、VLM OCR、工作台及聊天翻译、提示词优化、Git 提交信息与历史分析报告、输入补全和上下文摘要。思绪标签使用 `jsonResult` 返回 `tags`，再校验名称与权重。专用 ASR、原生与云端 OCR、文档直接提取沿用各自的正文接口。桌面会话命名和审批已有专门的工具或 JSON 契约；移动端自动命名使用单字段 JSON 并在写入标题前校验。

结果错误按格式无效、空正文、输出截断、拒答、内容审核、响应未完成及流式结果不一致分类。共用错误诊断保留分类并提供对应处理建议，输出截断时提示提高输出预算。工作台提示、资产描述逐项错误和转写任务／资产失败状态复用该诊断；连接、超时和鉴权错误沿用已有分类，展示前清理凭证信息。用户取消沿用现有任务取消语义。

## 流式结束与工具历史

桌面端通过 [Responses 客户端视频读取](https://developers.openai.com/api/docs/guides/tools-video-understanding) 处理视频附件。聊天和视频转写按资产 ID 使用原片，首轮只发送本轮的 `input_video_reference` 与 `video_read` 工具。上下文预算按引用计算，后续帧和音频的用量按各轮响应累计。后台使用环境设置中的 FFprobe 获取元数据，按模型指定的时间段调用 FFmpeg 裁剪、缩放、采样并提取音轨。渠道需透传视频工具调用及结果；本地程序路径留空时使用系统 PATH。

客户端按调用顺序回传结果。默认使用 `store: false`，逐轮回放原始输出（含加密推理和帧压缩参数）；显式开启存储时用 `previous_response_id` 续接。读取范围限于本轮引用的视频，单次最多 512 帧，内联读取结果沿用聊天的 16 MiB 总预算。超出时提示模型缩小范围。每次请求最多处理 16 轮视频调用。

共享解码器按协议确认流是否结束。Responses 读取最终响应事件，Claude Messages 等待 `message_stop`，Gemini 等待有效的 `finishReason`。提前关流会保留已送达的内容和用量，并报告上游响应未完成。OpenAI 兼容流可用 `[DONE]` 结束正文，但含原生工具调用的流还需收到结束原因。Responses 的输出额度和内容过滤分别映射为 `length` 与 `content_filter`，并保留上游原始原因。Gemini 会先拼完分片参数，再交付工具调用。

发送历史时，共享核心兼容带调用 ID 的文本结果和成组的工具结果块。目标协议决定每条结果的编码与分组，需要 ID 时为旧 Gemini 无 ID 记录补配对 ID。转换发生在请求构建时，历史记录仍按原格式读取。

## 正文前缀续写

桌面请求入口在渠道选定物理模型后调用 `src/llm-apis/continuation.ts`。末尾 Assistant 前缀按物理模型的 `prefixCompletion` 能力保留，DeepSeek 渠道缺省使用原生模式，并沿用默认开启的 Beta 偏好。通用模型、Responses 协议及存在尾部注入的上下文使用显式末尾锚点指令。前缀节点的旧思考在接力请求中清理，本次思考模式默认沿用调用参数。请求级 `continuation` 配置可强制使用提示词、调整指令与锚点长度，并覆盖本次 DeepSeek 思考开关；策略在物理模型确定后应用，兼容虚拟渠道候选。

DeepSeek 的 `thinking` 及扩展请求体字段发送到 HTTP JSON 顶层，显式扩展值保持覆盖优先级；用户指定本次续写的 DeepSeek 思考模式时，以该续写选择为准。其他模型的扩展参数封装沿用既有协议映射。

## DeepSeek 网页工具 API

`src/llm-apis/execution/deepseekToolExecutor.ts` 通过后台渠道服务发送 DeepSeek Search 和 Fetch 请求，端点和请求响应格式由 `adapters/deepseek/tool-protocol.ts` 定义。网页工具以查询或 URL 为输入，独立于模型路由及 Chat Completions 消息协议，现有聊天解析保持原有行为。

- 连接读取渠道基础地址、API Key、自定义请求头和网络策略；支持根地址、`/v1` 地址及反向代理路径。DeepSeek 统一保存普通基础地址，`options.deepseekBeta` 默认开启。旧地址末尾的 `/beta`（含 `/beta/v1`）在加载、保存时迁移为普通地址，保留显式开关值并持久化；模型列表和网页工具兼容迁移前的地址。
- 共享 `deepseek-endpoints.ts` 按最终请求体选择端点：启用 Beta 且包含末尾 assistant `prefix: true` 或函数工具 `strict: true` 时，Chat Completions 使用 `/beta/chat/completions`；关闭开关后这些请求也使用普通端点。普通聊天、模型列表与 Search / Fetch 始终使用稳定端点，显式自定义端点沿用既有优先级。FIM 暂无独立请求入口。路由依据：[前缀续写](https://api-docs.deepseek.com/guides/chat_prefix_completion)、[严格工具调用](https://api-docs.deepseek.com/guides/tool_calls)（2026-11-03 核对）。
- DeepSeek Chat Completions 请求带有函数工具时，回传同一渠道、同一模型历史助手消息的原始 `reasoning_content`，包括未调用工具的最终答复；普通聊天请求省略该字段。桌面原生工具续轮沿用同一规则。
- Key 管理提供 `ensureLoaded()`，合并并发加载，工具请求在选 Key 前等待持久化状态就绪。沿用现有轮询与启用状态，搜索的账号级限流保持 Key 可用性。
- 共享传输新增可选 `requestKind: "tool"` 分类，工具调用复用超时、取消和代理能力，并独立于 LLM Inspector 的模型诊断记录。默认模型请求行为保持兼容。
- 适配器按 Unicode 字符数校验搜索词，映射结构化来源及 Markdown 抓取结果；公开错误保留 HTTP 状态、重试语义与用户可行动提示。
- 网页蒸馏只持久化所选渠道 ID，密钥继续由渠道密钥仓库管理。Agent 和工作区通过蒸馏服务调用同一适配器。

接口依据：DeepSeek 官方网页搜索与抓取指南及 Search / Fetch API Reference（2026-10-17 核对）。

## 1. 预设层 (Preset Layer)

**文件路径**: [`src/config/llm-presets/`](/src/config/llm-presets/index.ts)

预设层提供开箱即用的服务商模板，用户可以通过 UI 一键创建渠道并自动填充 baseUrl、logo、默认模型列表。

### 1.1 预设结构

```typescript
export interface LlmPreset {
  type: ProviderType; // 对应适配器层分发的 Provider 类型
  name: string; // 显示名称，如 "OpenAI", "Google Gemini"
  description: string; // 简短描述
  defaultBaseUrl: string; // 默认 API 地址
  logoUrl?: string; // Logo 路径
  defaultModels?: LlmModelInfo[]; // 预设的默认模型列表
  links?: LlmLink[]; // 快捷链接（官网、控制台、文档等）
  customEndpoints?: LlmProfile["customEndpoints"]; // 自定义端点配置
}
```

### 1.2 当前预设列表（43 个）

**主流大厂**：
OpenAI · OpenAI Responses · Google Gemini · Anthropic Claude · Cohere · xAI (Grok) · Vertex AI · Azure OpenAI · TypeSafe AI

**国产平台**（均走 `openai-compatible` 协议）：
阿里云百炼 (Qwen) · 火山引擎 (豆包) · 智谱 AI (GLM) · 百度文心 (ERNIE) · 腾讯混元 · 月之暗面 (Kimi) · 零一万物 (Yi) · 百川智能 · MiniMax (ABAB) · 商汤日日新

**聚合/中转平台**：
OpenRouter · SiliconFlow · Together AI · Fireworks AI · DeepInfra · NewAPI · Hugging Face · Perplexity · 魔搭 ModelScope · OpenCode Go · Sub2API

**本地/私有部署**：
Ollama · Ollama Cloud · LM Studio · audio.cpp (本地音频)

**其他/特定**：
Mistral AI · AI21 Labs (Jamba) · Suno (via NewAPI) · VCP

> **注意**：预设层仅提供 UI 层面的配置模板。实际请求的分发由 **模型执行路由与适配器层** 根据 `profile.type` 及模型 binding 决定，大部分国产平台均通过 `openAiAdapter` 处理。

---

## 2. 渠道管理层 (Channel Management Layer)

这是整个系统的"中枢神经系统"，由三个 Composable 协同工作。

### 2.1 渠道配置管理 — [`useLlmProfiles`](/src/composables/useLlmProfiles.ts)

负责渠道配置的增删改查与持久化。

**核心职责**：

- **凭证隔离与混淆存储**: 彻底将 API Key 与敏感 `customHeaders` 从通用渠道配置文件 `profiles.json` 中剥离，移入独立存储文件（桌面端 `llm-service/secrets.dat`，移动端 `AppData/llm_service_secrets.dat`，见 [`src/utils/llm-secret/`](/src/utils/llm-secret/)）。混淆文件使用轻量级动态盐混淆格式（`AIOHUBVLT1.<base64 salt>.<base64 cipher>`），每次落盘盐值不同。加载时按 `profile.id` 透明注入内存，落盘时 `profiles.json` 中的 `apiKeys` 恒为空数组，兼顾运行时无缝调用与磁盘静态安全。
- **数据迁移**: 自动从旧版 localStorage 迁移到文件系统，并在首次加载时把 `profiles.json` 中残留的明文 API Key 迁移进独立混淆存储（[useLlmProfiles.ts](/src/composables/useLlmProfiles.ts)）。
- **数据规范化**: 共享 [`normalizeLlmProfile()`](/src/llm-apis/configuration/profiles.ts) 处理旧版单 Key、多 Key 数组及提供商迁移；Renderer 注入原图标路径规范化。
- **预设创建**: `createFromPreset()` 将预设模板实例化为可编辑的渠道配置（[第 258 行](/src/composables/useLlmProfiles.ts:258)）。
- **能力查询**: `getSupportedParameters()` 基于 `providerTypes` 查询渠道支持的参数（[第 278 行](/src/composables/useLlmProfiles.ts:278)）。

```typescript
// 核心暴露
const {
  profiles,
  saveProfile,
  deleteProfile,
  getProfileById,
  createFromPreset,
} = useLlmProfiles();
```

桌面渠道加载和保存通过 `configuration.load/save` 交由共享后台 [LlmConfiguration](/src/llm-apis/configuration/configurationRuntime.ts) 持有，Tauri 与 Electron Bun Worker 装配同一服务。普通结构文件与混淆仓库沿用既有版本；共享 [vault 内核](/src/utils/llm-secret/vault.ts) 负责 revision 配对、历史回退和 v1 兼容。受限存储端口、串行事务与目录锁保护多窗口写入，旧 revision 保存返回冲突；退出等待已接受事务完成。Renderer 为编辑门面，浏览器保留原存储适配。

### 2.2 多 Key 管理与熔断防御 — [`useLlmKeyManager`](/src/composables/useLlmKeyManager.ts)

支持一个渠道配置绑定多个 API Key，提供**哈希索引状态管理 + 轮询 + 熔断硬阻断 + 自动恢复**能力。熔断开关和恢复时长按渠道独立存储，自动熔断默认关闭，建议仅在多 Key 配置且确认需要故障摘除时开启。

**哈希索引与安全清洗**（[`apiKeyHash.ts`](/src/utils/llm-secret/apiKeyHash.ts) & [`keyStates.ts`](/src/utils/llm-secret/keyStates.ts)）：

- 状态存储于 `llm-service/key-states.json`，索引采用不可逆的 64 位稳定哈希（双段 32 位 FNV-1a 拼接为 `k_<16位hex>`），磁盘上彻底消除明文 Key 索引。
- 历史明文索引在加载时由 `normalizeKeyStatesStorage()` 自动识别并迁移为哈希键，触发即刻回写清洗。
- 错误信息脱敏：持久化前自动将历史错误与上游返回中的当前明文 Key 替换为 `[redacted-key]`，防止凭据在错误日志或持久化状态中回显泄露。

完整轮询、熔断和恢复策略位于 [共享密钥内核](/src/llm-apis/configuration/keyManager.ts)。桌面生产 Key 状态由 Worker 内的 [LlmKeyState](/src/llm-apis/configuration/keyStateRuntime.ts) 持有，Renderer 使用 [Key 状态客户端](/src/llm-apis/configuration/keyClient.ts) 保持响应式投影，模型执行端访问同一所有者。`keys.call` 提交选钥与增量操作，后台原子落盘后经宿主广播哈希状态，多窗口共享轮询位置与熔断策略。投影的所有者标识与 revision 支持 Worker 重建后的客户端对账。正常退出排空已接受事务，浏览器保留原配置存储。

**会话亲和与轮询**（[`pickKey()`](/src/llm-apis/configuration/keyManager.ts)）：

1. 每次选 Key 都先同步渠道密钥，处理到期恢复，仅在已启用且未熔断的 Key 中选择。全部不可用时沿用下方的阻断规则。
2. 桌面聊天按会话和实际物理渠道分配 Key。新会话沿用渠道轮询，后续对话、工具续轮、子智能体和上下文压缩优先复用该会话的 Key。复用时保留轮询位置。虚拟渠道先选成员，各成员独立分配。
3. 绑定按 Key 哈希匹配，调整顺序仍可复用。原 Key 被移除、禁用或熔断后重新分配。认证失败或限流时，该会话下一次请求优先换用另一把可用 Key；渠道级熔断仍由原设置控制。网络中断、主动取消和参数错误沿用原绑定，除非 Key 已被熔断。
4. 后台在内存中保留最近使用的 512 组会话绑定，重启或恢复备份后重新分配。标题生成、输入补全和其他工具沿用普通轮询，显式指定 Key 的单次请求沿用指定值。

**全熔断硬阻断与降级策略加固**：

- **修复静默回退漏洞**：早期版本在所有 Key 均不可用时会静默回退至首个已损坏的 Key 盲目发起请求，导致死循环报错。当前版本实施硬阻断策略，并抛出 `ApiKeyUnavailableError`：
  - 若所有 Key 均被用户手动禁用，抛出 `code: "all-disabled"` 异常，引导用户在渠道设置中启用至少一个 Key。
  - 若所有已启用的 Key 均处于熔断状态，抛出 `code: "all-enabled-circuit-broken"` 异常，并计算各 Key 熔断时间戳与冷却时间，在报错中给出明确的最早冷却恢复时间提示（`retryAt`），禁止无效网络开销。

**熔断逻辑**（[`reportFailure()`](/src/llm-apis/configuration/keyManager.ts)）：

- 开启自动熔断后，识别 `429 Too Many Requests`，直接熔断
- 开启自动熔断后，连续 3 次非 429 暂态错误也触发熔断
- 仅当同一渠道仍有另一把可用 Key 时才熔断当前 Key；单 Key 不进入熔断态
- 熔断后的 Key 标记 `isBroken: true`，记录 `disabledTime`
- 错误消息截断至 2000 字符，防止配置文件膨胀

**自动恢复**（[`pickKey()`](/src/llm-apis/configuration/keyManager.ts)）：

- `autoRecoveryTime` 默认 60 秒
- 轮询时检查已熔断 Key 是否超期，超期则重置状态

**持久化**：

- Electron 对已接受的 Key 增量操作串行执行，重新读取状态、应用共享策略并原子提交；读取或写入失败返回可行动错误，选 Key 失败时请求留在派发前。窗口销毁后已接受的事务继续完成，应用退出等待收尾。
- 设置页的同步操作先更新本地投影，应用级状态到达后合并仍在等待的本地编辑；失败编辑撤回，其他窗口的增量保持有效。
- Tauri/浏览器写入继续使用**防抖保存**（`saveDebounced`）。

```typescript
// 核心暴露
const { pickKey, reportSuccess, reportFailure, resetAllBroken } =
  useLlmKeyManager();
```

### 2.3 安全导入与导出 (Profile Transfer) — [`llm-profile-transfer.ts`](/src/utils/llm-profile-transfer.ts)

渠道配置的导入与导出由专用的配置打包器处理，支持 JSON 与 TOML 双向解析边界：

- **安全脱敏导出**：导出配置包（`LlmProfileBundle`）时默认支持安全脱敏（`includeSecrets = false`），通过递归字段扫描识别所有 `apiKey`、`customHeaders` 中的敏感 Authorization 字段并清空，同时在包元数据中记录 `redactedPaths`（脱敏路径列表）。
- **导入脱敏感知与诊断**：导入时若检测到脱敏文件（`redactedPaths.length > 0`），解析器自动标记 `aiohub-profile-bundle-redacted` 警告，提示用户导入后需补充配置 API Key 才能发起调用。
- **解析边界加固**：严格规范 JSON 与 TOML 的解析与字段验证边界，避免恶意配置结构导致内存注入或解析崩溃。

### 2.4 请求编排中间件 — [`useLlmRequest`](/src/composables/useLlmRequest.ts)

桌面请求中间件位于 [`modelRequestExecutor.ts`](/src/llm-apis/execution/modelRequestExecutor.ts)，虚拟渠道调度位于 [`channelRequestExecutor.ts`](/src/llm-apis/execution/channelRequestExecutor.ts)。`useLlmRequest` 注入现有渠道配置、Key 管理、适配器表、Inspector、日志与停止请求服务；同一中间件可由 Node 执行所有者提供服务。虚拟渠道先完成候选选择和能力/工具处理一致性检查，再按成员的认证及网络设置调用物理模型，输出开始后保持当前成员。

**物理模型请求流程**（[`createModelRequestExecutor()`](/src/llm-apis/execution/modelRequestExecutor.ts)）：

```
sendRequest(options)
  │
  ├─ 1. 获取渠道配置（getProfileById）
  │     └─ 检查启用状态、检查模型是否存在
  │
  ├─ 2. 选取 API Key（pickKey）
  │     └─ 构造 effectiveProfile，注入选中的 Key
  │
  ├─ 3. 特种请求自动分发
  │     ├─ Embedding → adapter.embedding()
  │     └─ Rerank → 模拟响应（暂未完整实现）
  │
  ├─ 4. 参数过滤（filterParametersByCapabilities）
  │     └─ 合并模型 customParameters
  │     └─ 注入网络行为配置（hasLocalFile / forceProxy 等）
  │     └─ 自动检测本地/IP 地址，强制代理
  │
  ├─ 5. 适配器分发
  │     ├─ videoGeneration → adapter.video()
  │     ├─ imageGeneration → adapter.image()
  │     ├─ audioGeneration → adapter.audio()
  │     └─ default → adapter.chat()
  │
  ├─ 6. 成功 → reportSuccess() → 返回 LlmResponse
  │
  └─ 7. 失败
        ├─ TimeoutError → 记录警告
        ├─ AbortError (用户取消)
        │     └─ 有 requestId → 向上游发送 /v1/interrupt 停止信号
        └─ 其他错误 → reportFailure() → 抛出原始错误
```

**关键特性**：

- **网络与文件处理**：中间件识别本地文件和网络策略，由平台 Transport 完成传输；两端桌面在 Bun 中使用共享 Node HTTP 与原生文件展开，宿主提供系统代理/PAC 解析。
- **forceChatMode**: 支持通过 `_forceChatMode` 或 `preferChat` 能力标记，强制使用对话接口进行媒体生成（如 Gemini 原生生图模型）
- **取消传播**: 用户取消请求时，若提供了 `requestId`，自动补发 `/v1/interrupt` 通知上游服务端停止生成

---

### 2.5 桌面后台执行与传输边界

- `adapters/openai/chat-executor.ts` 承接生产 OpenAI 兼容聊天的 DTO 映射、参数语义、流事件和响应映射。原 `chat.ts` 注入桌面 Transport 与请求头模板解析；后台共享 `ChannelModelServices` 通过传输端口装配：Tauri / Electron Bun 均使用 `src/background-runtime/host/network/node-transport.ts`；系统代理解析由各自薄宿主接口提供，保持同一 Provider Core 编码/解码。
- `transports/transport.ts` 负责共享 JSON、文件引用、multipart 编码、观察器和响应 reader；`desktop.ts` 注入现有桌面 fetch/序列化并保留旧导出。响应解码提前退出时关闭 reader，释放在途连接。
- Node Transport 复用 Electron HTTP 的重定向、代理和文件展开服务，按执行所有者持有请求。整条响应流受取消、超时和 `dispose()` 控制；预取消请求在密钥选择前结束，取消后的流事件和最终结果丢弃。
- 错误构造器与分类器位于 `errors.ts`，`common.ts` 保留重导出和平台 fetch。`TimeoutError`、`LlmApiError` 等跨宿主维持同一类型身份。
- 桌面模型请求由共享 Bun 的 `ChannelTaskRuntime` 执行，Renderer 负责调用与事件呈现。`useLlmRequest` 的全部用途统一提交后台，浏览器适配器通过 `browser-channel-client.ts` 惰性加载；独立向量入口通过 `browser-embedding-client.ts` 保留浏览器适配。统一 `embeddingInput` 由同一模型中间件处理 Key 状态、诊断和取消，返回维度摘要与 usage；Recall 查询向量缓存未命中也通过独立 Embedding 门面提交逻辑绑定。任务元数据在应用数据根 `llm-runtime/task-records.json` 持久化；Worker 重建后原在途记录为 interrupted，原引用可查询且结果缓存状态显式返回。确认消费的 release 删除持久记录。协议、保留期和错误语义见 [当前渠道任务入口](../Plan/llm-chat-embedded-bun-cs-architecture.md#当前渠道任务入口阶段-13)。
- 设置检查提交自动路由草稿或显式端点意图，由后台解析实际协议；UI 保留费用确认、流式和响应语义校验。模型列表与决策门面的浏览器执行分支分别位于 `browser-model-list-client.ts`、`browser-decision-client.ts`，设置检查的浏览器执行器位于 `browser-probe-executor.ts`，均按宿主能力惰性加载。Inspector 的实际协议、渠道类型、用途与路由来源由后台 capture 返回，设置检查上下文随客户端回放保留。
- 聊天单节点和多轮编排内核已共享，生产会话状态、上下文管道、Agent 工具循环与审批由 Bun 后台持有，Renderer 负责命令提交、流式投影与人工操作。所有权与生命周期见[后台服务](../../src/backend/README.md)。

## 3. 适配器层 (Adapter Layer)

**目录**: [`src/llm-apis/`](/src/llm-apis/)

适配器层作为**防腐层 (Anti-Corruption Layer)**，屏蔽不同服务商 API 的差异性，为上层提供统一的多模态调用接口。

### 3.1 目录结构

```
src/llm-apis/
├── common.ts               # 统一请求/响应接口、平台 fetch、兼容错误导出
├── errors.ts               # 共享错误构造器与分类
├── execution/              # 宿主可注入的模型中间件与渠道调度
├── transports/             # 共享编码/reader 与平台适配
├── request-builder.ts      # 参数过滤、消息解析、模型家族识别
├── model-fetcher.ts        # 模型列表发现与元数据增强
├── embedding.ts            # Embedding 任务的统一入口
├── embedding-types.ts      # Embedding 相关类型定义
├── adapters/
│   ├── index.ts            # 适配器注册表 / LlmAdapter 接口
│   ├── openai/             # OpenAI 兼容协议（chat / image / audio / video / responses）
│   ├── anthropic/          # Anthropic Claude 协议
│   ├── gemini/             # Google Gemini 协议
│   ├── vertexai/           # Google Vertex AI 协议
│   ├── cohere/             # Cohere v2 协议
│   ├── xai/                # xAI Grok 协议
│   ├── siliconflow/        # SiliconFlow 图片生成（独立于 OpenAI 兼容）
│   └── suno-newapi/        # Suno 音乐生成 (NewAPI 协议)
└── 参考docs/               # 各 API 的参考文档（非代码）

packages/llm-core/src/
├── types/                  # canonical 聊天、Embedding、媒体、模型列表与任务类型
├── providers/              # 纯 URL/Header/body 构建和响应语义解析
├── executor.ts             # 聊天统一执行器
├── embedding-executor.ts   # Embedding 执行器
├── media-executor.ts       # 同步媒体执行器
├── model-list-executor.ts  # 模型列表执行器
├── async-media-executor.ts # 异步媒体任务生命周期
└── stream-parser/          # 增量 SSE / JSONL 分帧
```

### 3.2 统一适配器接口 — [`LlmAdapter`](/src/llm-apis/adapters/index.ts:16)

```typescript
export interface LlmAdapter {
  chat(profile: LlmProfile, options: LlmRequestOptions): Promise<LlmResponse>;
  embedding?(
    profile: LlmProfile,
    options: EmbeddingRequestOptions
  ): Promise<EmbeddingResponse>;
  image?(
    profile: LlmProfile,
    options: MediaGenerationOptions
  ): Promise<LlmResponse>;
  audio?(
    profile: LlmProfile,
    options: MediaGenerationOptions
  ): Promise<LlmResponse>;
  transcribe?(
    profile: LlmProfile,
    options: TranscriptionRequestOptions
  ): Promise<TranscriptionResponse>;
  video?(
    profile: LlmProfile,
    options: MediaGenerationOptions
  ): Promise<LlmResponse>;
}
```

### 3.3 适配器分发映射 — [`adapters`](/src/llm-apis/adapters/index.ts:47)

| adapters key        | 实现                               | ProviderType        | 说明                              |
| ------------------- | ---------------------------------- | ------------------- | --------------------------------- |
| `openai`            | `openAiAdapter`                    | `openai`            | OpenAI 官方                       |
| `openai-compatible` | `openAiAdapter`                    | `openai-compatible` | 第三方中转                        |
| `openai-responses`  | `openAiResponsesAdapter`           | `openai-responses`  | OpenAI 有状态接口                 |
| `azure`             | `azureOpenAiAdapter`               | `azure`             | Azure OpenAI                      |
| `groq`              | `openAiAdapter`                    | `groq`              | Groq LPU                          |
| `mistral`           | `openAiAdapter`                    | —                   | Mistral AI                        |
| `perplexity`        | `openAiAdapter`                    | —                   | Perplexity                        |
| `deepseek`          | `openAiAdapter`                    | `deepseek`          | 深度求索                          |
| `together`          | `openAiAdapter`                    | `together`          | Together AI                       |
| `openrouter`        | `openAiAdapter`                    | `openrouter`        | OpenRouter                        |
| `ollama`            | `openAiAdapter`                    | `ollama`            | Ollama 本地                       |
| `lmstudio`          | `openAiAdapter`                    | `lmstudio`          | LM Studio                         |
| `vllm`              | `openAiAdapter`                    | —                   | vLLM                              |
| `volcengine`        | `openAiAdapter`                    | —                   | 火山引擎                          |
| `dashscope`         | `openAiAdapter`                    | —                   | 阿里百炼                          |
| `zhipu`             | `openAiAdapter`                    | —                   | 智谱 AI                           |
| `moonshot`          | `openAiAdapter`                    | —                   | 月之暗面                          |
| `siliconflow`       | `openAiAdapter` (+ image override) | `siliconflow`       | 硅基流动                          |
| `xai`               | `xAiAdapter`                       | `xai`               | xAI Grok                          |
| `gemini`            | `geminiAdapter`                    | `gemini`            | Google Gemini                     |
| `claude`            | `anthropicAdapter`                 | `claude`            | Anthropic                         |
| `vertexai`          | `vertexAiAdapter`                  | `vertexai`          | Vertex AI                         |
| `cohere`            | `cohereAdapter`                    | `cohere`            | Cohere                            |
| `suno-newapi`       | `sunoNewApiAdapter`                | `suno-newapi`       | 音乐生成                          |
| `audiocpp`          | `openAiAdapter` (+ transcribe)     | `audiocpp`          | 本地 audio.cpp 音频推理 (TTS/ASR) |
| `typesafe`          | `systemOneCore` (独立决策通道)     | `typesafe`          | TypeSafe AI System One 结构化决策 |

聚合平台统一通过模型执行路由选择协议适配器。`openrouter`、`siliconflow`、`groq`、`together`、`fireworks`、`deepinfra`、`huggingface`、`modelscope`、`lmstudio`、`vcp`、`new-api`、`sub2api`、`aggregate-compatible` 与 `opencode-go` 均标记为聚合渠道。上表中的 OpenAI 兼容条目同时用于 URL 预览与防御性分发；正常调用使用解析后的协议类型，运行时 `channelType` 保留原始平台身份。预设与旧配置迁移见 [执行路由架构](./llm-execution-routing.md#预设入口与旧配置迁移)。

> **重要**：大部分国产/聚合平台通过 `openai-compatible` 协议走 `openAiAdapter`，无需编写独立适配器。只要 API 格式与 OpenAI Chat Completions 一致，只需在 `adapters/index.ts` 添加映射并可在 `llm-presets/` 添加预设即可。
> Azure 渠道使用 deployment 风格的 Chat Completions / Embeddings；`azureOpenAiAdapter` 复用 OpenAI wire format，同时负责 `{resource}` / `{deployment}`、`api-version` 与 `api-key` 鉴权转换。
> 结构化决策通过 `system-one-core` 的 `callDecisionApi` 调用，桌面请求由后台按模型路由选择 `openrouter-decisions` 或 `typesafe-system-one` 并执行；浏览器适配复用共享协议与答案校验。

#### Jev 1.14 决策接口（2026-10-16 核实）

- **模型预设**：TypeSafe 渠道保留 `jev-latest`，新增固定版本 `jev-1.14.0`；OpenRouter 渠道提供 `typesafe/jev-1.14`。截至核实日，TypeSafe 的 `jev-latest` 指向 1.13，`jev-preview` 指向 1.14，需要固定新版本时选择明确的版本 ID。
- **决策类型**：共享 core 支持 Noul、Choice、Score、Box。Box 返回归一化的 `top` / `bottom` / `left` / `right` 及 `confidence`；解析时校验 0–1 范围与边界顺序。
- **图片请求**：`SystemOneRequest.assets` 使用以引用字符串为键的图片资产表，条目包含 `type: "image"`、`format: "png" | "jpg" | "jpeg"`、`data_base64`。将引用字符串放入 `state`、问题说明或条件，适配器随图片资产或 Box 问题发送 `TypeSafe-Danger-Zone-Images: true`。桌面 facade 透传资产；现有审批仲裁继续使用文本问题。
- **图片限制**：官方将图片和 Box 标为实验能力。1.13 与 1.14 都支持图片，Box 需要 1.14；每边 256–1568 像素，总像素至少 78,400，每张文件至多 16 MiB。调用方负责图片准备，当前资产接口采用 JSON 内联 base64。
- **上下文**：TypeSafe 默认每请求 65,536 token，每问题（含 state）32K；`longContext: true` 添加 `TypeSafe-Danger-Zone-Long-Context: true`，显式启用每请求与每问题 262K。也可通过渠道自定义请求头配置。OpenRouter 模型目录公布 `typesafe/jev-1.14` 上下文为 262,144，预设按渠道分别记录。
- **OpenRouter Decisions**：统一入口为 `POST https://openrouter.ai/api/alpha/decisions`，协议 ID 为 `openrouter-decisions`，使用 OpenRouter API Key 和模型 ID，可调用不同厂商的决策模型。默认 URL 将渠道地址末尾 `/v1` 或 `/alpha` 规范为 `/alpha/decisions`；OpenRouter 域名根地址自动补 `/api`。`customEndpoints.decisions` 支持完整 URL 或基于原渠道地址拼接的相对路径；以默认 `/api/v1` 地址为例，覆盖官方端点时填写完整 URL。模型发现继续请求 `output_modalities=all`；目录声明 `decisions` 输出且未声明端点类型时，写入 `openrouter-decisions`，保留 `decision` / `vision` 能力。显式端点声明与已有手动、探测绑定优先。System One 兼容入口及 `callTypeSafeSystemOneApi` 保留，使用 `customEndpoints.systemOne`。`jev-router` 继续归入聊天模型。
- **调用与返回**：审批仲裁与连通性检查使用通用决策 facade；显式端点检查覆盖本次调用的模型绑定，成功结果可保存为模型路由。两种协议复用 `state`、`questions` 与现有图片资产类型，解析 `noul / choice / score / box`；结果保留可选 `id`、`provider`、`usage.cost`。TypeSafe 实验请求头由 System One 适配器添加；Decisions 可通过自定义请求头传递提供商选项。
- **计费**：官方与 OpenRouter 均列出输入 $0.042 / 百万 token、输出免费。图片 token 纳入输入用量。
- **已有模型**：元数据在创建、导入、刷新或显式应用预设时写入模型；更新内置规则后，已有模型通过模型元数据刷新入口应用最新能力。

来源：[TypeSafe 模型与别名](https://docs.typesafe.ai/models)、[图片协议](https://docs.typesafe.ai/images)、[Box](https://docs.typesafe.ai/primitives/box)、[OpenRouter Decisions API](https://openrouter.ai/docs/api/api-reference/alphadecisions/submit-a-decisions-questions-and-answers-request)、[OpenRouter System One 兼容说明](https://openrouter.ai/docs/guides/community/typesafe-sdk)、[OpenRouter 实时模型目录](https://openrouter.ai/api/v1/models?output_modalities=all)。

### 3.4 请求构建器 — [`request-builder.ts`](/src/llm-apis/request-builder.ts)

这是适配层的核心逻辑模块，负责：

- **模型家族识别** — [`getModelFamily()`](/src/llm-apis/request-builder.ts:485)
  基于元数据系统中的 `group` 字段判断模型家族（`openai` / `claude` / `gemini` / `cohere` / `deepseek` / `qwen` / `xai`），以应用特定参数规则。若元数据未匹配，回退到 `provider` 字符串推断。

- **多模态消息解析** — [`parseMessageContents()`](/src/llm-apis/request-builder.ts:75)
  将统一消息数组解析为分类结构，支持：文本、图片、音频、视频、文档、tool_use、tool_result。

- **智能参数过滤** — [`filterParametersByCapabilities()`](/src/llm-apis/request-builder.ts:570)
  三重过滤策略：
  1. **Provider 级**: 基于 `supportedParameters` 参数定义表初筛
  2. **Model 级**: 基于 `ModelCapabilities` 细化
  3. **Model Family 级**: 基于 `getModelFamily()` 的结果保护专有参数（如 `stopSequences` 仅在 `claude` 家族保留）

- **自定义参数透传** — [`applyCustomParameters()`](/src/llm-apis/request-builder.ts:962)
  将不在 [`KNOWN_NON_MODEL_OPTIONS_KEYS`](/src/llm-apis/request-builder.ts:846) 黑名单中的参数透传到请求体，支持未知参数的灵活下发。

### 3.5 统一消息与响应格式

**消息内容类型**（[`LlmMessageContent`](/src/llm-apis/common.ts:102)）：

```typescript
type LlmMessageContent =
  | TextContent // type: "text"
  | ImageContent // type: "image" — base64图片
  | AudioContent // type: "audio" — 支持 base64 / file_uri
  | VideoContent // type: "video" — 支持 startOffset / endOffset / fps
  | DocumentContent // type: "document" — PDF等文档
  | ToolUseContent // type: "tool_use"
  | ToolResultContent; // type: "tool_result"
```

**响应结构**（[`LlmResponse`](/src/llm-apis/common.ts:386)）：

标准字段：`content`, `usage`, `reasoningContent`, `toolCalls`, `finishReason`
媒体字段：`images[]`, `videos[]`, `audios[]`, `audioData`
高级字段：`annotations`(引用注释), `timings`(性能指标), `revisedPrompt`, `thought`

### 3.6 统一超时与错误处理 — [`common.ts`](/src/llm-apis/common.ts)

- 默认超时：145 秒 (`DEFAULT_TIMEOUT`)
- 媒体生成超时：600 秒 (`DEFAULT_MEDIA_TIMEOUT`)
- 超时控制：[`fetchWithTimeout()`](/src/llm-apis/common.ts:612) — 带双重中止信号管理
- 桌面传输：模型任务与 `common.ts` 的低层请求均由 Bun 直接访问上游，复用共享 Node HTTP/1.1、代理、TLS、压缩解码和重定向实现；后者经 `network.*` 短 RPC 上传与拉取响应
- 文件上传：浏览器 `FormData` 透明转发；顶层 `file-ref` 与含本地文件的 multipart manifest 由 Bun 流式读取，本地文件内容不进入 WebView
- 移动文件上传：普通请求继续走 Tauri HTTP；含 tagged JSON、顶层或 multipart `LocalFileRef` 的请求改走移动 Rust command，并按 `requestId` 支持取消。本地文件字节不进入 WebView
- 宿主边界：Bun 通过私有管道获取系统代理/PAC 解析结果；请求元 Header 在上游发送前过滤，临时网络输入受容量和有效期限制，后台连接异常使用固定脱敏错误
- 错误类型：`TimeoutError`, `LlmApiError`, `isAbortError()`, `ApiKeyUnavailableError`

### 3.7 信道诊断与模型探测体系 — [`channel-probe-service.ts`](/src/views/Settings/llm-service/probe/channel-probe-service.ts)

桌面端提供信道诊断与模型探测服务（`ChannelProbeService` 与 `ModelProbeDialog`），支持对渠道模型进行点对点连通性测试与协议探测：

- **错误严格分级**：探测体系严格区分**本地代理/网络环境错误**（如代理端口未开放、本地连通性失败、证书问题）与**上游服务商业务错误**（如 HTTP 401 凭据失效、404 模型不存在、429 配额耗尽、协议不兼容等），杜绝将本地网络配置失误误报为上游失效。
- **探测计划解析与执行**：支持 Chat (`/v1/chat/completions`、Responses、Claude Messages)、Embedding、ASR/STT 等多能力的端点探测，验证非流式和流式首帧返回。
- **探测结果回写绑定**：探测成功识别出的端点类型可通过 `createProbeRouteApplication` 直接持久化绑定到模型的执行路由中（标记 `source: "probe"`），实现自动化协议适配。

### 3.8 嵌入任务入口 — [`embedding.ts`](/src/llm-apis/embedding.ts) + [`embedding-types.ts`](/src/llm-apis/embedding-types.ts)

根据 `profile.type` 或模型执行路由自动分发到对应的适配器实现。嵌入类型定义支持 `dimensions`、`taskType` (Gemini/Cohere)、`encodingFormat` (Cohere) 等参数。

### 3.9 模型获取与元数据 — [`model-fetcher.ts`](/src/llm-apis/model-fetcher.ts)

- 动态发现：共享 `modelListAdapter` 负责 Provider URL、鉴权、错误和响应归一化
- 元数据丰富：桌面/移动 Facade 在模型写入阶段结合各自 `model-metadata` 规则增强分组、Token 限制与能力；运行时请求不会反向读取规则
- 图标匹配：通过 `normalizeIconPath()` 和 `getModelIconPath()` 自动匹配预设图标

### 3.10 共享 Core 与执行器

- `ProviderAdapter`：聊天、Responses、Claude、Cohere、Gemini、Vertex 的纯请求构建、非流式解析和增量 Decoder
- `EmbeddingProviderAdapter`：OpenAI、Gemini、Cohere、Vertex 单条/批量 Embedding
- `SyncMediaProviderAdapter`：OpenAI/xAI/Gemini/SiliconFlow 图片与 OpenAI TTS
- `ModelListProviderAdapter`：OpenAI 系、Anthropic、Gemini、Cohere、Vertex、Ollama 模型发现
- `AsyncMediaTaskAdapter`：OpenAI/Ark/Agnes 视频、Gemini Veo、Suno 与 MiniMax 的创建、轮询、进度、取消和资产终态

共享包禁止导入 Vue、Pinia、Tauri、应用 Store、logger 或 UI。Provider Adapter 不执行 `fetch`/`invoke`，Transport 不理解 Provider 语义。

---

## 4. 完整请求生命周期

```
用户发送消息
    │
    ▼
useLlmRequest.sendRequest(options)
    │
    ├── 获取渠道配置 (useLlmProfiles.getProfileById)
    ├── 验证渠道启用 + 模型存在
    ├── 选取 Key 注入渠道 (useLlmKeyManager.pickKey)
    │
    ├── 特种请求分流 (Embedding / Rerank)
    │
    ├── 参数过滤 (filterParametersByCapabilities)
    │   ├── Provider 级
    │   ├── Model 级
    │   └── Model Family 级
    │
    ├── 注入网络行为配置
    │   ├── hasLocalFile → 代理
    │   ├── forceProxy → 代理
    │   └── 本地/IP 地址 → 自动代理
    │
    ├── 应用 Facade 分发 (adapters[profile.type])
    │   ├── adapter.video()
    │   ├── adapter.image()
    │   ├── adapter.audio()
    │   └── adapter.chat()
    │       │
    │       ├── 映射 canonical DTO + 注入 Profile/TransportOptions
    │       ├── @aiohub/llm-core 构建 WireRequest / 解析响应
    │       ├── Desktop/Mobile Transport 执行网络与文件 I/O
    │       └── Facade 映射回现有 LlmResponse/回调
    │
    ├── 成功 → reportSuccess() → 返回响应
    │
    └── 失败
        ├── 超时 → warn + 抛出 TimeoutError
        ├── 取消 → 补发 /v1/interrupt 停止信号
        └── 其他 → reportFailure() + 抛出错误
```

---

## 5. 扩展指南

### 5.1 添加新服务商（三步骤）

**步骤 1: 类型注册**

- 在 [`ProviderType`](/src/types/llm-profiles.ts:24) 中添加新类型
- 在 [`providerTypes`](/src/config/llm-providers.ts) 中添加 `ProviderTypeInfo` 配置（参数支持范围、端点等）
- 在 [`llmPresets`](/src/config/llm-presets/index.ts) 中添加预设模板（可选，仅需 UI 快捷创建时）

**步骤 2: 适配实现**

- 若 API 格式与 OpenAI Chat Completions 兼容 → 只需注册到 `adapters` 映射复用 `openAiAdapter`
- 若不兼容 → 在 `adapters/` 下创建目录，实现 `LlmAdapter` 接口
- 在 [`adapters`](/src/llm-apis/adapters/index.ts:47) 注册表中添加映射

**语音转写 (ASR/STT) 专用端点**

- 模型标记 `capabilities.asr` 时，`useLlmRequest` 会把带 `transcriptionInput` 的请求分发到适配器的可选方法 `transcribe()`（见 `LlmAdapter`）
- OpenAI 兼容实现位于 `src/llm-apis/adapters/openai/transcription.ts`，wire 协议在 `packages/llm-core/src/providers/transcription.ts`（Whisper 风格 multipart `/v1/audio/transcriptions`，复用 `customEndpoints.audioTranscriptions` 端点配置）
- 典型场景：audio.cpp 本地 ASR 模型；audio.cpp `/v1/models` 返回的 `task` 字段由 `model-fetcher.ts` 推导为 `audio/asr` 等能力

**步骤 3: 协议参考**

- 在 `src/llm-apis/参考docs/` 下添加 API 参考文档（可选，方便后续维护）

### 5.2 添加新模型能力

1. 在 [`ModelCapabilities`](/src/types/llm-profiles.ts:137) 中定义新能力
2. 在 [`filterParametersByCapabilities()`](/src/llm-apis/request-builder.ts:570) 中添加对应过滤逻辑
3. 在 [`KNOWN_NON_MODEL_OPTIONS_KEYS`](/src/llm-apis/request-builder.ts:846) 中注册参数名（防止被透传或清理）
4. 在 [`model-metadata-presets.ts`](/src/config/model-metadata-presets.ts) 中为对应模型配置该能力

### 5.3 添加新的预设模板

在 `llmPresets[]` 数组中添加新条目：

```typescript
{
  type: "openai",            // 适配器 key
  name: "My Custom Service", // UI 显示名称
  description: "...",
  defaultBaseUrl: "https://api.example.com/v1",
  logoUrl: "/model-icons/myservice.svg",
  links: [{ label: "官网", url: "https://..." }],
  defaultModels: [
    {
      id: "my-model-1",
      name: "My Model 1",
      group: "My Models",
      provider: "myservice",
      capabilities: { toolUse: true },
    },
  ],
}
```

### 5.4 思考参数与多渠道运行时对齐

在各种主流模型生态中，思考（Reasoning / Thinking）协议差异较大。适配器层针对各生态实现了精细的参数转换与流式解析：

1. **Gemini 思考参数 wire 映射**：
   Gemini 模型经 `openai` / `openai-compatible` 渠道（典型场景：本地 NewAPI 转发 Gemini 官方 Key）访问时，OpenAI Chat Adapter 为 Gemini 模型家族生成 Google 扩展结构，而不是顶层推理参数：

   ```json
   {
     "extra_body": {
       "google": {
         "thinking_config": {
           "thinking_level": "high",
           "include_thoughts": true
         }
       }
     }
   }
   ```
   - Gemini 3.x 使用 `thinking_level`；Gemini 2.5 预算型使用 `thinking_budget`；摘要开关映射为 `include_thoughts`。
   - 生成 Google 扩展后，不再并发发送冲突的顶层 `reasoning_effort` 或通用 `thinking` 对象。
   - 原生 Gemini Adapter 继续使用 `generationConfig.thinkingConfig`，不改为 OpenAI wire 格式。
   - 自动生成的 Google 配置与显式 `extra_body` 深度合并，显式 `google.thinking_config` 值优先。

2. **DeepSeek 思考控制与流式截断**：
   - 针对通过 OpenAI-compatible 协议接入的 DeepSeek 模型，如果显式配置了 `thinkingEnabled` 开关，请求构建器将其转换为：
     ```json
     {
       "extra_body": {
         "thinking": {
           "type": "enabled" // 或 "disabled"
         }
       }
     }
     ```
   - 流式响应解析中，自动识别 `reasoning_content` delta 块并在首个正文文本 delta 到达时平滑衔接，防止思考过程溢出或由于非结构化流截断导致前端渲染崩溃。

3. **Claude 思考参数与自适应配置**：
   - Anthropic 适配器支持通过 `thinkingEnabled` 与 `thinkingBudget` 配置扩展思考，自动向上游注入 `thinking: { type: "enabled", budget_tokens: N }`。
   - 自动附加 `anthropic-beta: thinking-2025-12-05` 标头，流式解析中独立解包 `thinking_delta` 与普通 `text_delta`。

4. **OpenAI Responses 推理摘要流式解析**：
   - 桌面聊天向支持推理的 OpenAI 模型投递原生工具时，默认请求 `reasoning.summary = "auto"`。显式关闭思考或停用工具调用时跳过该默认值。请求自定义的 `reasoning` 字段优先，并保留推理等级和渠道的推理范围。
   - 适配 OpenAI 官方 `/v1/responses` 接口中最新的推理摘要结构（`summary_text`）。
   - 在流式接收 `response.reasoning_summary_text.delta`、`response.reasoning_summary_text.done` 与 `response.reasoning_summary_part.done` 时，精准保留推理摘要的阶段边界（如各思考阶段的双换行分段），并在流式完成后根据完整性优先保留完整摘要。

5. **Azure OpenAI 运行时适配**：
   - Azure deployment 风格接口通过 `azureOpenAiAdapter` 复用 OpenAI wire format，自动将标准 Chat Completions / Embeddings 转换为 Azure endpoint 规范：
     `https://{resource}.openai.azure.com/openai/deployments/{deployment}/chat/completions?api-version=...`
   - 自动剔除 `Authorization: Bearer`，转换为 Azure 专用的 `api-key` 请求头鉴权。

---

## 6. 最佳实践

- **能力驱动开发**: 业务逻辑应依赖 `ModelCapabilities` 检测（如 `capabilities.thinking`），而非硬编码模型 ID
- **利用 Request Builder**: 优先使用 `filterParametersByCapabilities` 和 `cleanPayload` 处理请求体，确保 API 兼容性
- **统一媒体处理**: 新 Provider 的图片、音频、视频、音乐和模型列表协议优先实现于 `@aiohub/llm-core`，应用目录只保留 Profile、业务参数和响应兼容映射
- **文件引用**: 大文件使用 tagged `LocalFileRef`，不要在 Facade 中预读成 Base64；Provider JSON、multipart part 与顶层请求体均已有明确契约
- **Key 管理**: 多 Key 配置且开启自动熔断后，合理配置 `autoRecoveryTime`，429 熔断后自动恢复；单 Key 或无多渠道容灾时保持默认关闭
- **代理策略**: 桌面模型传输在 Bun 按系统、直连或自定义代理配置执行；`LocalFileRef` 与兼容期 `local-file://` 在 Bun 展开，Renderer 保留请求呈现与取消入口。Browser/Test 场景沿用浏览器请求

### OpenRouter 多媒体协议

`openrouter` 的聊天、向量与语音转写继续复用 OpenAI 兼容实现。图像、视频和语音合成由现有 OpenAI 多媒体入口识别渠道身份（含路由兼容视图的 `channelType`）或官方域名后，选择共享内核的 `openRouterImageAdapter`、`openRouterVideoTaskAdapter`、`openRouterAudioAdapter`。图像端点为 `/api/v1/images`；视频采用 OR 的整数时长、JSON 参考素材及异步任务响应。专用适配器复用现有 transport、原生文件引用和资产入库机制。具体请求与任务生命周期见 [`media-generator` 架构](../../src/tools/media-generator/ARCHITECTURE.md#10-openrouter-多媒体适配)。
