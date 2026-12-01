# LLM Inspector: 架构与开发者指南

> 最后更新：2026-12-01

本文档反映 **LLM Inspector 2.0** 架构（含 detail-panel-rework）。它深入解析工具的内部结构、设计理念和数据流，为后续开发与维护提供清晰指引。

## 1. 核心概念

`llm-inspector` 是一站式 LLM 流量观察工具，**双层监控架构**让它既能拦截"宿主未知的外部应用"流量，也能透视"宿主应用内部"自身的 LLM 调用。

### 1.1. 双层监控架构

#### 1.1.1. 外部代理（External Proxy）

桌面宿主 HTTP 代理，运行在指定端口（默认 8999）。Tauri 由 Rust 承载；Electron 由主进程持有 Node HTTP 监听器。

- **目标场景**: 外部 LLM 客户端（如 IDE 插件、CLI 工具）将请求指向 `http://localhost:8999`，由宿主代理转发到真实上游（如 `https://api.openai.com`）。
- **技术栈**: Tauri 使用 `axum` + `hyper` + `tokio`；Electron 使用 Node HTTP 与共享 socket 传输，按请求读取应用代理配置，保留证书信任校验。
- **能力**: 自定义 Header 覆盖、流式响应直透。
- **数据通道**: 平台事件 `inspector-request` / `inspector-response` / `inspector-stream-update` 沿用现有记录结构。Electron 仅向已通过启用或状态查询登记的 Inspector 窗口发送捕获内容，页面刷新/关闭撤回观察者；代理持续运行至显式停止或应用退出。
- **监听地址展示**: 外部代理运行时由 `LlmInspector.vue` 计算 `http://localhost:{port}` 监听地址，`HeaderToolbar` 仅在代理运行时展示该地址，并通过剪贴板提供一键复制。监听地址属于运行态派生信息，端口配置变化或代理停止时应由状态重新计算，不持久化可能过期的 URL。

Electron 在端口绑定成功后才报告运行，端口占用时返回可操作错误。目标更新作用于后续请求；SSE 按字节流转发并使用流式 UTF-8 解码发送增量，停止代理或客户端断开时取消上游连接。响应记录最多捕获前 10 MiB，客户端转发保留完整内容；请求体上限为 64 MiB。监听器在启动前订阅，启动失败时回收。

#### 1.1.2. 内置监控（共享 Bun 后台）

`InternalInspectorService` 在共享后台持有内置监控开关与请求记录。`ChannelModelServices` 在请求执行入口接入采集，覆盖聊天、媒体、向量与模型列表请求，包括由聊天运行时直接发起的请求。

- **采集**：通过现有 `requestCapture` 和 Transport observer 接收最终请求、响应头、流式片段与完成/错误事件。业务请求快照与监控通过 `combineCaptures` 并行接收，某个记录回调失败时其余接收者继续工作。
- **脱敏**：复用 `ChannelDiagnosticJournal` 的请求头、URL、正文与跨块密钥脱敏；即时消费模式将脱敏事件交给 `createChannelDiagnosticReceiver`，生成统一的 Inspector 记录与工具诊断。普通渠道任务的诊断回读仍供请求快照和自定义 observer 使用。
- **保留**：记录存于 Worker 内存，默认 100 条，可配置 10–1000 条，超出后移除最早记录；每次逻辑调用沿用 4 MiB 采集上限。关闭采集后停止接收新请求，已开始采集的请求继续收尾。后台重启后开关恢复关闭、记录清空。
- **页面生命周期**：关闭检查器页面只停止该窗口读取，后台继续采集。重新打开、刷新或分离窗口后，从后台恢复当前记录和流式进度。

#### 1.1.3. 跨窗口读取与操作

桌面端通过后台 RPC 访问同一个 `InternalInspectorService`，Tauri 与 Electron 均显式开放以下四个方法：

- `inspector.internal.read({ after })`：返回开关、版本、保留的 ID 列表与版本之后发生变化的记录；首次打开以 0 读取全部。
- `inspector.internal.configure({ enabled?, maxRecords? })`：设置全局采集开关或数量上限，并返回当前快照。
- `inspector.internal.clear()` / `inspector.internal.delete({ id })`：清空或删除后台内置记录。后续流片段仅更新仍保留的记录。

`useInternalMonitor` 按 300ms 间隔读取增量快照，替换已变化记录及其流缓冲。各窗口共享后台开关、记录和删除结果，选中项与搜索条件保留在窗口内。页面卸载会清理轮询；重新打开时先读取后台状态。

