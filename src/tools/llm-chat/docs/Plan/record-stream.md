# 原生工具参数全文预览与独立记录卡

2026-12-21 · 桌面 LLM Chat · **已实施，隔离 Electron 消息列表已验收**。基线 030ccbca7。给 Codex：先打开同目录 [交互样例](./record-stream.html)，走完下面的重现步骤，再改真实消息列表。遵守根 AGENTS.md。

## 先从用户的视角验一次

用户连续调用查询、普通工具、写日记。生成时要展开「本轮过程 → create → 日记」才能读到正文；生成结束只剩「用时 …」，看不出写过日记。上次 [实施记录](./native-tool-history-edit-reparse.md) 用孤立的消息组件验证卡片数量和开合，漏掉了整轮收起。该计划允许在回执参数区展示卡片的旧约定由本页取代。

**交付目标：用户全程不用碰「本轮过程」就能发现有人在写记录，点一次标题能读到已经写出的全部内容。所有原生工具调用的流式参数均保留全文。** 这两条分别验收。

1. 打开 HTML，保持过程关闭。点开第二张思绪卡，观察两张卡并行更新；关掉第一张，点「完成本轮」。第一张仍收起、第二张仍展开，回复接在后面。重播，先手动展开过程再结束，记录同样留在外面。
2. 选「长日记 + 普通工具」，第一包就越过旧阈值。暂停，在日记和「本轮过程 → 示例普通工具」里各查开头；翻回上方再继续，阅读位置不被抢走。完成后核对两份全文的首、中、尾。普通工具没有独立卡。
3. 分别完成「拒绝写入」「思绪修改 · 仅预览」。观察状态和原文对照。切换浅色、缩窄视口。

样例可离线打开，纯合成字段，无写入。顶部控制条、底部操作提示、首卡预展开、计时器、合成 JSON 仅供演示；生产跟随真实数据，沿用产品的卡片默认开合偏好。HTML 不接入产品，不能用它的截图代替宿主验收。

## 一、取消全体原生工具的流式参数裁切

- 在 `src/backend/chat/execution/native-tool-preview.ts` 移除 PREVIEW_LIMIT、保尾切片和为截尾而裁首码元的处理；从每个调用的第一个参数片段开始按序保留。包含普通工具、长文件写入、未知方法和路径式预览。不要提高上限、另设字节阈值、给日记单开白名单或等执行完再补前缀。长内容可限**视窗高度**，可滚回开头、选取、复制全文。
- 现有截断发生在预览副本，执行侧仍用 provider 产出的最终参数。保留这个数据源边界。核对 `src/shared/runtime/chat-generation.ts` 的 NativeToolPreview 注释与契约、NativeToolProgress.vue 中长度大于可见串的尾部补丁、模块 ARCHITECTURE.md 的「原生工具参数预览」。长度单位写清，代理对跨包时保留原始码元，显示层可等配对完成。
- 沿 `single-node-executor.ts → generation-session-runtime.ts (chat.readGeneration) → backendGenerationObserver.ts → backendGenerationManager.ts` 核对：正文版本没变也能收到新参数，稍晚接入窗口能拿到已有全文。当前读会 structuredClone 预览，前端还会比较快照。先复用现有链路，长流实测若有成本，合帧、按变更读取或沿用已有增量机制；不能丢数据。调用接棒、取消、换轮时清理临时态，防串到下一轮。
- 本项只处理模型正在生成的调用参数。工具运行结果的输出预算、模型 token 配置、上下文压缩、审批与执行逻辑保持原契约。

## 二、哪些内容出现在过程外

由工具/方法的展示声明决定；用已有方法元数据或轻量适配表集中描述，列表和通用流式组件只消费展示信息。以可信 toolId + methodName 匹配；旧历史能从已保存身份恢复时也生效。别靠本地化名称、模糊后缀、正文关键字或仅凭 create 猜测。无需通用插件框架。

| 工具 / 方法 | 独立卡内容 |
| --- | --- |
| vcp:DailyNote / create | Content 边到边写，沿用日记标题、日期、署名、标签、Markdown 与资源处理。 |
| vcp:DailyNote / update | target 原文和 replace 新文对照，笔跟随正在写的字段。空替换明确标删除。 |
| recall-basic / upsertEntry | key 作标题，content 为正文，tags 等按实际字段显示。回执前统一称「写思绪」。 |
| recall-basic / updateEntryContent | targetContent → replaceWith（含空串删除）或 replaceContent 整篇替换；仅改名、标签等时显示实际变动，缺少旧文时不伪造。dryRun 只显示预览。 |

