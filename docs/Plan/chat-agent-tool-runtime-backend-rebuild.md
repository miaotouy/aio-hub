# 桌面共享后台交付范围与后续安排

Windows／Linux 的 Tauri 和 Electron 已共用 Bun 业务后台。聊天、Agent、工具与渠道主链已交付，Windows 带鉴权真实上游已沿[渠道后台专项](./llm-channel-backend-runtime-plan.md)验收。架构入口见[后台服务说明](../../src/backend/README.md)。

## 1. 后台所有权

- `src/backend/` 持有会话、Agent、工具目录、审批、持久任务及业务仓储。`src/background-runtime/` 装配 Bun、IPC、渠道与宿主端口，`src/shared/` 提供各端共用的协议和算法。
- Tauri、Electron 在启动后台前独占数据根目录。窗口负责输入、展示和人工操作。关闭或刷新窗口后，已受理任务继续运行，重开窗口用快照和事件游标重连。退出应用时取消并排空后台，重启后保留任务回执，未完成任务按领域恢复或标记中断。
- 上下文、文件、进程、插件和受管页面由实际所有者处理取消和停用。共享后台使用具名装配，各所有者都完成收尾后再报告关闭错误。
- 桌面使用共享后台注册业务服务和展示贡献。移动端沿用自己的注册契约。

### 1.1 内置工具取舍

- 优先迁移聊天与 Agent 执行、会话和配置仓储、文件和进程、工具审批、插件管理、VCP 与相关启动服务。
- 随核心链路接入 Knowledge／Recall、转写与 OCR、文档与媒体读取、Token 计算、画布文件与差异，以及网页提取。Agent 媒体生成沿[工具清理专项](./agent-tool-surface-cleanup.md)推进。
- 普通格式化、差异和数据筛选工作台复用共享算法。目录、Git、媒体和其他专用工作台按实际需求接入后台。新增能力先评估通用文件、进程和脚本入口，再决定是否提供专用 Agent 工具。

### 1.2 统一切换时的范围处理

当前可调用能力以后台目录为准。存量绑定遇到已退役工具时提示用户调整，已识别的退役绑定由 Agent 仓储清理。业务注册、窗口贡献和迁移约定见[工具注册指南](../guide/tool-registry-guide.md)。

## 2. 数据与文件

- 普通导出冻结用户已预览或确认的输入，受理后由后台任务持有。保存用轻量原子发布，普通单文件编辑在发布前校验目标版本。文件和目录搬运、全量恢复保留恢复日志。
- 应用自建暂存随任务管理，原始外部文件由用户持有。恢复检查显示路径、占用和可处理项，明确可清理的残留由用户确认后清理。仓储、快照和恢复见[后台服务说明](../../src/backend/README.md#数据库一致快照)。
- 支持范围内的文件保留 ACL、owner／group、可用的扩展属性、普通备用流和时间。审计权限不足或遇到需要专用支持的压缩、稀疏、加密、离线／召回和完整性策略时，返回可操作的错误，来源及已有目标保留。FAT32／exFAT 作为发布目标仍受身份保护限制，详见[文件操作器架构](../../src/tools/aio-file-operator/ARCHITECTURE.md#32-后台执行与文件发布)。
- 会话终态回收重复流事件，保留完整输出和回执。搜索已采用按版本复用的字段投影，基准和索引候选见[搜索架构](../../src/tools/llm-chat/docs/architecture/search-system.md)。

## 3. 现行架构与验收入口

- [LLM Chat 架构](../../src/tools/llm-chat/ARCHITECTURE.md)和[计划索引](../../src/tools/llm-chat/docs/Plan/README.md)维护聊天生成、上下文和真实恢复验收。
- [插件异步任务架构](../architecture/plugin-async-task-support.md)与[插件开发指南](../guide/plugins/index.md)维护后台安装、执行、取消和贡献接线。
- [网页蒸馏室架构](../../src/tools/web-distillery/ARCHITECTURE.md)维护浏览器隔离、身份仓储和已验证平台。
- [桌面后台走查](./desktop-backend-ui-walkthrough-20261115.md)与[整改跟进](./desktop-runtime-followup-20261118.md)保留用户操作的复验记录。

## 4. 本轮交付范围与后续安排

- 当前交付范围覆盖 Windows／Linux 双宿主的后台生成、工具审批、任务取消和重连、持久化、系统凭证、受管网页及普通文件交付。
- 候选包仍需验收所有窗口销毁后重开、系统注销／关机、跨平台退出恢复和后台任务完成通知，统一维护在[Electron 剩余功能与验收](./electron-feature-gap-execution.md)。从新建渠道、保存模型到绑定 Agent 首次开聊仍按[桌面整改跟进](./desktop-runtime-followup-20261118.md)复验。
- macOS 的受管网页、凭证和宿主实际运行留在对应平台专项。外围工具、媒体完整领域和外置插件按所属专项推进。
- EFS、Offline／HSM、Recall provider、压缩／稀疏布局、ReFS 完整性策略、额外目标卷及特权审计搬运留待单独立项。