### 1.2. 总开关三层架构

状态在 [`useInspectorManager.ts`](src/tools/llm-inspector/composables/useInspectorManager.ts:1) 的 `state: InspectorState` 中维护：

```
isGlobalEnabled  ─ 总开关（关闭即全停）
    ├── monitorInternal  ─ 内置监控（驱动后台 configure）
    └── monitorExternal  ─ 外部代理（驱动 startInspector/stopInspector）
         └── externalProxyStatus ─ 状态机（stopped/starting/running/stopping/error）
```

- 总开关 OFF → 内置监控通过后台 configure 关闭 + 外部代理自动 stopInspector。
- 总开关 ON → 子开关保持原值（不自动恢复），用户显式控制。

### 1.3. 请求/响应生命周期 (`CombinedRecord`)

工具的核心数据单元是 [`CombinedRecord`](src/tools/llm-inspector/types/records.ts:55)，完整记录一次 HTTP 交互的生命周期。

- **创建**: 拦截到新请求时填充 `request` 字段，`response` 为空。
- **更新**: 响应到达后填充 `response` 字段。
- **来源标识**（2.0 新增）:
  - `source: "external"` — 来自 Rust 外部代理（默认）。
  - `source: "internal"` — 来自共享后台采集（含 [`inspectorMetadata`](src/tools/llm-inspector/types/records.ts:48)：toolName/purpose/profileId/modelId/sessionId，以及可选的 Provider 工具调用诊断）。

### 1.4. 实时流式处理 (`StreamProcessor`)

针对 SSE 流式响应的优化处理（detail-panel-rework 强化）：

- **shallowRef + 节流批量刷新**: [`streamBuffer`](src/tools/llm-inspector/stores/inspectorStreamStore.ts:37) 是 Pinia store 中的 `shallowRef`，chunk 累积到非响应式 `pendingUpdates` Map，每 100ms `triggerRef` 一次。SSE 高频流式（>20fps）下显著降低 UI 重绘开销。
- **完成时立即 flush**: `is_complete` 时强制清空 pending 并触发更新，确保数据完整。
- **多格式智能提取**:
  - **格式检测**: 通过 URL 自动识别 5 大格式（OpenAI Chat/Responses/Completions、Anthropic、Gemini、Cohere、Ollama）。
  - **深度解析**: 识别 `reasoning_content` (o1/o3)、`thinking` (Claude)、tool_calls、refusal 等高级块。
- **结构化 Tab 实时渲染流式正文** (能力迁移 ▲)：[`ResponseStructuredView.vue`](src/tools/llm-inspector/components/detail/views/ResponseStructuredView.vue:1) 在检测到流式响应时，直接消费 `streamProcessor.extractContent()` / `extractReasoning()` 提取出的累积文本，通过 `RichTextRenderer` + `LlmThinkNode` 实时渲染（打字机效果）。**不再需要等待 SSE 累积完成再 JSON 解析**，也不再出现「响应体不是合法 JSON」的报错。
- **原始 Tab 回归纯粹**：[`ResponseRawView.vue`](src/tools/llm-inspector/components/detail/views/ResponseRawView.vue:1) 移除「正文模式」切换，专注展示原始 SSE 缓冲 / JSON 美化。正文的实时呈现完全交给「结构化」Tab 负责。

### 1.5. Token 估算与服务端 usage 对比

[`useTokenEstimate.ts`](src/tools/llm-inspector/composables/useTokenEstimate.ts:1) composable 按"成本分层"提供两类能力：

- **服务端 usage 提取（自动）**: [`extractServerUsage`](src/tools/llm-inspector/core/tokenEstimator.ts:193) 归一化 OpenAI/Anthropic/Gemini/Cohere/Ollama 的 usage 字段为统一结构。纯 JSON 解析，成本极低，跟随 record 变化自动刷新。
- **客户端 tokenizer 估算（按需）**: 复用 [`tokenCalculatorEngine`](src/tools/token-calculator/core/tokenCalculatorEngine.ts:1) 单例（transformers.js + huggingface profile），按 record 异步估算请求/响应 Token。
  - **默认不自动跑**：避免长流式响应反复触发 tokenizer 加载与计算
  - **手动触发**：详情面板 Token 卡片上的「运行客户端估算」按钮调用 `computeClient()`
  - **可选自动**：当全局设置 `autoEstimateTokens` 开启时，响应到达后自动跑一次（设置抽屉「Token 估算」section 控制）