检索、读取、普通工具仍在原过程里。保留 VCP 文本协议、旧围栏与已有托管渲染路径，避免重复提取。首批范围以表内原生写记录调用为准。

### 位置、身份与接棒

- 普通模式和紧凑 continuous 都要覆盖。典型顺序：过程入口（可收起）→ 独立记录卡（各自开合）→ 最终回复。有中途正文时按调用所在位置保序，不把所有卡搬到消息末尾。每个真实调用只有一张阅读卡；展开过程可查原始参数、状态、错误、回执、复制、编辑和重跑。无须把整个调用移出过程，也别再渲染第二张阅读卡。
- 从 `src/tools/llm-chat/utils/messageProcesses.ts` 的 projectMessageProcesses、components/message/MessageList.vue、MessageProcessRows.vue 和普通消息路径跟踪实际挂载点。记录要处于整轮、步骤、单次详情三层折叠及其限高滚动区**之外**。可以投影独立可见行或在稳定的外层锚点渲染。若加 slot，一并核对 slotIds、rows 的原节点定位、背景网格、虚拟行高度、查找跳转和滚动锚点。只改 ToolCallMessage.vue、强制展开或把整个工具消息标为外露，均无法满足混批和去重。
- 现有 MessageContent.vue 的 nativeRequestPreviews 遇到匹配回执会跳过请求；ToolCallMessage.vue 在回执区挂 NativeDailyNoteCard。把这两处的阅读卡归属统一到外层。复用 rich-text-renderer/utils/vcpDailyNote.ts、NativeDailyNoteCard.vue 等的已完成展示，保留参数编辑后与旧回执区分的能力，旧成功状态不能贴给新草稿。
- 上游方法来源见 `src/shared/tool-calling/native-declarations.ts`。预览缓冲当前只映射方法名，应把可信身份随预览传到前端。流式按本次生成、节点和调用 index 区分；到正式请求时沿实际关联映射到 requestId，再按 requestId 对回执。核实提供方索引与正式请求对齐，不能按标题、方法或回执到达顺序去重。并发同名、乱序回执、重跑分支均要分开。
- 检查预览清空与正式节点接手之间的时序。沿用同一逻辑卡、展开选择和阅读锚点，避免先消失再出现、双卡、闪回原始 JSON。查看历史从选中分支的持久化请求和回执重建，无须保存每个流式帧。若中断仅有未落库的临时片段，当轮明确显示中断，别额外引入草稿持久化协议。

### 用户看到的状态

视觉上沿用 AIO 主题变量、现有日记样式和紧凑间距，颜色区分记录类型。执行详情入口保持轻量，可在标签行末放小勾和下拉箭头链接对应调用；失败、拒绝等异常保持明确文字。

1. **写入方法可识别时就出卡**。尚无标题用「写日记 / 写思绪」占位；允许立即展开。参数未闭合就要看见已到达的字段。收起也继续积累，下次展开直接看到当前进度。
2. **落笔中**。按实际增量展示可读正文，半截转义先等下一包；处理引号、换行、反斜杠、Unicode、乱序字段和分片方法名。Google 的 argumentPreview 是路径式显示文本（见 packages/llm-core/src/providers/google-generate-content.ts），利用可靠的路径和值增量，避免按换行猜字段；确实没有字段信息时仍保留外卡和完整通用预览，最终参数到了再补齐。一次性返回的工具直接展示已有内容。
3. **笔尖贴最后一字**。参考样例的行内零宽锚点和 SVG，随行换行，增量到达轻动、停流停笔、参数完成收笔。保留右侧空间，不能挡字、挤出独立行或进入复制内容。尊重减少动效偏好。用户贴底才跟随；往上看时保持位置。流式可先安全纯文本，完成后沿用安全富文本渲染，不执行参数内 HTML/脚本。
4. **待审批 / 执行中 → 结果**。仅真实写入成功显示已保存；检查业务结果和 dryRun。失败、拒绝、取消、坏参数、无回执都保留可读内容与准确状态。工具过程自动收起、正文继续、回执到达都不替用户开关阅读卡。用户手动关掉一张不影响其他卡。

