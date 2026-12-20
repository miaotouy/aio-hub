# 原生工具调用的历史编辑、回放与重新解析

2026-12-20 · 已实现。隔离组件走查通过，完整宿主交互待验证。

## 从一个空白编辑框复现

找一轮只有原生函数调用、没有正文的助手消息（例如连续执行 Shell 的步骤组）。展开组，编辑其中的**助手请求**。普通编辑框只有「编辑消息内容、拖入或粘贴文件…」，高级「消息数据编辑器」可以在节点 JSON 的 `metadata.toolCallsRequested` 看到工具名、参数、请求 ID 和状态。用户想改一行脚本，需要在整份节点数据里寻找它。

## 先核对已有入口

- `components/message/MessageContent.vue` 的 `initEditMode` 复制 `content` 到 `draftParts`，空数组时创建正文；选择器可切换正文、思考。`saveEdit` 和 `saveToBranch` 传内容块和附件。`MessageDataEditor.vue` 是整节点 JSON 编辑入口。文本协议的调用可以随正文编辑；`toolCallFormat: "native"` 的请求独立存放。
- 消息更多菜单（`messageToolbarActions.ts`、`MessageList.vue`）和会话树（`GraphNodeMenubar.vue`、`GraphNodeDetailPopup.vue`）已有「重新解析工具」。[上次兼容性修复](./backend-migration-feature-audit-20261207.md)覆盖的是在不同投递配置下执行**历史文本调用**。`src/backend/chat/execution/chat-orchestrator.ts` 的 `reparseText` 首轮跳过模型，取 `getMessageText`，禁用该轮 `nativePlan`。这条路径没有直接从历史原生请求构造执行计划。工具结果后的补答 `retryToolReply` 也要与再次执行区分。
- `src/shared/chat/types/message.ts` 区分助手请求、结果节点的 `toolCall(s)` 及 `nativeToolExchange`。修改前，`session-loader.ts` 对相邻请求和结果检查父子关系、完成状态、目标渠道/模型与展示正文，正文相同即可能复用旧快照。合成桩复现了高级编辑 A → B 后，两处实际组装仍使用旧调用 ID 和 A。

## 建议的交互与写入边界

1. 复用普通编辑的内容块选择器，为每个原生请求增加「序号 · 工具名」。无正文时选中第一条调用，允许添加正文；有正文保留原编辑位置。并行请求可逐个切换，支持字段和 JSON 编辑，长脚本多行显示。调用 ID、执行状态和历史结果只读。核实原始参数和展示参数的类型差异，嵌套对象、数组、布尔值和字符串往返不失真。高级编辑保留。
2. 保存与保存到分支只编辑历史，取消无副作用。请求已变更时避免复用旧交换记录，保留旧结果的真实来源、明确标识参数已变更；核查所有直接结果分支、撤销/重做、重载、压缩和实际请求组装。未修改的原生交换仍可正常回放。
3. 复用「重新解析工具」入口，明确列出本次执行的调用及参数，区分单条与整批。按当前工具目录和权限重新校验，沿用审批、拒绝、取消与静默执行逻辑。显式执行后用新的调用身份和结果分支，保留原分支；避免把历史回执套在新参数上。文本调用和上游托管调用保持各自执行边界。

## 验收样例

用无副作用的测试工具记录入参和调用次数。覆盖无正文、思考加调用、正文夹调用、多调用、无效 JSON、工具已移除和审批被拒。改 A 为 B，分别检查普通/高级保存、新分支、撤销重做后的展示及回放；保存和补答均应零次执行，明确重跑只执行所选请求一次，原结果可追溯。消息列表和树图两个入口都走一遍，回归历史文本调用在原生渠道下的重新解析。

## 原生 DailyNote 的日记卡片

本项独立验收，和编辑、回放共用原生调用身份与请求参数。先读 `tool-calling`、`vcp-connector`、`rich-text-renderer` 架构。用合成消息走查，不写真实日记。

### 复现和接入位置

