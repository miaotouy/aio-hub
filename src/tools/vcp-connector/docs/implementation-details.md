# VCP 运行态实现细节

> 更新：2026-11-08。端点、消息及超时约定见 [ARCHITECTURE.md](../ARCHITECTURE.md)。

## 1. 后台所有权

`src/backend/vcp/runtime.ts` 的 `VcpRuntime` 随 `BackendServices` 装配。后台工具初始化完成后启动，退出时先排空连接、桥接服务和协议观察，再释放历史仓储。

- `observer`、`log`、`distributed` 各有连接状态、物理关闭回执和连接代身份。
- 更换连接参数或模式时撤销旧代入站权限，等待旧连接关闭后建立新代。
- 原生 WebSocket 错误统一转成可行动错误，带凭证 URL 留在建连端口内部。
- 全局启动开关在启动及每次异常重连前读取。手动连接保持独立。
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

初始响应等待 30 秒；收到 `taskId` 后切换到统一工具任务的资源租约。初始请求 ID 与远端任务 ID 均映射至原任务，重复受理 ACK 保持等待，进度转换成任务系统的 0～1 区间。最终结果在原任务结算，保留审计和 Agent 归属。

相同清单与桥接策略保留现有工厂，显示、通知等设置保存维持在途任务。策略／清单变化、断开或退出排空旧工厂。远端执行取消仍需服务端协议支持，本地回执提供实际状态的确认方向。

清单中的 `configSchema` 默认值参与后台参数合并；专用动态设置表单随目录元数据扩展继续施工。

## 5. 历史与配置

`VcpSettingsRepository` 独立保存连接和节点版本，细节见主架构。`VcpHistory` 使用既有 `messages.json` 平面文件，保留未知字段，首次写入按原字节备份。

历史仓储的 lifetime 文件锁覆盖整个后台运行期，限制文件至 32 MiB。追加短防抖落盘，退出排空；消息按数量和字节上限保留尾部。清空携带操作身份和预期序列，成功回执持久保留最多 128 项。损坏、写锁失效或外部编辑保持原文件，界面提供恢复错误。

表情包索引保留窗口侧加载／刷新，运行参数来自后台保存态；该缓存的后台交接随关联消费者继续推进。