- **偏差对比**: `promptDeviation` / `completionDeviation` computed 自动算出（估算 - 实际）/ 实际 \* 100%。三档高亮：< 5% ok / 5-15% warn / >= 15% danger。仅在客户端估算 + 服务端 usage 都存在时显示。
- **签名缓存**: `${reqLen}|${resLen}|${modelHint}` 作为缓存 key，切换记录后自动从缓存恢复客户端估算结果（不触发重算）。
- **重算入口**: `recompute()` 清除当前 record 缓存重算，由 [`RecordOverviewTab.vue`](src/tools/llm-inspector/components/detail/RecordOverviewTab.vue:172) 中 Token 卡片头部的 RefreshCw 按钮触发（仅在已有估算结果时显示）。

### 1.6. 消息结构化解析

[`messageParser.ts`](src/tools/llm-inspector/core/messageParser.ts:1) 把 5 大 LLM 格式的请求/响应消息归一化为 [`ParsedMessage[]`](src/tools/llm-inspector/types/parser.ts:39)：

- **块类型**: `text` / `thinking` / `tool_call` / `tool_result` / `image` / `refusal` / `unknown`。
- **覆盖范围**:
  - OpenAI: Chat/Responses/Completions，含 `reasoning_content` / `tool_calls` / `refusal`。
  - Anthropic: 含 `thinking` / `tool_use` / `tool_result`。
  - Gemini: 含 `parts.thought` / `functionCall` / multi-candidate。
  - Cohere v1/v2 + Ollama 兜底。
- **被消费方**:
  - 请求侧：[`StructuredMessagesView.vue`](src/tools/llm-inspector/components/detail/StructuredMessagesView.vue:1) 通过 [`RequestStructuredView.vue`](src/tools/llm-inspector/components/detail/views/RequestStructuredView.vue:1) 渲染整条历史。
  - 响应侧：[`ResponseStructuredView.vue`](src/tools/llm-inspector/components/detail/views/ResponseStructuredView.vue:1) 直接拆出 text/thinking/tool_call/refusal 块自行渲染（流式时绕过解析直接消费 streamProcessor）。
  - Token 估算：[`useTokenEstimate.ts`](src/tools/llm-inspector/composables/useTokenEstimate.ts:1)（估算输入）。

## 2. 架构概览

```mermaid
graph TD
    Tool[聊天与其他内部工具] --> Models[ChannelModelServices]
    Models --> Adapter[Core Adapter / Transport]
    Models --> Capture[requestCapture]
    Capture --> Journal[ChannelDiagnosticJournal 脱敏]
    Journal --> Receiver[ChannelDiagnosticReceiver]
    Receiver --> Backend[InternalInspectorService 内存记录]
    Backend -- 增量 RPC --> Monitor[useInternalMonitor]
    Monitor --> Records[Pinia 记录与流缓冲]
    Records --> UI[Inspector 界面]
    UI -- 开关 / 清空 / 删除 --> Backend
    External[外部应用] --> Proxy[宿主 HTTP 代理]
    Proxy -- 平台事件 --> Records
```

## 3. UI Layout 2.0

### 3.1. 主布局（Header + Split + Drawer）

[`LlmInspector.vue`](src/tools/llm-inspector/LlmInspector.vue:1) 顶层结构：

```
┌─ HeaderToolbar (48px) ──────────────────────────────────────────────┐
│  [● INSPECTOR] 总开关 │ [内置监控] [外部代理] │ [搜索] [清空] [⚙️]  │
├─────────────────────────────────────────────────────────────────────┤
│  [全宽错误 banner，仅在错误时出现]                                  │
├───────────────────┬─────────────────────────────────────────────────┤
│                   │                                                 │
│   RecordsList     │            RecordDetail                         │
│   (左栏，可拖)    │  ┌─ 总览 / 请求 / 响应（3 顶层 Tab）─┐         │
│                   │                                                 │
│   含来源徽章      │  请求 / 响应 Tab 内含 segment：                 │
│   internal:工具名 │    [结构化] [原始]                              │
│   external:代理   │                                                 │
│                   │  响应 Tab 的原始视图内置流式状态条             │
│                   │                                                 │
└───────────────────┴─────────────────────────────────────────────────┘
                    ↑ 细线分隔，8px 拖拽命中范围 + 比例持久化
```

顶部工具栏、记录列表和详情区连续铺满工作区，以细线划分区域。记录列表使用连续行，选中行通过主题色侧边线和背景提示。详情标题与操作栏在未选择记录时保持显示，复制与关闭按钮处于禁用态。

