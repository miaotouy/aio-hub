# 文本解析、提取与转换复用调研

日期：2026-12-01。状态：TypeScript 实施完成（2026-12-05），Rust 性能评估留待后续。

本轮范围：共享内容转换、会话/分支 Markdown 与 TXT 阅读导出、导航悬浮摘要及节点模式卡片正文/思考摘要、上下文 HTML 转换与 Web 蒸馏序列化。节点摘要先提取可读内容再截断，沿用节点图缓存和跳转行为。Rust 迁移仍作为后续性能评估候选。

## 实施记录（2026-12-05）

- `shared/content-transform` 已提供混合内容转 Markdown、结构化 TXT、纯 HTML DOM 序列化和摘要入口。Markdown 使用 Tokenizer 源码范围保留外围语法、代码、公式与严格协议；简单表格输出 GFM，合并或嵌套表格保留安全 HTML，TXT 按行列展开合并值。
- 同步解析移至 `ContentParser`，`CustomParser` 继续装配窗口 Worker 服务。后台使用同步入口时沿用同一解析实现。
- 会话与分支导出增加 TXT，Markdown 默认启用“HTML 转 Markdown”，可切回原文。消息内容在会话树缩进或分支排版前转换为目标阅读格式；思考保持有序位置，跨代码围栏时维护围栏边界。处理后的 Payload 阅读输出使用对应名称。预览与保存沿用后台冻结内容流程。
- 消息导航和节点卡片正文、思考均接入可读摘要，先清理再截断，保留原有内容缓存、附件回退和跳转行为。
- 上下文加载器改用共享转换，保留最近消息、独立 reasoning、原生回传状态和旧思考标签的资格边界。缓存保存纯转换结果，每次按当前目标模型的 tokenizer 比较，token 减少时采用。
- 蒸馏 Converter 移入共享目录，原入口兼容导出。Markdown 沿用已有表格和锚点规则，TXT 与 JSON 的正文文本使用结构序列化；网页提取六阶段保持原有职责。

交付边界：输出为字符串，媒体保留名称与原引用。损失说明数组、附件打包及 Rust 迁移作为后续候选。新增依赖为零。下文的“当前实现”、样本缺口与建议保留 2026-12-01 调研时的基线语境，现状以上述实施记录和源码为准。

验证：8 份相关测试文件共 107 项通过，后台导出 RPC 的 15 项测试通过，解析器、分词服务与 VCP 角色解析的 91 项现有测试通过；类型检查与 Vite 生产构建通过。独立 Electron 窗口已走查节点正文/思考、导航悬浮摘要、会话与分支 TXT 预览，以及 Markdown 原文开关；页面诊断无异常。预览与保存一致性由后台 RPC 测试覆盖。记录与临时样例位于 `.tmp/text-conversion-implementation/`。

### 施工复核与修正（2026-12-05）

复核发现并修正了五处内容失真：

- 行内 HTML 转换保持原句结构；Markdown 列表和引用中的 HTML 块沿用所在容器的续行前缀。
- 上下文转换按配置保护各层 HTML 中的思考标签原文；阅读导出和摘要对嵌套标签执行同一思考选项，合并表格中的内容也沿用该规则。
- 独立 reasoning 先按完整正文定位。普通 HTML 正文保持原有位置；落在链接、HTML 预格式化内容或语法标记内部时移到完整结构的边界。Markdown 代码正文按思考位置分片，并分别生成足够长的围栏。
- TXT 消息直接转换为目标文本，再添加会话排版、名称及附件。纯文本附件与虚拟附件沿用已知格式，保留字面标签、星号和空行。会话、人物及文件名称按字面输出。
- HTML 引用保留引用层次，Markdown 保留安全的 `del/ins/sup/sub` 标签；TXT 用“已删除 / 新增”说明和 `^(...)` / `_(...)` 表达上下标。

本次验证：6 份相关测试文件共 106 项、后台导出 RPC 的 15 项测试通过，覆盖普通 Markdown 阅读器中的段落、列表、引用、链接、代码与上下标语义，以及 TXT 附件原文和嵌套思考资格。类型检查与 Vite 生产构建通过。独立 Electron 窗口已核对节点摘要、Markdown/TXT 会话预览和思考开关，页面诊断为空。复现样本与验证记录位于 `.tmp/text-conversion-review/`。

