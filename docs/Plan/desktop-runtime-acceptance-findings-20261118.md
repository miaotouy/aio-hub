# 桌面后台重构：按用户操作复核（2026-11-18）

基于 `192615f3d`，Windows，使用独立的 Tauri 和 Electron 开发实例。这里记录已经定位的交付缺陷及其修复口径。此前已完成的路径见[桌面后台走查](desktop-backend-ui-walkthrough-20261115.md)。本次仅抽查两条链路。以下为修复前记录；当前状态及复验见[整改待办](desktop-runtime-followup-20261118.md)。

## 1. Tauri 恢复检查：可见的清理按钮无法执行（修复前现场）

- 复现：设置 → 配置管理 → 恢复检查 → 一键清理临时文件 → 清理。在隔离的 Tauri 实例中，检查能列出状态，确认后界面显示“后台 Worker 方法不可用”，同时建议查看配置目录后重试。该基线版本重试仍会失败。
- 对照：通过两种真实宿主的窗口桥分别提交 `repositories.readRecovery` 和 `repositories.cleanupRecovery`，参数同为 `null`。前者两端成功；后者 Electron 返回恢复状态，Tauri 返回 `METHOD_NOT_IMPLEMENTED`。测试使用空闲的隔离目录，仅核实命令可达性。
- 原因：[恢复对话框](../../src/views/Settings/general/RepositoryRecoveryDialog.vue)与 [Bun 处理器](../../src/backend/services.ts)已经切到新命令；[Tauri 窗口入口](../../src-tauri/src/commands/background_runtime.rs)还保留旧恢复操作的七个方法名，缺少清理命令。Electron 对该组使用[共享清单](../../src/shared/runtime/repository-archive.ts)。
- 修复口径：本次恢复功能验收时一起修正窗口可调的方法，使其与现行公开契约一致，保留宿主私有方法隔离。在同一对话框确认清理，并读回结果；旧方法退出窗口入口。目录恢复与清理的数据规则沿用原实现。

## 2. 聊天命令：主题变量更新失败会拦住普通业务（修复前现场）

- [窗口主题同步](../../src/services/chat-theme-variables.ts)枚举根元素的全部 CSS 自定义属性；发送、上下文预览、输入 Token 统计分别先等待这次独立 RPC 成功。[后台校验](../../src/backend/chat/context-command.ts)限制每个变量值最多 4096 字符，失败复用“上下文预览参数无效，请重新打开预览”。后台最后收到的主题保存在单个 `BackendServices` 实例上。
- 真实 Electron 窗口对照：添加 `--acceptance-probe`，分别设置为 1 字符和 4097 字符。用相同的空命令探针调用三个客户端，记录实际发出的 RPC。短值时三个业务 RPC 都抵达并由各自的参数校验返回；长值时三次均只发出了 `chat.updateThemeVariables`。移除变量后恢复主题同步。此实验隔离的是前置条件；未使用真实消息或访问模型服务，也未发现默认主题自带该长值。
- 修复口径：普通消息的受理不应取决于无关 CSS 属性。先明确 `cssvar` 按发起窗口快照还是应用主题求值，再把相应输入归给宏解析；保留合理载荷限制和主题宏能力。用无宏消息、有宏消息以及两个不同主题值的窗口分别确认语义。

## 下一轮复核顺序

优先从新建渠道和 Agent，经实际保存、重新打开、绑定工具，到第一次发消息；再沿需审批工具的同意／拒绝追到会话节点，并在另一窗口核对。先阅读已有走查，复用已通过的现场，只针对跨模块交接和旧记录中的未完成项。每处记录用户入口、实际收到命令的一端和用户看到的结果，再判断需要补接线还是调整职责。
