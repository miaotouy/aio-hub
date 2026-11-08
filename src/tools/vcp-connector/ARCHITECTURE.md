# VCP Connector: 架构与开发者指南

> 最后更新：2026-11-01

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

- `notificationMode` 是通知总设置，作为未覆盖消息类型的默认值；默认值为 `通知中心`，以避免高频 WebSocket 事件打断操作。
- `notificationModes` 是按 `VcpMessageType` 保存的可选覆盖；移除覆盖后，该类型立即恢复跟随总设置。
- 通知策略只控制 `customMessage` 浮动提示与 AIO Hub 通知中心写入，不影响 VCP 消息接收、监控列表、统计或历史持久化。
- 通知中心条目附带 `vcpMessageType` 元数据，便于后续按来源和消息类型扩展筛选。

### 2.3. 工具共享机制

#### 2.3.1. 暴露工具 (AIO -> VCP)

分布式节点通过以下机制将 AIO 的工具暴露给 VCP 网络：

1. **自动发现**: 扫描所有标记为 `agentCallable` 或 `distributedExposed` 的工具方法。
2. **手动指定**: 通过 `exposedToolIds` 列表额外添加。
3. **黑名单排除**: 通过 `disabledToolIds` 列表禁用特定工具。
4. **内置工具**: `internal_request_file` 按节点的原始文件外传开关暴露。

#### 2.3.2. 桥接工具 (VCP -> AIO)

通过 `VcpBridgeFactory` 实现：

1. **清单拉取**: 连接时自动从 VCP 获取可用插件清单（`get_vcp_manifests`）。
2. **动态代理**: 使用 `VcpToolProxy` 将每个 VCP 插件包装为 AIO 的 `ToolRegistry` 实例。
3. **参数映射**: 支持将 VCP 的启发式描述或 JSON Schema 映射为 AIO 的方法参数定义。
4. **配置同步**: 将 VCP 插件的 `configSchema` 映射为 AIO 工具的设置项，支持在 AIO UI 中直接配置远程插件。

### 2.4. 异步任务集成

对接 AIO 的任务系统（`taskManager`），使 VCP 侧的异步操作透明化：

- **任务映射**: VCP 返回 `taskId` 时，AIO 自动创建 `vcp_{id}` 格式的外部任务。
- **进度回传**: 通过 `vcp_tool_status` 消息实时更新 AIO 任务面板的进度条和日志。
- **结果同步**: 任务完成后，通过 `vcp_tool_result` 将最终结果推送到 AIO 执行器。

#### 2.4.1. 分布式执行超时与取消

AIO 暴露给 VCP 主服务器的分布式工具 manifest 会在 `communication.timeout` 中声明 120 秒超时，避免 VCP 主服务器按默认 60 秒提前判定长耗时文件、目录或解析操作失败。AIO 节点本地执行侧保留略短的 115 秒保护，确保真正卡住时由 AIO 先回传明确的 `tool_result` 错误。

分布式工具注册能力声明 `cancelTool`，协议消息类型支持 `cancel_tool`，服务端可按 `requestId` 取消在途执行。`VcpNodeProtocol` 为每个请求维护 `AbortController`，分布式超时会先 abort 再返回错误；WebSocket 断开时批量终止该节点的所有在途调用，并在 finally 中清理映射。

远程工具若需要真正释放文件扫描、网络请求或其他长任务资源，必须消费传入的 `ToolContext.signal`；仅依赖 VCP 返回错误不能保证本地任务停止。

#### 2.4.2. 分布式媒体结果

工具的普通对象结果与 `ToolMethodResult` 信封均可携带 `localMedia`。本地聊天通过发送管道消费该引用；分布式节点在 `execute_tool` 的同一次执行内完成安全读取，再返回 `result.content`，使 VCP 服务端下一轮请求直接包含媒体。