## 三、交付门槛

- 定向回归：从 src/backend/chat/single-node-runtime.test.ts、backendGenerationObserver.test.ts、messageProcesses.test.ts 和 vcpDailyNote.test.ts 找现有入口。各造一条普通工具和日记，首中尾放唯一标记和跨包转义、🪶；在总长 8191、8192、8193、超过 16K 时逐次比较**完整已收串**，再核对最终参数。路径式按实际展示片段比较。覆盖同一批两条同名记录夹普通工具、回执逆序、仅参数变化、编辑旧回执和相似工具名回退。
- **隔离 Electron 实例，真实聊天消息列表**：使用合成流与回执，经过实际生成读取、分组、过程投影、自动折叠、落库和重载。避免写入用户日记或思绪库。测普通与紧凑、深浅色、窄宽屏。先不点任何工具入口，确认卡头可见且可点；只点卡头，确认参数仍未闭合时正文至少两次增长；手动上翻、开关兄弟卡，等待整轮自动收起。再展开工具查诊断、收起、重开会话，确认正文、记录和详情都在正确位置且没有重复。
- **留证并亲自看图**：至少给出同一轮的流式中途、正常结束过程收起、重载后过程仍收起三张完整气泡截图，附长普通工具流式首段仍可读的证据。核对可见区域、可点击性、滚动裁切和笔尖换行。只算 DOM 节点、只看组件挂载页或 HTML 样例均不能通过。宿主受阻则写明未验项目与阻塞。
- 读 package.json 后按仓库规范跑相关回归、类型检查和 Vite 构建。同步更新模块架构和计划索引，把实际命令、证据位置、差异与未验项写回本页。勿顺手扩展到角色笔刷设置、跨端改造或其他工具输出限额。

## 四、实施与验收记录

2026-12-21。按 `toolId + methodName` 识别上表四种写入。所有原生工具的通用参数预览都保留全文，支持逐项复制。工具输出预算、审批和执行参数来源沿用原契约。

### 接棒和显示

- 生成任务持有临时预览，每个助手节点按 provider 索引分开累计。Chat Completions 用调用索引、Responses 用输出项索引、Anthropic 用内容块索引、Gemini 用调用序号。后台把 `previewIndex` 写在正式请求上，与工具子节点一起保存。窗口沿用原卡，再按选中分支的 `requestId` 对回执。一次性调用直接按正式请求展示。仅临时片段遭遇中断时，当轮显示「已中断」，换轮或卸载会话后清理。
- 普通布局的卡片在助手气泡内；紧凑布局为每个写记录的助手节点增加一行，行内每个调用一张卡。原消息的查找地址仍归过程，记录行有单独的高度、滚动锚点和背景网格位置。展开过程可查参数和回执。
- 读取未闭合的 JSON 字符串时等转义和代理对补齐。Google 直接复用解码器的路径和值。完整正文按禁用原始 HTML 的 Markdown 渲染，资源链接沿用消息的文件与图片处理。笔尖用行内零宽锚点和 SVG；停流后停止摆动。

### 真实窗口走查

内置浏览器限制 `file:` 地址，施工前用仓库 jsdom 加载样例原脚本，在可控时钟下逐个操作双卡、长文、拒绝、仅预览四个场景，检查重播、暂停、开关、原文对照和首中尾。布局与滚动在 Electron 窗口核对。

本机证据目录为仓库下 `.tmp/record-stream/`。`preload.ts` 只给 `record-ink` 实例装配合成模型传输和工具回执。通过桌面端生成客户端提交，实际经过 provider 解码、后台 `chat.readGeneration`、窗口观察器、会话树落库、消息分组和过程折叠。Dev Control 在 `/llm-chat` 操作真实列表并保存整窗 PNG。日记和思绪写入由夹具响应。