- 对比同一份新建、更新请求：文本协议经 `VcpToolNode.vue` → `utils/vcpDailyNote.ts` 的 `resolveDailyNoteDisplay` → `VcpDailyNoteNode.vue`。旧日记围栏已有处理；`MessageContent.vue` 的 `hostedToolProps` 还会把部分上游托管调用送到 `VcpToolNode`。保留这几条路径。
- 本地原生调用查 `components/message/NativeToolProgress.vue`、`MessageContent.vue` 和 `ToolCallMessage.vue` 的单条、批量参数展示。`MessageProcessRows.vue` 的 `visibleMembers` 会在后续结果已带同一请求 ID 和原始参数时隐藏纯请求行。只在助手行挂卡片，紧凑模式可能整张消失。
- 核对 `src/backend/chat/execution/` 下 `native-tools.ts`、`native-tool-preview.ts`、`chat-orchestrator.ts` 和 `src/shared/chat/types/message.ts`。从计划到流式、助手 `toolCallsRequested`、结果 `toolCall(s)`、持久化重载逐段确认稳定身份。按需保留可选 `toolId`（核对 `vcp:DailyNote`）、`methodName`（`create` / `update`）。显示名称可能本地化；旧记录缺少可信身份或参数畸形时保持通用参数展示。不要凭 `Content` 字段识别任意工具。

### 展示和验收

1. 将确定身份的原生请求参数适配到现有 `DailyNoteDisplay`，允许直接引用渲染器组件。沿用原解析与展示逻辑，不拼 VCP 文本再解析，不建通用注册框架。核对 `RICH_TEXT_CONTEXT_KEY`、资源解析、样式和 `useRendererNodeState`，同批多项折叠互不串位。
2. 有配对回执时可在回执参数区展示卡片，仅使用该次请求的真实参数；无回执、含正文、部分完成时保证请求可见。按请求逐项去重，不能吞其他工具或正文。参数改过的请求和旧结果分别保留来源。回执文本、状态、错误、复制与原始 JSON 继续可查；流式半截参数先通用显示。拒绝、失败或取消时不能暗示写入成功。
3. 普通和紧凑各走一遍：新建含 Markdown 和标签，更新对比与空替换删除，同批两条日记混一个普通工具，流式到完成再重载，未知身份、坏 JSON 和相似工具回退。每次匹配的请求只出现一张卡；实查折叠、资源和深浅主题。回归 `src/tools/rich-text-renderer/utils/__tests__/vcpDailyNote.test.ts`，只补上述实际风险对应的用例。

## 实施记录

- 普通编辑在内容块选择器加入原生调用；无正文时默认选中第一条。字段视图适合长文本，JSON 视图支持任意参数类型。保存与分支保存沿用会话树操作，原分支回执继续保留执行时参数。高级编辑修改旧式字符串字段时，按旧原生参数恢复未修改字段的类型。
- 回放逐项核对请求、回执及原生交换，核对失败时用带来源的文本保留编辑后参数和历史回执。预览、发送和新压缩材料共用历史投影，在途摘要按来源版本核对。已保存的摘要按生成时的快照进入上下文。
- 消息列表与树图沿用「重新解析工具」。用户可逐条或整批选择，后台按当前本地原生工具声明校验后走现有审批。新分支分配新的调用 ID。原生补答禁用工具执行，文本历史沿用原入口。旧记录只在能从保存的原生交换恢复函数身份时支持重跑。
- DailyNote 根据 `vcp:DailyNote` 和 `create` / `update` 使用现有日记卡片。可配对的单项由回执区展示，未配对或参数有变更的请求保留在助手区。紧凑组保留原生请求行的编辑与重跑入口。流式参数沿用渐进预览，调用保存后由请求区或回执区展示卡片。

## 验证记录

合成桩的首次运行记录了问题：预览和模型传输桩均收到 A，参数 B 缺失。修正后两处都显示 B，原 A 回执按历史结果保留。重点用例覆盖普通、高级及分支保存、撤销重做、重载、审批拒绝、工具移除、只重跑所选一条，以及补答期间调用次数保持不变。

Bun 定向验证通过 27 条真实组装与生成用例、38 条编排与压缩用例、69 条前端用例。前端覆盖原生参数的类型往返、DailyNote 的逐项回退和配对去重。类型检查和 Vite 生产构建通过。日志位于 `.tmp/native-fc/`。

本机 Rust 原生库构建在 rustup 初始化时报 Windows 错误 183。后台用例沿用同仓已有的文件元数据 addon，覆盖生产 ABI 调用路径；本轮原生库重编未验证。首轮隔离 Edge 访问回环页面遇到 `ERR_NETWORK_ACCESS_DENIED`。随后在宿主重跑，补齐测试页的 Tauri 窗口与 IPC mock、使用本地 HTTP 图片和实际保存按钮名称后，`.tmp/native-fc/verify.ts` 通过。合成批次中两张日记卡可独立折叠，切换紧凑样式、深浅主题和移除配对回执后数量正确；图片加载、字段修改与保存事件、整批勾选已核对。样例直接挂载消息组件，未覆盖完整宿主消息列表的行过滤、树图菜单操作或本机附件协议。
