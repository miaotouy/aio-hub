# VCP 运行态实现细节

> 更新：2026-11-08。端点、消息及超时约定见 [ARCHITECTURE.md](../ARCHITECTURE.md)。

## 1. 后台所有权

`src/backend/vcp/runtime.ts` 的 `VcpRuntime` 随 `BackendServices` 装配。后台工具初始化完成后启动，退出时先排空连接、桥接服务和协议观察，再释放历史仓储。

- `observer`、`log`、`distributed` 各有连接状态、物理关闭回执和连接代身份。
- 更换连接参数或模式时撤销旧代入站权限，等待旧连接关闭后建立新代。
- 原生 WebSocket 错误统一转成可行动错误，带凭证 URL 留在建连端口内部。
- 共享后台启动管理器每代执行一次 VCP 启动项，端点全部连通后结算；连续三次失败自动关闭，手动开启重置计数。配置由 `startup.read/setEnabled` 读写，旧应用启动项首次备份迁移。
- 每次异常重连复检同一后台启动策略；保存开关留待下次启动执行。手动连接、断开及连接配置切换接管待完成的启动意图，旧执行按取消结算，手动连接保持。
- 每 30 秒发送 Observer ping，分布式端点报告 `os.networkInterfaces()` 地址及节点名称。
- 连接成功、保存态节点变更和目录变化触发工具注册；ACK 或 1.5 秒兼容等待后更新已同步清单。重复 ACK 保留已确认清单。

## 2. 控制与投影

共享契约位于 `src/shared/vcp/runtime.ts`。Tauri RPC 白名单和 Electron Worker 协议使用同一接口：

| 方法                       | 行为                                                       |
| -------------------------- | ---------------------------------------------------------- |
| `vcpRuntime.read`          | 返回当前代、修订、连接状态、节点和桥接清单、历史序列与消息 |
| `vcpRuntime.connect`       | 使用已保存连接参数建立所选端点                             |
| `vcpRuntime.disconnect`    | 取消期望连接状态并排空当前资源                             |
| `vcpRuntime.reconnect`     | 退役旧连接后建立新代                                       |
| `vcpRuntime.registerTools` | 同步当前后台目录和保存态暴露权限                           |
| `vcpRuntime.refreshBridge` | 拉取及校验远端清单，并排空／替换后台工厂                   |
| `vcpRuntime.clearMessages` | 按操作身份和预期序列持久清空历史                           |

状态变化合并发布无载荷 `vcp-runtime://changed` 事件。`vcpRuntimeStore` 订阅事件并读取快照，用请求顺序、后台代与修订保护迟到结果。释放 Store 只结束观察。

`vcpConnectorStore` 负责连接草稿、过滤、统计和消息通知。暂停时冻结本窗口消息数组；恢复后读取当前后台视图。清空失败保留原操作身份，显式重新加载可重新确认最新序列。连接命令等待配置保存；期间的显式断开撤销待建连意图。

初次读取历史跳过通知。后续快照以运行代和序列选择新增消息，主窗口按保存态 `notificationMode` 和分类覆盖发送浮动摘要／通知中心消息。分离监控只展示快照。

## 3. 协议和任务

`src/shared/vcp/node-protocol.ts` 通过注入端口执行工具、读取文件和请求审批。它保留 VCP 索引化批次、内容块、媒体及本机 URL 转换，独立于窗口 Store。

- 工具调用进入 `vcpTools.submit`，Bun 复检保存态暴露权限、别名和参数类型，以服务端及请求身份持久受理。
- `cancel_tool`、断线和总期限向后台任务传递取消；受理回执迟到时继续补发取消。
- `tool_approval_request` 使用私有审批方法受理领域请求，保存 VCP 来源和稳定操作身份；任务中心处理结果后回传 `tool_approval_response`。
- 安全外传复用 `fileOperator.prepareTransfer/readTransferChunk/closeTransfer`，后台协议客户端组装分块。窗口刷新后，连接和审批继续由 Bun 持有。