## 结论

建议建设共享的内容转换能力，首个使用场景放在会话与分支的阅读导出，随后替换上下文中的整段 HTML 转换，最后接入 Web 蒸馏的格式转换阶段。

补充场景（2026-12-01）：右侧消息导航刻度的悬浮摘要也接入共享纯文本提取，与阅读导出一并安排。HTML 消息应显示正文摘要，让有限的预览长度用于实际内容。

现有富文本解析器适合提供 Markdown、HTML、代码、思考等混合内容的识别能力；Web 蒸馏适合继续负责网页正文选择和去噪。两者可以复用内容转换规则，各自保留输入来源和用途的处理策略。

本轮实际运行了 16 份人工构造内容样本，另加完整文章提取、带独立 reasoning 的转换资格、会话及分支现有导出三组场景。比较对象包括现有上下文处理器、蒸馏 Converter、完整蒸馏流水线、富文本 AST 和 Rust `htmd 0.7.0` 的两种模式。还运行了一个基于现有 Tokenizer 的局部替换原型。关键原文和输出见[效果对照](text-content-conversion-comparison.md)。

主要发现：

- 上下文当前转换会丢失 HTML 表格行列关系，破坏混合文本中的 Markdown 换行、列表与代码围栏；代码中的 HTML 标签可能被吃掉。
- 蒸馏 Converter 的简单表格、合并表格和命名锚点规则值得复用。完整蒸馏流程还包含正文选择、去噪和资源清理，聊天消息沿用这些步骤会损失内容。
- 富文本 AST 认识混合语法，但还没有通用 Markdown/TXT 序列化器；直接拼接文字节点同样会丢段落和表格。渲染语义和导出语义需要分别定义。
- Rust `htmd` 可以作为 HTML 片段转换候选。Pure 模式在合并表格样本中错排单元格，Faithful 模式保住了 HTML 表格和脚注锚点。两种模式都需要外层 Markdown 边界保护及项目特有内容规则。
- 先用共享 TypeScript 能力落地更贴合当前执行位置。Rust 作为后续候选，需要比较同等效果下的批量耗时、内存和真实调用路径，再决定是否迁移。

## 当前链路与复用位置

| 场景           | 当前实现                                         | 执行位置与特征                                                       | 可复用部分                                             |
| -------------- | ------------------------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------ |
| 富文本显示     | `CustomParser`、`Tokenizer`、`StreamProcessorV2` | WebView 主线程与分词 Worker；解析 Markdown、HTML、代码、思考、公式等 | 混合内容边界、节点分类、源码范围                       |
| Web 蒸馏       | `Transformer` 六阶段流水线                       | 后台管理 Bun 子进程，注入 jsdom 和 DOMPurify；共享算法也有窗口适配   | Converter 的表格、图片和锚点规则；HTML 解析与清洗端口  |
| 上下文 HTML→MD | `createSessionLoader` 内部的 Turndown 实例       | 后台 JS 会话加载阶段；有纯转换结果缓存                               | 转换资格判断、思考标签配置、缓存；需要更换整段转换方式 |
| 会话 Markdown  | `renderSessionMarkdownTree`                      | 后台生成树状阅读文档                                                 | 转换后再做会话结构排版                                 |
| 分支 Markdown  | `createBranchReader`                             | 后台生成线性阅读文档，也支持真实 Payload 来源                        | 转换后再做分支结构排版，保持来源选择清楚               |

直接入口：

