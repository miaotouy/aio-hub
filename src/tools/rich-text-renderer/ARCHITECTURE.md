# 富文本渲染引擎架构文档

> 最后更新：2026-6-15

## 1. 项目概述

**Rich Text Renderer** 是一个专为 LLM（大语言模型）流式输出场景设计的高性能、高可扩展性的富文本渲染引擎。它旨在解决传统 Markdown 渲染器在处理流式数据时常见的闪烁、性能瓶颈，以及对复杂结构（如嵌套 HTML、自定义思考标签）和动态样式支持不足的问题。

### 核心目标

- **流式响应式驱动**: 深度集成 Vue 响应式系统，将文本流实时转换为 AST 指令集，实现打字机般的流畅体验。
- **低闪烁 Patch 更新**: 通过 Diff 算法和 Patch 系统复用稳定节点，尽量减少整段卸载重建带来的闪烁。
- **复杂结构支持**: 深度支持 HTML 与 Markdown 混合排版、代码块、数学公式、Mermaid 图表以及 LLM 特有的思考过程标签。
- **动态样式与隔离**: 支持用户通过图形化界面实时自定义样式，并引入了 **CSS 作用域隔离机制**，确保内联 `<style>` 标签不会污染全局 UI。
- **高可扩展性**: 基于统一的 AST 和模块化解析器设计，易于扩展新的节点类型和渲染规则。

## 2. 系统架构

系统采用分层架构设计，数据单向流动，从文本输入到视图渲染。

同步解析实现位于 `core/ContentParser.ts`，支持通过可选端口注入异步分词；后台转换可直接使用同步入口。`core/CustomParser.ts` 负责注入窗口的 `tokenizerService`，沿用现有渲染侧 API。`shared/content-transform` 复用解析结果生成 Markdown、TXT 和可读摘要。

```mermaid
graph TD
    Input[输入源] --> Preprocessor[预处理层]

    subgraph PreprocessorLayer[预处理层 Preprocessor Layer]
        RegexRules[正则规则处理]
        BareHtmlDefense[裸 HTML 页面防御]
        AssetResolver[资产路径解析]
        RegexRules --> BareHtmlDefense
        BareHtmlDefense --> AssetResolver
    end

    Preprocessor --> Processor[处理层]

    subgraph ProcessorLayer[处理层 Processor Layer]
        StreamController[StreamController - 流式平滑化]
        Tokenizer[词法分析器]
        TokenizerService[分词服务 - Worker 调度]
        CustomParser[自研解析器 V2]
        StreamProcessor[StreamProcessor V1/V2]
        StreamController --> TokenizerService
        TokenizerService --> Tokenizer
        Tokenizer --> CustomParser
        CustomParser --> StreamProcessor
    end

    Processor -->|Patches| State[状态层]

    subgraph StateLayer[状态层 State Layer]
        Store[AST Store - useMarkdownAst]
        Config[全局配置 - Pinia Store]
    end

    State -->|Reactive AST & Styles| View[视图层]

    subgraph ViewLayer[视图层 View Layer]
        Root[RichTextRenderer]
        NodeRenderer[AstNodeRenderer 递归组件]
        Components[具体节点组件]
        Viewers[交互查看器]
        StyleEditor[样式编辑器]
    end

    Config -- 动态样式 --> View
    StyleEditor -- 修改配置 --> Config
```

### 2.1 核心模块

1.  **预处理层 (Preprocessor Layer)**
    - **职责**: 在文本进入解析器之前，对原始内容进行预处理。
    - **核心功能**:
      - **正则规则处理**: 支持通过 `regexRules` prop 传入聊天正则规则，在解析前对内容进行替换和转换，流式和静态模式均支持。
      - **裸 HTML 页面防御**: `wrapBareHtmlPage` 函数自动检测模型不规范输出的裸 HTML 页面（以 `<!DOCTYPE html>` 开头）并以围栏代码块包裹，防止 UI 爆破。
      - **资产路径解析**: AST 渲染模式下不再对全文做全局 `resolveAsset` 替换，避免本地 URL 被 Markdown 解析器二次编码；图片、音视频、结构化 HTML 和 HTML 预览等具体节点会在渲染阶段按需解析资源。纯 `markdown-it` 模式仍会在预处理阶段对全文调用 `resolveAsset`。

静态正文快照接管流式正文前，组件释放流订阅、完成回调并停止平滑队列，随后使用快照更新已有渲染实例。完成通知与快照的先后顺序均保持正文一致。

2.  **处理层 (Processor Layer)**
    - **职责**: 接收预处理后的文本流，将其解析为 AST，计算变更并生成 Patch 指令。
    - **核心组件**:
      - `StreamController`: 流式平滑化控制器，通过内部缓冲区平滑 Token 发射节奏，避免网络包抖动导致的视觉卡顿；遇到 VCP 协议围栏、工具请求、调用结果汇总和工具摘要标记时会先冲刷积压并同步输出，避免协议块被平滑拆碎。位于 `core/StreamController.ts`。
      - `RichTextRenderer` 从 `streamSource` 切回静态 `content` 时，先释放流订阅与完成通知、停止平滑控制器，再用完整快照替换缓冲区。快照已包含排队尾字符；完成通知和快照的先后顺序均保持最终正文单份，渲染器与已有交互节点继续复用。
      - `StreamProcessor` (V1): 基于 `markdown-it`，利用边界检测实现块级增量更新。位于 `core/StreamProcessor.ts`。
      - `StreamProcessorV2` (V2): 结合自研的 `CustomParser`，支持更复杂的 HTML 嵌套和自定义标签，是当前的核心。位于 `core/StreamProcessorV2.ts`。
      - V1 和 V2 在流结束和静态快照接管时，通过 `core/finalBlockAlignment.ts` 按源码和出现顺序匹配顶层代码块、HTML 块与 Mermaid 图表。前文拆段或合段导致位置变化时，沿用匹配块的节点 ID，让 Vue 在原位置增删周围的内容，保留正在运行的预览。相同内容出现多次时依次匹配，每个实例只用一次。位置稳定时沿用原有增量更新。
      - `CustomParser`: V2 解析器核心，负责将完整文本块转换为 AST。位于 `core/CustomParser.ts`。
      - `Tokenizer`: V2 解析器的词法分析器，采用 **Sticky RegExp** 优化匹配性能，并支持 **Raw Mode** 以处理特殊 HTML 标签。位于 `parser/Tokenizer.ts`。
        - Markdown 代码围栏按 LF 行边界一次搜索完整闭合行，保留缩进、较长闭合标记和源码尾部换行语义。VCP 块先定位结束标记，再把转义围栏与恢复起点的候选搜索限定到它之前；搜索窗口保留跨边界标记的完整长度，先出现的 ESCAPE 值仍整段跳过。两项优化均在单次分词内完成。
        - VCP 参数由共享 `shared/tool-calling/vcp-fields.ts` 读取，执行和显示沿用同一份字段边界、范围屏蔽与覆盖规则。扫描先检查必要的字段开闭标记，pending 先定位冒号与完整开标记，再回溯连续 ASCII 参数名；执行侧另行规范化参数值和校验必需字段。严格 Tokenizer 同时供共享请求扫描入口与聊天过程折叠复用。
        - VCP 工具块严格解析失败时，“VCP 围栏模糊模式”可根据完整参数后的 HTML 标签、新请求起点或截断的结束标记划定显示边界，将坏请求渲染为带格式提示的工具卡片，让后续思考与正文继续正常解析。工具节点保留原始报文；尚未收完的参数、流末的部分结束标记继续等待后续内容，完整的严格解析结果优先。
        - 模糊模式也支持对唯一、可结构化验证的 `「始ESCAPE」...「末」` 错配执行显示恢复。以上恢复限定于渲染侧，工具执行协议继续使用严格解析。
      - `TokenizerService`: 封装了 Web Worker 调度逻辑，通过 `parser/tokenizer.worker.ts` 在后台线程进行异步分词，确保超长文本流下的 UI 响应性。位于 `parser/tokenizerService.ts`。

3.  **状态层 (State Layer)**
    - **职责**: 维护当前的 AST 结构、全局配置和动态样式，并应用 Patch 指令更新状态。
    - **核心组件**:
      - `useMarkdownAst`: Vue Composable，提供 AST 的响应式状态（基于 `shallowRef`）和 Patch 应用逻辑（如 `text-append`, `replace-node`），支持可配置的 `throttleMs` 节流参数及 `dispose` 内存回收方法。位于 `composables/useMarkdownAst.ts`。
      - `Pinia Store` (`stores/store.ts`): 集中管理测试工具的配置、LLM 思考标签规则、正则配置，以及最重要的 **动态 Markdown 样式 (`richTextStyleOptions`)**。采用单一 `reactive` 状态对象 + `createDefaultState()` 函数模式，通过 `configManager` 实现配置的持久化和自动保存。