列表和详情的根面板承载主题背景，模糊由工具栏、列表标题与筛选栏、记录行，以及详情内的摘要、消息和信息栏分别处理，统一使用 `--ui-blur`。各内容组件自行设置内边距，避免大面积模糊掩盖局部层次。

### 3.2. 详情面板 4-Tab → 3-Tab Rework

**初版** (E1-E4) 为 4 个 Tab：总览 / 结构化 / 原始 / 流式。

**Rework** (detail-panel-rework) 重构为请求/响应分离的 3 Tab，解决"一次请求往返需在多个 Tab 间反复跳转"的问题：

| 顶层 Tab    | 子结构                 | 包含                                                                                                            |
| ----------- | ---------------------- | --------------------------------------------------------------------------------------------------------------- |
| **📊 总览** | 单页滚动               | 请求摘要 + 响应摘要 + **Token 估算** + Inspector 元数据                                                         |
| **📤 请求** | Segment: 结构化 / 原始 | 结构化：解析后的 messages（共用 StructuredMessagesView）；原始：JSON 美化 (RichCodeEditor)                      |
| **📥 响应** | Segment: 结构化 / 原始 | 结构化：assistant 回复 + stopReason + **流式 SSE 实时打字机** + 标准化 JSON 子视图；原始：响应体（纯 SSE/JSON） |

#### 3.2.1. 总览卡片层次

- **请求摘要**: 方法 / 大小 / URL / 时间（ISO 8601 + 相对时间）+ 请求头（折叠）。
- **响应摘要**: 状态码 / 耗时 / 大小 / **Stream 状态**（区分声明 vs 实际）+ 响应头（折叠）。
- **Token 卡**:
  - 服务端 usage 自动展示（如响应包含 usage 字段）+ 总计。
  - 客户端估算按需触发（卡片底部「运行客户端估算」按钮，或全局开启「响应结束后自动估算」）。
  - 同时存在时显示偏差 chip：< 5% 绿色 / 5-15% 黄色 / >= 15% 红色，tooltip 解释。
  - 已估算后卡片头部出现 RefreshCw 按钮，可清缓存重算。
- **Inspector 元数据卡**（F3）: 仅当 `inspectorMetadata` 存在时显示工具/用途/profileId/modelId/sessionId；若存在 Provider 工具调用诊断，还显示实际编码请求中的原生工具数、Adapter 解码调用/停止原因、VCP 正文标记，并明确原始停止原因和调用字段仍以“原始”响应为准（一般 internal 来源才会填充）。

#### 3.2.2. 性能改造（detail-panel-rework）

- **RichCodeEditor 替换裸 `<pre>`**: CodeMirror 内置虚拟滚动，10MB+ JSON 不卡。
- **格式化缓存**: [`useFormattedBody.ts`](src/tools/llm-inspector/composables/useFormattedBody.ts:1) 按 recordId+rawLen 缓存 formatJson 结果。
- **流式节流**: [`inspectorStreamStore.ts`](src/tools/llm-inspector/stores/inspectorStreamStore.ts:1) `shallowRef` + 100ms 批量刷新（原 streamProcessor 模块级单例已迁入 Pinia store）。

## 4. 数据流：后台捕获一次流式请求

1. 调用方通过后台模型 scope 发起请求，携带工具、会话和用途上下文。
2. `ChannelModelServices` 按内置监控开关创建采集器，和调用方已有的请求快照采集器组合。
3. 物理渠道确定后，Transport observer 发送最终 HTTP 请求、响应头和原始数据块；先脱敏，再转换为 `CombinedRecord` 与流式快照。
4. `useInternalMonitor` 读取变化的记录，合并到窗口 Pinia store。流缓冲采用绝对快照替换，避免重复追加。
5. Adapter 完成解码后补充工具诊断、完成响应和流状态；发生错误时生成错误记录。
6. 页面关闭后后台仍持有采集器和记录，重开页面读取当前状态。

## 5. 核心模块

### 5.1. 基础设施层