- [富文本同步解析](../../src/tools/rich-text-renderer/core/CustomParser.ts)，`parse()` / `parseText()`；`inspectMarkdownLayout()` 可取得 token、源码范围和顶层块。
- [分词器](../../src/tools/rich-text-renderer/parser/Tokenizer.ts)，`tokenize(text, ranges)` 支持采集范围。
- [有序 Markdown 显示分片](../../src/tools/rich-text-renderer/core/orderedMarkdown.ts)，已有跨 reasoning 锚点保护代码围栏、引用定义和有序列表的实现，可参考其边界处理。
- [蒸馏入口](../../src/shared/web-distillery/transformer.ts)、[提取器](../../src/shared/web-distillery/stages/extractor.ts)、[转换器](../../src/shared/web-distillery/stages/converter.ts)、[后台提取进程](../../src/background-runtime/web-distillery/extraction-worker.ts)。
- [上下文加载器](../../src/backend/chat/pipeline/processors/session-loader.ts)。
- [会话阅读排版](../../src/shared/chat/session-reading.ts)、[分支阅读排版](../../src/shared/chat/branch-reading.ts)、[可读消息投影](../../src/shared/chat/content.ts)。
- [会话导出服务](../../src/backend/chat/exports.ts)、[分支导出服务](../../src/backend/chat/branch-exports.ts)。

### Web 蒸馏的职责边界

完整流水线依次做预处理、元数据、去噪、正文提取、格式转换、后处理。正文提取支持配方、指定选择器、聚合链接页、Defuddle，并在无结果或失败时回退 Readability 和 body。富文本解析器目前没有这些正文选择能力。

文章样本中，完整蒸馏保留正文并剔除导航、推荐和页脚；单纯上下文 HTML 转换将它们一并保留。这是输入目的不同产生的合理差异。聊天里角色卡片、按钮标签、表单说明等可能就是消息内容，套用网页噪声规则会误删。

Converter 单独使用时也依赖调用前提：资源绝对化和脚本清理由其他阶段承担。本轮直接调用 Converter 的脚本样本仍含脚本文本；完整蒸馏只留下正文。抽出转换器时必须把“片段预处理”和“网页去噪”分清。

### 上下文当前行为

转换启用后，仅处理超过最近保留条数、匹配 HTML 检测、没有独立 reasoning 内容且没有必要原生回传状态的历史正文。旧式 `<think>` / `<guguthink>` 等标签先占位，转换后恢复。转换缓存由工厂实例持有，上限 256 项及输入输出合计 8 Mi 字符。

Turndown 配置会保留 `del/ins/sub/sup`，关闭 Markdown 转义，并在输出后清除行尾空白、合并空行，再追加转换提示。

本轮确认的问题：

1. 表格没有专门规则，单元格成为散段，行列对应关系丢失。
2. 整段输入交给 HTML 解析，即使关闭 Markdown 转义，原有换行仍会折叠，代码围栏里的标签仍会被解析。
3. 清除全部行尾空白会去掉 `<br>` 转换所得的 Markdown 硬换行。
4. 脚本和样式文本进入正文；相对链接保持相对地址，懒加载图片可能丢失。
5. “已转换”与“节省 token”需要分别判断。短消息的提示文本会增加体积，当前实现没有比较转换前后 token 数。本轮未做 tokenizer 计量。

因此，上下文模式需要优先保真，再按转换前后实际成本决定是否采用结果。已有最近消息、reasoning 和原生状态资格边界在迁移时继续保留。

## 效果比较

本轮 JS 实际安装版本为 Turndown 7.2.4、jsdom 28.1.0、Defuddle 0.19.5；Rust 固定 `htmd = 0.7.0`。版本从安装包与临时 Cargo.lock 核对。根 package.json 的 Turndown 声明为 `^7.2.2`。