4.  **视图层 (View Layer)**
    - **职责**: 将 AST 渲染为 Vue 组件树，并应用动态样式。
    - **核心组件**:
      - `RichTextRenderer`: 统一入口组件，接收文本流和配置，支持 4 种渲染器版本切换，代码块展示固定使用 CodeMirror。
      - `AstNodeRenderer`: 基于 JSX 的递归渲染组件，根据节点类型分发到具体的 Vue 组件，并注入动态样式。按节点引用及渲染上下文复用子树 VNode，沿用 `useMarkdownAst` 的不可变更新契约；修改节点或后代时需替换当前节点及祖先引用，删除的缓存项随渲染列表收缩释放。当前会给块级节点标记 `rich-text-block` class，但 renderer 内部的块级 `content-visibility` CSS 仍处于关闭状态，避免和消息列表层滚动估高互相影响。
      - **节点组件**: 位于 `components/nodes/`，负责各自节点的渲染。详见第 4 节。
        节点组件映射在首次挂载时建立并共享，确保日记等递归节点与 AST 渲染器的循环导入完成后再读取组件绑定。
      - **交互查看器**:
        - `HtmlInteractiveViewer`: 完整的 HTML 沙箱查看器，支持工具栏、CSP 安全策略、主题注入、自适应高度、CDN 本地化、iframe 消息代理和日志捕获。
        - 外部链接由渲染器根节点和 HTML 预览文档统一接管，覆盖 Markdown、原生 HTML 与 SVG 链接；桌面端通过平台接口调用系统默认浏览器，Web 端打开新标签页。页内锚点、下载链接和已接管的交互沿用原有处理。
        - `MermaidInteractiveViewer`: Mermaid 交互查看器，支持缩放/平移/拖拽、SVG/PNG 下载、图片复制到剪贴板、源码/图表/分屏三种视图模式、键盘快捷键和 Mermaid 代码自动修复。
      - `MarkdownStyleEditor`: 一个完整的图形化界面，允许用户实时编辑、预览和重置 Markdown 元素的 CSS 样式。

### 2.2 渲染器版本体系

引擎支持 4 种渲染器版本，通过 `RendererVersion` 枚举控制：

| 版本               | 标识               | 描述                                                 | 状态         |
| ------------------ | ------------------ | ---------------------------------------------------- | ------------ |
| V1 - Markdown-it   | `v1-markdown-it`   | 基于 markdown-it 的增量解析器，支持稳定区/待定区分离 | 可用         |
| V2 - Custom Parser | `v2-custom-parser` | 自研 AST 解析器，支持复杂 HTML 嵌套和 LLM 思考块     | 可用（推荐） |
| Pure Markdown-it   | `pure-markdown-it` | 纯 markdown-it 渲染，无增量优化                      | 可用         |
| Hybrid V3          | `hybrid-v3`        | 混合策略 V3 版本                                     | 规划中       |

## 3. 核心机制

### VCP 日记展示

`VcpToolNode` 将 `DailyNote` 的 create/update 请求投影给 `VcpDailyNoteNode`，文本协议与聊天中托管函数调用共用这个入口。字段投影位于 `utils/vcpDailyNote.ts`；无 command 的旧请求按 Content 或 target/replace 推断。其他命令和工具结果继续使用工具展示。

日记卡片展示标题、日期、署名、文件夹、Markdown 正文与标签；更新卡片标题显示“更新日记 · 名称”，名称依次取文件名、文件夹、署名，收起时仍可辨认更新对象。展开后显示原文和替换内容，空替换表示删除。正文复用 CustomParser 和 AstNodeRenderer，并继承所在消息的 Markdown 样式与资源上下文。旧 `<<<DailyNoteStart>>>` 围栏由 `parseVcpDailyNote` 提取头部字段并保留正文。卡片使用现有主题主色、文字、背景、边框和模糊变量，窄容器下更新内容纵向排列；折叠状态沿用渲染器视图状态。

桌面聊天的[原生写记录调用](../llm-chat/docs/Plan/record-stream.md)由消息列表展示。它复用 `resolveDailyNoteDisplay` 的日记字段，流式阶段用文本节点展示，字段完成后由 `NativeRecordMarkdown` 渲染禁用原始 HTML 的 Markdown。附件、媒体和工作区链接经消息资源上下文解析。

富文本测试页的「VCP 日记」预设可走查创建、更新和旧格式在当前主题中的效果。

`RichTextRenderer` 与直接挂载的 `VcpToolNode` 都接受 `toolDisplay`。日记按 `vcp:DailyNote` 的创建或更新方法读取记录偏好；旧日记围栏按创建处理。仅收到旧折叠开关时，日记默认展开。工具结果围栏只带展示名，按工具结果状态读取通用策略。失败摘要保留在卡头，点开展示完整回执。

同一消息的多个渲染区域分别传入稳定的 `disclosureScope`。宿主按消息保存手动开合与正文滚动位置，渲染器按区域、节点路径和卡片类型区分各条记录。默认开合只在展示时计算，手动操作才会通知消息列表。截图可强制展开、强制收起、按配置显示，或沿用宿主提供的阅读状态。

### 3.1 稳定区与待定区 (Stable vs Pending)

为了解决流式渲染中的语法不完整问题（如未闭合的代码块），引擎引入了**双区域策略**：

- **稳定区 (Stable Region)**:
  - 内容已确认为语法完整，不会再发生语义变化。
  - 策略：V2 会在稳定区文本未变化时复用已有 `stableAst`；当稳定区文本变化时，使用独立 CustomParser 的依赖校验缓存复用未变块，再与当前 AST 做 diff。稳定区和待定区各自维护 Worker owner，静态设置、完成、reset 与 destroy 释放快照。
  - 优势：在流式末尾持续增长、稳定区不变的常见场景下，避免重复解析历史稳定内容。

- **待定区 (Pending Region)**:
  - 位于文本流末尾，可能包含未闭合的标签或标记。
  - 策略：最新 buffer 仍全文 Worker 分词；在 token 精确公共前缀中，复用读取依赖完整匹配的历史顶层块，只重建尾块，并与稳定区 AST 合并后统一 diff。块尾前瞻、EOF 与表格探测范围计入读取依赖。待定顶层列表进一步按条目起止与读取范围复用子树，嵌套内容随父项保留；条目快照只持有范围与最终节点。徽章换行整理在实际变化时复制数组及祖先，未变子树沿用引用。引用定义、思考标签规则或解析选项变化时重建全部块。
  - 优势：保留未完成语法及松散列表的整文语义，减少未变化的历史节点构造和 diff。静态解析、完成、reset 与 destroy 清理待定缓存；异步分词按解析代次隔离过期缓存写回。

- **安全切分点检测**: `MarkdownBoundaryDetector` 在安全截断后的文本中先检查引用定义必需的连续 `]:`，再执行原匹配；命中引用定义或松散列表时保留完整文档上下文。它负责检测内容是否处于完整状态，包括代码块闭合、表格完整性、KaTeX 块级公式闭合、HTML 标签闭合（含属性值中间检测）、内联链接/图片闭合等。当检测到末尾存在不完整的 HTML 标签或链接时，会自动回退切分点以隐藏残缺部分，防止渲染闪烁。

### 3.2 自研解析器 (CustomParser - V2)

V2 版本引入了自研的模块化解析器，以克服 `markdown-it` 的局限性。

- **多线程词法分析 (Off-main-thread Lexing)**:
  - `Tokenizer` 被封装在 Web Worker (`parser/tokenizer.worker.ts`) 中运行。通过 `TokenizerService` (`parser/tokenizerService.ts`) 进行单例 Worker 复用和调度，避免了大规模文本解析对主线程 UI 渲染的干扰。
  - **流式传输**: 待定解析按调用方隔离传输会话，以修订号串联文本尾部替换；Worker 重建完整文本并全文分词，按 token 精确公共前缀返回变化尾部，主线程恢复完整 token 数组并复用未变化对象。普通静态解析保持无状态。完成、重设、静态切换及销毁会释放两端会话快照；已排队结果仍各自完成，后续复用调用方建立新会话。
  - **完成快照消费**: 流结束时，若待定会话的文本与分词选项精确匹配、所有修订均已确认，直接消费主线程的完整 token 快照；有排队修订或内容变化时沿原会话请求最终结果，再立即分离调用方。Worker 对同文本同选项复用已存 token。完成解析仍收集全篇引用并重建完整 AST；排队结果持有旧会话，后续文档使用新身份，完成后释放两端快照。
  - **大字段尾部补丁**: 同位置、同类型 token 的 `raw/content/resultContent` 达到 8,192 个 UTF-16 码元且复用量至少 4,096 时，可基于前一修订传输字符串替换范围。主线程先校验修订与补丁范围，再构造完整新 token，历史结果保持原值。短字段与截短字段沿用完整传输；截短后的旧底层字符串可随旧结果释放，避免切片保留大文本。
  - **性能优化**: 词法分析器广泛使用 `sticky (y)` 标志的正则表达式，直接在原始字符串上进行位置偏移匹配，彻底消除了频繁创建字符串切片（substring/slice）带来的内存和 CPU 开销。

- **原始模式 (Raw Mode)**:
  - 为了完美兼容 HTML 行为，`Tokenizer` 支持原始模式。当遇到 `<code>`, `<pre>`, `<script>`, `<style>` 等标签时，解析器会进入贪婪匹配状态，直到遇到对应的闭合标签。这确保了这些标签内部的特殊字符不会被错误地识别为 Markdown 标记。

