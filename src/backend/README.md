# Bun 后台业务模块

本目录承载独立于桌面工作台窗口的业务所有者，由 `src/background-runtime/services.ts` 创建。当前已接入工具运行时、首批三个工具和通用进程服务；核心能力交接进度与工具取舍见 [施工记录](../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md)。

## 施工范围

优先交接工具管理器、聊天与子 Agent、文件安全编辑、受管进程／Shell／脚本，以及核心上下文依赖。外围专项工具按实际价值安排，具体分组见施工记录第 1.1 节。已接入的三个工具保留，暂停外围功能扩展。Agent 工具目录与通用执行已读取后台投影并提交持久任务；尚未接入后台的旧服务退出自动实例化，源码继续作为迁移来源。

## 工具服务

- `tools/types.ts`：服务、工厂、调用上下文与资源作用域契约。
- `tools/registry.ts`：实例、依赖、工厂、方法分派及生命周期。
- `tools/runtime.ts`：持久接受、去重、取消、审批、状态恢复、事件与工具设置。
- `tools/builtins.ts`：当前工具装配及 UI / Agent 调用方法。
- `tools/process.ts`：需审批的程序、Shell 和脚本执行。
- `../background-runtime/host/process-runner.ts`：复用的进程捕获端口、输出限额、超时和进程监督。
- `tools/files.ts`：带文件策略的文本读取端口。
- `tools/node-storage.ts`：宿主选定数据根中的原子存储。

服务实现通过 `ToolServiceScope.defer()` 托管资源，通过 `ToolCallContext.signal` 接收取消。方法返回 JSON 数据，状态通过 `reportProgress()` 投影。调用超时后，实际方法仍归服务管理，待其结束后再释放相应资源。

共享协议中，无参数查询使用 JSON `null` 作为 payload，保持两种宿主 IPC 的字段契约一致。

即时计算声明 `kind: "query"`；其余调用提交持久任务。查询与任务共享同一服务实例。页面断开只结束观察，取消通过显式命令提交。

`tools.submitAgent` 在接受前检查绑定、方法开放和协议参数，并捕获全局设置与 Agent 预设。当前策略来自调用方配置快照，Agent 权威仓储继续迁移。方法预算在审批等待时暂停，停用、取消和退出仍会结束租约。

需审批的操作通过 `context.requestApproval(prompt, context.signal)` 等待后台结算。`tools.listApprovals` 返回待处理任务，`tools.resolveApproval` 按任务与审批标识处理。决策先落盘，再恢复调用；重启后待审批失效。方法可设置 `timeoutMs: null`，由领域执行器控制实际运行时限，同时保持取消和服务资源租约。

通用进程每次调用都确认主机权限，默认在应用 workspace 执行，并使用精简环境。Windows 采用挂起入 Job 与所有者存活监视；POSIX 采用独立命令进程组与存活管道。命令结束、取消、超时或 Bun 退出时回收所属资源。

注册先登记定义，运行时加载持久配置后再按依赖启动；后续动态工厂遵循相同可用策略。`getExtraPromptContext()` 也使用统一租约，扩展退出后再释放资源。

新服务在后台定义和装配，界面贡献位于 `src/tools/{toolId}/{toolId}.presentation.ts`，展示注册表位于 `src/presentation/tools.ts`。已有原生能力经宿主端口接入，业务数据和任务终态由后台提交。

## 验证

`bun run test:backend-runtime` 使用独立 Node 测试配置，其中包含真实 Bun CJS Worker 的启动及重启恢复用例。
