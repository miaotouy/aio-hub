# 移动端 RichTextRenderer — 架构与边界

> **文档状态**：Implementing
> **最后更新**：2026-07-27
> **对应路径**：`mobile/src/tools/rich-text-renderer/`

## 1. 目标与范围

`rich-text-renderer` 是移动端角色聊天和独立测试页共用的安全 Markdown 呈现工具。它面向窄屏 Tauri WebView 的流式 LLM 输出，优先保证：

- 常用 Markdown、代码块、表格、KaTeX、Mermaid、思考块、只读 VCP 块与 GitHub 风格提示块可稳定显示；
- 流式中间更新不会按每个网络 chunk 重建完整树；
- 当前消息拥有的 `asset://<assetId>` 媒体仅经受控 `MediaItem` resolver 打开；
- 未受信任 HTML、链接协议和桌面专属交互不扩大移动端执行面。

它不要求盲目逐文件照搬桌面复杂配置，但必须建立规范的 AST 节点树与统一派发（AstNodeRenderer）以及流式稳定区机制，作为支持复杂嵌套、公式、思考块、代码块、受管媒体及流式状态保持的核心基础设施。Worker 离线分词器与重度桌面交互按需后置。

## 2. 目录与职责

```text
rich-text-renderer/
├── rich-text-renderer.registry.ts  # 工具注册和路由入口
├── RichTextRenderer.vue            # 流式调度、内容分段、Markdown token 呈现
├── components/
│   ├── CodeBlock.vue               # 复制、自动换行和窄屏横向滚动
│   ├── KatexRenderer.vue            # KaTeX（trust:false）
│   ├── MermaidDiagram.vue           # 严格模式 SVG 渲染与清洗
│   ├── ThinkBlock.vue               # <think>/<guguthink> 折叠块
│   ├── VcpBlock.vue                 # 只读 VCP 协议块
│   ├── AlertBlock.vue               # GitHub NOTE/TIP/IMPORTANT/WARNING/CAUTION
│   └── RichTextMediaNode.vue        # 受管媒体入口
├── views/TesterView.vue             # 预设、流式模拟、帘幕和调试页
├── presets/test-cases.ts            # 与桌面共享的测试预设入口
└── __tests__/                       # Web 层行为与安全边界测试
```

## 3. 渲染数据流

```mermaid
flowchart LR
  A["聊天消息 / Tester 内容"] --> B["RichTextRenderer props"]
  B --> C["80ms 流式快照节流"]
  C --> D["think / KaTeX block / VCP 分段"]
  D --> E["marked lexer"]
  E --> F["行内 KaTeX 与 GitHub alert token 规范化"]
  F --> G["递归 Vue token renderer"]
  G --> H["Code / Mermaid / KaTeX / VCP / Media 节点"]
  H --> I["资源节点 URL 单次解析"]
```

1. **资源节点资产解析**：Markdown 原文不执行全文 `resolveAsset`；普通图片节点只把自身 URL 交给调用方解析一次，递归节点沿用同一契约，避免非幂等 resolver 重复编码或追加鉴权参数。
2. **流式节流**：首内容、清空内容与完成态立即刷新；仅连续 generating 内容最多每 80ms 更新一次。组件卸载会清理挂起 timer。
3. **结构化分段**：思考标签、块级 KaTeX 与 VCP 协议先从普通 Markdown 中切出；流式未闭合的 think/VCP 块保持可见，完成态未闭合 VCP 不伪装成结构化块。
   工具请求由 `<<<[TOOL_REQUEST]>>>` 开始。独立的 `TOOL_REQUEST_ESCAPE` 围栏按字面显示，标准请求内仍支持 `「始ESCAPE」…「末ESCAPE」` 参数。
4. **Markdown token 规范化**：`marked` 负责基础 Markdown token；行内 KaTeX 与完整 GitHub 提示标记会转换为专有 token。提示块只匹配 blockquote 首行完整的 `[!NOTE]`、`[!TIP]`、`[!IMPORTANT]`、`[!WARNING]`、`[!CAUTION]`，近似文本仍是普通引用。
5. **递归呈现**：子 token 通过同一组件的 `tokens` prop 递归渲染，不再次进行全文资产替换或流式定时调度。

## 4. 安全与媒体边界

- 原始 HTML token 只以 `.md-html` 字面文本显示；禁止恢复 `v-html`。若未来需要 HTML，必须先建设可审计白名单或沙箱。
- 可点击链接仅允许锚点、`http:`、`https:` 与 `mailto:`，并带 `target="_blank"` 与 `rel="noopener noreferrer"`；其他协议显示为非交互文本。
- 普通 Markdown 图片保留原始来源或调用方 `resolveAsset` 的单次 URL 转换结果，并设置 `referrerpolicy="no-referrer"`；不按协议、主机名或地址段限制可显示内容。本地回环与私网 HTTP 地址可能承载合理的集成资源。移动端当前没有桌面 VCP base URL、image key 或表情包清单 resolver，未来接入时应按明确配置做窄范围转换，不为所有 URL 注入参数。
- Mermaid 固定 `securityLevel: "strict"`，渲染产物去除事件属性和非片段链接；失败时保留原始代码。
- `asset://` 不从模型文本自行探测。聊天调用方可将 URI 映射到**该消息附件**中的 `MediaItem` 以启用受管媒体预览；未映射来源仍保持普通图片回退，资产归属不作为富文本内容的显示白名单。
- `AlertBlock` 使用移动端 Material/AIO Hub 主题 token；提示块正文仍走相同安全 Markdown 分支，不解释 HTML 或脚本。

