# 普通模型渠道接入 VCP 占位宏

AIO 负责模型请求与工具循环，VCP 负责展开选中的环境预设并检索记忆。服务端需要启用 `VCPToolBridge` 和 `VCPContextBridge`。日记与知识库检索还需 `RAGDiaryPlugin`。

## 配置示例

在智能体的「VCP 环境」中添加独立的 system 预设，例如 `今天是 {{Today}}。{{VCPWeatherInfoNow}}`。日记指令可以继续使用「VCP 记忆」的 user 通知。两条消息会在同一趟桥接请求中处理。

日程等个人内容会随所选渠道发给模型，可按角色和渠道启用。工具声明由 AIO 根据智能体授权投递，迁移直连预设时请检查变量中是否还包含 VCP 工具教程。

## 实际分工

[AIO 处理器](../../../../backend/vcp/context-processor.ts)分别识别[记忆指令](../../../../shared/vcp/memory.ts)和独立的「VCP 环境」消息。普通渠道将两者合并到一次 `VCPContextBridge.ResolveContext`。聊天里的变量示例、工具回包和普通预设保留原文。

直连入口 `modules/chatCompletionHandler.js` 先消费工具禁用和媒体控制标记，执行 Tavern、确定模型，再按消息顺序调用 `modules/messageProcessor.js` 的 `replaceAgentVariables`。静态插件延迟到 `$StaticPlaceholderInjection`，与其他预处理器按 `pluginManager.preprocessorOrder` 排序。本机顺序节选：捕获 → 静态注入 → 媒体 → 记忆思维区 → RAG → 时间线 → Chrome → 人格/跨端/折叠。最后还有 Detector 和角色拆分。

| 宏或入口 | 谁处理、怎么接 |
| --- | --- |
| `[[…日记本]]`、`《《…日记本》》`、`<<…日记本>>`、`{{…日记本::Last1}}` | 当前桥已覆盖。`system` 和带系统前缀的 `user` 可承载，具体语法交给 RAG。 |
| `[[…知识库]]`、`《《…知识库》》` | RAG 的 TDB 处理器分别做直接和门控检索。AIO 还会识别 `{{…知识库}}`，但本版 TDB 没有这种语法；请使用前两种写法。 |
| `[[VCP元思考…]]`、V3、`[[AIMemo=True]]`、`[[VCPTimeLineSummary::角色]]` 等 | 当前桥已覆盖入口。时间线由 RAG 内的 `TimelinePlaceholderProcessor` 调用启用的时间线服务，按种类取首个可信声明。避免再扫召回正文。 |
| `{{Date}}`、`{{Time}}`、`{{Today}}`、`{{Festival}}`、`{{…表情包}}` | VCP 只处理 system。日期按报告时区计算；表情包依赖 `server.js` 的 `cachedEmojiLists`，桥接与聊天入口共享同一个 Map。AIO 小写 `date/time` 继续按本地宏处理。 |
| `{{VCPWeatherInfo}}`、`{{VCPWeatherInfoNow}}`、`{{VCPNextSchedule}}`、论文、论坛等 | system 静态注入阶段，通过 `getAllPlaceholderValues()` 取实时注册的值。`[[VCPStaticFold::Lite]]` / `Full` 放在同一文本段，Auto 可能触发向量计算。每个名称在请求内只注入一次。 |
| `{{Var…}}`、`{{Tar…}}`、`{{SarPrompt1}}`、`{{SarPromptAll}}` | Var/Tar 只认 system；`.txt` 由 TVS 读取并递归处理部分变量。Sar 还接受指定的系统型 user 前缀，包括 `[系统通知]`，依赖实际模型名。配置内容可能嵌入工具教程。 |
| `{{agent:别名}}`、`{{toolbox:别名}}`、裸别名 | 原生入口允许 system 或以 `[系统提示:]`、`[系统邀请指令:]` 开头的 user。跨消息共享 Agent 与 Toolbox 去重状态。`[系统通知]` 对这两类无效。 |
| `{{VCP…}}` 工具说明、`{{VCPAllTools}}`、`{{VCPDynamicTools}}`、`{{VCPJevToolCatalog}}` | 生成 VCP 的调用说明，和 AIO 实际授权的方法范围可能不同。AIO 管循环时由工具投递计划提供声明；工具可调用性不能靠展开文本获得。 |
| `{{VCPChromePageInfo}}` | 虽列在 manifest，`ChromeBridge` 初始化时会清掉静态值。由 `pageInfoPreprocessor.js` 在当次请求采样，留在 VCP 直连路径。 |
| `{{VCPTavern::…}}`、记忆思维区、OneRing、ContextFoldingV2、角色拆分 | 可能增删、移动消息或写入跨端记录。现有 AIO 回填按位置校验角色、条数和工具调用，不能直接套整条管线。 |
| `{{TransBase64+}}` | 1.2 版桥接器从选中的「VCP 环境」原始模板读取开关。触发记忆检索时仅转写最近一条真实用户消息的内嵌媒体。`ImageProcessor` 复用 VCP 转写配置和 SQLite 缓存；AIO 在发送给桥的副本里按附件记录移除自动引用列表，VCP 用正文和转写描述检索。返回原始消息及检索追加的附件，转写失败时沿用原消息检索。 |
| 截图、摄像头、异步结果、`[[VCPToolUse=Forbidden]]` | 分别涉及设备采集、任务状态或执行策略，交给对应能力处理。 |

## 执行边界

- [智能体来源](../../../../shared/vcp/agent-contribution.ts)保存 `environment.enabled` 和 `environment.template`。独立 system 模板按 VCP 语法原样投递。预设消息支持启停、位置和渠道筛选。统计只估算；模型请求确定走 VCP 时由上游处理。
- `ResolveContext` 接收 `{ messages, model, environment }`。`environment` 为选中的 system 消息下标，按请求顺序逐段处理。模板变量使用原生 `replaceAgentVariables`，在嵌套展开中跳过服务端连接配置、工具目录、异步任务查询和已知工具教程变量。定制模板里直接写入的工具说明仍是普通文本，使用前请检查内容。
- 静态值取自 `getAllPlaceholderValues()`，允许天气、当前天气、日程、论坛、Arxiv 和 CrossRef 论文。`injectStaticPluginPlaceholders` 按请求去重，注入结果暂以内部标记占位，RAG 完成后再原位填入，避免论坛正文意外触发召回。环境模板本身或 Agent/TVS 引入的日记可以触发原生检索。
- 清单在 `VCPContextBridge.capabilities.contextMacros` 携带日期、`SarPromptAll`、可用静态宏和表情包名称。变量、角色与工具箱别名由用户填写。仅分布式工具桥可请求环境展开，AIO 将上下文方法标为内部调用。旧版桥保留日记召回。
- Sar 匹配使用组装上下文时的绑定模型 ID。虚拟渠道后续切换候选模型时，已有上下文沿用首次展开结果。OneRing 等依赖服务端托管对话的功能留在直连路径。

## 验证记录

- Electron 开发版通过上下文分析器请求本地 VCP。一次任务返回 5 条消息，星期和农历已展开，记忆通知保留在 user 消息，原日记指令已替换。
- 隔离样例覆盖角色 → TVS → 静态宏与日记、工具说明过滤、Sar 模型匹配、Toolbox、跨消息去重、媒体保留、折叠和静态正文隔离。实际预览未发送给外部聊天模型。