- **样式隔离与作用域 (Style Isolation)**:
  - **CSS 作用域化**: 引入 `utils/cssUtils.ts`。通过正则解析 `<style>` 标签内的 CSS，自动为选择器添加基于容器 ID（如 `#html-node-xxx`）的前缀，实现类似 Shadow DOM 的样式隔离效果。
  - **Style 节点特化**: 当 `generic_html` 节点的标签名为 `style` 时，系统会自动分发至 `StyleNode` 组件。该组件负责提取 CSS 文本并应用作用域处理，防止样式溢出到渲染区域之外。
  - **动画自动注入**: 具备"魔法注入"能力。如果 CSS 中定义了 `fadeIn` 动画但未显式绑定，渲染器会自动将其绑定到作用域根节点，提升 LLM 生成内容的展示效果。

- **裸 HTML 页面防御 (Bare HTML Defense)**:
  - 模型有时会输出不规范的裸 HTML 页面（如以 `<!DOCTYPE html>` 开头），导致渲染器解析异常。引擎内置 `wrapBareHtmlPage` 函数，自动检测并以围栏代码块包裹裸 HTML 页面，防止 UI 爆破。
  - 支持流式输出场景：在 `</html>` 闭合标签出现前即提前插入开启围栏，避免界面闪烁。

- **HTML 深度支持**: 将 HTML 标签视为一等公民，支持任意深度的 HTML 与 Markdown 混合嵌套，包括 `<details>`, `<article>` 等复杂的语义化标签。通过 `GenericHtmlNode` 实现结构化 HTML 标签的 AST 表示。`<video>` / `<audio>` / `<details>` 标签会自动拦截并分发至专门的 `VideoNode` / `AudioNode` / `DetailsNode` 组件。
- **LLM 思考块**: 原生支持 `<think>`、`<guguthink>` 等自定义标签，将其解析为结构化的 `LlmThinkNode`。
- **GitHub Alert 块**: 支持 `> [!NOTE]`、`> [!TIP]`、`> [!IMPORTANT]`、`> [!WARNING]`、`> [!CAUTION]` 语法，解析为 `AlertNode`。
- **VCP 协议深度支持与容错**: 支持标准 `<<<[TOOL_REQUEST]>>>` 工具调用格式、VCP 角色分割 (`vcp_role`)、本轮工具调用摘要 (`vcp_role` + `variant: "tool_summary"`) 和日记容器 (`vcp_daily_note`) 解析。
  - **VSearch 正文引用**：默认 V2 渲染器从同一段回答读取 `[cite: 1] 标题: URL` 等来源行，将对应的正文标记渲染为 `[1]` 链接，来源行继续展示。只绑定 HTTP(S) 地址，缺失或冲突的编号保留原样。流式生成在来源行结束或回答完成后补上链接，思考块两侧的正文共享来源定义。原始聊天正文继续用于保存和模型上下文。
  - **坏块恢复与防吞噬 (KI-007)**: 引入 `vcpBlockBoundary.ts` 与 `vcpFenceRecovery.ts` 边界判定算法。当检测到未闭合或损坏的 VCP 请求块时，遇到下一个起始标记会自动丢弃并恢复，防止残损块误吞噬后续合法调用块或导致同类标记错误合并。渲染侧跳过单行行内代码中引用的请求起始标记，保持标准参数中的协议示例与原始请求完整；该规则同时适用于普通模式与模糊模式。
  - **JEV 自然语言工具调用识别**: 针对不含 `tool_name` 但以 `JEV` 前缀键携带自然语言指令的工具调用模式，解析器在词法层自动识别 `JEV` 作为工具名展示，并将自然语言指令原样保存在参数对象中，不执行破坏性二次解析。
  - **图片加载失败占位与资源名提示**: `ImageNode` 增强了对外部或智能体协议图片加载失败的防御。提供独立的错误占位卡片，展示失败提示并截断安全显示原始资源名称/链接，避免破坏排版流。Markdown 图片节点与 HTML 智能体资产占位共用 CSS 紫黑棋盘格背景，文字使用主题色衬底保持可读性。

### 3.3 样式系统与隔离机制 (Styling & Isolation)

渲染引擎具备双层的样式处理能力：一层用于用户个性化排版定制，另一层用于生成内容的安全性隔离。

#### 3.3.1 动态 Markdown 样式 (User-defined Styling)

允许用户对标准 Markdown 元素的视觉表现进行深度定制。

- **配置中心**: `stores/store.ts` 中的 `richTextStyleOptions` 存储了所有基础元素（如 `paragraph`, `h1`, `strong`, `quote`, `alert`）的自定义样式配置。
- **CSS 变量注入**: `RichTextRenderer` 将样式配置映射为 CSS 自定义属性（如 `--md-strong-color`），通过根元素的 `:style` 绑定注入。
- **分层合并策略**: `utils/styleUtils.ts` 支持全局样式与 Agent/User 个性化样式的分层合并。覆盖配置中已启用的分类会优先级最高，未启用的则回退到全局设置。
- **所见即所得**: `MarkdownStyleEditor` 提供图形化界面，修改会通过 Pinia 实时响应，无需重渲染即可观察效果。

#### 3.3.2 生成内容的主题变量别名

`RichTextRenderer.vue` 在 `.rich-text-renderer` 根容器上提供常见 CSS 变量别名，供 AST 与纯 Markdown 模式中的 HTML 内容继承。别名引用应用主题变量，随明暗模式、主题色和背景外观变化；正文可在自己的元素上定义同名变量覆盖默认值。

| 常见别名                                                                                         | 应用主题变量                                                                                   |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `--primary-text`、`--text-primary`、`--text-color-primary`、`--color-text`                       | `--text-color`                                                                                 |
| `--secondary-text`、`--text-secondary`、`--text-color-secondary`、`--text-muted`、`--muted-text` | `--text-color-light`                                                                           |
| `--primary-bg`、`--bg-primary`、`--background-color`                                             | `--bg-color`                                                                                   |
| `--secondary-bg`、`--bg-secondary`、`--surface-color`                                            | `--container-bg`                                                                               |
| `--tertiary-bg`、`--bg-tertiary`                                                                 | `--card-bg`                                                                                    |
| `--color-border`                                                                                 | `--border-color`                                                                               |
| `--border-light`                                                                                 | `--border-color-light`                                                                         |
| `--accent-color`、`--color-primary`                                                              | `--primary-color`                                                                              |
| `--color-success`、`--color-warning`、`--color-danger`、`--color-error`、`--color-info`          | 对应的 `--success-color`、`--warning-color`、`--danger-color`、`--error-color`、`--info-color` |

#### 3.3.3 内容样式隔离 (Content Style Isolation)

针对 LLM 在 HTML 块中生成的 `<style>` 标签，引擎实现了自动的作用域隔离机制。

- **自动加缀 (Scoping)**: 核心逻辑位于 `utils/cssUtils.ts`。引擎会解析 CSS 文本，并自动为每个选择器添加基于容器 ID（如 `#html-node-xxx`）的作用域前缀。
- **隔离边界**:
  - **HtmlBlockNode**: 样式作用域限制在当前 HTML 容器内部。
  - **StyleNode**: 样式作用域通过"相邻兄弟选择器"（`#anchor ~ *`）限制在样式节点之后的内容。
- **动画注入魔法**: 针对 LLM 经常"忘记绑定动画"的问题，如果检测到 CSS 中定义了 `fadeIn` 动画但未引用，引擎会自动将其绑定到作用域根节点，确保内容优雅展现。

### 3.4 Patch 系统与更新节流

视图更新完全由 Patch 指令驱动，确保了最小化的 DOM 操作。

| 操作 (Op)                | 描述                   | 场景              |
| :----------------------- | :--------------------- | :---------------- |
| `text-append`            | 向文本节点追加内容     | 打字机效果        |
| `replace-node`           | 替换整个节点           | 节点状态/类型变更 |
| `insert-after`           | 在指定节点后插入新节点 | 新段落/块生成     |
| `insert-before`          | 在指定节点前插入新节点 | 节点前置插入      |
| `remove-node`            | 删除节点               | 待定区重组        |
| `set-prop`               | 更新节点属性           | 属性变化          |
| `replace-children-range` | 替换子节点范围         | 批量子节点更新    |
| `replace-root`           | 替换根节点             | 初始化或全量重置  |

- **更新节流 (Throttling)**: `useMarkdownAst` 当前主要使用 `requestAnimationFrame` 循环检查队列，并按 `throttleMs` 控制 flush 间隔。它会将短时间内密集的 Patch 指令合并，并与浏览器渲染周期同步批量应用。节流时间 `throttleMs` 是可配置的（默认 80ms），可以通过 `throttleEnabled` 开关控制。
- **流式平滑化 (Stream Smoothing)**: `core/StreamController.ts` 通过内部缓冲区平滑 Token 的发射节奏，避免因网络包大小不一导致的视觉卡顿。支持自动加速（当积压过多时）和紧急冲刷（超过阈值时立即显示）。VCP 协议相关 chunk（角色围栏、工具请求、调用结果汇总、本轮工具调用摘要）会绕过平滑并立即输出，以保证解析边界完整。通过 `smoothingEnabled` 控制。
- **批量处理**: Patch 队列会合并连续的、针对同一节点的 `text-append` 操作，将多次小更新合并为一次大更新，进一步提升效率。
- **队列溢出保护**: 当队列长度超过 `MAX_QUEUE_SIZE`（当前为 1000）时，立即执行刷新以避免队列无限堆积。

### 3.5 智能体资产解析 (Agent Asset Resolution)

为了支持智能体生成的动态资源（如图片、图表、临时文件），引擎引入了资产解析钩子：