| 场景 | 已查看的整窗截图与结果 |
| --- | --- |
| 紧凑深色，1280 × 802，`ink1` 同一轮 | `first.png` 两个标题首次可见且可点。只点标题，`stream.png` 两张卡一起写，日记正文 1 → 13 → 25 字，思绪 4 → 14 → 20 字。笔尖跟到日记第二行。手动关思绪，`ended.png` 过程自动收起、日记保持展开。`diag.png` 展开原始参数和回执。关闭过程、重载窗口、重开会话，`reload.png` 按偏好显示两张标题，`reopened.png` 只展开日记，回复仍在下方。 |
| 手动关闭过程，`ink7` | `closed-mid.png`、`closed-end.png`、`closed-reload.png`。过程关闭时仍可读正文。`final-host.log` 记录从生成到回执的两张卡始终是原 DOM 元素。 |
| 普通浅色，956 × 780 | `prefix.png` 普通工具已收到 13,000 个 UTF-16 码元，仍可翻到「【首 · 普通工具】今天的第一行」。`follow.png` 贴底跟随，`reading2.png`、`held-after.png` 上翻到 120px 后追加正文、收到回执、续答完成，仍停在 120px。实测修复了窄屏浮动操作栏遮挡第二张卡、长标题挤掉状态和续答把阅读卡推走的问题。 |
| 结果与主题 | `approval.png`、`denied.png`、`denied-final.png` 实际点击全部拒绝，草稿留在外面。`dry.png` 核对思绪原文、新文和仅预览。`cancel.png` 取消后留有已写片段。`low-contrast-check.png` 核对浅色 30% 卡片底色与状态对比度。 |

长文样例中的 🪶 在这台 Windows 的 Electron 字体回退下显示为方框。已核对对应文本和跨包码元完整，卡片的 SVG 笔尖显示正常。审批栏展开三条申请时占用下半屏，需要往上滚动才能看到上面的日记。此次使用合成流；真实外部渠道、写入个人资料库和多窗口超大参数压力测试留给专项验证。

### 命令与结果

```sh
bun run .tmp/record-stream/ref.mjs
bun --preload ./.tmp/record-stream/preload.ts scripts/electron.ts dev --agent --agent-instance record-ink
bun .tmp/record-stream/host.ts open:ink1 style:dark:compact start:pair state shot:first
bun .tmp/record-stream/host.ts click:.record-header click:.record-header:1 state phase:1 state phase:2 state shot:stream click:.record-header:1 phase:3 state shot:writing
bun .tmp/record-stream/host.ts phase:4 phase:5 state nodes shot:ended
bun scripts/dev-control/cli.ts resize --width 956 --height 780 --instance record-ink
bun run test:run messageProcesses.test.ts backendGenerationObserver.test.ts useMessagePresentation.test.ts useToolResultDisplay.test.ts nativeRecordDisplay.test.ts vcpDailyNote.test.ts MessageProcess.test.ts src/llm-apis/adapters/openai/__tests__/chat.test.ts
bun run test:backend-runtime native-tool-preview.test.ts generation-session-runtime.test.ts single-node-runtime.test.ts -t 'native path|preview|Gemini record|interleaved calls|edited native arguments'
bun run check:llm-core
bun run test:llm-core
bun run build:tsc
bun run build:vite
```

前端与适配器 111 项、后台筛选 38 项、llm-core 312 项通过。覆盖 8191、8192、8193、超过 16K 的完整前缀、同名写入混批、逆序回执、参数单独更新、编辑旧回执、相似工具名回退及旧围栏。llm-core 和桌面类型检查、Vite 生产构建通过。临时夹具、日志、截图保存在上述本机目录。

## 五、工具与记录展示（2026-12-21）

旧智能体显式开启 `defaultToolCallCollapsed` 后，两张独立卡在落笔阶段也只显示标题。先用旧版实现和这份配置复现，再把开合策略拆成三项：

- 「聊天设置 → 聊天体验 → 工具与记录展示」设置工具调用详情、独立记录卡片、失败展示。普通详情缺省收起，日记与思绪缺省展开。旧开关的 `true` 和 `false` 分别只迁移为普通详情折叠、展开。失败可选错误摘要、展开或折叠。
- 「智能体 → 交互与呈现 → 回复呈现」逐项跟随全局或指定。更细的选择在「能力与执行 → 工具与方法」原有启用、审批按钮旁。方法优先于工具，接着是智能体分类、全局分类、工具推荐和产品缺省。展示配置独立保存，工具权限、投递声明和执行参数沿用原有来源。
- 「书写时展开」在正常完成和重开历史时收起。手动开合优先，上翻阅读等同于保留展开；阅读状态归本次消息列表所有。整轮过程和步骤沿用各自开合，独立卡在过程外。截图的「维持现状」复用手动选择，「跟随配置」按偏好计算，也可强制展开或收起。

### 隔离 Electron 复验