| 模块                                                                                    | 职责                                                                 |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| [`hookRegistry.ts`](src/tools/llm-inspector/core/hookRegistry.ts:1)                     | 兼容旧前端调用路径的钩子注册器；桌面内置记录由后台持有               |
| [`messageParser.ts`](src/tools/llm-inspector/core/messageParser.ts:1)                   | 5 大 LLM 格式 → 统一 ParsedMessage[] 解析                            |
| [`tokenEstimator.ts`](src/tools/llm-inspector/core/tokenEstimator.ts:1)                 | 客户端 Token 估算（复用 token-calculator）+ 服务端 usage 提取        |
| [`inspectorStreamStore.ts`](src/tools/llm-inspector/stores/inspectorStreamStore.ts:1)   | Pinia store：shallowRef 流式缓冲 + 100ms 节流 + 多格式智能提取       |
| [`inspectorRecordsStore.ts`](src/tools/llm-inspector/stores/inspectorRecordsStore.ts:1) | Pinia store：CombinedRecord 数据仓库（含 source/inspectorMetadata）  |
| [`configManager.ts`](src/tools/llm-inspector/core/configManager.ts:1)                   | 配置持久化（含 layout.splitRatio）                                   |
| [`proxyService.ts`](src/tools/llm-inspector/core/proxyService.ts:1)                     | Tauri invoke/listen 封装                                             |
| [`streamMerger.ts`](src/tools/llm-inspector/core/streamMerger.ts:1)                     | SSE 流式合并为厂商原生非流式 JSON（结构化响应「标准化 JSON」子视图） |
| [`contentExtractor.ts`](src/tools/llm-inspector/core/contentExtractor.ts:1)             | 多格式流式正文/思维链/JSON 内容提取                                  |
| [`apiFormat.ts`](src/tools/llm-inspector/core/apiFormat.ts:1)                           | 通过 URL 检测 API 格式                                               |
| [`lruCache.ts`](src/tools/llm-inspector/core/lruCache.ts:1)                             | 轻量 LRU 容器（去重 / 缓存共用）                                     |

### 5.2. 后台采集入口

| 模块                                            | 职责                                    |
| ----------------------------------------------- | --------------------------------------- |
| `src/backend/llm-inspector/service.ts`          | 内置监控开关、记录保留、增量读取与清理  |
| `src/shared/runtime/llm-inspector.ts`           | 桌面端与后台共享的 RPC 方法和快照结构   |
| `src/llm-apis/execution/modelServices.ts`       | 在共享模型执行入口组合业务采集与监控    |
| `src/background-runtime/channel-diagnostics.ts` | 原始诊断脱敏，支持任务日志与即时消费    |
| `src/services/channel-diagnostic-receiver.ts`   | 诊断事件转换为 Inspector 事件和工具诊断 |

### 5.3. Composables 层

| 模块                                                                                  | 职责                                                                            |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| [`useInspectorManager`](src/tools/llm-inspector/composables/useInspectorManager.ts:1) | 顶层 facade：聚合 config/proxy/monitor + 状态机联动 watch + 跨窗口同步 listener |
| [`useInspectorConfig`](src/tools/llm-inspector/composables/useInspectorConfig.ts:1)   | 持久化层：config / 布局 / 目标地址历史 / API Key 脱敏复制                       |
| [`useExternalProxy`](src/tools/llm-inspector/composables/useExternalProxy.ts:1)       | 外部代理生命周期：proxyService 启停 + Tauri event 桥接 + 启动期对账             |
| [`useInternalMonitor`](src/tools/llm-inspector/composables/useInternalMonitor.ts:1)   | 后台增量快照读取、开关和清理操作                                                |
| [`useRecordDetail`](src/tools/llm-inspector/composables/useRecordDetail.ts:1)         | 详情面板共享数据（流式状态、复制、提取）                                        |
| [`useTokenEstimate`](src/tools/llm-inspector/composables/useTokenEstimate.ts:1)       | Token 估算 + 服务端 usage + 偏差对比 + 缓存                                     |
| [`useSplitPane`](src/tools/llm-inspector/composables/useSplitPane.ts:1)               | 分割条拖拽（@vueuse/core useEventListener 自动清理）                            |
| [`useFormattedBody`](src/tools/llm-inspector/composables/useFormattedBody.ts:1)       | formatJson 缓存（防止大 body 重复格式化）                                       |

### 5.4. 视图层（detail-panel-rework 后）

```
LlmInspector.vue
├── HeaderToolbar.vue
├── SettingsDrawer.vue
│   └── HeaderOverrideDialog.vue (独立弹窗，由 Drawer 按钮触发)
├── RecordsList.vue (含来源徽章 + purpose 标签 + ISO tooltip)
└── RecordDetail.vue (3-Tab)
    ├── detail/RecordOverviewTab.vue (含 Token 卡 + 元数据卡)
    ├── detail/RequestPanel.vue
    │   ├── detail/views/RequestStructuredView.vue
    │   │   └── detail/StructuredMessagesView.vue (历史消息渲染)
    │   └── detail/views/RequestRawView.vue (RichCodeEditor)
    └── detail/ResponsePanel.vue
        ├── detail/views/ResponseStructuredView.vue
        │   ├── RichTextRenderer / LlmThinkNode (主正文 + 思维链流式打字机)
        │   └── 标准化 JSON 子视图（streamMerger 合并 SSE）
        └── detail/views/ResponseRawView.vue (RichCodeEditor + 流式状态条)
```