| 输入                   | 当前上下文                                    | 蒸馏 Converter / 完整流程                    | Rust htmd                                               | 富文本可提供的帮助                                  |
| ---------------------- | --------------------------------------------- | -------------------------------------------- | ------------------------------------------------------- | --------------------------------------------------- |
| 标题、段落、强调、br   | 基本转换可用；硬换行被后处理清掉              | Markdown 保留结构；TXT 拼接相邻块            | 基本结构可用                                            | 块级边界与格式节点                                  |
| 简单 HTML 表格         | 单元格变散段                                  | 输出管道表格，转义竖线，单元格换行用 br      | 两模式都输出表格；Pure 压平单元格换行，Faithful 保留 br | 识别 table/tr/td，再按用途序列化                    |
| rowspan/colspan        | 合并关系丢失                                  | 保留清理后的 HTML 表格                       | Pure 将第三行 20 移到第一列；Faithful 保留 HTML         | 属性和层次可用于展开或保留                          |
| Markdown 与 HTML 并存  | 原标题与段落粘连，列表折叠                    | 原 Markdown 被转义、换行折叠                 | 同类问题                                                | 外层结构已经能识别                                  |
| Markdown 围栏里的 HTML | 示例标签丢失，围栏换行改变                    | 同类问题                                     | 同类问题                                                | 代码块已识别，源码可原样保留                        |
| HTML 容器内嵌 Markdown | 内部块结构折叠                                | Markdown 被转义                              | 同类问题                                                | AST 保留内部标题、强调和列表分类                    |
| HTML 中的字面星号      | 可能变成强调语法                              | 默认转义能保留字面意义                       | 默认转义能保留字面意义                                  | 富文本会把部分星号解释成 Markdown，需要明确输入模式 |
| 相对链接与懒加载图     | 相对地址保留，data-src 图丢失                 | Converter 能取 data-src；完整流程会绝对化    | Pure 丢 data-src 图；Faithful 保留原 img，仍待标准化    | 按来源处理 base URL，提取资源语义                   |
| script/style           | 脚本、CSS 成为普通文本                        | Converter 留脚本文本；完整流程删除           | 本轮两模式显式 skip script/style，留下正文              | 可识别节点后排除；代码里的同名标签继续保留          |
| 思考块                 | 旧标签原样恢复；独立 reasoning 使整条跳过转换 | 直接转换会丢思考标签                         | 直接转换丢标签，Faithful 可保留未知结构但仍需项目规则   | llm_think 与有序消息 parts                          |
| details、音视频        | 退化为可见文字，媒体 URL 丢失                 | Converter 丢媒体 URL；完整流程移除音视频     | Pure 丢 URL；Faithful 保留原 HTML                       | 阅读模式可展开说明并输出媒体链接                    |
| 脚注锚点               | 空锚点目标丢失                                | Converter 保留；完整蒸馏在该通用样本中丢目标 | Pure 丢目标；Faithful 保留                              | 统一脚注和锚点处理                                  |
| code 中包含三反引号    | HTML pre/code 的输出围栏会自动加长            | 同样正确                                     | 同样正确                                                | 序列化时继续使用同类策略                            |
| 不完整 HTML            | 浏览器 DOM 修复                               | 同类修复                                     | html5ever 修复                                          | 渲染器有自己的宽松语义，需单独比较                  |
| MathML、SVG            | 公式出现重复文本，图形只剩文字                | 同类损失                                     | Pure 同类损失；Faithful 可保留 HTML                     | 已有 LaTeX 节点，MathML 和 SVG 的阅读表示仍需补充   |

这些样本用于发现具体失真，不能据此给某个引擎计算总体正确率。完整蒸馏与片段转换输出不同，需按各自用途评价。

### 混合内容原型的结果与缺口

临时原型使用现有 Tokenizer 的源码范围定位完整 HTML 片段，用 Converter 替换这些片段，其余源码保持原样。它保住了外层 Markdown 标题、列表和两份围栏代码样本，证明可以借现有解析能力改善整段 Turndown 的问题。

同时暴露两处缺口：HTML 容器内部的 Markdown 仍被 Turndown 转义；逐个替换相邻 HTML 块会将标题、段落粘在一起。正式方案需要块级空白规则，并对嵌套内容结合 AST 语义处理。这个原型仅为验证方向，尚未形成可接入产品的转换器。

现有 AST 的 `meta.range` 在多处构造时使用占位值；精确源码保护应使用 Tokenizer ranges 或明确维护的来源片段，不能假设所有 AST 节点已有可靠位置。

## 建议的共享设计

建议放在 `src/shared/content-transform/`，提供纯转换入口和小规模用途策略；HTML DOM 解析、清洗、日志继续以端口注入。将同步解析与 UI 日志、Worker 调度依赖分开，后台使用时避免依赖 WebView 设施。本轮 Bun 调研通过日志 stub 调用了同步解析，正式迁移应消除这个测试装配依赖。