- 文本使用 `{ type: "text", text }`，媒体使用 `{ type: "image_url", image_url: { url: "data:<mime>;base64,..." } }`。VCP 的工具结果格式化器读取顶层 `content`；媒体处理管道通过 data URL 的 MIME 识别图片、音频和视频。模型输入支持与 VCP 媒体转换设置继续适用。
- 单次、纯文本批次和混合媒体批次统一返回顶层 `content` 内容块；批次按执行顺序平铺文本和媒体。工具自带的合法内容块直接复用；字符串与普通对象补为 `text` 块，业务对象数组作为文本数据序列化。`ToolMethodResult` 在文本与媒体两类调用中均解包，原始媒体引用从传输结果中移除。工具已提供可读内容块时，领域 `data` 留在工具与审计中，避免 `data.content` 遮蔽顶层内容块并重复传输正文。
- 批次中包含显式 `success: false` 的业务结果时，聚合结果保留失败标记。
- 媒体读取与 `internal_request_file` 共用 Bun 安全外传入口。后台持有文件描述符、保存态开关、沙箱、路径规则、大小限制及持久任务审批；每块读取前后复检。同一接收端跨窗口统一限制 2 并发、每分钟 20 次，115 秒到期回收。窗口展示后台审批并组装分块结果，审计展示接收端 origin。引用中的本地审批标记与外传授权独立，审批区仍需确认外传。
- 安全读取与结果转换计入分布式执行超时，取消后停止后续读取；文件不可访问、权限拒绝或传输关闭时回传明确错误。任务仅保存路径、大小、MIME 与结果；原始字节经有界 RPC 传给协议适配器。详见 [内置文件请求](docs/internal-file-request.md)。
- 其他已注册工具的分布式执行仍走现有 Registry；节点配置的窗口保存链及 WebSocket 生命周期后续交接。

协议依据：VCPToolBox 的 `modules/vcpLoop/toolExecutor.js`（`_formatResult`）、`modules/handlers/streamHandler.js` 与 `nonStreamHandler.js` 的工具媒体管道，以及 `Plugin/UrlFetch/UrlFetch.js` 的本地图片返回格式。

### 2.5. 工具调用审批系统

为分布式调用提供人工干预能力：

- **远程请求**: VCP 节点发起敏感操作时，AIO 接收 `tool_approval_request` 并弹出审批界面。
- **状态同步**: 审批结果（允许/拒绝）通过 `tool_approval_response` 实时反馈给 VCP 调度中心。

### 2.6. 配置持久化

模块使用 `configManager` 分别管理：

- `config.json`: 连接配置（WS 地址、VCP Key、消息上限等）
- `distributed-config.json`: 分布式配置（节点名称、暴露工具列表、自动注册开关）
- `messages.json`: 历史消息持久化（带防抖保存）

---

### 2.7. 启动连接

自动连接统一存储在应用全局配置 `startupTasks["vcp-connector"].enabled`。VCP 页面中的「自动连接」直接读写该设置，与全局启动项「VCP 自动连接」双向联动；旧 `config.json` 中的 `autoConnect` 字段在加载时移除。页面手动开启时沿用全局启动项的恢复规则，重置连续失败计数与自动禁用状态。

应用启动时，由全局启动项管理器调用 `VcpConnectorRegistry.onStartup()`。回调等待连接配置和分布式配置加载完成后再次确认全局开关，再建立连接并启动分布式节点逻辑。

Store 初始化负责加载配置、历史消息和窗口同步。其他模块读取 Store 时保持连接状态；首次启动连接统一由启动项回调发起。手动连接保持独立，异常断线重连沿用现有退避策略，并读取同一个全局开关；关闭后，已排队的重连也会跳过。分离监控窗口沿用主窗口连接状态同步机制。

---

## 3. 架构总览

### 3.1. 目录结构

