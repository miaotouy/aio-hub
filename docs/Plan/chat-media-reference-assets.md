# Chat 附件用作 Agent 生图参考：施工范围

状态：已实施。范围：桌面 Chat → `media-generator:agent.generate_image` / `inspect_image`。

实现中，关态生成图片以有序结果 ID 回执供模型继续引用；历史重建沿用生成时的回送选择。重新解析一条保存的工具请求时没有当初的模型请求范围；带参考图的调用需从当前分支重新发起生成。VCP 有可匹配的分段工具节点时将成品挂在该节点，未分段的回复将成品保存在接收回调的回复节点。

## 用户契约

Chat 在送给模型的对应消息末尾附上有序清单，例如 `附件 2 · 海边.jpg · asset_id: <id>`。编号按该消息的附件顺序，沿用已有占位符的附件序号；工具只收 `reference_asset_ids: ["<id>", ...]`。按调用顺序提交原图，支持同一分支跨消息引用。省略该参数沿用文生图。原始消息和用户输入侧保持原样。生成后的图片在对应工具消息中呈现。

### 按需查看图片

角色单独启用「查看图片」后，Agent 可从当前上下文使用 `inspect_image`，传入附件清单或生成回执中的 `asset_id`，并可用 `question` 注明要查看的细节。关闭自动回送时，生成先给回执；主动调用才把所选原图送给视觉聊天模型。纯文本模型沿用图片转写设置，查看结果随工具消息回传，聊天保留原有成品卡片。

## 施工路径

1. **Chat 上下文。** [消息入库](../../src/backend/chat/message-input.ts)已经按 `attachmentIds` 顺序从库里取 `Asset`。[历史加载器](../../src/backend/chat/pipeline/processors/session-loader.ts)同时构造历史消息与 `pendingInput` 预览，桌面前端复用同一处理器。建议在这里用一个格式化函数把清单附到所属消息的文本部分，保留 reasoning parts 与重放规则。[转写处理器](../../src/backend/chat/pipeline/processors/transcription-processor.ts)的 `【file::id】` 仅在有占位符时替换；开关关闭时提前返回，转写成功又会移除相应 `_attachments`，故单改占位符或最终二进制解析都会漏。只对资产库图片生成可调用 ID；已入库的工具结果 `localMedia.assetPath` 可用于下一轮改图，只有本机路径的工具结果不冒充资产。正文、转写和 PDF 转出的图片页不提供新的资源 ID。
2. **工具调用归属。** [本地工具循环](../../src/backend/chat/tool-cycle-runtime.ts)已有后台创建的 session/generation 归属；[工具执行上下文](../../src/backend/tools/types.ts)目前仅公开 `chatSessionId`。建议随当前轮工具执行在后台传可引用的图片 ID 集合，取自这一轮实际纳入上下文的消息附件元数据；不从正文或参数声明里提取授权。这样其他会话/兄弟分支的有效 ID 也不能触发上传。清单与集合共用图片筛选规则。注意[编排器](../../src/backend/chat/execution/chat-orchestrator.ts)在每轮工具结果后推进节点，不能用生成起点或窗口当下的 active leaf 代替本轮。Chat 走[受信 VCP 回调](../../src/backend/chat/single-node-runtime.ts)时要传相同范围；无聊天归属的调用若传引用，返回明确错误，普通文生图照旧。无需新增持久索引或协议。
3. **Agent 入参和资产解析。** [动态方法定义及 buildOptions](../../src/backend/media-generation/tool.ts)仅给图片方法加可选 `array`；工具注册表已有 JSON 数组归一化。单独消费该参数，逐项校验字符串、归属、库记录及图片类型，整组按序准备，失败时不提交残缺请求。利用[已有资产查询](../../src/background-runtime/assets/runtime.ts)与[媒体后台装配](../../src/background-runtime/services.ts)解析可信文件引用。不要将 ID 列表当作模型生成参数透传。工作台 `MediaTask.input.referenceAssetIds` 当前收的是相对路径，是任务卡预览字段，不能直接用作此协议。
4. **请求适配。** 专用图片端点使用 `inputAttachments`；[OpenAI 图片适配器](../../packages/llm-core/src/providers/sync-media.ts)遇到参考图已会构造 `images/edits` multipart。对于 `preferChat` / Responses，要构造含提示词和图片的用户消息：Agent 当前预填纯文本 `messages`，[Responses 执行器](../../src/llm-apis/adapters/openai/responses-executor.ts)仅在消息为空时才用附件补建消息。检查绑定虚拟渠道时实际候选走哪一种输入形式，沿用渠道层回退；避免同时重复送图。数量上限按实际适配器处理，例如 SiliconFlow 当前只取前三张；超限应显式反馈。后台优先复用已有宿主文件传输，按渠道需要处理图像，避免沿用工作台 Vue store 或把图片塞进工具参数。

## 生图完成后：Agent 检查与用户交付