建议的最少输入维度：

- 输入语义：`html`、`markdown`、`mixed`。Web 蒸馏的正文是 HTML，聊天正文通常是 mixed；显式 Markdown 输入走对应路径。
- 目标格式：`markdown`、`text`。
- 用途：`reading`、`context`，决定转义、表格和媒体表示；网页正文选择仍由上游负责。
- 可选来源地址、思考标签规则和思考是否参与阅读输出。

输出以最终字符串为主，附带少量可行动的损失说明，例如媒体链接不可移植、图表仅保留源码。读取器按消息遍历或按受控批次转换即可；沿用已有取消和导出大小限制。

### 规则建议

1. Markdown 区域尽量保留源码；代码围栏、行内代码、公式和协议内容先识别。HTML 内嵌 Markdown 按项目混合语法解析。纯 HTML 输入遵守 HTML 字面文本语义，避免将字面星号误当强调。
2. 转 Markdown 时输出段落、列表、引用、标题和链接；转 TXT 时输出合理换行、列表编号及链接地址，表格用分行及列名保持关系。TXT 不能复用 `textContent` 或剥标签正则。
3. 简单表格输出 Markdown；复杂表格默认保留安全 HTML，外部 Markdown 阅读器需支持内嵌 HTML。用户需要纯 Markdown 表达时，可选择把合并值重复展开或按记录列出，并显示该转换的损失。
4. 思考使用明确标题保留或由导出选项省略；保持 reasoning 与正文的原有顺序。现有有序消息可能在 HTML、代码等结构中插入 reasoning，逐 part 独立转换会破坏结构，应结合 `orderedMarkdown` 的显示分片经验维护锚点。
5. 脚本和样式在阅读结果中移除；代码示例内同名内容保持原样。媒体生成链接或带名称的占位；Mermaid 默认保留源码围栏，TXT 增加说明。
6. 代码示例中的 HTML 围栏默认保留源码。消息中完整网页也可能由 html 围栏承载，“提取 HTML 页面正文”应作为明确的额外操作，避免自动把示例转换掉。
7. 项目按钮输出可见标签；状态写入类标签按阅读策略输出说明或省略，导出只做文本变换。工具协议沿严格原文或明确的阅读摘要处理；渲染侧模糊恢复结果仅用于显示，继续遵循现有 VCP 协议文档。
8. 资源使用来源 URL 或可移植引用。浏览器临时资源地址和 `agent-asset://` 在外部阅读器的可用性需说明；附件打包是后续独立能力，转换器先保留名称与引用。

## 会话与分支导出如何接入

现有可读消息函数只在 reasoning 前后加“思考/正文”标题，正文内容原样拼接。会话和分支 Markdown 样本均直接输出原始 HTML 表格；当前格式列表为 Markdown、JSON、Raw，完整会话另有备份 JSON，尚无 TXT。

建议 UI 分别表达“文件格式”和“消息内容处理”：

- 文件格式增加“纯文本（TXT）”；Markdown 沿用树状会话、线性分支的结构。
- Markdown 阅读导出增加“HTML 转 Markdown”选项，显示转换后的最终预览；原文保留模式继续可选。
- TXT 使用阅读投影，保留说话者、消息顺序、分支标记和必要的链接与代码内容。
- 思考是否导出可作为阅读选项，与格式转换分别控制。

内容转换发生在消息来源与角色/范围筛选确定之后、会话或分支外层排版之前。附件文字若被插入，需要按其已知格式单独处理，防止文档标题、附件名和生成的说明再次被当作 HTML 转换。分离显示的预设消息也要走同一阅读转换入口。

JSON、Raw、备份 JSON 继续履行结构化交换和备份契约。真实 Payload 导出沿用当前上下文结果；如果用户要进一步阅读转换，界面应表述为“处理后内容的阅读版”，避免让转换后的文档冒充原始请求。

修改涉及：