```
vcp-connector/
├── docs/                        # 🌟 详细设计与开发文档
│   ├── internal-file-request.md # 内置文件请求协议适配
│   ├── implementation-details.md # Store、Service 与 Composable 实现细节
│   └── extension-guide.md       # 模块扩展指南
├── types/
│   ├── protocol.ts              # 消息协议类型（6 种消息、连接/过滤/统计状态）
│   └── distributed.ts           # 分布式节点类型（配置、清单、请求/响应）
├── services/
│   ├── vcpNodeProtocol.ts       # 分布式协议处理器（工具注册、执行路由、结果回传）
│   ├── VcpBridgeFactory.ts      # 工具桥接工厂
│   └── VcpToolProxy.ts          # 远程工具代理
├── stores/
│   ├── vcpConnectorStore.ts     # 主 Store（连接管理、消息收发、过滤统计）
│   └── vcpDistributedStore.ts   # 分布式 Store（节点状态、工具清单、配置管理）
├── composables/
│   ├── useVcpWebSocket.ts       # WebSocket 操作的薄封装
│   └── useVcpDistributedNode.ts # 分布式节点生命周期管理
├── components/                  # 视图层组件
│   ├── monitor/                 # 消息监控相关组件
│   ├── distributed/             # 分布式节点相关组件
│   └── shared/                  # 共享组件
├── vcpConnector.registry.ts     # 工具 UI 注册
└── VcpConnector.vue             # 主组件（布局 + Tab 切换）
```

### 3.2. 分层架构

```mermaid
graph TB
    subgraph UI ["视图层 (View)"]
        VC[VcpConnector.vue]
        subgraph Monitor ["消息监控"]
            CP[ConnectionPanel]
            FP[FilterPanel]
            MMP[MessageMonitorPage]
            BC[BroadcastCard]
            RC[RagCardContent]
            CC[ChainCardContent]
            AC[AgentCardContent]
            MC[MemoCardContent]
            PC[PluginCardContent]
            LC[LogCardContent]
        end
        subgraph Distributed ["分布式节点"]
            DNP[DistributedNodePage]
            NSP[NodeStatusPanel]
            ETL[ExposedToolsList]
        end
        JV[JsonViewer]
    end

    subgraph Composable ["组合层 (Composable)"]
            UWS[useVcpWebSocket]
            UDN[useVcpDistributedNode]
        end

        subgraph Store ["状态层 (Store)"]
            VCS[vcpConnectorStore<br/>连接 + 消息 + 过滤]
            VDS[vcpDistributedStore<br/>节点 + 工具清单 + 桥接清单]
            TCS[toolCallingStore<br/>工具审批管理]
        end

        subgraph Service ["服务层 (Service)"]
            VNP[VcpNodeProtocol<br/>核心协议处理器]
            VBF[VcpBridgeFactory<br/>工具桥接工厂]
            VTP[VcpToolProxy<br/>远程工具代理]
        end

        subgraph External ["外部依赖"]
            TRM[toolRegistryManager<br/>工具注册中心]
            TDS[tool-calling/discovery<br/>工具发现服务]
            TMG[taskManager<br/>异步任务管理]
            TAURI[Tauri API<br/>文件读取 / IP 获取]
        end

        VC --> MMP & DNP
        MMP --> BC --> RC & CC & AC & MC & PC & LC
        DNP --> NSP & ETL & BTL[BridgedToolsList]
        CP --> UWS
        NSP --> UWS & UDN
        ETL --> VDS & TRM
        BTL --> VBF & VDS

        UWS --> VCS
        UDN --> VCS & VDS & TDS

        VCS --> VNP
        VNP --> TRM & TCS & VBF
        VBF --> VTP & TRM & TMG
        UDN --> TAURI

    style UI fill:rgba(100,150,255,0.15),stroke:#6496ff
    style Composable fill:rgba(100,200,150,0.15),stroke:#64c896
    style Store fill:rgba(255,200,100,0.15),stroke:#ffc864
    style Service fill:rgba(255,130,100,0.15),stroke:#ff8264
    style External fill:rgba(150,150,150,0.15),stroke:#999
```

---

## 4. 核心数据流

### 4.1. Observer 消息流

```mermaid
sequenceDiagram
    participant VCP as VCP 服务器
    participant WS as Observer WebSocket
    participant Store as vcpConnectorStore
    participant UI as MessageMonitorPage

    VCP->>WS: 广播消息 (JSON)
    WS->>Store: onmessage → parseMessage()
    Store->>Store: addMessage() → 更新统计
    Store->>Store: messagesManager.saveDebounced()
    Store-->>UI: filteredMessages (computed)
    UI->>UI: BroadcastCard 渲染
```

### 4.2. 分布式工具调用流

