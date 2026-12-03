# 桌面端计划总览

最近复核：2026-12-03。这里维护跨模块优先级、发布前检查和专项入口。桌面版本以[根 package.json](../../package.json)为准，发布流程见[应用内更新指南](../guide/release-updater.md)。

## 1. 发布与验收

先修复影响数据、安全、资源消耗、安装启动升级或核心功能的实际回归。风险按影响、发生概率与可恢复性排序。各专项的完整验收可与 Alpha 反馈周期并行。

| 范围 | 仍需验收 | 入口 |
| --- | --- | --- |
| 桌面候选包 | 确认安装、启动和升级，核对实际产物与发布说明。用候选主程序与插件跑通 Sidecar 安装、握手和一次作业。 | [更新发布指南](../guide/release-updater.md)、[Sidecar 兼容边界](../guide/plugins/sidecar-plugin.md) |
| 共享后台与 Electron | Windows／Linux 主链已通过。复验全窗口关闭后重开、系统退出恢复、从新建渠道和绑定 Agent 到第一次发消息，以及各平台安装包和正式更新。 | [后台交付范围](./chat-agent-tool-runtime-backend-rebuild.md)、[Electron 剩余功能与验收](./electron-feature-gap-execution.md) |
| Knowledge | 在真实 Tauri 中复验 Agent 主动查询、显式引用、文件／目录摄取、重建恢复和研究任务完成／取消。 | [Knowledge 施工清单](../../src/tools/knowledge-base/docs/Plan/knowledge-base-implementation-checklist.md) |
| Recall | 使用已发布版本的隔离数据验证迁移、失败恢复与重启幂等，再复验迁移后检索和发布包。 | [Recall 迁移与检索计划](../../src/tools/recall/docs/Plan/recall-retrieval-pipeline-modularization-plan.md) |
| Agent 与 User Profile | 复验真实升级、部分迁移失败后恢复、重复启动、多档案迁移和首载选择。 | [LLM Chat 计划索引](../../src/tools/llm-chat/docs/Plan/README.md) |
| 会话持久化 | 复验真实进程中止后的恢复、多会话按需读取、Windows 文件占用与多窗口竞争。 | [LLM Chat 计划索引](../../src/tools/llm-chat/docs/Plan/README.md)、[数据持久化](../../src/tools/llm-chat/docs/architecture/data-persistence.md) |
| 升级引导 | 使用真实发布版本的数据与候选安装包复验中断恢复、部分迁移失败后的重试和最终状态。 | [升级引导架构](../architecture/upgrade-and-platform-architecture.md)、[已注册的引导与迁移场景](../../tests/tauri-e2e/support/presets.ts) |

## 2. 共享基础设施

| 事项 | 当前下一步 |
| --- | --- |
| [虚拟渠道](./llm-virtual-channel-investigation.md) | 主备、模型绑定和媒体回退已接通。补组合探测、统一重试预算和异步任务归属。 |
| [模型元数据](./model-metadata-system-optimization-plan.md) | 共享物化、内置目录更新及桌面来源管理已有实现。补[外部来源](./model-metadata-external-sources-plan.md)的真实桌面验收，继续移动端目录管理和真机验收。 |
| [Chat 插件扩展](../../src/tools/llm-chat/docs/Plan/pipeline-extension-test-plan.md) | 在真实 Tauri 中复验启停、设置持久化、上下文改写和日志。 |
| [桌面 Agent 工具](./agent-tool-surface-cleanup.md) | 核对存量角色的退役工具绑定和媒体调用权限，继续处理长任务回执及 VCP 接续。 |
| [真实渠道项目实测](./desktop-agent-live-projects.md) | 原生改图、后台失败回执和网页局部核读已复验，双来源报告仍需取得 PNG 正式原文并完成交付。 |

## 3. 产品与平台计划

| 专项 | 当前下一步 |
| --- | --- |
| [12 月 3 日用户反馈](./desktop-user-feedback-20261203.md) | 9 项已处理。旧渠道兼容、New API 工具续答和压缩失败原因通过定向回归；透明主题、复制菜单及配置入口完成桌面走查，安装器升级页已实包查看。原始渠道与 VCP 日记召回的实网条件见逐项记录。 |
| [批量文件翻译](../../src/tools/translator/docs/Plan/batch-files-translation-design.md) | 首期实施纯文本批量翻译，覆盖预检、受控并发、安全写出、中止和失败重试。 |
| [分词器资产](../../src/tools/token-calculator/docs/Plan/分词器资产注册表方案.md) | 实施远端下载、校验、缓存、版本与失败恢复。 |
| [MiniMax Music](../../src/tools/media-generator/docs/Plan/README.md) | 补模型能力、两步翻唱工作流及真实 API、音频入库和重试验收。 |
| [Embedding 测试场](../../src/tools/embedding-playground/docs/Plan/refactoring-plan.md) | 复验 A/B 对比、多模型结果一致性与错误恢复。 |
| [本地 OCR 与多模态转写](../../src/tools/transcription/docs/Plan/introduce-ocr-engine.md) | 复验 OCR／VLM 分流、错误反馈及实际识别。 |
| [壁纸探测](../../src/tools/wallpaper-detector/docs/Plan/wallpaper-detector-plan.md) | 在 macOS、GNOME 和 KDE 核对系统 API、权限拒绝与文件定位。 |

## 4. 候选与按需复查

- **渠道和模型**：[聚合渠道高级路由](./llm-aggregate-channel-routing-investigation.md)、[Embedding 空间兼容探针](./model-identity-and-embedding-space-design.md)、[决策模型与 Decisions API](./decision-model-and-decisions-api-coverage.md)。
- **内容工具**：[小说工坊](../design/novel-studio-design.md)等待 Knowledge／Recall 主链稳定后做垂直切片。[Web Canvas 演示稿](./canvas-presentation-generation-plan.md)、[天气](../../src/tools/weather/docs/Plan/weather-feature-plan.md)待排期。
- **网页身份**：[身份卡计划](../../src/tools/web-distillery/docs/Plan/identity-card-feature-plan.md)的域名匹配已有后台能力，按需补工作台主动推荐。文件级整体加密仍为可选设计。
- **聊天性能**：新卡顿样本先对照[富文本基准](../../src/tools/rich-text-renderer/docs/Plan/performance-optimization-investigation.md)和[会话树复查](../../src/tools/llm-chat/docs/Plan/tree-graph-performance-investigation-20261101.md)。跨会话全文检索的索引候选及测试边界见[搜索架构](../../src/tools/llm-chat/docs/architecture/search-system.md#全文索引候选)。
- **桌面架构演进**：[Cordis 插件底座与独立会话](./cordis-modular-architecture-blueprint.md)和[Bun 无头部署与远端接入](./llm-chat-embedded-bun-cs-architecture.md)留作后续方案。现行依赖和平台限制见[后台服务说明](../../src/backend/README.md)。

## 5. 维护约定

先更新所属专项，再更新这里的状态和入口。工具专项放在 `src/tools/{toolId}/docs/Plan/`，跨模块计划放在本目录。交付后把稳定契约写入架构或指南，将仍有效的待办归入专项，旧施工和审查记录可从 Git 历史查阅。