| 层       | 位置与工作                                                                                              |
| -------- | ------------------------------------------------------------------------------------------------------- |
| 共享内容 | 新转换模块；消息阅读投影和有序 parts 适配                                                               |
| 排版     | `session-reading.ts`、`branch-reading.ts` 接入转换，并新增 TXT 排版                                     |
| 通信契约 | `shared/runtime/session-exports.ts`、`branch-exports.ts` 增加格式和转换选项                             |
| 后台     | `backend/chat/exports.ts`、`branch-exports.ts` 同步格式与选项白名单，生成最终内容                       |
| UI       | `ExportOptionsPanel.vue`、两个导出对话框、`ExportPreviewSection.vue` 同步选项、扩展名、过滤器和文本预览 |
| 保存     | 继续复用现有“后台生成预览→冻结内容→保存”的流程；选项变化重新生成预览                                    |

会话树当前将消息内容缩进到列表中，新增表格和代码输出需要核对外部 Markdown 阅读效果。项目内 RichTextRenderer 预览会接受部分扩展语法，仅看内部预览不足以确认普通 Markdown 阅读器兼容性。

批量会话备份当前走独立备份传输，后续若增加批量阅读导出再复用这个入口。本轮实施建议聚焦两个阅读导出窗口。

## 消息导航悬浮摘要如何接入

主人截图中的右侧消息导航悬浮提示显示“助手回复 · `<div style=…`”，标签与样式占用了预览空间，用户很难据此定位消息。该问题已列入共享转换能力的首批接入范围。

当前来源已经定位：[messagePresentation.ts](../../src/tools/llm-chat/utils/messagePresentation.ts) 的 `messageLabel()` 从 `getMessageText(message)` 取得正文，折叠空白后按预览长度截断；[MessageList.vue](../../src/tools/llm-chat/components/message/MessageList.vue) 将导航点交给 [MessageNavigator.vue](../../src/tools/llm-chat/components/message/MessageNavigator.vue)，后者的 `pointPreview()` 添加“助手回复”等类型前缀。因此，转换应放在摘要生成处，生成的 label 同时供悬浮提示与导航可访问名称使用。

计划规则：

- 处理顺序为“取得消息正文→按 mixed 语义提取可读纯文本→合并空白→按配置长度截断”。先截取源码可能截在长 style 属性中，无法得到后面的正文。
- HTML 卡片保留标题、段落、按钮可见标签等内容，清除标签、属性、脚本与样式，解码实体；Markdown 转为可读文字。沿用正文来源，独立 reasoning 继续与正文区分。
- 摘要使用纯文本显示。代码示例按代码节点提取源码文字，保留有意义的字面标签；只含图片、媒体或附件时优先用替代说明、资源名或类型占位。提取后为空时继续使用附件名和现有空内容回退。
- 复用共享 text 提取，再做导航所需的压缩与截断。先沿用现有 Unicode 截断逻辑，保持 emoji 等字符完整。
- 导航投影会随消息更新，转换应按消息内容复用或在预览需要时按需计算；滚动、鼠标移动和无关消息变化时复用已有摘要。具体选择在接入时结合现有投影更新方式确定，避免为短提示重复全文解析历史消息。
- 压缩节点的统计标签继续由现有导航逻辑生成；消息锚点、分组与跳转行为沿用当前逻辑。

验收以截图场景为主：长内联样式在前、正文在后的 HTML 卡片应显示类似“助手回复 · 咕咕｜你的专属室友 姐姐，你忙完了？……”的内容摘要。补充覆盖实体、混合 Markdown、代码字面量、仅附件与 emoji 截断；在现有 `messagePresentation.test.ts` 中验证生成摘要的行为，`MessageNavigator.test.ts` 继续覆盖提示和跳转交互。实施时用真实聊天导航走查显示效果。本次仅登记场景并核对调用链，尚未实现或执行这些验收。

## Rust 下沉与传输取舍

本轮 Rust 比较对象是独立临时程序，通过 stdin 收取一批样本，返回最终 Markdown；采用 Release 编译。它验证转换效果与可定制方向，未测生产 IPC、热态吞吐或整应用内存，也未迁移自研混合解析器。

`htmd 0.7.0` 的 Faithful 模式是有价值的候选：样本中保留了合并表格、单元格 br、脚注锚点和媒体 HTML。但保留原 HTML仍需项目清洗规则；复杂结构的外部阅读也依赖阅读器支持。Pure 模式和 Faithful 模式都需要来源 URL、懒加载图片和混合 Markdown 处理。