- **已有回传。** `generate_image` 返回 `assetIds` 和 `localMedia`；[聊天编排器](../../src/backend/chat/execution/chat-orchestrator.ts)先保存工具节点，再决定是否继续推理。[现有生图集成测试](../../src/backend/chat/single-node-runtime.test.ts)在视觉聊天模型场景检查下一次模型请求里同时有图片数据和资产 ID。静默结束或达到迭代上限时可能没有下一次请求。工具成功、图片送达模型、模型给出检查意见是三件事。
- **默认检查策略。** 正常续轮时沿用 Chat 的原图/转写策略；已收到图片的视觉 Agent 可以直接检查用户关心的细节，多图沿用结果顺序和资产 ID。普通生图直接交付；用户要求核对或修改时再比较，明确发现偏差时才建议改图或按用户授权继续。纯文本模型可利用已有转写，向用户区分“依据描述”和“已看图”；仅收到 ID 时只报告生成状态。工具说明可简短提示查看随结果附上的图、继续修改时使用 `reference_asset_ids`。用资源管理工具查元数据或按路径重读，均不能给纯文本模型增加视觉能力。若后续确有“纯文本 Agent 按指定问题验图”的需求，再评估按 ID 委派已配置视觉模型，独立计算成本和权限。
### 自动回送生成图片

在「媒体生成 → Agent 调用 → 图片」增加「自动将生成图片发给 Agent」，建议默认开启以保留现有视觉模型体验。它控制生成图片进入模型上下文，与聊天卡片展示、结果入库和 Agent 持有结果 ID 分开。关闭后仅回传成功状态、数量与有序的结果 ID，仍可指定结果继续改图；自动续轮及重建历史均跳过这批结果的图片与转写。用户之后主动把该图作为普通附件发送，走正常附件逻辑。

| 回送设置 | 接收结果的聊天模型与转写策略 | 期望送达 Agent |
|---|---|---|
| 关闭 | 任意 | 结果回执；为本次回送新增的读图与转写调用为零 |
| 开启 | 有视觉，策略选原图 | 沿用 Chat 的图片输入 |
| 开启 | 无视觉，或策略要求转写，且转写开启 | 复用现有转写；缺少结果时按原策略创建/等待任务，成功后送描述或 OCR 文本 |
| 开启 | 无视觉且转写关闭，或所需转写不可用 | 保留成功回执与 ID；告知本次没有可用的图片内容。用户仍可查看成品 |

**原实现与改动。** [发送前预处理](../../src/backend/chat/execution/single-node-executor.ts)只收集 `node.attachments`，工具生成图保存在 `node.localMedia`，因此新图不会仅因接收模型缺少视觉能力而在这一步自动创建转写。[解析层](../../src/backend/chat/context-utils/attachment-resolution.ts)可复用资产已有的转写，但缺少结果时可能保留原始媒体。施工时只将允许回送、已入库的结果图按 ID 纳入现有预处理，沿用转写配置、去重和失败规则。能力取聊天模型的 `vision`，与生图模型的能力分开。UI 始终保留结果引用；在 Chat 上下文和受信 VCP 回传各自的模型输出边界执行过滤，尤其注意 VCP 会直接展开 `localMedia`。不影响其他工具返回的媒体。验证关态时同时检查请求无图、无转写任务、聊天仍可见图；开态覆盖无视觉模型新图转写与转写不可用的回执。

- **用户界面。** 桌面 [MessageRow](../../src/tools/llm-chat/components/message/MessageRow.vue) 将工具节点交给 [ToolCallMessage](../../src/tools/llm-chat/components/message/ToolCallMessage.vue)，后者当前以执行结果文本、预览和详情为主。建议直接消费该节点 `localMedia` 中已入库的图片：单图显示大缩略图，多图按顺序展示，点击使用现有[图片查看器入口](../../src/tools/llm-chat/components/AttachmentCard.vue)浏览原图。折叠工具参数与执行详情仍能看图；即使没有后续助手回复、或刷新会话，也从已保存的工具节点显示同一组结果。无需让 Agent 再发 Markdown 图片链接；路径、ID 和执行 JSON 留在详情。资产已移除时在原位置标明。一次并行多个工具时，当前节点把结果 `localMedia` 合并为一组，第一版按节点展示，避免猜测每张图片属于哪个调用。
- **验证重点。** 沿用现有视觉模型请求断言；另在真实桌面 Chat 走一次多图生成、折叠与重开会话，确认图片仍可点开且不会重复出现。用户是否看见图片不依赖模型有没有评价作品。

## 验证与收口

优先扩展[现有 Chat 生图闭环](../../src/backend/chat/single-node-runtime.test.ts)：两张附件跨轮按倒序引用，检查最终图片编辑请求的图片内容及顺序，并保留原有无参考图用例。另覆盖一条 Responses/聊天式请求，验证实际请求体带图；传入另一分支的有效 ID 时验证未发起图片请求。上下文用例围绕转写开关和草稿/历史一致性，避免为清单文案加快照。

沿用现有资产入库、生成队列、审批与结果回传。手动投送工作台、视频/音频参考、移动端属于独立入口。施工完成后把稳定契约同步至 Chat 附件与媒体生成 Agent 架构文档。
