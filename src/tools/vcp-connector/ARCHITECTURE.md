# VCP Connector: 架构与开发者指南

> 最后更新：2026-11-27

> 存储清创：历史与表情包索引由后台进程内所有者协调。旧私有块读取时忽略，普通写入剥离；历史业务顺序保存为 `sequence`，清空重试限当前所有者内存；索引来源保存为 `source`，真正旧 URL 索引迁移保留原字节备份。文件外传权限与设置共用文件队列，归档恢复期间等待后再读取。

本文档描述 `vcp-connector` 模块的内部架构、设计理念与数据流，为后续开发和维护提供清晰指引。

VCP 的 OpenAI 兼容流若带 `vcp_incomplete: true`，聊天保留已收到的推理、正文和该帧说明，本次调用按「上游响应未完成」结束。即使同批次还有 `finish_reason: stop` 或 `[DONE]`，也沿用失败状态。

## 1. 模块定位

### 1.1. 什么是 VCP？

**VCP (Variable & Command Protocol)** 是一个开源的 AI 能力增强与进化中间层（[GitHub: VCPToolBox](https://github.com/lioensky/VCPToolBox)）。它是一套完整的 **AI Agent 运行时生态系统**，其核心目标是在 API 层面深度整合三大要素：

- 🧠 **AI 推理引擎** — 对接各类大语言模型，提供统一的对话与工具调用管道
- 🛠️ **外部工具执行** — 通过 70+ 官方插件（涵盖文生图/视频、联网搜索、浏览器控制、文件操作、物联网等）赋予 Agent 丰富的执行能力
- 💾 **持久化记忆系统** — 基于 TagMemo "浪潮"算法的语义动力学 RAG、元思考链、AgentDream 梦系统等，实现 Agent 的长期记忆与认知进化

VCP 的整体架构是一个 **星型分布式网络**：一台 VCP 主服务器作为核心调度中心，多台分布式节点通过 WebSocket 连接到主服务器，将各自的本地插件注册为"云端插件"。主服务器在 AI 需要调用工具时，会智能路由到本地插件或远程节点执行，并将结果透明地回传给 AI。

VCP 主服务器在运行时会通过 WebSocket 广播多种运行时事件（如 RAG 检索详情、元思考链推理过程、Agent 间私聊预览等），供外部客户端监控和调试。

### 1.2. vcp-connector 的定位

`vcp-connector` 是 AIO Hub 中用于 **连接和对接 VCP 生态** 的桌面端工具模块。它通过 WebSocket 与 VCP 主服务器建立连接，提供三大核心能力：

1. **消息监控 (Observer)**: 实时接收并展示 VCP 服务器广播的各类运行时消息，包括 RAG 检索详情、元思考链、Agent 私聊预览、AI 记忆回溯和插件步骤状态。作为 VCP 系统的可视化调试窗口。
2. **分布式节点 (Distributed)**: 将 AIO Hub 注册为 VCP 分布式 network 中的一个节点，向 VCP 主服务器暴露本地工具方法，使 VCP 网络中的 AI Agent 可以远程调用 AIO 的能力。
3. **工具桥接 (Bridge)**: 动态发现并接入 VCP 服务器上的原生插件，将其映射为 AIO 内部工具。支持双向工具共享，极大扩展了 AIO 本地 Agent 的执行边界。

三种模式可独立启用，也可同时运行（默认 `both` 模式包含分布式与监控，桥接功能在分布式连接基础上按需开启）。

---

## 2. 核心概念

### 2.1. 连接模式 (VcpConnectionMode)

| 模式          | 说明                                              | WebSocket 端点                                      |
| ------------- | ------------------------------------------------- | --------------------------------------------------- |
| `observer`    | 仅监听广播消息，不参与分布式调用                  | `/vcpinfo/VCP_Key=<key>` 与 `/VCPlog/VCP_Key=<key>` |
| `distributed` | 仅注册为分布式节点，不接收广播消息                | `/vcp-distributed-server/VCP_Key=<key>`             |
| `both`        | 同时建立三条 WebSocket 连接，兼具监控与分布式能力 | 上述三个端点同时连接                                |

### 2.2. 消息类型 (VcpMessageType)

VCP 服务器广播的消息分为六种类型，每种对应不同的 AI 运行时事件：

| 类型                         | 标签   | 颜色 | 说明                                                         |
| ---------------------------- | ------ | ---- | ------------------------------------------------------------ |
| `RAG_RETRIEVAL_DETAILS`      | RAG    | 蓝色 | RAG 向量检索详情（数据库、查询、评分、标签匹配）             |
| `META_THINKING_CHAIN`        | Chain  | 紫色 | 元思考链的多阶段推理过程                                     |
| `AGENT_PRIVATE_CHAT_PREVIEW` | Agent  | 黄色 | Agent 间私聊的查询与响应预览                                 |
| `AI_MEMO_RETRIEVAL`          | Memo   | 绿色 | AI 记忆/日记回溯的提取结果                                   |
| `PLUGIN_STEP_STATUS`         | Plugin | 灰色 | 插件执行步骤的状态变更                                       |
| `vcp_log`                    | Log    | 灰色 | VCP 运行时日志（工具执行状态、任务通知、错误报告、成功提示） |

### 2.2.1 通知策略

消息监控中的六类 VCP 消息都可以独立选择通知输出方式：`关闭`、`仅浮动`、`通知中心` 或 `同时`。

- `notificationMode` 是通知总设置，作为未覆盖消息类型的默认值；默认值为 `关闭`，以避免高频 WebSocket 事件打断操作。
- `notificationModes` 是按 `VcpMessageType` 保存的可选覆盖；移除覆盖后，该类型立即恢复跟随总设置。
- 通知策略只控制 `customMessage` 浮动提示与 AIO Hub 通知中心写入，不影响 VCP 消息接收、监控列表、统计或历史持久化。
- 通知中心条目附带 `vcpMessageType` 元数据，便于后续按来源和消息类型扩展筛选。

### 2.3. 工具共享机制

#### 2.3.1. 暴露工具 (AIO -> VCP)

分布式节点通过以下机制将 AIO 的工具暴露给 VCP 网络：

1. **自动发现**: 从后台目录投影读取已启用服务的 `agentCallable` 或 `distributedExposed` 方法。标记 `requiresVisualPreview` 的方法只在桌面视觉模型本地续轮中提供。
2. **手动指定**: 通过 `exposedToolIds` 选择后台目录中的可分布式调用方法；`disabledToolIds` 优先关闭对应方法。
3. **黑名单排除**: 通过 `disabledToolIds` 列表禁用特定工具。
4. **内置工具**: `internal_request_file` 按节点的原始文件外传开关暴露。

渠道设置与聊天共用当前分布式连接的注册清单。连接建立或清单变更时，节点发送 `register_tools`。收到 `register_tools_ack` 后标记为服务端已确认；兼容无回执的服务端，1.5 秒后使用已发送的清单，界面标记为“注册清单已发送”。等待注册或注册失败期间暂停通过该节点投递 AIO 文本工具，断线清空清单。统计只计入对外提供的 AIO 工具和方法。

#### 后台分布式执行

`VcpNodeProtocol` 通过 `vcpTools.submit` 提交请求。Bun 按工具 ID／命令别名解析后台方法，复用参数类型转换、全局设置与领域执行；保存态分布式配置决定暴露范围，受理、执行及领域审批前后均检查当前权限。内部方法保持独立私有入口。

角色管理、Skill、媒体生成和文件交互工具的资产媒体查看、路径查询回调都要求角色工具权限和节点方法暴露；Skill 还需角色绑定该技能。服务端声明 `aioAgentCallback` 后，AIO 只向该连接对应的聊天 API 发出短时回调凭据。VCPToolBox 从 HTTP 请求上下文读取凭据，只通过 `execute_tool.data.aioCallbackToken` 回传给对应连接，模型参数 `maid` 用于显示。凭据只标识发起角色与请求，回调提交时读取该角色当前已保存的工具配置。请求结束或取消后凭据失效。原生网络跟随重定向时去掉回调头。未支持此能力的服务端仍可调用原有无需角色的分布式工具。

**多实例直连**：连接协商成功后，AIO 在同源、同路径前缀的 `/v1/chat/completions` 和 `/v1/chatvcp/completions` 请求中用 `x-aio-vcp-callback` 绑定当前分布式连接。VCP 按连接 ID 构建本次聊天的工具说明与动态清单，默认只用 VCP 本地插件和发起节点的工具。分派前再次核对在线状态与工具清单；原连接断开或撤下工具时，已绑定的调用报错。重连间隙，同一已协商端点收到 `local-only`，只使用 VCP 本地插件。未协商、其他地址或未携带绑定的请求沿用原路由。

显式写 `工具名#设备` 或 `_target_device` 时，目标须是精确连接 ID 或能唯一匹配在线节点的设备名、别名。跨节点调用只带业务参数；当前角色的回调凭据留在发起连接。定时任务记录执行目标，原连接断开后需重新安排。以上约束针对工具分派，日记库和监控广播仍由同一 VCP 共享。

同一接收端与请求身份派生稳定操作身份，重试复用持久任务与结果；参数冲突报错。任务记录来源为 VCP，接收端展示 origin，完整连接地址仅参与临时执行及指纹。文件审计复用任务摘要。

窗口负责协议拆包、后台审批展示及结果包装。手动暴露清单与选择界面均使用后台目录投影，原窗口 Registry 执行链已移除。连接、节点配置、WebSocket、协议控制器与历史持久化均由 Bun 持有。

#### 2.3.2. 桥接工具 (VCP -> AIO)

Bun 的 `VcpBridge` 从已连接的分布式端点读取 `get_vcp_manifests` 清单，将每个插件注册成后台 `ToolService`，标识保持 `vcp:<plugin>`。原生方法参数读取显式 AIO 数组或对象 JSON Schema，旧版教程和示例用于文本投递；后台校验插件、命令与参数，并在执行前复检保存态桥接开关和禁用列表。桥接方法进入统一工具目录，可由普通工具入口和已授权 Agent 调用。

桥接工厂注册、撤下时更新运行态的 `distributed.bridgeRevision`。窗口收到新修订或后台换代时，重新读取工具目录；如已有读取在途，待其结束再取一次。聊天工具面板开启时也会更新目录。

桥接工具媒体优先引用已绑定本机连接的产物，其余内联媒体导入资产库。工具结果保留正文及附件引用，聊天预览、模型续答和历史回放复用附件管道。原生工具回填保留调用与回执配对，随后发送媒体。插件回包和文件归属见 [VCP 桥接工具附件存储](../../../docs/design/vcp-bridge-tool-attachments.md)。

清单中的 `configSchema` 转成后台目录的 `settingsFields`，字段类型、默认值与保存值由 Bun 校验。桥接工具详情提供全局配置表单，Agent 编辑器从同一目录生成覆盖表单；字段名按字面键处理，说明作为文本展示。执行依次合并默认值、全局保存值、Agent 保存值和显式参数。通用目录和运行态清单隐藏私密字段的默认值，专用设置响应按需返回。窗口的 `VcpBridgeFactory` 保留手动刷新门面。

单工具配置通过 `tools.getToolSettings/saveToolSettings` 读写。保存请求携带目标修订与字段修订，后台只更新目标配置，保留其他工具及离线工具的记录；同值重试返回当前回执，旧字段或并发编辑返回可恢复冲突。成功保存使用无载荷 `tool-settings://changed` 通知窗口，后续调用读取新值，在途调用继续使用接受时的设置。表单保留编辑稿与未应用的 JSON 文本，显式重新加载后接收最新配置和字段。

### 2.4. 异步任务集成

`VCPToolBridge` 在清单中提供 `pluginType` 和 `communication.timeout`（毫秒）。`synchronous` 插件等执行完成才回包，AIO 按插件时限加 5 秒等待，缺少有效时限时按 VCP 默认的 60 秒加 5 秒计算。上下文桥同样等待执行完成，时限见下文。其余类型和未标注类型的普通工具沿用 30 秒初始响应时限。AIO 等待超时后，远端工具可能仍在运行。

远端返回 `taskId` 后，原有后台工具任务继续持有资源租约；`vcp_tool_status` 更新同一任务的进度，`vcp_tool_result` 按初始请求身份或远端任务身份结算最终结果。重复受理回执保持等待。远端异步等待跟随任务租约及 Agent 的显式超时。

断线、关闭桥接或清单替换时，后台排空桥接工厂并结束相应本地等待。远端取消协议尚待服务端对接；本地取消回执提示用户在服务端确认实际执行状态。显示、通知等连接设置保存保持现有桥接任务继续执行。

#### 2.4.1. 分布式执行超时与取消

AIO 暴露给 VCP 主服务器的分布式工具 manifest 会在 `communication.timeout` 中声明 120 秒超时，避免 VCP 主服务器按默认 60 秒提前判定长耗时文件、目录或解析操作失败。AIO 节点本地执行侧保留略短的 115 秒保护，确保真正卡住时由 AIO 先回传明确的 `tool_result` 错误。

VCP 节点支持图片异步交付。角色和节点同时开放 `generate`、`get_task_status` 后，传 `kind: "image", async: true` 可先取任务号，再由原会话同一角色经同一节点来源查询。发图仍走文件外传检查，取消入口限本地。受理后原协议请求结束，后台队列继续生成。后续查询使用新的会话回调授权，核对原 WebSocket origin，并按当前配置决定能否回图。

分布式工具注册能力声明 `cancelTool`，协议消息类型支持 `cancel_tool`，服务端可按 `requestId` 取消在途执行。协议控制器的显式取消、断线和超时转交后台任务取消；受理回执迟到时继续补发取消。同步任务和异步生图受理前的审批、预检受 115 秒期限约束；页面刷新后任务继续持有待处理审批或执行，应用重启保留终态／中断回执。协议观察和连接回调随后台连接代管理，页面刷新保留正在处理的请求。

远程工具若需要真正释放文件扫描、网络请求或其他长任务资源，必须消费传入的 `ToolContext.signal`；仅依赖 VCP 返回错误不能保证本地任务停止。

#### 2.4.2. 分布式媒体结果

工具的普通对象结果与 `ToolMethodResult` 信封均可携带 `localMedia`。本地聊天通过发送管道消费该引用；分布式节点在 `execute_tool` 的同一次执行内完成安全读取，再返回 `result.content`，使 VCP 服务端下一轮请求直接包含媒体。

- 文本使用 `{ type: "text", text }`，媒体使用 `{ type: "image_url", image_url: { url: "data:<mime>;base64,..." } }`。VCP 的工具结果格式化器读取顶层 `content`；媒体处理管道通过 data URL 的 MIME 识别图片、音频和视频。模型输入支持与 VCP 媒体转换设置继续适用。
- 单次、纯文本批次和混合媒体批次统一返回顶层 `content` 内容块；批次按执行顺序平铺文本和媒体。工具自带的合法内容块直接复用；字符串与普通对象补为 `text` 块，业务对象数组作为文本数据序列化。`ToolMethodResult` 在文本与媒体两类调用中均解包，原始媒体引用从传输结果中移除。工具已提供可读内容块时，领域 `data` 留在工具与审计中，避免 `data.content` 遮蔽顶层内容块并重复传输正文。
- 批次中包含显式 `success: false` 的业务结果时，聚合结果保留失败标记。
- 媒体读取与 `internal_request_file` 共用 Bun 安全外传入口。后台持有文件描述符、保存态开关、沙箱、路径规则、大小限制及持久任务审批；每块读取前后复检。同一接收端跨窗口统一限制 2 并发、每分钟 20 次，115 秒到期回收。窗口展示后台审批，Bun 协议客户端组装分块结果，审计展示接收端 origin。引用中的本地审批标记与外传授权独立，审批区仍需确认外传。
- 安全读取与结果转换计入分布式执行超时，取消后停止后续读取；文件不可访问、权限拒绝或传输关闭时回传明确错误。任务仅保存路径、大小、MIME 与结果；原始字节经有界 RPC 传给协议适配器。详见 [内置文件请求](docs/internal-file-request.md)。
- 普通工具执行通过后台任务，媒体引用另外建立安全外传任务。节点配置、协议客户端及 WebSocket 采用同一后台生命周期。

协议依据：VCPToolBox 的 `modules/vcpLoop/toolExecutor.js`（`_formatResult`）、`modules/handlers/streamHandler.js` 与 `nonStreamHandler.js` 的工具媒体管道，以及 `Plugin/UrlFetch/UrlFetch.js` 的本地图片返回格式。

### 2.5. 工具调用审批系统

为分布式调用提供人工干预能力：

- **远程请求**: VCP 节点发起敏感操作时，Bun 接收 `tool_approval_request`，创建带 VCP 来源与稳定操作身份的持久审批任务，任务中心负责展示和处理。
- **状态同步**: 审批结果（允许/拒绝）通过 `tool_approval_response` 实时反馈给 VCP 调度中心。

### 2.6. 配置持久化

Bun 的 `VcpSettingsRepository` 持有 `vcp-connector/config.json` 与 `distributed-config.json`，分别保存连接参数和分布式权限。共享类型与默认值位于 `src/shared/vcp/settings.ts`。窗口通过 `vcpSettings.read/save` 读写版本化投影；连接凭证仅进入直接请求与响应，保存回执记录操作身份、指纹和版本。首次写入备份旧文件的原始内容，并保留未知字段。配置和备份在 POSIX 环境使用仅当前用户可读写权限。

两个文件各自维护版本，共享模块写锁；完整配置校验、外部变更复检、原子写入、同身份重试和退出排空由后台处理。损坏文件保留原样，界面提供重试保存或放弃编辑后重新加载。运行时的 VCP 工具及文件外传授权继续读取同一份保存态节点配置。

窗口保留编辑草稿和已保存投影；自动保存采用短防抖，保存期间的新编辑跟随已确认回执继续提交。重连、消息裁剪、节点重注册、桥接开关和表情包刷新跟随已保存投影。各窗口读取同一运行态快照；配置更新使用无载荷 `vcp-settings://changed` 事件通知各窗口重新读取，已有草稿保持到保存或显式放弃。

`VcpHistory` 持有 `messages.json`：进程存续期间保留独占锁，按消息上限和 32 MiB 文件上限保留最近记录，短防抖原子保存，退出排空。首次写入备份旧字节并保留未知字段，POSIX 文件和备份使用 0600 权限。清空使用操作身份与序列比较，可重放成功回执；损坏或外部编辑的文件保留原样。

运行态通过 `vcpRuntime.*` 控制接口和无载荷 `vcp-runtime://changed` 事件投影给 Tauri／Electron 窗口。快照含连接、节点、桥接与历史消息；连接凭证沿用专用设置接口。窗口按运行代与历史序列复用保留的消息对象，心跳和节点状态更新保持卡片展开状态及虚拟列表测量缓存；监控卡片挂载时直接显示。表情包索引由后台独立持有，窗口按索引修订与连接设置投影解析资源地址。

---

### 2.7. 管理面板入口

连接配置面板提供「打开管理面板」及默认关闭的「自动登录」。`adminPanelUrl` 可覆盖自动识别的地址；本地目录从 `PORT` 解析面板端口，存在 `adminServer.js` 时使用 `PORT + 1`，远程配置缺省沿用 WebSocket 对应 HTTP 地址的 `/AdminPanel/`。

窗口先保存草稿，再通过专用即时 RPC `vcpAdminPanel.open` 请求打开地址，由宿主命令 `open_vcp_admin_panel_window` 在 AIO Hub 自有窗口中加载 VCP 原页面。重复打开复用同一窗口。Electron 使用独立持久会话，无应用 preload；Tauri 使用独立 WebView2 数据目录及现有 Wry 无特权构造策略，并跳过应用监控、窗口分离处理与命令分发。页面导航限 HTTP(S)。

后台在点击时读取本地 `config.env`，管理员凭证留在内存；自动登录限定该目录对应的 HTTP loopback 端口。后台向 `/admin_api/verify-login` 发出一次验证请求并禁止自动跟随重定向，成功后通过 127.0.0.1 上的随机、一次性入口向内置页面转交 VCP 的 `admin_auth` Cookie，再跳转面板。入口 60 秒过期，使用、重新打开或后台退出时回收。自动登录沿用 VCP 的一天 Cookie 有效期；错误由连接面板提示用户修正。Tauri 与 Electron 的后台 RPC 白名单同步开放此入口。

### 2.8. 启动连接

[后台服务装配](../../backend/services.ts)登记 `vcp-connector` 启动项，在 VCP 运行时初始化后由启动管理器调用 `VcpRuntime.connectAtStartup`。`vcp-connector.presentation.ts` 注册连接页面、分离监控面板和 Agent 配置区。

自动连接由共享后台启动任务管理，保存到 `backend/startup/tasks.json` 的 `vcp-connector` 任务。全局启动设置与 VCP 页面通过 `useStartupStore` 读取同一后台投影，保存使用任务修订与操作身份；冲突或未确认回执保留到重试或显式重新加载。首次迁移旧 `app-settings/settings.json` 中的 `startupTasks`，备份原字节并保留源文件。旧 `config.json` 的 `autoConnect` 兼容字段继续保留，执行策略统一从后台任务读取。

应用后台初始化后每代执行一次已开启的任务，所选端点全部连通后结算。启动超时发出取消信号并排空所属连接，按启动失败记账。随后连接器重新读取自动连接策略，仍开启时发起后台连接，后续断线沿用退避重连。连续三次启动失败自动关闭，手动开启重置计数。在 VCP 页面勾选自动连接并保存成功后，缺少连接且没有正在连接的端点时，也会立即发起连接。手动连接与横幅重连都先保存连接草稿，再发后台命令。手动连接、断开或切换连接配置接管旧启动意图，旧启动记录按取消结算；当前手动连接保持。显式断开可撤销仍在等待保存回执或启动超时后待重试的连接。

远端断线采用退避重连，每次重连前复检同一后台启动策略。连接代退役时先撤销入站消息权限、取消协议观察，再排空桥接资源和物理旧连接，随后建立新代。手动重连在同一次串行操作中完成旧连接排空和新连接创建。Observer 每 30 秒 ping；分布式端点每 30 秒报告 Bun 获取的本机网络地址并检查工具目录变化。注册等待 ACK，1.5 秒兼容确认覆盖旧服务端。

窗口销毁或刷新只结束观察；暂停只冻结当前窗口的消息视图，后台继续接收与保存。分离窗口读取相同快照，主窗口负责消息通知。初次历史恢复跳过通知，新消息按连接运行代和历史序列投影。

配置归档恢复要求先断开 VCP 并排空旧连接、重连计时器及后台请求。启动连接或其超时收尾仍存活时，导入返回可重试的忙碌错误。快照捕获先保存延迟刷盘的消息，宿主持有期间的新历史写入等待释放；排队接受量限 256 项、32 MiB，达到上限时提供队列忙碌提示。启动项、连接／分布式配置、历史和表情包索引共用文件恢复事务，格式校验在数据库回执提交前完成。恢复结束后重新加载历史与索引，并更新投影代次；有效归档也可修复损坏的旧文件。

---

## 3. 架构与数据流

| 位置                                                     | 职责                                                     |
| -------------------------------------------------------- | -------------------------------------------------------- |
| `src/backend/vcp/runtime.ts`                             | 三端点连接、连接代排空、启动、重连、心跳、协议与任务装配 |
| `src/backend/vcp/bridge.ts`                              | 清单校验、动态后台工具工厂、远端任务租约与结果结算       |
| `src/backend/vcp/emoticons.ts`                           | 目录扫描、相对索引仓储、配置代切换和刷新                 |
| `src/backend/vcp/history.ts`                             | 独占历史仓储、迁移备份、清空回执和退出排空               |
| `src/backend/vcp/manifests.ts`                           | 从后台目录及保存态暴露权限生成注册清单                   |
| `src/backend/vcp/settings.ts` / `tools.ts`               | 配置保存、分布式工具受理与权限复检                       |
| `src/shared/vcp/`                                        | 消息／配置／运行态契约、纯协议控制器、媒体与批次适配     |
| `stores/vcpRuntimeStore.ts`                              | 无载荷事件失效、运行态快照与命令错误恢复                 |
| `stores/vcpConnectorStore.ts` / `vcpDistributedStore.ts` | 配置编辑、过滤、暂停视图、节点投影和通知                 |
| `composables/useVcpDistributedNode.ts`                   | 可暴露目录投影及手动同步入口                             |

```mermaid
flowchart LR
    VCP[VCP 服务端] <--> Runtime[Bun VcpRuntime]
    Runtime --> History[VcpHistory]
    Runtime --> Protocol[共享协议控制器]
    Protocol --> Tasks[后台持久工具与审批任务]
    Tasks --> Domain[领域执行与安全文件外传]
    Runtime --> Bridge[VcpBridge 后台工厂]
    Bridge --> Catalog[统一工具目录]
    Catalog --> Agent[普通工具调用与 Agent]
    Runtime --> Projection[运行态快照与失效事件]
    Projection --> Windows[Tauri / Electron 窗口]
    Windows --> Control[配置保存与控制命令]
    Control --> Runtime
```

### 3.1. 批次与媒体

分布式 `execute_tool` 支持单次调用及同一工具的索引化参数（`command1/path1`、`command2/path2`）。每批最多 64 条，按数字后缀顺序执行；公共参数复制到每项，来源请求身份使用 `${requestId}_1` 等后缀。结果按顺序合并为顶层 `content`，保留业务失败标记。

协议控制器通过注入端口调用后台工具、安全外传及持久审批。每个连接最多 64 个在途入站请求；同身份、同参数的在途重发继续观察原调用，参数冲突返回错误。显式取消、断线和 115 秒期限覆盖执行与审批。

排查正式版和开发版同时连接时，可在 Bun 后台的 `Executing distributed tool` 日志按请求 ID 查实际接单的应用版本、后台 PID、VCP 节点 ID 和工具方法。索引化调用按各子项记录。

节点在 `register_tools.data.nodeMetadata` 上报应用版本与构建类型。支持该字段的 VCP 服务端可在管理端调用记录详情显示派发时的实际节点和版本。元数据独立于工具清单与执行回执。

### 3.2. 表情包资源

表情包索引随 Bun 后台独立启动。保存 VCP 目录后扫描 `image/` 下以“表情包”结尾的分类；扫描和缓存更新由后台持有。更换目录撤销旧扫描；图片密钥和端点变化更新窗口展示参数。手动刷新入口位于连接配置面板，失败时保留可用索引并展示恢复操作。

共享快照只包含分类、文件名、搜索键、状态及配置修订。窗口通过专用配置读取取得同修订的图片密钥，派生资源 URL；缓存保存相对条目及源目录指纹。聊天资源解析可以独立启动投影，已显示图片会随索引加载和密钥更新重新解析。

URL 修复先匹配 origin 与基础路径边界，再进行分类／文件模糊匹配。路径片段和图片密钥分别编码；显示性失效事件保持空载荷。

### 3.3. 开发入口

- [实现细节](docs/implementation-details.md)：后台所有权、控制接口、桥接及窗口投影。
- [内置文件请求](docs/internal-file-request.md)：本机 URL 校验、安全分块读取与媒体协议。
- [扩展指南](docs/extension-guide.md)：新增消息、协议工具和后台服务的注册位置。

## 桌面聊天直连 VCP 主服务

在「模型渠道」选 **VCP**，基础地址填写主服务地址，密钥填写 VCP 的 API Key。每个聊天模型可以单独选择协议；只用 HTTP 聊天时，WebSocket 可以保持关闭。

| 聊天协议 | 主服务入口 | 适用场景 |
| --- | --- | --- |
| Chat Completions（默认） | `/v1/chat/completions` | VCP 文本工具、服务端托管调用的参数展示与历史回放 |
| Responses | `/v1/responses` | 普通聊天；需要 AIO 本地原生工具时，智能体的「工具投递」选「模型原生」或「自动」 |
| Anthropic Messages | `/v1/messages` | 文本聊天，支持流式回复 |
| Gemini GenerateContent | `/v1beta/models/{model}:generateContent`，流式为 `:streamGenerateContent` | 文本聊天，需要服务端能读取标准 Gemini 文本块 |

三个原生端点使用同一份 Bearer 凭证。若基础地址以 `/v1` 结尾，Gemini 默认路径会切到同一服务的 `/v1beta`。自定义路径分别填在对应协议下；渠道设置里的端点检查与聊天使用相同的鉴权。

2026-11-27 用本机 VCPToolBox 主服务的 `protocolBridge` 路由和模拟模型做了隔离联调：上表后三项的普通、流式文本回复均通过；Responses 两种模式都保留了函数调用 ID，并能带工具结果续答。本机 VCP 同步修正了 Gemini `{text}` 用户消息被跳过的问题。旧服务若报 `No valid messages ... contents` 或只收到系统提示词，可先选 Responses。真实模型的日记召回仍待验证。

### 工具循环中的上下文压缩

VCP 托管循环时，AIO 沿用 VCPChat 的客户端流程：结合最近一轮输入／输出 Usage 和其后新增正文估算容量，到可用输入的 85% 时预约交接。通过既有 `x-vcp-tool-loop-handoff: 1`、`prepare_handoff` 与 `/v1/interrupt`，在完整工具批次和分隔帧之间停止旧请求。中止确认、旧流结束且历史保存后，AIO 生成摘要并用新请求继续同一生成任务；用户插话优先处理。

该流程使用现有 VCP 接口，由 AIO 保存摘要和接续状态。工具批次的观察独立于界面的拆分显示设置，也适用于只使用 VCP 工具的请求。预约窗口为两秒；中止失败时继续旧响应，保留收到的历史。容量来自客户端可见内容和供应商 Usage，服务端展开的内容会影响估算精度。非流式沿发送前和完成后的压缩处理。

AIO 掌管循环时，在自己的轮次边界执行主动压缩；混合模式中的 AIO 原生 `context_compact` 沿同一路径处理。内部摘要经 VCP 时，在首条 system 消息添加既有 `[[VCPToolUse=Forbidden]]`，关闭服务端工具执行。本机 VCP 在转发上游前移除该标记。缓存优先摘要保持 AIO 原生声明并独立接收交接结果；普通摘要显式禁用原生调用。详见 [上下文压缩架构](../llm-chat/docs/architecture/context-compression.md#24-agent-回合内交接)。

### 同一轮使用两边的工具

- AIO 的 VCP 渠道选 Chat Completions 或 Responses，模型开启工具调用能力。智能体的工具投递选「模型原生」或「自动」，勾选由 AIO 本地执行的方法。
- VCPToolBox 启用所需插件，在角色预设的系统消息里加入对应占位符，例如 `{{VCPSciCalculator}}`。确保服务端能执行该插件；科学计算器需要启动 VCP 所用的 Python 环境安装 `sympy`、`scipy`、`numpy`。想在聊天里看到完整执行结果时，可在 VCP 的 `config.env` 设置 `ShowVCP=true` 并重启。
- 这时 AIO 发送原生 `tools`，VCP 自有插件走文本调用。`VCP_FC_DEBUG` 只在客户端未声明 `tools`、`tool_choice`、`functions`、`function_call` 时注入服务端托管原生函数 `vcptools`；仅靠配置无法让两边同时走原生函数。单独跑 VCP 托管原生工具时，在智能体中关闭 AIO 工具调用，渠道选 Chat Completions，VCP 设置 `VCP_FC_DEBUG=true`；需要在客户端查看托管调用参数时再开 `VCP_FC_FORWARD_TO_CLIENT=true`。原生与文本请求分开出现在模型的不同响应里，同一条上游响应里有有效的客户端原生调用时，VCP 优先交还客户端。

2026-11-28，Windows Electron 隔离实例经真实 VCPToolBox 和 `glm-5.3-flash` 跑通 Chat Completions、Responses 两条线路：AIO 各执行一次 `read_file` 读取 `147`，VCP 各执行一次 `SciCalculator` 得到 `7497`，两次追问均可复述结果且未重复调用。关掉两项 `VCP_FC_*` 后，`deepseek-flash` 走 Chat Completions 也跑通，期间重复读取了一次。另用 `deepseek-flash` 测服务端托管调用，确认 `vcptools` 由 VCP 执行并按原调用 ID 把 `7497` 回给模型。测试使用合成文件，日用服务配置保持原样。

## AIO 请求前记忆检索

- **聊天走 VCP**：复用渠道类型、显式 VCP 文本协议与兼容地址判断识别请求路线，保留日记指令交给服务端展开。AIO 工具关闭或由 AIO 执行时同样生效。同主机兼容判断沿用渠道解析的优先级，显式普通渠道、New API 和官方直连按普通路线处理。Responses 自有适配分支将交错 system / developer 放在 input 中保持位置，普通渠道继续使用默认 instructions 转换。
- **聊天走其他模型渠道，预设仍要用 VCP 日记**：AIO 通过 `VCPToolBridge` 调用 `VCPContextBridge.ResolveContext`，将有效对话历史、记忆指令和环境模板交给 VCP，按原位置回填展开结果，再将完整请求发给所选模型。
- **只想查几本日记**：VCP 提供 `POST /v1/memory/search`。服务端通过 `MEMORY_READ_GRANTS` 给凭证指定可读日记本；请求传 `query`、`diaries` 和可选的 `k`，返回 `direct[]`，每条带日记名、文件名、片段和分数。适合以后给 AIO 做独立搜索；现有聊天管道没有调用它。

### 上下文桥接器的用法

1. VCP 安装并启用 `Plugin/VCPContextBridge`，重启服务以加载 direct 插件。
2. AIO 的 VCP 连接器保持连接，开启工具桥接并刷新工具清单，确认“VCP 上下文桥接器”可用。
3. 在智能体编辑器「知识与记忆 → 思绪与记忆 → VCP 记忆」启用并填写日记指令，例如 `《《AIO开发日记本::RiverMemo::Time》》`。首次启用自动添加「VCP 记忆」来源，默认在会话历史后插入独立 user 通知；在预设中调整角色、模板、位置和渠道条件。旧消息可预览移入新配置。
4. 同页可独立开启「VCP 环境」。在模板里写 `今天是{{Today}}，农历{{Festival}}。`，或从清单选择天气、日程、论坛、论文、表情包等。`{{VarSystemInfo}}`、`{{TarSysPrompt}}`、`{{SarPrompt1}}`、`{{agent:别名}}`、`{{toolbox:别名}}` 可直接填写。展开结果随上下文发给当前模型，涉及个人信息时请先确认渠道条件。
5. 图片辅助召回：VCPContextBridge 1.2 起，在 VCP 配好 `ImageProcessor` 后刷新工具清单，从「VCP 环境」插入 `{{TransBase64+}}` 并保留记忆指令。普通渠道桥接时，最近一条真实用户消息的内嵌媒体会交给 VCP 转写，缓存未命中时调用其多模态模型。VCP 在本机缓存原始媒体及描述。描述只用于召回，回答模型仍收到原图。
6. “VCP 记忆与环境”默认启用，旧管道首次补入时放在 Base64 资源解析器后。可在上下文管道设置中关闭或调整顺序。

兼容旧版本：AIO 在请求清单时声明 `VCPContextBridge`，本地统一注册 `vcp:VCPContextBridge`。旧服务端只提供 `AIOContextBridge` 时，调用仍使用服务端原名，已有禁用项继续生效。本地兼容版工具桥还会向旧版 AIO 提供旧名。使用上游通用插件时，请同步更新 AIO。

### 消息与原生处理

普通渠道的桥接请求分两类输入：

- **检索依据**：复用 AIO Recall 的用户回合边界，按来源取截至本轮真实用户输入的会话历史，包含预览草稿。开场白、压缩摘要、转成 user 的工具回执、普通预设和自动注入留在模型请求中。合并消息按原始来源提取历史文本和对应附件。发送与完整预览均按附件解析后的位置提取媒体，长图按切片顺序传入。自动附件引用列表仅在检索副本中移除，保留用户正文、转写和媒体。
- **展开指令**：VCP 日记、知识库等指令沿用 system 或虚拟系统 user 承载格式，环境模板单独指定。仅召回时发送 `{ messages }`，有环境宏时增加 `model` 和 `environment`。后者是桥接数组内从 0 开始的消息下标。AIO 记录对应的模型消息位置，回填记忆、环境和 Base64Memo 附件，工具轮缓存复用同一映射规则。

直连 VCP 时，检索与模型转发共用一份请求。AIO 按来源把以 user 角色投递的普通预设、锚点和深度注入（含自动配色）标为 `[系统通知]…[系统通知结束]`，合并消息只标记注入片段。VCP 按自身协议选择查询，仍可见开场白和 assistant 预设。

环境配置保存于 `moduleConfig["vcp-connector"].environment`，包含 `enabled` 和 `template`。首次开启时在会话历史之后、默认记忆之前加入独立的 `vcp-connector:environment` 来源，已有预设沿用原位置。环境默认作为本轮指令，可在预设中调整。模板槽为 `{{vcp_environment}}`。AIO 在生成来源时仅替换 `{{vcp_image_base}}`（复用表情投影的服务根地址）、`{{vcp_emoticons_dir}}`（智能体名称加「表情包」）和 `{{vcp_emoticons}}`（生成对应的 VCP 表情包宏）。其余环境宏由 VCP 解释，避免本地同名宏抢先展开。处理器只将该来源的独立 system 消息列入 `environment`。走 VCP 的请求保留原始宏。

普通渠道通过分布式工具桥使用服务端原生变量解析及静态注入。模板产生的记忆指令继续参与本轮检索；静态插件输出等检索结束再填回。纯环境请求跳过日记调度。VCP 插件清单顶层的 `agentCallable: false` 随 `VCPToolBridge` 透传。VCP 和 AIO 都将这类插件从模型工具发现与调用中排除，后台仍可按原方法绑定调用。AIO 将上下文桥固定为内部服务。服务端在桥接清单的 `capabilities.contextMacros` 中附带常用名称，支持环境扩展的响应包含 `environmentResolved: true`。旧桥沿用记忆请求并提示更新。

有记忆指令时，服务端调用 `PluginManager.executeMessagePreprocessor('RAGDiaryPlugin', messages, { signal })`，复用 VCP 原生加载的插件实例、配置、上下文向量状态和折叠存储。日记本、知识库、元思考、AIMemo、时间线等指令的角色判断和检索规则交由 RAG 执行，预设周边文本与修饰符一起传入。

返回 `{ messages }`。AIO 接收整组处理结果，保留本地消息来源和推理元数据；原有媒体沿用原对象，RAG 合并的文本及 Base64Memo 追加的图片回到本次请求中。原生 RAG 保持消息角色、顺序与数量，桥接转换据此关联本地元数据。聊天存档和预设原文保持原样。

普通渠道按分支上最近一次真实用户输入划分回合。首次成功展开后，后续工具轮沿用 VCP 记忆、环境和 Base64Memo 附件。用户插话实际进入消息树时开启新回合；排队、撤回、工具回执和压缩摘要均沿用原回合。主动调用记忆工具仍按工具请求执行。

放在会话历史末尾的「VCP 记忆」展开后，随本轮用户输入留在工具记录之前。原先排在它前面的自动配色和已展开的 VCP 环境随记忆一起移动，后续工具调用与回执依次追加，尾部动态时间继续更新。指定深度或特定消息锚点的记忆沿用预设位置。实际投递还受渠道的 System 消息转换规则影响。

后台在内存中保留最近 8 个正式回合的展开结果。工具后补答、中断续跑、重新生成和同一用户输入下的助手分支优先复用原回合，匹配会话、智能体版本、渠道、模型以及截至用户输入的分支路径与内容。编辑原问题、后台重启或记录淘汰后，下一次发送重新召回。环境按来源和模板原文匹配，记忆按来源和改写片段匹配，记忆指令周围的本地宏照常求值。

首轮失败、环境模板增删或修改、记忆片段失配时，处理器重新请求上下文桥。重新召回失败时，来源和模板仍匹配的环境沿用本轮结果，记忆保留当前指令并记录警告。

上下文分析优先复用对应请求的 VCP 记忆、环境和 Base64Memo 附件。正式请求还在等待桥接结果时，查看同一回合会等待该请求完成，随后按当前分支回填。关闭分析器只取消本次查看。后台在内存中保留最近 8 个分析目标的展开结果，用户消息和对应回复可分别查看。分析时仍按选中的分支组装历史；智能体版本、渠道、模型、输入路径和草稿参与匹配。重复查看同一份草稿可复用预览结果。正式发送只复用已正式召回的回合记录。缓存未命中时按当前配置调用上下文桥。实发内容以「上下文轨迹」保存的请求快照为准。

[记忆处理器与桥接装配](../../backend/vcp/chat-contribution.ts)由 VCP 模块注册，实际处理器位于 `src/backend/vcp/context-processor.ts`，稳定 ID 沿用 `primary:vcp-context-processor`。Chat 汇总模块贡献并调度。处理器按独立的 `isVcpRequestChannel` 选择本地桥或待上游展开；该判断复用已有渠道识别。服务端插件仍须正确加载和运行。

配置保存于 `moduleConfig["vcp-connector"].memory`，预设来源为 `vcp-connector:memory`，模板槽为 `{{vcp_memory}}`。来源声明支持 system / user，并保留消息边界、角色和位置，避免连续 user 合并破坏 `[系统通知]` 前缀。已接管来源后删除或关闭锚点会停止该来源注入。轻量 Token 统计只组装指令并标为估算；完整预览与发送才按路线展开。模块注册、交换与迁移契约见[设计及实施记录](../../../docs/design/chat-agent-module-contributions-vcp-memory.md)。

OneRing、Tavern、设备采集、浏览器页面采样和角色拆分留在 VCP 聊天入口。主动工具 `LightMemo`、`DailyNote` 沿用现有工具绑定。支持的宏与验证范围见[普通渠道占位宏接入记录](docs/Plan/vcp-context-macros.md)。

连接、插件或返回格式错误时保留原始上下文，并在管道日志提示检查连接后重试。RAG 内部错误沿用原生调度器处理。取消发送结束本地任务等待，远端计算遵循现有桥接取消语义。`VCPContextBridge` 属于 `hybridservice`，首次回包包含图片转写和检索完成后的结果。AIO 按桥接清单的 `communication.timeout` 加 5 秒等待；旧清单缺少有效时限时按 115 秒加 5 秒计算。完整预览另有 90 秒总时限，关闭或取消预览时，正在发送的请求继续等待。

### 本轮系统记忆的协议投影

VCP 记忆默认使用 User 通知。编辑时切换角色，或请求组装时命中 `roleSwitchMatch`，来源按目标角色增减模板最外层的标准通知标记，随后展开记忆槽。已有固定角色模板按原文发送。System 记忆默认开启 `turnScopedSystem`，消息可显式关闭。普通预设可单独开启。VCP 环境使用 System，默认开启本轮指令。Nova 1.4.1 将时间与配色单独放在日记摘录之后。详见[消息级投递](../../../docs/Plan/preset-message-native-delivery.md)。

只有紧接 user 或工具结果、连续位于末尾且全部为纯文本的本轮 System 消息会参与原生临时指令投递。普通 Responses 按顺序连接指令，支持的 Claude 将多条合为一条尾部 System，均保留各条来源。

- 普通 Responses 渠道的 GPT-6.2 及后续 6.x 将固定 system/developer 保留在 `input`，本轮记忆写入 `instructions`。已有自定义 `instructions` 时，记忆留在原位；VCP 渠道沿用 `input` 位置，交由服务端展开。早期模型仍沿用顶层合并。
- 支持对话中途 system 的 Claude Messages 模型在 `messages` 末尾接收本轮记忆，固定提示词仍在顶层 `system`。Sonnet 5.5、Haiku 5.5 的工具回执后及其他不满足条件的请求沿用顶层合并。AIO 每轮按预设重新组装，未启用要求逐轮原样重发已清除消息的 `clear_at`。
- 请求快照按实际投影关联消息来源。新版 Responses 的尾部指令单独对比；`input_transformations` 中的推理移除按原因计数，展示在「变化与缓存」。缓存读取量取自上游用量。

### 桥接清单兼容与验证

桥接方法沿用 `command`（缺省时使用 `commandIdentifier`）作为名称；同一远端命令有多种调用方式时，以各自的 `commandIdentifier` 区分。`invocation.command` 只覆盖发送给插件的命令值，`invocation.injectCommand: false` 省略 `command`。例如 LightMemo 的 `MemoryAB` 绑定保持原名，实际发送 `memory_ab`。禁用检查同时覆盖方法名、原命令和映射后的命令。

模型原生声明读取 `parameters` 数组或带 `properties` 的对象 Schema。空数组和空 `properties` 均表示无参。对象 Schema 保留枚举、范围和嵌套约束，顶层参数须在 `properties` 中声明。缺少结构化声明的方法在管理页提示更新插件，仍可通过原绑定走 VCP 文本路径。原生用途说明依次取用户覆盖、`shortDescription`、显示名及方法标识。原 `description` 与 `example` 继续用于 VCP 文本投递和管理页。

`VCPToolBridge` 的清单响应在 `data.features` 声明 `functionCall` 时，AIO 通过同一条分布式连接发送 `execute_vcp_tool`，请求数据为 `{ requestId, call: { name: 插件名, arguments: 业务参数和命令映射 } }`。VCP 复用 HumanTool 的单次 JSON 解析器，工具审批、异步进度和结果沿用原桥。旧桥或参数本身包含 `tool_name` 时使用 `{ requestId, toolName, toolArgs }`，避免将业务字段解析为路由。两种格式都在发送前确定，每次调用只发送一次。日记召回继续通过 `VCPContextBridge.ResolveContext`。

**多实例桥接**：`VCPToolBridge` 导出与执行共用本机插件筛选，排除分布式节点注册的工具和配置排除项，拒绝指向其他设备的参数。不同连接可并发使用同一个 VCP 本地插件。异步任务按发起连接与请求记录归属；两个在途任务返回相同 `taskId` 时，两边都收到错误，桥丢弃无法区分的进度和完成回调。

相关测试覆盖长历史与长消息完整传递、工具消息、原生调度配置、媒体回传、重新加载、失败保留和取消。

2026-11-14 本地桥接与回显对照（使用真实 VCP，模型端为回显服务；真实模型对话仍待实测）：Windows Electron 独立开发实例通过现有 WebSocket 桥连接真实 VCP，对同一输入分别调用原生 RAG 调度器和桥接工具，逐项比较完整返回消息。18 条消息（最长 29,606 字符，含工具调用、工具结果和图片）返回一致，长消息完整保留；真实 Last1 / RiverMemo 检索的上下文预览与发送两次对照也一致。模型端使用本机 OpenAI 格式回显服务，收到的 10,277 字符系统正文与预览逐字一致，用户正文保持原样，流式响应正常落库。Base64Memo 新增图片及混合媒体回传另由定向测试覆盖。

2026-12-10 Windows Electron dev 使用新增模块配置、真实 VCP 与 `deepseek-flash` 跑通普通渠道桥接及 VCP 渠道日记召回。两次均关闭 AIO 工具调用，最终请求快照保留 system、user 查询、user 通知三条消息：普通渠道通知包含展开后的 RAG 内容，VCP 渠道通知保留指令交由上游展开；两次模型回答均引用真实召回记录。Responses 消息位置由适配器测试覆盖，本次真实模型验证使用 Chat Completions。混合入口回退中的重复 RAG 展开仍需单独处理。