当前上下文和导出已在后台 JS，Web 蒸馏使用受管 Bun 子进程。因此真正新增的边界可能是“后台 JS→原生宿主”，而非把 WebView 中的重计算直接移出。Tauri 与 Electron 均需提供对应接入路径，现有 `BackgroundHostClient` 可以承载原生能力，但该转换能力尚未注册。

若选择 Rust：按批次输入内容和策略，返回最终文本或 Markdown；避免每条消息逐次 RPC，更避免把全文 AST 往返传回后台再重建。HTML 已由后台抓取时留在后台处理链路，窗口只请求和展示结果。若 AST 留在 Rust，则 HTML 转换、文本提取和序列化尽量同侧完成。

选择 Rust 的依据应是同等语义下实际端到端收益。需要分别覆盖短片段、多条消息和大 HTML，区分预热后的纯计算、数据传输、冷启动和总内存；达到这些信息后再做语言迁移决策。当前数据足以确定能力缺口，尚不足以宣称 Rust 更快。

## 建议实施顺序与收口

1. 先落实共享转换规则和小批明确样本，接入会话/分支 Markdown 与 TXT 阅读导出，同时接入消息导航悬浮摘要的纯文本提取。复用现有表格规则和混合解析能力，先解决代码被误解析、表格丢关系、TXT 无段落及 HTML 源码占满导航预览的问题。
2. 替换上下文整段 Turndown；继续沿用最近消息、reasoning、原生状态和缓存边界。比较输出成本后再采用结果，具体 token 计量复用现有 tokenizer 能力。
3. Web 蒸馏仅替换 Converter 和文本序列化部分，保留配方、Defuddle/Readability 及六阶段职责，单独比较文章和 Office 文档效果。
4. 相同语料下再评估 Rust HTML 转换与批处理入口。前端流式渲染迁移另行评估。

2026-12-01 调研阶段只新增调研与效果记录。临时 JS/Rust 原型、Cargo 文件、结果 JSON 和外部资料快照保存在已忽略的 `.tmp/text-conversion-investigation/`；2026-12-05 已按实施记录完成产品接入，当前范围在此收口。

后续实施的回归验证重点是：代码字面量与混合 Markdown 保留、表格行列关系、reasoning 顺序、上下文资格判断、导出预览与保存一致性，以及导航摘要先提取正文再截断。优先扩展已有相关用例；界面变更按项目要求进行类型检查、Vite 构建和真实界面走查。

## 资料与验证口径

- 实际运行：`bun .tmp/text-conversion-investigation/compare.ts`，调用仓库当前模块；日志使用空 stub，网络与页面脚本未执行。
- Rust：`cargo build --release --manifest-path .tmp/text-conversion-investigation/rust/Cargo.toml`，随后一次传入相同 16 份内容样本。
- 现有契约参考：[Markdown 语法契约](../../src/tools/rich-text-renderer/docs/markdown-syntax-contract.md)、[上下文会话加载器](../../src/tools/llm-chat/docs/architecture/context-processors/session-loader.md)、[Web 蒸馏架构](../../src/tools/web-distillery/ARCHITECTURE.md)。
- 库资料：本机 `node_modules/turndown/README.md`、`node_modules/defuddle/package.json`；`htmd 0.7.0` 的官方 README、`options.rs` 与表格处理源码。官方源为 [Turndown](https://github.com/mixmark-io/turndown)、[Defuddle](https://github.com/kepano/defuddle)、[htmd v0.7.0](https://github.com/letmutex/htmd/tree/v0.7.0)。
- Context7 CLI 查询返回 `fetch failed`；官方 htmd 固定版本 README 经本地代理读取成功，比较以已安装/锁定版本源码和实际输出为准。
- 调研样本为自编内容，语义判断来自输出审阅和源码核对。2026-12-05 的实施验证另使用人工会话，在独立 Electron 窗口走查节点卡片、导航与导出预览；外部 Markdown 阅读器视觉验收留待后续。