证据在本机 `.tmp/record-display/`，下表为亲自查看的整窗 PNG。使用上轮合成 transport、模拟工具和独立的 `record-display` 实例，通过真实设置页操作、真实生成与持久化链路验证。只向隔离会话写入测试消息。原图旁的 `-review.png` 按宿主 1.5 倍缩放还原到界面尺寸。

| 操作 | 证据与观察 |
| --- | --- |
| 相同旧智能体配置，普通工具与两条记录混批 | `before.png` 两张卡只剩标题；`after.png` 普通详情收起，日记与思绪正文、笔尖同时可见。 |
| 全局、智能体、工具及方法 | `global-set.png`、`agent.png`、`fine-all.png`。保存后重开，工具为展开、具体写日记方法为书写时展开；`override.png` 普通工具跟随全局展开，思绪按智能体收起。`override-end.png` 日记写完收起，主动展开的思绪继续显示。清掉方法、工具和分类覆盖后，重载验证按全局生效。 |
| 同一轮完整气泡（ink8） | `stream.png` → `ended.png` → `reloaded.png`。手动收起再打开思绪，回执到达后整轮和日记自动收起，思绪仍展开，续答可见。整窗重载后两张历史卡都收起，均只有一份。`last.log` 记录流式接棒和标题命中。 |
| 长文、窄屏、普通模式 | `prefix-next.png` 已收到 14,963 字符的混批仍可读普通工具第一行。`normal.png` 查看窄屏卡头、日期换行与笔尖；`long-b.png`、`long-c.png` 和 `long-d.png` 记录紧凑模式上翻、结束和重载。日记从 11,357 字符增至 14,517 字符，卡内滚动仍为 120px。测试文本中的羽毛 emoji 在本机字体显示为方框，卡内 SVG 笔尖正常。 |
| 重挂、VCP 和旧围栏 | `virtual.log`、`back.png`、`vcp-return.png`。104 条合成历史切换布局后原生卡 DOM 已替换，恢复到 208px；上翻至列表起点再回来，VCP 日记与旧围栏都保留手动展开。 |
| 审批、失败与截图 | `approval.png` 可逐个审批或全部拒绝。首次拒绝时有重复的 JSON，修正后 `failure.png` 显示未写入和一次拒绝原因。截图预览切换四档，`preview.png`、`forced-open.png`、`preview.log` 记录结果。 |

```sh
bun --preload ./.tmp/record-display/preload.ts scripts/electron.ts dev --agent --agent-instance record-display
bun .tmp/record-display/host.ts open:ink8 auto start:pair phase:2 state shot:stream track click:.record-header:1 click:.record-header:1 phase:4 phase:5 wait:850 trace state shot:ended reload open:ink8 state shot:reloaded
bun run test:run ToolReading.test.ts tool-display.test.ts messageProcesses.test.ts useMessagePresentation.test.ts useToolResultDisplay.test.ts nativeRecordDisplay.test.ts vcpDailyNote.test.ts VcpDailyNoteNode.test.ts MessageProcess.test.ts backendGenerationObserver.test.ts richTextRendererSettings.test.ts RichTextRenderer.lifecycle.test.ts vcp-request-scan.test.ts ToolCallingItem.test.ts EditAgentDialog.test.ts agentStore.test.ts AgentEditor.test.ts exchange-policy.test.ts settingsNavigation.test.ts planMessageRegions.test.ts src/llm-apis/adapters/openai/__tests__/chat.test.ts
bun run test:backend-runtime native-tool-preview.test.ts generation-session-runtime.test.ts single-node-runtime.test.ts settings-repository.test.ts -t 'native path|preview|Gemini record|interleaved calls|edited native arguments|tool display|VCP|tool call|tool cycle|chat settings|legacy tool'
bun run test:backend-runtime settings-repository.test.ts native-tool-preview.test.ts
bun run build:tsc
bun run build:vite
```

前端与适配器 239 项通过；后台筛选 82 项通过，另跑设置仓储和原生预览两个文件 11 项通过（有交集）。编辑器搜索测试曾在并发构建时超时，改为在测试模块加载时引入目标页面，按原超时值复测通过。桌面类型检查和 Vite 生产构建通过。导入导出采用定向测试；本轮截图验到宿主预览，未另存成品。未接真实渠道、外部 VCP 服务或写入真实记录，未跑 Tauri 和移动端。