## 4. 远端桥接

`src/backend/vcp/bridge.ts` 校验插件清单和命令参数，按 `vcp:<plugin>` 登记后台服务。每个方法禁止回流到分布式注册清单。执行前复检桥接开关和禁用项。

同步插件的初始响应等待时间为 `communication.timeout`（默认 60 秒）加 5 秒，其余类型和缺少类型的旧清单等待 30 秒。收到 `taskId` 后切换到统一工具任务的资源租约。初始请求 ID 与远端任务 ID 均映射至原任务，重复受理 ACK 保持等待，进度转换成任务系统的 0～1 区间。最终结果在原任务结算，保留审计和 Agent 归属。

相同清单与桥接策略保留现有工厂，显示、通知等设置保存维持在途任务。策略／清单变化、断开或退出排空旧工厂。远端执行取消仍需服务端协议支持，本地回执提供实际状态的确认方向。

清单中的 `configSchema` 经 `vcpSettingsFields` 转为数据型 `settingsFields`。Bun 在清单接受、工具配置保存和执行准备阶段校验字段及类型；字符串数字／布尔／JSON 的协议参数沿现有准备链转换，字段名按字面键处理。

桥接工具详情中的 `BackendToolSettingsForm` 通过单工具 RPC 读取字段与全局保存值，使用目标修订、字段修订和同值收敛保护保存；成功后发出无载荷失效事件。Agent 的 `ToolCallingItem` 复用 `ToolSettingsEditor`，把覆盖值写入既有 `toolCallConfig.toolSettings`。执行优先级为默认值、全局值、Agent 值、显式参数。保存保持当前桥接工厂与在途任务，字段变更后的旧表单需重新加载。密码默认值仅在专用设置响应内返回；字段说明以文本呈现。

## 5. 历史与配置

`VcpSettingsRepository` 独立保存连接和节点版本，细节见主架构。`VcpHistory` 使用既有 `messages.json` 平面文件，保留未知字段，首次写入按原字节备份。

历史仓储的 lifetime 文件锁覆盖整个后台运行期，限制文件至 32 MiB。追加短防抖落盘，退出排空；消息按数量和字节上限保留尾部。清空携带操作身份和预期序列，成功回执持久保留最多 128 项。损坏、写锁失效或外部编辑保持原文件，界面提供恢复错误。

## 6. 表情包索引

`VcpEmoticonIndex` 随后台启动，独立于 WebSocket 连接与窗口生命周期。`vcpEmoticons.read` 读取快照，`vcpEmoticons.refresh` 合并同配置的在途扫描；两者只接受空参数。后台按保存的绝对目录扫描，撤销失效代，提交结果前复检配置修订。条目最多 20,000 项，扫描最多 100,000 个目录项，缓存最多 8 MiB；分类／文件按确定顺序发布，重定向目录与越界片段返回恢复错误。

既有 `emoticon_library.json` 迁为相对条目，绑定源目录指纹。首次写入保存原字节备份和未知顶层字段，旧的未绑定索引在扫描成功后交接。扫描失败保留同源缓存，损坏文件与外部编辑保留原文。独占锁覆盖后台运行期，退出取消并排空扫描／写入；POSIX 缓存和备份权限为 0600。

`vcp-emoticons://changed` 只失效窗口投影。投影将索引的 `configRevision` 与专用 `vcpSettings.read` 回执配对后派生带凭证 URL，设置失效立即撤下旧凭证；迟到回复和窗口释放后的读取结果保持隔离。聊天首次解析即可启动观察，无需先打开连接页面。AST 图片节点观察同步解析结果，已有图片随索引和密钥更新重算；全文解析沿原有响应式资产钩子更新。

HTTP 基础路径与三端点 WebSocket 的前缀规则一致；URL 修复要求准确 origin 和路径边界，并保留查询及片段。分类／文件加权模糊匹配沿用已有规则。
