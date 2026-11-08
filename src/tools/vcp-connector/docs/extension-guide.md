# VCP Connector 扩展指南

## 1. 新增广播消息

1. 在 `src/shared/vcp/messages.ts` 定义消息 DTO，在 `settings.ts` 的 `VCP_MESSAGE_TYPES` 中登记类型。
2. 在连接器的 `BroadcastCard` 中添加对应渲染，按需扩展过滤、统计和通知摘要。
3. 检查 `VcpRuntime` 的入站消息边界与历史兼容读取，保证有效消息可在后台接收、保存和投影。

前端 `types/protocol.ts` 保留共享契约的导出路径，业务类型在共享目录维护。

## 2. 新增内置协议工具

1. 在 `src/shared/vcp/manifests.ts` 增加协议 manifest。
2. 在 `src/shared/vcp/node-protocol.ts` 添加解析和结果包装，将副作用通过端口交给领域后台。
3. 在 `src/backend/vcp/runtime.ts` 装配端口，复用统一任务、持久审批、取消与资源租约。

内置文件读取仍执行保存态安全外传开关和文件策略，协议注册仅描述能力。

## 3. 新增协议消息

共享 DTO 位于 `src/shared/vcp/distributed.ts`。入站路由在 `VcpRuntime.frame()`，纯协议处理在 `VcpNodeProtocol`；出站数据通过当前连接代的发送入口。异步操作需加入后台工作集合，并消费取消信号。

涉及新增控制接口时，同时维护共享运行态契约、后台路由、Tauri 白名单和 Electron 当前代事件投影。

## 4. 暴露本地工具

本地能力按后台 `ToolService` 注册到 `BackendToolRegistry`，在方法元数据上设置 `agentCallable` 或 `distributedExposed`，参数使用 `ToolParameter[]`。执行端消费 `ToolCallContext.signal`，需要授权时使用 `requestApproval()`。

`src/backend/vcp/manifests.ts` 从后台目录和保存态暴露权限生成 VCP 清单，执行入口另行复检权限。手动暴露项沿用 `<toolId>:<method>` 身份。`vcp:` 桥接服务在发现和受理两端过滤，避免回环。

变更后优先扩展对应后台行为回归。纯协议测试保护批次、内容块、媒体和取消契约；真实连接及宿主 IPC 使用独立 Dev Control 实例和本地 WebSocket fixture 验证。