- **解析钩子**: `RichTextRenderer` 接受一个可选的 `resolveAsset` 函数。聊天正文另传 `resources`，由消息所属会话提供异步 `image` 与 `open`。Markdown、V2 HTML 节点和 V1／纯模式的 HTML 片段均保留本地链接目标，在点击时交给聊天处理。图片嵌在链接中时优先响应外层链接。`asset:` 与 `asset.localhost` 是宿主资源，外链委托会拦下它们。交互式 HTML iframe 只安装外链处理器。
- **协议转换**: 该钩子负责将内容中的自定义协议（如 `agent-asset://`）或相对路径转换为当前环境可用的真实 URL。
- **分层处理 (Lazy Resolution)**:
  - **预处理阶段**: 仅处理 `file://` 等可能干扰解析或必须全局替换的协议。
  - **节点渲染阶段**: `agent-asset://` 等协议留给具体节点组件（如 `ImageNode`、`VideoNode`、`AudioNode`、`GenericHtmlNode`）处理。这些组件通过注入的 `resolveAsset` 钩子或 `currentAgent` 上下文，在运行时动态解析真实 URL。
  - **优势**: 避免了 Markdown 解析器对转换后的长本地路径（包含 `%` 等字符）进行二次编码，导致 Tauri 无法识别。
- **缺失图片**: 未解析的单个 `agent-asset://` URL 保留原值，由图片节点展示失败状态；Markdown 图片与 HTML 图片预处理、AST HTML 图片节点共用带文件名的占位。占位保留原始 URL 供悬停查看，HTML 图片沿用尺寸、内联布局样式、class 与 id，并支持重复预处理。
- **HTML 预览**: 在 `HtmlInteractiveViewer` 的沙箱中，内容在注入前会经过资产解析，确保预览中的所有外部资源引用都能正确加载。
- **测试页数据来源**: `RichTextRendererTester` 直接通过 `agent-manager` 与 `user-profile-manager` 的 Pinia Store 获取并初始化测试角色数据，并直接调用 `agent-manager` 的资产解析工具；不再经由 `llm-chat` Registry 或兼容重导出读取。侧边栏只接收父测试页传入的响应式列表，保证角色选择与资产解析使用同一份领域状态。

### 3.6 CDN 资源本地化

为了支持离线环境和提升 HTML 预览的加载速度，引擎提供了 CDN 资源本地化功能：

- **实现**: `utils/cdnLocalizer.ts` 自动检测 HTML 内容中的 CDN 链接（支持 jsdelivr、cdnjs、unpkg、bootcdn 等主流 CDN），并替换为本地 `public/libs/` 下的对应资源。
- **支持的库**: d3、mermaid、echarts、three.js、chart.js、anime.js、gsap、p5.js。
- **控制**: 通过 `enableCdnLocalizer` prop 控制是否启用，默认开启。

### 3.7 渲染性能优化

- **消息级 `content-visibility: auto`**: 长消息列表的主要跳过渲染逻辑目前位于 `llm-chat/components/message/MessageList.vue`，对整条消息应用 `content-visibility: auto` 并保持最后一条消息可见，以稳定底部滚动。renderer 内部的块级 `content-visibility` 曾经试验过，但当前 CSS 被注释关闭，避免单条消息内部高度估算导致滚动跳动。
- **节点进入动画**: 新增节点支持淡入（fade-in-up）动画效果。
  - **立即显示策略**: 在 `AstNodeRenderer.tsx` 中定义了 `NO_ANIMATION_NODE_TYPES` 集合。对于思考块、代码块、Mermaid、VCP 工具、HTML 块和图片，动画会被自动禁用。这是因为这些节点通常具有动态填充内容或复杂的初始化逻辑，立即显示能提供更好的实时反馈。
- **Mermaid 流式排版**: pending 正文按 300ms 窗口提交最新值，仅末尾未完成行变化时跳过排版，等待期间保留最后成功 SVG。转入稳定态时，若已显示的图表源码与主题仍然匹配，沿用原 SVG 并测量最终高度。新增图表内容、手动切换、截图和已激活图表的主题变化立即提交，卸载取消排队任务。离屏静态图表恢复继续保留高度，接近视口时使用当前主题重建。
- **图片列表提取节流**: `RichTextRenderer` 通过 WeakMap 子树索引提取 AST 图片链接（`utils/astImageIndex.ts`），未变分支按不可变节点引用复用；保留图片顺序、重复项与十万节点访问上限，部分遍历结果跳过缓存写入。流式阶段使用 1000ms 节流更新 `imageList`，卸载清理索引。该列表通过上下文共享给所有 `ImageNode`，使其能支持全局图片预览（Viewer）的幻灯片切换。
- **代码块延迟初始化 (Lazy Code Block Init)**: 代码块展示固定使用 CodeMirror，并通过 `IntersectionObserver` 延迟初始化，仅在代码块进入视口时才创建编辑器实例。在编辑器初始化前渲染轻量级 **PreCodeNode** 预览组件（`components/nodes/code-block/PreCodeNode.vue`）。通过 `debugPreFallback` 调试开关可强制保持预览状态。
- **HTML 流式预览刷新**: `HtmlInteractiveViewer` 首轮立即尝试更新，持续输入按一秒间隔刷新，并在输入暂停后提交窗口内的最新值。`immediate` 同步提交并取消排队刷新，组件卸载清除定时器与待处理内容。若围栏闭合仅消耗完整 HTML 或 SVG 末尾的一个换行，保留 iframe 内的文档、动画与表单状态。源码确有变化时继续导航 iframe。
- **HTML 预览冻结**: `RichTextRenderer` 通过 `shouldFreeze` prop 将冻结策略传给 HTML 预览节点；消息深度阈值由调用方（如 `MessageContent.vue`）根据聊天设置计算。弹窗打开时会冻结内嵌预览，避免同一 HTML 同时运行两份。
- **流式平滑化 (Stream Smoothing)**: `core/StreamController.ts` 通过内部缓冲区平滑 Token 的发射节奏，避免因网络包大小不一导致的视觉卡顿。支持自动加速（当积压过多时）和紧急冲刷（超过 1000 字符阈值时立即显示）。包含 VCP 结构标记的 chunk 会绕过平滑直接同步输出。通过 `smoothingEnabled` 控制。
- **内存管理 (Memory Management)**: 引擎实现了全套组件卸载清理机制。`useMarkdownAst` 提供 `dispose` 方法主动释放 AST 和节点索引；`StreamProcessorV2` 在销毁时停止异步解析；各节点组件（ImageNode、HtmlInteractiveViewer、MermaidNode、CodeBlockNode 等）在卸载时取消进行中的异步请求、移除事件监听和释放 blob URL，有效防止长会话切换时的内存泄漏。
- **渲染安全护栏 (Safety Guard)**: 针对极端流式场景（如超大 buffer、边界长期停滞或 AST 节点数异常），引擎内置安全护栏机制。触发后会追加降级提示并停止后续 patch，`useMarkdownAst` 也会清空待处理队列。通过 `safetyGuardEnabled` 控制。

### 3.8 交互式测试与调试工具 (Tester)

引擎内置了一个功能强大的测试工具 `RichTextRendererTester.vue`，用于开发调试和性能验证。

- **流式模拟系统**:
  - **Token 级模拟**: 基于 `Tokenizer` 实现真实的 Token 流式输出模拟。
  - **节奏控制**: 支持自定义输出速度（Tokens/s）、首包延迟（Initial Delay）。
  - **波动模式 (Fluctuation)**: 模拟真实网络环境下的发包抖动，支持延迟波动和单次 Token 数量波动。
- **可视化状态监控**:
  - **稳定区/待定区染色**: 可视化显示 AST 节点的 `stable` 和 `pending` 状态。
  - **实时统计**: 显示已渲染 Token 数、实时速度、总字符数和渲染耗时。
  - **元数据模拟**: 模拟 LLM 响应元数据（如 `firstTokenTime`, `tokensPerSecond`），验证 UI 计时逻辑。
- **对比与回归测试**:
  - **多维度对比**: 支持 Markdown 原文、渲染后的 HTML、规范化后的纯文本之间的对比。
  - **一键复制**: 提供详细的测试报告复制功能，包含测试配置、样式配置、原文与结果对比，便于问题复现。
- **调试辅助**:
  - **实时 AST 查看器**: 集成 `AstViewer`，以树状结构实时展示当前的 AST 状态。
  - **正则实时预览**: 支持实时编辑和应用 `ChatRegexRule`，观察其对渲染结果的影响。
  - **PreCodeNode 调试**: 通过 `debugPreFallback` 开关可强制代码块保持预览状态，方便样式调试。

### 带时间戳的 VCP 工具返回批次

`RichTextRenderer` 的换行规范化、展示正则、裸 HTML 包裹与资产替换仅处理批次外文本，批次原文保持逐字一致。Tokenizer 在 Markdown/HTML 解析前识别 `VCP_TOOL_BATCH_START/END`，通过共享工具 `src/utils/vcpToolBatch.ts` 按原始时间戳精确匹配边界，兼容 `Z` 及正负时区偏移。扫描时跳过工具请求块及已闭合的单行行内代码，正文引用的批次标记保留在所属内容中；独立批次保持高于 Markdown 代码围栏的识别优先级。批次整体转换为 `vcp_role` 的 `tool_batch` 变体，正文作为 `batchContent` 保留，内部角色、请求和其他时间戳标记保持字面量。闭合批次若完整由旧结果框与摘要组成，展示侧投影为现有工具结果卡片和去重摘要，返回值仍通过文本插值显示；其他正文及未完成批次使用纯文本展示，收起首尾协议留白。仅包含一个闭合批次的 USER 外壳合并到批次容器，混合内容保留角色边界。外层角色闭合扫描跳过完整批次，缺少对应结束时持续隔离并显示未完成状态。