> 注：`StructuredMessagesView.vue` **仅供请求侧使用**。响应侧由 `ResponseStructuredView` 自行拆出 text/thinking/tool_call/refusal 块用 RichTextRenderer 渲染，以支撑流式打字机能力。

## 6. 数据持久化

- **内置记录**：由共享后台在内存中保留，页面卸载后继续存在；应用退出或后台重启后清空。
- **配置文件**: `appConfigDir/llm-inspector/settings.json`
- **存储内容**:
  - `config.port` / `config.target_url` / `config.header_override_rules`
  - UI 状态: `searchQuery` / `filterStatus` / `maskApiKeys` / `targetUrlHistory`
  - 布局: `layout.splitRatio`
  - Token 行为: `autoEstimateTokens`（是否在响应结束后自动跑客户端 tokenizer 估算，默认 false）
  - 记录管理: 支持容量配置和单条删除，详情面板以统一的 `CombinedRecord` 为输入，不把记录清理状态写入记录实体。
- **保存机制**: 通用 `createConfigManager` 防抖（500ms）合并写入。

## 7. 关键类型定义

类型现已按主题拆分到 [`types/`](src/tools/llm-inspector/types/index.ts:1) 目录下的多个子文件，通过 `import type { X } from "@/tools/llm-inspector/types"` 统一引入：

- **记录类**：[`types/records.ts`](src/tools/llm-inspector/types/records.ts:1)
  - `CombinedRecord` — 含 `source` + `inspectorMetadata`（向后兼容可选）
  - `RecordSource` — `"internal" | "external"`
  - `RecordInspectorMetadata` — 工具/会话/Profile/Model 元数据，以及 Provider 工具调用诊断
- **配置类**：[`types/config.ts`](src/tools/llm-inspector/types/config.ts:1)
  - `InspectorConfig` / `InspectorStatus` / `InspectorServiceState`
  - `InspectorLayoutSettings` — `splitRatio`
  - `LlmInspectorSettings` — 完整持久化设置
- **解析类**：[`types/parser.ts`](src/tools/llm-inspector/types/parser.ts:1)
  - `ParsedMessage` / `ParsedMessageBlock` — 结构化消息解析
  - `RequestParseResult` / `ResponseParseResult` — 解析结果（含 format / model / stopReason / errors）
- **事件类**：[`types/events.ts`](src/tools/llm-inspector/types/events.ts:1) — 外部代理 Tauri 事件名常量
- **流式类**：[`types/stream.ts`](src/tools/llm-inspector/types/stream.ts:1) — `StreamUpdate` / `StreamBuffer`
- **UI 类**：[`types/ui.ts`](src/tools/llm-inspector/types/ui.ts:1) — `CopyOptions` / `ViewMode`

钩子事件契约见 [`types/hooks.ts`](src/tools/llm-inspector/types/hooks.ts:1)（独立子模块，不被 `types/index.ts` re-export）：

- `InspectorRequestEvent` / `InspectorResponseEvent` / `InspectorStreamEvent` / `InspectorErrorEvent`
- `InspectorContextMetadata` — toolName/purpose/profileId/modelId/sessionId，以及 Provider 工具调用诊断
- `InspectorState` — 全局状态机字段
- `InspectorHooks` 接口与 `INSPECTOR_INTERNAL_EVENT` 常量
- `INSPECTOR_SYNC_EVENT` 跨窗口同步事件常量 + `InspectorSyncEnablePayload`

## 8. 未来扩展点（P2，本期未实施）

- **TTFB / 首 token 延迟统计**: 需 Rust `StreamUpdate` 加 `chunk_timestamp` 字段。
- **Token 趋势 mini-chart**: echarts 折线图展示最近 N 条 token 消耗。
- **请求重放 / 对比**: 选中记录后重发或与另一条对比。
- **多模态附件 Token 估算**: 当前 [`tokenEstimator.ts`](src/tools/llm-inspector/core/tokenEstimator.ts:109) 的 `estimateAttachmentTokens` 是 stub，待接入真实 VisionTokenCost 配置。
