# VCP 内置文件请求（`internal_request_file`）

> 更新日期：2026-11-08

## 定位

`internal_request_file` 用于把本机文件的原始字节以 Base64 返回给已连接的 VCP 服务端。`VcpNodeProtocol` 负责协议解析与响应包装，Bun 共享后台持有文件访问、审批、任务及资源生命周期。分布式媒体引用复用同一读取入口。

## 安全调用链

1. 协议层仅接受合法的本机 `file://` URL，校验协议、主机、查询参数及路径。
2. 后台在准备和每次读取前后复查保存态 `vcp-connector/distributed-config.json`。配置缺失沿用默认开启，损坏配置报错并保留原文。
3. `fileOperator.prepareTransfer` 受理持久工具任务。内部方法 `external_file_transfer` 仅供可信协议适配器使用，公开用户／Agent 提交入口拒绝该方法。
4. 后台解析真实路径，执行保存态目录、死区、审批区和大小策略。审批由任务持有，窗口展示规范路径、文件大小、MIME 与接收端 origin，结算真实审批身份。
5. 后台打开普通文件并保留描述符；`fileOperator.readTransferChunk` 按顺序返回最多 192 KiB 原始字节的 Base64 分块，允许重放最近一块。读取前后校验保存态规则、真实路径及原路径／描述符的文件版本；变化后结束任务。
6. 同一接收端跨窗口共享最多 2 个并发、每分钟 20 次限制；单文件大小沿用 `aio-file-operator.maxFileSize`。115 秒总期限涵盖审批和读取，取消、显式关闭、到期或退出回收描述符。
7. 后台协议客户端组装分块并交给协议响应；完成后调用 `fileOperator.closeTransfer`。任务结果保存路径、大小、MIME，审计展示接收端 origin 与结果摘要。文件字节只经分块 RPC 流转。

任务完成表示全部原始字节已交给协议适配器。VCP WebSocket 负责随后发送；页面刷新后后台连接、待审批任务与协议响应继续运行。应用退出后保留任务回执，未完成传输需要重新发起。

## 相关实现

- `src/shared/vcp/node-protocol.ts`：URL 校验、后台端口调用与 VCP 响应包装。
- `src/shared/file-operator/transfers.ts`、`transfer-client.ts`：分块 RPC 契约、观察、取消及客户端清理。
- `src/backend/file-operator/transfers.ts`：后台描述符、保存态检查、分块、限流与期限。
- `src/backend/services.ts`：私有命令与通用工具任务装配。
- `src/tools/vcp-connector/components/distributed/NodeStatusPanel.vue`：能力开关。

旧 `actions.ts` 外传入口已移除；Rust 的旧检查／读取命令暂留兼容注册。普通分布式工具已通过 `vcpTools.submit` 进入后台任务，再按媒体引用建立独立外传任务。节点配置、WebSocket 与协议控制器均由 Bun 持有。

## 已验证范围

后台测试覆盖任意二进制分块重组、元数据回执与审计、真实审批拒绝、审批后规则变化、文件变化、保存态关闭、跨观察者并发、频率限制、零字节文件、取消／到期／退出资源回收；生产 Bun Worker 用例验证真实 RPC 读取。协议测试覆盖 URL、开关、媒体及批次包装、审批和取消。

Windows Tauri、Electron 隔离实例使用生产协议适配器和真实 Bun／IPC，验证多块二进制、审批展示、批准／拒绝／取消、保存态关闭、刷新后的原任务读取、审计清空及任务结果保留。本地 VCP WebSocket fixture 已在隔离 Tauri／Bun 实例完成真实三端点、入站执行、审批及刷新验证；第三方 VCP 部署继续按实际服务端版本联调。真实窗口补查重点为文件请求审批超时与 WebSocket 断线后的任务结算及描述符回收。