含批次的流式文档保持整体待定解析，避免正文内的空行、代码围栏和残缺 HTML 影响稳定区切分。完整闭合后恢复外层解析；旧历史沿用已有结果气泡与摘要展示。协议来源及执行侧隔离见 [工具返回批次](../tool-calling/ARCHITECTURE.md#426-服务端工具返回批次)。

### 3.9 Markdown 规范差异报告

段落内单次回车显示为可见换行，是已确认的产品约定。同输入库对照需启用相同换行策略，并将官方默认输出差异与产品契约分别统计。末尾回车是否显示尾部空白行单独待确认。

V2 的围栏分词与流式边界检测共用字符种类/长度匹配规则；列表换行携带后续缩进以保留跨段归属；引用定义保存在当前文档的解析上下文。含引用定义或跨空行列表的消息在流式阶段暂保留完整文档上下文，其他消息沿用稳定区/待定区路径。普通 Markdown 实体只在文本分词时解码，代码与转义字面量保持原值。

开发侧运行 `bun run rich-text:commonmark`，使用随仓库固定的 CommonMark 0.31.2 官方用例，对照 `CustomParser.parse()` 的静态 AST 语义。报告按章节区分语义一致、差异、解析异常、超时和适配器待支持项，默认输出至 `.tmp/rich-text-commonmark/`，包含原始输入、官方 HTML 与首个差异路径。

实现与行为测试位于 `scripts/rich-text/`；解析使用独立 Worker 进行超时隔离，脚本类型检查入口为 `bun run rich-text:check`。比较边界、首轮结果与后续库对照、性能和流式一致性待办见 [Markdown 兼容性与性能待办](docs/Plan/markdown-conformance-and-performance.md)。

## 4. 目录结构说明

```
src/tools/rich-text-renderer/
├── components/                   # 视图层组件
│   ├── nodes/                    # 具体 AST 节点的 Vue 组件实现
│   │   ├── ActionButtonNode.vue  # 可交互按钮节点
│   │   ├── SvarNode.vue          # 会话变量徽章（<svar> 标签）
│   │   ├── AlertNode.vue         # GitHub 风格警告块
│   │   ├── AudioNode.vue         # 音频节点（AudioPlayer 集成）
│   │   ├── BlockquoteNode.vue    # 引用块
│   │   ├── CodeBlockNode.vue     # 代码块（CodeMirror + HTML 沙箱 + 延迟初始化）
│   │   ├── DetailsNode.vue       # 折叠面板（拦截 <details>，支持 variant/tone/max-height）
│   │   ├── EmNode.vue            # 斜体
│   │   ├── GenericHtmlNode.vue   # 通用 HTML 标签（SVG/安全过滤/视频音频拦截）
│   │   ├── StyleNode.vue         # 样式节点（支持 CSS 作用域隔离）
│   │   ├── HardBreakNode.vue     # 硬换行
│   │   ├── HeadingNode.vue       # 标题
│   │   ├── HrNode.vue            # 水平线
│   │   ├── HtmlBlockNode.vue     # HTML 块级节点
│   │   ├── HtmlInlineNode.vue    # HTML 内联节点
│   │   ├── ImageNode.vue         # 图片
│   │   ├── InlineCodeNode.vue    # 行内代码
│   │   ├── LinkNode.vue          # 链接
│   │   ├── ListItemNode.vue      # 列表项
│   │   ├── ListNode.vue          # 列表
│   │   ├── LlmThinkNode.vue     # LLM 思考块
│   │   ├── MermaidNode.vue       # Mermaid 图表
│   │   ├── ParagraphNode.vue     # 段落
│   │   ├── QuoteNode.vue         # 内联引号
│   │   ├── StrikethroughNode.vue # 删除线
│   │   ├── StrongNode.vue        # 粗体
│   │   ├── TableCellNode.vue     # 表格单元格
│   │   ├── TableNode.vue         # 表格
│   │   ├── TableRowNode.vue      # 表格行
│   │   ├── TextNode.vue          # 纯文本
│   │   ├── VcpDailyNoteNode.vue  # VCP 日记容器
│   │   ├── VcpRoleNode.vue       # VCP 角色分割容器 / 工具调用摘要
│   │   ├── VcpToolNode.vue       # VCP 工具调用
│   │   ├── VideoNode.vue         # 视频节点（VideoPlayer 集成）
│   │   └── code-block/           # 代码块子组件
│   │       ├── CodeBlockHeader.vue
│   │       ├── CodeMirrorSourceViewer.vue
│   │       └── PreCodeNode.vue   # 代码块轻量预览
│   ├── style-editor/             # 样式编辑器 UI
│   │   ├── MarkdownStyleEditor.vue
│   │   └── StyleItemEditor.vue
│   ├── tester/                   # 测试工具拆分组件
│   │   ├── TesterConfigSidebar.vue
│   │   └── TesterToolbar.vue
│   ├── ast-viewer/               # AST 可视化调试器
│   │   ├── AstViewer.vue
│   │   └── JsonTreeNode.vue
│   ├── AstNodeRenderer.tsx       # 核心递归渲染器
│   ├── HtmlInteractiveViewer.vue # HTML 沙箱交互查看器
│   ├── KatexRenderer.vue         # KaTeX 公式渲染组件
│   ├── LlmThinkRulesEditor.vue   # LLM 思考规则编辑器
│   ├── MermaidInteractiveViewer.vue # Mermaid 交互查看器
│   └── RichTextRendererTester.vue   # 交互式测试工具
├── composables/                  # 组合式函数
│   └── useMarkdownAst.ts         # AST 状态管理与 Patch 逻辑（含 dispose）
├── config/                       # 配置
│   └── presets.ts                # 测试预设注册表
├── core/                         # 核心处理器
│   ├── CustomParser.ts           # V2 自研解析器入口
│   ├── StreamController.ts       # 流式平滑化控制器
│   ├── StreamProcessor.ts        # V1 处理器（基于 markdown-it）
│   └── StreamProcessorV2.ts      # V2 处理器（基于 CustomParser，含 destroy）
├── parser/                       # V2 解析器模块
│   ├── block/                    # 块级元素解析逻辑
│   ├── inline/                   # 内联元素解析逻辑
│   ├── utils/                    # 解析器工具函数
│   ├── Tokenizer.ts              # 词法分析器（支持 VCP 嵌套转义）
│   ├── tokenizer.worker.ts       # 词法分析 Web Worker
│   ├── tokenizerService.ts       # Worker 调度服务
│   └── types.ts                  # 解析器内部类型
├── presets/                      # 测试预设内容文件
│   ├── basic.ts, code.ts, ...    # 20+ 个预设
│   └── ...
├── stores/                       # 状态管理
│   └── store.ts                  # 全局配置与样式状态（Pinia，单一 reactive 状态对象）
├── utils/                        # 工具函数
│   ├── cdnLocalizer.ts           # CDN 资源本地化
│   ├── cssUtils.ts               # CSS 作用域处理与隔离工具
│   └── styleUtils.ts             # 样式合并工具
├── docs/                         # 设计文档
├── richTextRenderer.registry.ts  # 工具注册文件
├── RichTextRenderer.vue          # 统一入口组件（含 wrapBareHtmlPage 裸页防御）
└── types.ts                      # 核心类型定义（AST, Patch, Config）
```

## 5. 功能特性清单

本渲染器支持标准 Markdown 语法、GFM 扩展以及一系列专为 LLM 场景设计的增强功能。

### 5.1 标准与 GFM 语法

- **基础格式**: 段落、粗体、斜体、删除线、行内代码、链接、图片、水平线、硬换行。
- **块级元素**: 标题 (H1-H6)、无序列表、有序列表、引用块、代码块。
- **GFM 扩展**: 表格、GitHub 风格 Alert 警告块（`> [!NOTE]`、`> [!TIP]`、`> [!IMPORTANT]`、`> [!WARNING]`、`> [!CAUTION]`）。
- **内联引号**: 支持将被引号括起来的内容（如 `"Hello"` 或 `"你好"`）解析为结构化的 `QuoteNode`。

### 5.2 扩展功能

- **数学公式**: 支持 KaTeX 语法的块级 (`$$...$$`) 和内联 (`$...$`) 公式渲染，以及 MathJax 语法的块级 (`\[...\]`) 和内联 (`\(...\)`) 公式渲染。通过专用的 `KatexRenderer` 组件和 `katex_inline`/`katex_block` AST 节点实现。
- **图表绘制**: 支持 Mermaid 语法。其渲染组件 `MermaidNode` 提供了丰富的交互功能，包括**缩放、下载为 SVG/PNG、复制图片到剪贴板、在悬浮窗中进行高级交互（含分屏源码视图）、复制源码、Mermaid 代码自动修复**以及优雅的加载和错误状态处理。
- **HTML 原生支持**:
  - 支持块级、内联及 `<details>`, `<article>` 等语义化 HTML 标签与 Markdown 的深度混合排版。
  - 通过 `GenericHtmlNode` 实现结构化 HTML 标签的 AST 表示，支持任意深度嵌套。
  - **SVG 原生渲染**: SVG 相关标签（`<svg>`, `<circle>`, `<path>` 等）直接渲染为原生 SVG 元素，保持结构合法性。
  - **视频与音频原生支持**:
    - **视频节点 (`VideoNode`)**: 当 HTML `<video>` 标签被解析时，自动拦截并分发至 `VideoNode` 组件，集成项目通用 `VideoPlayer` 提供全功能播放体验（倍速、画中画、截图、快捷键控制）。支持从子节点 `<source>` 元素提取 `src`。
    - **音频节点 (`AudioNode`)**: 当 HTML `<audio>` 标签被解析时，自动拦截并分发至 `AudioNode` 组件，集成项目通用 `AudioPlayer` 提供精美的可视化播放界面（支持 `full`/`compact`/`minimal` 布局模式）。
    - **隐形音频兜底**: 对于"隐形"音频元素（无 `controls` 属性或 `display: none`），自动生成一套精美的可视化播放控制器。
    - **音量联动**: 音频音量会自动根据全局设置（`globalMediaVolume`）和智能体私有设置（`defaultMediaVolume`）进行加权计算。
  - **危险标签黑名单**: `script`, `iframe`, `object` 等危险标签默认被拦截并降级为 `<span>`，可通过 `allowDangerousHtml` 配置绕过。
  - **裸 HTML 页面防御**: 引擎内置 `wrapBareHtmlPage` 函数，自动检测模型不规范输出的裸 HTML 页面（以 `<!DOCTYPE html>` 开头）并以围栏代码块包裹，防止 UI 爆破。支持流式场景下提前插入围栏。
  - **样式隔离保障**: 即使在非沙箱模式下，通过 `StyleNode` 和 `cssUtils` 也能确保内联样式仅作用于当前 HTML 块及其后续兄弟节点，不会破坏主应用布局。
  - **嵌入式单页应用 (SPA) 渲染**: `html` 代码块作为功能完备的沙箱环境（`HtmlInteractiveViewer`），可以直接渲染和运行包含 JavaScript 的复杂单页应用，并支持在悬浮窗中进行完整交互。
  - **预览文件下载**：点击预览内的导出按钮后，宿主检查文件并显示带文件名的保存链接，再次点击才开始下载。每次真实点击最多提交一个候选；待保存或待关闭的提示占用当前预览的下载入口。支持本页生成的 PNG、JPEG、GIF、WebP、UTF-8 TXT 和 JSON，单个文件上限 16 MiB。宿主核对扩展名、声明类型与内容，并尝试解码图片或解析 JSON。
  - **在浏览器中打开**：桌面端把独立预览写入应用共享临时目录，由系统的 HTML 关联应用打开；浏览器环境在新标签页中打开。独立页面保留主题、资源策略和下载检查，内置 CDN 脚本按需随页携带。
  - **性能冻结 (Freeze) 策略**: HTML 预览节点接收 `shouldFreeze` 控制是否运行 iframe。聊天场景中该值由 `MessageContent.vue` 根据消息深度和用户设置计算；弹窗打开时内嵌预览会冻结，避免同一内容同时运行两份。
- **折叠面板增强 (`<details>`)**:
  - 普通 `<details>` 使用 `DetailsNode` 的统一面板。若 `<details>` 或首个 `<summary>` 有非空 `class` / `style`，则按作者布局渲染，保留类名、清理后的样式、`title` 和 `aria-label`，省去面板、额外箭头与复制按钮。显式选择有效面板变体或色调、启用紧凑模式或指定最大高度时优先使用增强面板；`data-variant="native"` 可强制使用原生布局。两种布局共用正文延迟挂载、嵌套状态和宿主回收恢复。
  - 由于 `<details>` 不在解析器的 Raw Mode 名单内，**内部可正常嵌套 Markdown 代码块（` ``` `）、表格、再一个 `<details>` 等任意内容**，是包裹「带代码块的 README 片段」的理想容器（避免与外层 ` ``` ` 围栏冲突）。
  - `<summary>` 子节点会被自动识别为标题区，其余子节点作为正文区。标题区支持 Markdown 内联格式（粗体、行内代码、斜体等）的递归渲染。
  - 通过 HTML 属性进行参数化定制：

    | 属性              | 取值                                                  | 默认      | 说明                                                                           |
    | ----------------- | ----------------------------------------------------- | --------- | ------------------------------------------------------------------------------ |
    | `open`            | 原生 boolean                                          | 否        | HTML 标准属性，存在即默认展开                                                  |
    | `data-variant`    | `default` / `card` / `ghost` / `native`               | 自动      | 视觉变体                                                                       |
    | `data-tone`       | `neutral` / `info` / `success` / `warning` / `danger` | `neutral` | 强调色调（与 GitHub Alert 体系对齐）                                           |
    | `data-max-height` | 数字（px）或 CSS 长度                                 | 无        | 内容区最大高度，超出启用纵向滚动                                               |
    | `data-summary`    | 字符串                                                | 无        | 当 `<summary>` 标签缺失时的兜底标题                                            |
    | `data-dense`      | boolean                                               | false     | 紧凑内边距                                                                     |
    | `data-no-copy`    | boolean                                               | false     | 隐藏右上角复制按钮（默认显示）                                                 |
    | `style`           | 原生                                                  | 无        | 容器内联样式，自动安全清理（拦截 `position: fixed/sticky`、过大 `z-index` 等） |

  - 复制按钮读取正文的 `innerText`，包含尚未展开的嵌套正文。读取时只临时展开关闭的面板，并让浏览器跳过布局的正文参与排版，读完恢复。已显示的正文保留当前布局，避免高度短暂回退到占位值，带动消息列表滚动。

- **CDN 资源本地化**: 自动将 HTML 预览中的 CDN 链接替换为本地资源，支持 d3、mermaid、echarts、three.js、chart.js 等 8 种常见库。
- **外部工具调用 (VCP Support)**:
  - 标准 `<<<[TOOL_REQUEST]>>> ... <<<[END_TOOL_REQUEST]>>>` 创建工具节点；独立 `TOOL_REQUEST_ESCAPE` 标记作为普通文本展示。
  - 支持 `maid:「始」...「末」` 等结构化参数定界符的精准解析（冒号后允许可选空格），以及参数值保护（`「始ESCAPE」...「末ESCAPE」` / `「始exp」...「末exp」`，围栏内协议字符保留在参数内，不触发块边界恢复）。ESCAPE 参数在完整提取后还原其中的转义字面量，`exp` 参数保留原值；原始请求文本保持一致。
  - 提供专用的 `VcpToolNode` 渲染，折叠行显示工具名和执行状态，可直接复制原始报文。展开后沿左侧细线显示参数和结果。短操作名显示在标题；`ServerPowerShellExecutor` 的 `command` 及其他工具的长命令、多行脚本在展开区以等宽文本显示，保留换行与缩进。
  - **执行结果集成**: 支持解析和展示工具调用的返回结果（`isResult`），包括执行状态（SUCCESS/ERROR）和结果报文的结构化预览。
  - **工具摘要渲染**: 支持 `[本轮工具调用摘要:] ... [本轮工具调用摘要结束]`，解析为 `vcp_role` 的 `tool_summary` 变体，并在 `VcpRoleNode` 中并列显示工具名与状态文字。若同一工具与状态已在执行结果详情中出现，摘要项会被过滤，避免重复展示。
  - **VCP 角色分割**: 支持 `vcp_role`（user/assistant/system 角色容器，含 `tool_summary` 变体）和 `vcp_daily_note`（日记容器）的结构化渲染。
- **LLM 思考过程**:
  - 原生支持可配置的 XML 风格标签（如 `<think>`, `<guguthink>`）。
  - 闭合标签除精确匹配外，还会通过 `isFuzzyMatchCloseTag` 对分隔符、常见 think/thinking/thought 词根偏移和有限编辑距离进行归一化匹配；V1/V2 流式边界检测与块解析共用该判定，减少模型手抖导致正文被持续吞入思考块。
  - 模糊闭合导致 `isThinking` 从 `true` 变为 `false` 时，即使内容指纹未变化也会触发节点替换，确保计时与流式状态及时停止。
  - 渲染为可折叠、可交互的思考块，并支持流式动画效果。
  - 通过 `LlmThinkRulesEditor` 组件提供规则的图形化编辑。
  - **可交互按钮**: 支持 LLM 输出 `<button>` 标签来创建可交互的按钮（`ActionButtonNode`）。这些按钮可以执行前端预定义的安全操作（如 `发送消息`、`插入内容到输入框`、`复制`），并支持通过 `style` 属性自定义外观（经过安全过滤），通过严格的白名单机制保证安全性。
- **会话变量徽章 (`<svar>`)**: 原生支持 `<svar>` 标签，渲染为可交互的变量变更徽章（`SvarNode`），支持展示变量路径、操作符、新旧值变更，以及 tooltip 详情。
- **正则规则预处理**: 支持在渲染前对内容应用聊天正则规则（`regexRules`），实现内容的自动替换和转换，流式和静态模式均支持。

### 5.3 核心交互与渲染特性

- **流式渲染与更新节流**: 文本以打字机效果输出，并通过 AST 更新节流机制（默认 80ms）减少高频 patch 刷新。当前实现主要依赖 `requestAnimationFrame` 调度 flush，并在解析器忙碌时只保留最新 buffer 等待下一轮处理。
- **流式平滑化**: `StreamController` 通过内部缓冲区平滑 Token 发射节奏，避免网络抖动带来的视觉卡顿。支持自动加速和紧急冲刷；VCP 协议标记会绕过平滑同步输出，避免工具块和角色块被拆分后造成临时误解析。
- **渲染动画**: 新增了节点淡入（fade-in-up）动画效果。对于需要立即显示以填充内容的动态节点（如思考块、代码块、图表、VCP 工具、HTML 块、图片等），动画会被自动禁用。
- **代码高亮与应用沙箱**: 代码块展示固定使用 **CodeMirror**，支持懒初始化、主题、流式内容更新、折叠、行号、换行和字号调整。对于 `html` 代码块，支持 **Seamless (无边框)** 渲染。通过 `IntersectionObserver` 实现代码块延迟初始化，进入视口前渲染轻量级 `PreCodeNode` 预览。
- **列表层渲染优化**: 长消息列表由 `MessageList.vue` 的消息级 `content-visibility: auto` 跳过屏外布局，`useMessageHeights` 结合 Pretext 普通段落估高与整行实测缓存管理占位。`MessageContent` 提供宏处理后的正文与有效样式，复杂富文本使用实际渲染测量。renderer 内部保留块级 class 标记，块级 `content-visibility` 保持关闭。
- **动态样式系统**: 提供图形化界面，允许用户实时自定义所有 Markdown 元素的 CSS 样式，支持全局/Agent/User 三级样式合并。
- **稳定区/待定区策略**: 智能分离已完成和未完成的语法，确保流式输出的稳定性和正确性。
- **内存管理**: 全套组件卸载清理机制，防止长会话切换或频繁切换对话时的内存泄漏。

### 5.4 AST 节点类型一览

**内联节点：**

| 类型               | 说明                    |
| ------------------ | ----------------------- |
| `text`             | 纯文本                  |
| `strong`           | 粗体                    |
| `em`               | 斜体                    |
| `strikethrough`    | 删除线                  |
| `quote`            | 内联引号                |
| `inline_code`      | 行内代码                |
| `katex_inline`     | KaTeX 行内公式          |
| `link`             | 链接                    |
| `image`            | 图片                    |
| `video`            | 视频                    |
| `audio`            | 音频                    |
| `hard_break`       | 硬换行                  |
| `html_inline`      | HTML 内联标签（原始）   |
| `generic_html`     | 结构化 HTML 标签        |
| `action_button`    | 可交互按钮              |
| `session_variable` | 会话变量徽章 (`<svar>`) |

**块级节点：**

| 类型                                 | 说明                        |
| ------------------------------------ | --------------------------- |
| `paragraph`                          | 段落                        |
| `heading`                            | 标题 (H1-H6)                |
| `code_block`                         | 代码块                      |
| `mermaid`                            | Mermaid 图表                |
| `llm_think`                          | LLM 思考块                  |
| `list`                               | 列表                        |
| `list_item`                          | 列表项                      |
| `blockquote`                         | 引用块                      |
| `alert`                              | GitHub 风格警告块           |
| `hr`                                 | 水平线                      |
| `html_block`                         | HTML 块级标签（原始）       |
| `table` / `table_row` / `table_cell` | 表格                        |
| `katex_block`                        | KaTeX 块级公式              |
| `vcp_tool`                           | VCP 工具调用                |
| `vcp_role`                           | VCP 角色分割容器 / 工具摘要 |
| `vcp_daily_note`                     | VCP 日记容器（旧版）        |

## 6. RichTextRenderer Props 参考

| Prop                       | 类型                           | 默认值             | 说明                                   |
| -------------------------- | ------------------------------ | ------------------ | -------------------------------------- |
| `content`                  | `string`                       | —                  | 静态内容                               |
| `streamSource`             | `StreamSource`                 | —                  | 流式数据源                             |
| `version`                  | `RendererVersion`              | `V2_CUSTOM_PARSER` | 渲染器版本                             |
| `llmThinkRules`            | `LlmThinkRule[]`               | 默认 think 规则    | LLM 思考标签规则                       |
| `styleOptions`             | `RichTextRendererStyleOptions` | `{}`               | 动态样式配置                           |
| `generationMeta`           | `any`                          | —                  | 生成元数据                             |
| `isStreaming`              | `boolean`                      | `false`            | 是否处于流式传输中                     |
| `defaultRenderHtml`        | `boolean`                      | `false`            | 是否默认渲染 HTML 代码块               |
| `seamlessMode`             | `boolean`                      | `false`            | HTML 预览无边框模式                    |
| `defaultCodeBlockExpanded` | `boolean`                      | `false`            | 代码块默认展开                         |
| `defaultToolCallCollapsed` | `boolean`                      | `false`            | 工具调用默认折叠                       |
| `toolDisplay`              | `ToolDisplayContext`           | —                  | 工具、记录和失败回执的展示偏好         |
| `disclosureScope`          | `string`                       | —                  | 消息内渲染区域的稳定标识               |
| `enableCdnLocalizer`       | `boolean`                      | `true`             | 是否启用 CDN 资源本地化                |
| `throttleMs`               | `number`                       | `80`               | AST 更新节流时间（ms）                 |
| `enableEnterAnimation`     | `boolean`                      | `true`             | 是否启用节点进入动画                   |
| `allowExternalScripts`     | `boolean`                      | `false`            | 是否允许加载外部脚本                   |
| `allowDangerousHtml`       | `boolean`                      | `false`            | 是否允许渲染危险 HTML 标签             |
| `regexRules`               | `ChatRegexRule[]`              | `[]`               | 正则规则                               |
| `resolveAsset`             | `(content: string) => string`  | —                  | 资产路径解析钩子                       |
| `shouldFreeze`             | `boolean`                      | `false`            | 是否冻结 HTML 预览                     |
| `showTokenCount`           | `boolean`                      | `false`            | 是否显示 Token 计数                    |
| `smoothingEnabled`         | `boolean`                      | `true`             | 是否启用流式平滑化（StreamController） |
| `throttleEnabled`          | `boolean`                      | `true`             | 是否启用 AST 更新节流                  |
| `verboseLogging`           | `boolean`                      | `false`            | 是否启用高级调试日志                   |
| `safetyGuardEnabled`       | `boolean`                      | `true`             | 是否启用渲染安全护栏                   |

## 7. 扩展性设计

### 7.1 添加新节点类型

1.  在 `types.ts` 中定义新的节点接口（继承 `BaseAstNode`），并将其加入 `AstNode` 联合类型。
2.  在 `parser/` 目录下创建或修改对应的解析逻辑，并将其集成到 `core/CustomParser.ts` 中。
3.  在 `components/AstNodeRenderer.tsx` 的 `componentMap` 中注册新的节点类型与 Vue 组件的映射。如需控制动画或渲染优化行为，同步更新 `NO_ANIMATION_NODE_TYPES` 和 `BLOCK_NODE_TYPES` 集合。
4.  在 `components/nodes/` 下实现具体的 Vue 组件。

### 7.2 依赖注入与上下文 (Dependency Injection)

引擎广泛使用 Vue 的 `provide/inject` 机制进行跨组件状态共享，核心 Context 定义在 `RICH_TEXT_CONTEXT_KEY` 中：

- **`images`**: 响应式的全局图片 URL 列表，用于 `ImageNode` 唤起全局预览。
- **`resolveAsset`**: 资产解析钩子函数。
- **`currentAgent`**: 当前智能体实例，用于解析 `agent-asset://` 协议。
- **`isStreaming`**: 全局流式状态，影响思考块的闭合行为和动画。
- **`showTokenCount`**: 是否在 UI 中显示 Token 统计信息。
- **`config`**: 包含 `seamlessMode`, `defaultRenderHtml`, `allowDangerousHtml` 等开关。

### 7.3 自定义样式

默认情况下，所有基础 Markdown 节点都已接入动态样式系统。如果新增的节点也需要支持自定义样式，只需：

1.  在 `types.ts` 的 `RichTextRendererStyleOptions` 接口中添加新的样式 key。
2.  在 `RichTextRenderer.vue` 的 `cssVariables` computed 中添加对应的 `addVars` 调用。
3.  在 `components/style-editor/MarkdownStyleEditor.vue` 中添加对应的 `StyleItemEditor` 编辑器实例。
4.  确保新的节点组件通过 CSS 变量引用样式（如 `color: var(--md-xxx-color)`）。

### 7.4 代码查看器生命周期

`CodeMirrorSourceViewer` 在代码块进入视口外扩 600px 区域时创建只读编辑器。完成态代码离开该区域 2 秒后销毁编辑器，回退到源码展示并保留高度；焦点和活动文本选区保护当前交互，流式代码继续更新。KeepAlive 停用时释放编辑器，恢复时重新创建。

源码预览与正式查看器共用字体栈和 1.4 倍行高。源码高亮保留配色，标题与强调标签沿用统一字重和正体，避免异步语言加载改变字形；查看器主题按模块共享。

回退期间只保存折叠区间、选区和内部滚动等标量状态；字体、换行、展开状态继续由上层 props 提供。正文变化后丢弃旧位置快照，延迟语言加载核对发起视图身份。编辑器展示期间卸载 `PreCodeNode`，避免隐藏的全文 / 行号副本常驻。HTML 预览的冻结策略独立维护。

### 7.5 长消息块级展示生命周期

聊天通过 `suspendOnDeactivate` 复用整消息和块级展示回收。完成态消息至少有 40 个顶层 AST 块时，`useRendererBlockMounting` 为现有原生根元素登记共享观察器，视口外扩 700px，离开 300ms 后以同标签、作用域和实测高度占位。末块保留，宽度及布局修订先恢复正文重测。短消息与流式消息沿用常规展示。

块级视口任务跟随实际展示状态 `displayActive`；整消息休眠后取消待执行的帧和回收任务，滚动事件等到正文重新激活后再恢复几何检查。

`AstNodeRenderer` 只在顶层启用块回收，以每块修订参与现有 VNode memo。AST 和解析器始终属于原渲染器。`useRendererViewState` 按暂停子树保存节点标量状态，整消息恢复时裁剪过期快照，离屏块在恢复时消费自身快照。

文本选择、正文焦点、查看器和截图保护完整展示；根 Range 边界随 fragment 重建重新锚定。可操作占位支持键盘恢复并转交焦点。iframe、媒体、Canvas 和原生表单等有内部状态的子树持续挂载。对照口径见 `docs/Plan/chat-dom-retention-investigation.md` 第 55 节。

### 7.6 公式更新调度

`KatexRenderer` 按节点 pending 状态合并 32ms 内的流式更新，节点稳定或父流结束时立即刷新。正文与展示模式相同则复用现有公式 DOM。KeepAlive 停用、卸载会清理待执行任务，恢复时显示最新内容；渲染选项和 MathML 输出沿用 KaTeX 原有行为。对照与实测见 `docs/Plan/markstream-vue-reference-study.md`。

### 7.7 异步布局协作

`provideRendererLayoutState` 在渲染器作用域内登记公式刷新与 Mermaid 排版任务。任务按所有者和节点关联，新请求替换旧请求，卸载释放登记。块回收跳过仍有任务的子树；整消息和聊天行高缓存保留有效实测值，待任务完成后重新测量。根元素内部属性 `data-render-pending` 用于外层观察，保持布局状态与流结束状态独立。

### 7.8 流式字符与围栏边界

`StreamTextBoundary` 位于显示节奏控制器内，在解析前保持 grapheme 和完整围栏行的原子性；末尾待确认字符随下个 chunk 或结束冲刷输出。围栏识别复用解析器的开闭契约，逐次扫描新增字符。大段回放保留直接输出路径；隐藏窗口采用定时器推进，恢复可见后回到 rAF，停止时清理全部调度。

Mermaid 的共享串行队列使用 8ms 批次预算；累计工作超出预算后，通过定时任务交还主线程，再检查请求是否仍有效。单张图表的同步排版仍由 Mermaid 完成，预算只切分连续任务。SVG 写入、缩放及展开后的补充高度测量合并到下一帧，后续由 ResizeObserver 校准，卸载时取消待执行测量。

### 7.9 Mermaid SVG 输出边界

`mermaidRuntime` 串行完成主题配置与排版后，在共享出口调用 `sanitizeMermaidSvg`，过期任务提前退出。清理器使用独立 DOMPurify 实例，保留安全 foreignObject 富文本、图形、本地资源引用与主题 CSS；额外解析样式以清理外部 CSS 资源和资源加载规则，并为新窗口链接设置安全 rel。两处展示入口共用清理后的 SVG，缺少有效 SVG 根时沿用组件错误路径。原生浅色与深色图表兼容性记录见 `docs/Plan/markstream-vue-reference-study.md`。

### 7.10 流式文字装饰特效

`streamEffect` 默认关闭，提供星屑轻盈、星屑华丽、几何碎片、花瓣轻舞、全息扫描和水墨晕染六种预设。`streamEffectStyles` 统一维护选项、资源配置及绘制编排，聊天设置与测试页复用同一份选项。聊天渲染设置通过 `buildRichTextRendererSettings` 统一透传，Agent 的「输出与显示」可单独选择样式、关闭或跟随全局，旧配置默认继承；按消息绑定的 Agent 解析，截图模式覆盖为关闭；富文本测试页提供「流式动效画廊」预设。

`useStreamStardust` 组合外部和内部流式状态、显示状态、节点动画总开关及系统减少动态效果偏好。`createStreamStardust` 仅观察生成期间的 DOM 文本增量，按短批次读取新增文本的 Range 几何，在独立透明 Canvas 上按当前预设绘制图形、轨迹与粒子。`streamTextTint` 同步为新增文字创建 CSS Custom Highlight 原生字形覆盖，使用主题主色或花瓣配色分段扫入，随后混合回各自的正文原色。目标色直接取文字宿主的计算颜色，避免高亮伪元素的 `currentColor` 继承影响淡出。正文继续由原有 AST 渲染，选择、复制、链接和 Markdown 数据保持原有路径。

- 每批最多保留 32 个待处理文本节点、读取 8 个可见行框；每次观察回调检查最多 128 条记录、128 个候选节点。
- 星屑轻盈／华丽的粒子上限分别为 96／160；几何碎片、花瓣、扫描和水墨分别为 84、64、72 和 48；轨迹最多 12 条。Markdown 正文、标题、列表及 HTML 正文参与；HTML 覆盖内联、块级、通用标签和纯 markdown-it 输出。代码、表格及图形控件沿用原有展示，脚本、样式和表单等控件文本跳过。
- 字色覆盖最多保留 48 个 Range，按文字目标色与主题配色分为最多 8 组，每组使用 16 档固定颜色逐级退回原色（共最多 128 个原生高亮）；每个控制器独立注册高亮，结束、切换和清理时注销并移除临时样式。复用同一 rAF 调度，按 Unicode 码点拆分色带；记录逻辑偏移，随 Vue 的文本值更新或 Text 节点替换重新定位覆盖范围。缺少原生高亮或颜色混合支持时继续展示图形动效。
- 画布按阅读区域与祖先滚动裁剪区域的交集分配，DPR 最高 1.5、目标像素面积上限约 200 万；定位随窗口内滚动更新，鼠标穿透到正文。
- 缺少待绘制内容时停止 rAF 并移除画布；生成结束立即停止观察，余粒在约 1.3 秒内消散。生成中切换样式会立即清理上一套装饰，并继续响应后续新增文字。关闭、卸载、宿主停用、页面隐藏及窗口缩放会清理现有装饰。关闭与静态历史消息无需订阅系统动态效果变化。
- `HtmlInteractiveViewer` 通过共享上下文取得动效配置，在现有同源 iframe 的 body 上使用 `useHtmlStreamStardust`。HTML 更新维持原有一秒刷新节奏，对照上一份最多 128 个 DOM 节点的正文快照，仅为新增文字播动画；导航前清理旧控制器，纯高度自适应保留动画，宽度变化重新清理。沿用现有沙箱与 CSP。
- 开发环境通过渲染器的 `getStreamEffectStats()` 提供耗时与资源计数，生产构建保留原有公开渲染接口。

原型效果、测试方法与实测数据见 [星屑动效性能记录](docs/stream-stardust-performance.md)。

## 8. 附录：集成与调用场景 (Integration & Usage)

渲染器在 `llm-chat` 模块中作为核心显示组件，其调用场景体现了高度的解耦和协作。

### 8.1 消息内容渲染 (MessageContent.vue)

这是渲染器最主要的调用点，具有以下集成特性：

- **宏处理 (Macro Processing)**: 内容在传入渲染器前，会先经过 `MacroProcessor` 处理。这包括替换用户/智能体姓名变量、处理环境相关的动态文本。
- **资产解析集成**:
  - 通过 `provide("currentAgent", currentAgent)` 注入当前智能体上下文。
  - 遵循"分层处理"策略：`MessageContent` 仅负责宏替换，将 `agent-asset://` 协议透传给渲染器，由渲染器内部的 `ImageNode` 等组件在渲染时动态解析。
  - 支持 `【file::assetId】` 占位符解析：图片、音视频和 HTML 资源地址通过 `resolveAsset` 钩子查询消息附件并解析本地资源 URL。
  - V1 / V2 AST 模式的裸占位符由 `TextNode` 调用 `renderFilePlaceholder` 钩子，在原位置复用聊天附件卡片，支持图片、音视频与文档预览；缺失附件和未闭合占位符保留原文。代码节点沿用代码展示。原文、译文和推理内容共用此钩子。
- **性能冻结策略**: `MessageContent.vue` 根据 `messageDepth` 和聊天设置计算 `shouldFreeze`，再传入渲染器冻结 HTML 预览沙箱，以释放内存和 CPU 资源。
- **样式合并**: 渲染器接收来自 `ChatSettings` 的全局样式，并根据当前智能体（Agent）的配置进行合并覆盖。

### 8.2 智能体预设编辑器 (PresetMessageEditor.vue)

用于智能体（Agent）开发阶段的实时预览：

- **实时反馈**: 当开发者修改智能体的"预设消息串"时，渲染器提供即时的 Markdown 预览。
- **上下文模拟**: 即使在编辑阶段，也会通过 `provide` 模拟 `currentAgent` 上下文，确保预设中的资产链接（图片等）能够被正确解析和预览。