```mermaid
sequenceDiagram
    participant VCP as VCP 服务器
    participant DWS as Distributed WebSocket
    participant Store as vcpConnectorStore
    participant Proto as VcpNodeProtocol
    participant Registry as toolRegistryManager
    participant Tool as 目标工具

    Note over DWS,Store: 连接建立阶段
    DWS->>Store: onopen
    Store->>Store: 创建 VcpNodeProtocol 实例
    Store->>Proto: 绑定 sendJson 回调

    Note over Proto,Tool: 工具注册阶段
    Proto->>VCP: register_tools (工具清单)
    VCP-->>Store: register_tools_ack + nodeId（可选）
    Note over Store: 若 VCP 实现不返回 ack，AIO 会短延迟后兼容确认本次清单

    Note over VCP,Tool: 远程调用阶段
    VCP->>Store: execute_tool (requestId, tool_name, command, args)
    Store->>Proto: handleExecuteTool()
    Proto->>Proto: 解析 tool_name & command
    Proto->>Registry: getRegistry(tool_name)
    Registry-->>Proto: ToolRegistry 实例
    Proto->>Proto: 校验 distributedExposed
    Proto->>Registry: checkSecurityPolicy(command, args)
    Note over Proto,Tool: 死区拒绝；审批区等待本机人工确认（115 秒），批准后复检规则
    Proto->>Tool: 执行方法(args, context.signal)
    Tool-->>Proto: 返回结果
    Proto->>VCP: tool_result (requestId, status, result)
```

### 4.3. 分布式工具批量调用

分布式 `execute_tool` 入口与文本 VCP 工具调用协议保持一致，除单次参数外还支持同一工具的索引化批量参数：

```text
execute_tool.toolArgs = {
  command1: "read_file",
  path1: "G:/work/one.md",
  command2: "read_file",
  path2: "G:/work/two.md"
}
```

`VcpNodeProtocol` 在安全检查前按方法元数据将有效的数值字符串转换为数字，供行号等数值参数使用。强制安全审批通过后，将实际授权写入 `ToolContext.securityApprovalGranted`，供文件操作层在排队结束后复检。批量调用按数字后缀拆分参数，非索引参数复制到每一项；每一项使用 `${requestId}_1`、`${requestId}_2` 等内部请求 ID 执行，最后通过原始 `requestId` 返回结果数组。这样既复用单次工具的权限和注册校验，又不会向 VCP 服务器发送无法匹配原始请求 ID 的多个响应。

### 4.4. 心跳与 IP 上报流

```mermaid
sequenceDiagram
    participant Timer as 心跳定时器 (30s)
    participant Node as useVcpDistributedNode
    participant Tauri as Tauri Backend
    participant Proto as VcpNodeProtocol
    participant VCP as VCP 服务器

    Timer->>Node: sendHeartbeat()
    Node->>Tauri: invoke("get_local_ips")
    Tauri-->>Node: IP 列表
    Node->>Proto: sendReportIp({ localIPs, serverName })
    Proto->>VCP: report_ip
```

---

## 5. 开发者详细指南

为了保持主架构文档的简洁，具体的实现细节、协议适配和扩展指南已拆分为独立子文档。请根据开发需求阅读：

1. 📖 **[实现细节：Store、Service 与 Composable](docs/implementation-details.md)**
   - 深入了解 `vcpConnectorStore` 的三 WebSocket 管理、消息处理流水线、日志通知智能路由。
   - 了解 `VcpNodeProtocol` 的入站/出站消息处理。
   - 了解 `useVcpDistributedNode` 的工具自动发现与生命周期管理。

2. 🔒 **[内置文件请求协议 (internal_request_file) 适配](docs/internal-file-request.md)**
   - 了解 VCP 超栈追踪（Hyper-Stack-Trace）机制。
   - 跨平台路径安全转换（`file://` 协议转换）。
   - 安全沙箱校验与 Base64 纯净编码规范。
   - 严格对齐的响应数据结构与 TypeScript/Tauri 标准实现范例。

3. 🛠️ **[VCP Connector 扩展指南](docs/extension-guide.md)**
   - 如何添加并渲染新的 VCP 广播消息类型。
   - 如何添加新的协议级内置工具。
   - 如何添加新的分布式协议消息。
   - 如何将本地 AIO 工具方法标记并暴露给 VCP 远程调用。
