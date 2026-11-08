# VCP Connector: 架构与开发者指南

> 最后更新：2026-11-08

本文档描述 `vcp-connector` 模块的内部架构、设计理念与数据流，为后续开发和维护提供清晰指引。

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

1. **自动发现**: 从后台目录投影读取已启用服务的 `agentCallable` 或 `distributedExposed` 方法。
2. **手动指定**: 通过 `exposedToolIds` 选择后台目录中的可分布式调用方法；`disabledToolIds` 优先关闭对应方法。
3. **黑名单排除**: 通过 `disabledToolIds` 列表禁用特定工具。
4. **内置工具**: `internal_request_file` 按节点的原始文件外传开关暴露。

#### 后台分布式执行

`VcpNodeProtocol` 通过 `vcpTools.submit` 提交请求。Bun 按工具 ID／命令别名解析后台方法，复用参数类型转换、全局设置与领域执行；保存态分布式配置决定暴露范围，受理、执行及领域审批前后均检查当前权限。内部方法保持独立私有入口。

同一接收端与请求身份派生稳定操作身份，重试复用持久任务与结果；参数冲突报错。任务记录来源为 VCP，接收端展示 origin，完整连接地址仅参与临时执行及指纹。文件审计复用任务摘要。

窗口负责协议拆包、后台审批展示及结果包装。手动暴露清单与选择界面均使用后台目录投影，原窗口 Registry 执行链已移除。连接、节点配置、WebSocket、协议控制器与历史持久化均由 Bun 持有。

#### 2.3.2. 桥接工具 (VCP -> AIO)

Bun 的 `VcpBridge` 从已连接的分布式端点读取 `get_vcp_manifests` 清单，将每个插件注册成后台 `ToolService`，标识保持 `vcp:<plugin>`。方法参数支持显式 AIO 数组、JSON Schema 与描述文本解析；后台校验插件、命令与参数，并在执行前复检保存态桥接开关和禁用列表。桥接方法进入统一工具目录，可由普通工具入口和已授权 Agent 调用。

清单保留 `configSchema`，默认值进入后台工具参数，调用参数和已保存工具设置继续覆盖默认值。远端配置的专用设置表单留待目录元数据扩展。窗口的 `VcpBridgeFactory` 仅保留手动刷新门面。

### 2.4. 异步任务集成

远端返回 `taskId` 后，原有后台工具任务继续持有资源租约；`vcp_tool_status` 更新同一任务的进度，`vcp_tool_result` 按初始请求身份或远端任务身份结算最终结果。重复受理回执保持等待。初始响应限时 30 秒，远端异步等待跟随任务租约及 Agent 的显式超时。

断线、关闭桥接或清单替换时，后台排空桥接工厂并结束相应本地等待。远端取消协议尚待服务端对接；本地取消回执提示用户在服务端确认实际执行状态。显示、通知等连接设置保存保持现有桥接任务继续执行。

#### 2.4.1. 分布式执行超时与取消

AIO 暴露给 VCP 主服务器的分布式工具 manifest 会在 `communication.timeout` 中声明 120 秒超时，避免 VCP 主服务器按默认 60 秒提前判定长耗时文件、目录或解析操作失败。AIO 节点本地执行侧保留略短的 115 秒保护，确保真正卡住时由 AIO 先回传明确的 `tool_result` 错误。

分布式工具注册能力声明 `cancelTool`，协议消息类型支持 `cancel_tool`，服务端可按 `requestId` 取消在途执行。协议控制器的显式取消、断线和超时转交后台任务取消；受理回执迟到时继续补发取消。每个后台任务另持有 115 秒期限，覆盖审批等待与执行；页面刷新后任务继续持有待处理审批或执行，应用重启保留终态／中断回执。协议观察和连接回调随后台连接代管理，页面刷新保留正在处理的请求。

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

运行态通过 `vcpRuntime.*` 控制接口和无载荷 `vcp-runtime://changed` 事件投影给 Tauri／Electron 窗口。快照含连接、节点、桥接与历史消息；连接凭证沿用专用设置接口。表情包索引暂留窗口服务，继续按已保存参数刷新。

---

### 2.7. 启动连接

自动连接统一存储在应用全局配置 `startupTasks["vcp-connector"].enabled`。VCP 页面中的「自动连接」直接读写该设置，与全局启动项「VCP 自动连接」双向联动；旧 `config.json` 中的 `autoConnect` 字段从运行配置投影中忽略，原文件兼容字段保留。页面手动开启时沿用全局启动项的恢复规则，重置连续失败计数与自动禁用状态。

应用后台初始化完成后读取已保存的全局开关，建立所选端点；窗口启动项注册仅保留全局设置描述。手动连接先排空连接草稿，再发后台命令。显式断开可撤销仍在等待保存回执的手动连接。

异常断线采用退避重连，每次重连前复检同一全局开关。连接代退役时先撤销入站消息权限、取消协议观察，再排空桥接资源和物理旧连接，随后建立新代。Observer 每 30 秒 ping；分布式端点每 30 秒报告 Bun 获取的本机网络地址并检查工具目录变化。注册等待 ACK，1.5 秒兼容确认覆盖旧服务端。

窗口销毁或刷新只结束观察；暂停只冻结当前窗口的消息视图，后台继续接收与保存。分离窗口读取相同快照，主窗口负责消息通知。初次历史恢复跳过通知，新消息按连接运行代和历史序列投影。

---

## 3. 架构与数据流

| 位置                                                     | 职责                                                     |
| -------------------------------------------------------- | -------------------------------------------------------- |
| `src/backend/vcp/runtime.ts`                             | 三端点连接、连接代排空、启动、重连、心跳、协议与任务装配 |
| `src/backend/vcp/bridge.ts`                              | 清单校验、动态后台工具工厂、远端任务租约与结果结算       |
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

### 3.2. 开发入口

- [实现细节](docs/implementation-details.md)：后台所有权、控制接口、桥接及窗口投影。
- [内置文件请求](docs/internal-file-request.md)：本机 URL 校验、安全分块读取与媒体协议。
- [扩展指南](docs/extension-guide.md)：新增消息、协议工具和后台服务的注册位置。