## 5. 流式与原生运行态

渲染器只消费 `content` 与 `isStreaming`，不直接读取 SSE 或 Tauri HTTP 插件。移动端 LLM 传输由 `llm-api` 的原生 reqwest 拉取式分块桥接逐块输入共享 SSE 解码器，避免 Android WebView 的插件响应流在完成时批量交付。

已验证的 Android AVD 运行态（`Medium_Phone_API_36`，SDK 36，x86_64）包括：

- RichText 测试页的代码、Mermaid、长无空格代码、流式自动贴底、停止和 keep-alive 路由清理；
- 正式聊天 generating 状态下首个 Markdown heading 的挂载；
- 正式聊天中的 fenced code、行内 KaTeX、GitHub `TIP`、原始 HTML 字面回退与受管图片预览。

AVD 不是 Android 真机或 iOS 发布后续验证；真实手势、内存释放、长消息性能、原生全屏/方向和 iOS 仍待独立验收。

## 6. 当前不迁移的桌面能力

以下能力不因“桌面已有”而自动进入移动端：

- Web Worker 离线分词器（主线程 AST 解析经实测若无卡顿则不提前增加复杂线程通信）；
- CodeMirror、桌面重度代码高亮配置、导出、桌面媒体播放器；
- HTML 预览、内联样式隔离、动作按钮、会话变量执行和任何模型文本驱动的交互执行；
- 自动探测或跨消息访问受管资产。

后续是否迁移由 `docs/Plan/rich-text-renderer-migration-plan.md` 的平台验证和性能数据决定。

## 7. 验证入口

- Web 层：`mobile/src/tools/rich-text-renderer/__tests__/RichTextRenderer.test.ts` 以及各节点单测；其中共享桌面预设逐一挂载并检查不会生成 `<script>` / `<style>` DOM，只作为安全回退与不崩溃基线，不能替代节点交互对齐；
- 移动端构建：`cd mobile && bun run build`；
- Android 真实 WebView：`tests/mobile-android-e2e/run.ts --preset rich-text-media --avd Medium_Phone_API_36 --apk <apk>`；
- 施工计划：[`docs/Plan/rich-text-renderer-migration-plan.md`](./docs/Plan/rich-text-renderer-migration-plan.md)。

## 10. 2026-09-25 交互收口

- 聊天正文的富文本排版改用移动端主题 token，减少桌面端 Element 变量泄漏到 WebView 的视觉差异。
- 代码块保留复制和换行操作，表格在窄屏下保持可读的横向滚动，图片限制最大宽度并允许长文本安全断行。
- 流式刷新继续使用固定节奏节流，完成态立即提交最后内容；这保证输入流畅，也避免消息列表随着每个字符抖动。
- 渲染器不恢复 raw `v-html`；HTML token、危险协议和未受管本地资源维持安全降级。

## 11. 2026-10-02 窄屏排版收口

- **断行策略**：渲染器根容器统一使用 `overflow-wrap: anywhere` + `word-break: normal`，长 URL / 长 token 在段落、标题、列表项内可断；`.md-inline-code` 与 `.md-html` 从 `word-break: break-all` 升级为 `overflow-wrap: anywhere`，避免破坏常规英文排版。
- **表格**：`.md-table-wrapper` 维持横向滚动（补 `min-width: 0` 与触摸惯性滚动），`table` 设 `min-width: max-content` 保证列不被压碎；`th`/`td` 允许长文本断行，宽表格只在 wrapper 内滚动，不撑破消息容器。
- **代码块**：`CodeBlock.vue` 保持 `white-space: pre` + `max-height: 50vh` + 内部横向/纵向滚动为默认，仅补 `min-width: 0`，使 `max-width: 100%` 在 flex/grid 父容器中不失效；换行按钮交互未改动。
- **VCP 结果**：`.vcp-pre` 对齐代码块策略补 `max-height: 50vh` + `overflow: auto`，长工具结果不再撑爆单条消息高度；折叠交互未改动。ThinkBlock 无独立 `pre`，长文本由渲染器根约束，未加内部滚动。
- **长消息滚动**：渲染器自身不建立纵向滚动容器，由 `.message-scroll-container` 统一滚动；消息气泡链路（`.content-body`、`.message-content`、`.text-content`、`.reasoning-content`）补齐 `min-width: 0` / `max-width: 100%`，配合根断行约束消除水平溢出。
