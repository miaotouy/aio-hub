# 桌面端计划总览

最近整理：2026-12-28。这里维护仍有开发待办的专项与候选方案。真实宿主、候选安装包、Android 真机和 iOS 的验收统一见[设备待验证清单](./device-validation-pending.md)。桌面版本以[根 package.json](../../package.json)为准，发布流程见[应用内更新指南](../guide/release-updater.md)。

## 1. 设备验收入口

安装升级、共享后台生命周期、历史数据恢复、各领域真实交互及跨平台差异集中记录在[设备待验证清单](./device-validation-pending.md)，各模块架构保留实现边界与已经取得的结果。遇到影响数据、安全、资源消耗、安装启动升级或核心功能的实际回归，按影响、发生概率与可恢复性安排修复。

## 2. 共享基础设施

| 事项 | 当前下一步 |
| --- | --- |
| [虚拟渠道](./llm-virtual-channel-investigation.md) | 主备、成员探测、工具自检和媒体回退已接通。后续统一重试预算和异步任务归属。 |
| [模型元数据](./model-metadata-system-optimization-plan.md) | 共享物化、内置目录更新及桌面来源管理已有实现，继续移动端目录管理。设备验收见集中清单。 |
| [外部 Agent 调度与独立工作台](./external-agent-workbench.md) | Codex 与 Claude Code 已验证 Chat 派工回传。Antigravity 已验证兼容端点首轮与续聊。剩余为商店版 Codex 会话接管、Antigravity 云端模型与 IDE 会话可见性，见[设备验收](./device-validation-pending.md#桌面端)。 |
| [桌面 Agent 工具](./agent-tool-surface-cleanup.md) | 已完成[文件编辑、按需发现与原生工具编排](./agent-tool-surface-cleanup.md#文件编辑按需发现与原生工具编排)、[角色外观试摆与素材换图](./agent-tool-surface-cleanup.md#角色外观试摆与素材换图)。本地媒体任务和 VCP 异步生图均支持先取回执、跨轮取回成品。下一步用外部 VCP 服务和真实生图渠道联调。 |
| [真实渠道项目实测](./desktop-agent-live-projects.md) | 原生改图、后台失败回执和网页局部核读已复验，双来源报告仍需取得 PNG 正式原文并完成交付。 |

## 3. 产品与平台计划

| 专项 | 当前下一步 |
| --- | --- |
| [能力与执行](./agent-abilities-and-execution.md) | 聊天面板直接开关 JS 编排；重排角色编辑器的投递、审批、工具、技能、子智能体与环境感知。 |
| [用户档案与统一资产库 · 维护](./user-profiles-and-asset-libraries.md) | dev 按现有功能修复同名档案选择、导入绑定、删除关联和跨窗回执问题。 |
| [输入框上方面板与工具开关](./chat-input-panels-and-tool-settings.md) | 已实施面板自适应、放大还原、工具来源分组、投递预配、三档审批和按需发现。 |
| [聊天体验候选](./user-profiles-and-asset-libraries.md#聊天体验候选) | [角色库三轮实验](./role-library-experiment.md)已归档。沿用用户档案和 Agent 分工，按需复查找人、跨窗同步、草稿与历史、图片预览和失败重试。 |
| [12 月 3 日用户反馈](./desktop-user-feedback-20261203.md) | 9 项已处理。旧渠道兼容、New API 工具续答和压缩失败原因通过定向回归；透明主题、复制菜单及配置入口完成桌面走查，安装器升级页已实包查看。原始渠道与 VCP 日记召回的实网条件见逐项记录。 |
| [批量文件翻译](../../src/tools/translator/docs/Plan/batch-files-translation-design.md) | 1A、1B 已交付 TXT、Markdown 和 SRT / WebVTT 批量翻译。下一阶段按需增加 JSON / YAML 字符串值与 CSV / TSV 指定列翻译。 |
| [分词器资产](../../src/tools/token-calculator/docs/Plan/分词器资产注册表方案.md) | 实施远端下载、校验、缓存、版本与失败恢复。 |
| [MiniMax Music](../../src/tools/media-generator/docs/Plan/README.md) | 补模型能力、两步翻唱工作流及真实 API、音频入库和重试验收。 |
| [本地 OCR 与多模态转写](../../src/tools/transcription/docs/Plan/introduce-ocr-engine.md) | 保留 OCR／VLM 分流、配置解析、取消和错误回退的定向测试待办；真实识别移入设备清单。 |
| [aio-guide 覆盖盘点](./aio-guide-coverage.md) | 桌面聊天及相关工具的主要流程已补齐；剩余独立工具按使用需求补写。 |

## 4. 候选与按需复查

- **Agent 资产 · 3D 模型（待排期）**：先支持贴图内嵌的 GLB。导入后可在角色资产库预览，Agent 通过 `agent-asset://` 引用模型，用户可在聊天里旋转、缩放并播放模型自带的动画。VRM 角色驱动和多模型场景留待后续评估。
- **世界书**：[跨角色预设片段与回合冻结](./worldbook-turn-and-disclosure.md)待试。对照正文扫描、工具续答和前缀缓存，区分信息揭示、自动激活与主动查阅。
- **世界舞台**：[单屏场景与角色接管](../design/世界场景运行时与MVU兼容能力调查.md#世界舞台)待完善。用历史树回溯世界状态，探索人物复用、自由入替、AI 托管、群像协调与[信息遮蔽](../design/世界场景运行时与MVU兼容能力调查.md#群像演绎与信息遮蔽)。
- **角色空间**：[随 Agent 切换窗口主题与壁纸](./agent-space-appearance.md)待排期，按窗口覆盖全局外观，支持角色素材与壁纸取色。[头像与外观差分候选](./agent-space-appearance.md#头像与外观差分候选)收录消息表情定格、换装和状态预览。[游戏式容器换肤](./chat-surface-skins.md)提议用素材或 SVG 九切片替换消息框与输入框，附试片和拉伸实测。
- **Agent 工具**：[AIO 语义工具与 VCP JevCall 联动](./semantic-tools-and-vcp-jev.md)。桥接声明、文件方法合并、回执精简与原生合并搜索已实施。接下来核对 JevCall 的上游托管、分布式导出和普通渠道桥接，再试验专业工具按需发现。
- **工具审批**：[自动审批后续事项](./tool-approval-followups.md)保留配置探测和任务中心提醒的候选范围。真实 JEV 渠道的故障转人工纳入[设备验收](./device-validation-pending.md#桌面端)。
- **VCP 记忆**：[AIO 构造查询，VCP 执行记忆召回](./vcp-query-embeddings.md)。优先验证会话线索与多模态查询融合，按需回调保留给 VCP 动态产生的输入。
- **渠道和模型**：[聚合渠道高级路由](./llm-aggregate-channel-routing-investigation.md)、[Embedding 空间兼容探针](./model-identity-and-embedding-space-design.md)、[决策模型与 Decisions API](./decision-model-and-decisions-api-coverage.md)。
- **内容工具**：[小说工坊](../design/novel-studio-design.md)等待 Knowledge／Recall 主链稳定后做垂直切片。[Web Canvas 演示稿](./canvas-presentation-generation-plan.md)、[天气](../../src/tools/weather/docs/Plan/weather-feature-plan.md)待排期。
- **网页身份**：[身份卡计划](../../src/tools/web-distillery/docs/Plan/identity-card-feature-plan.md)的域名匹配已有后台能力，按需补工作台主动推荐。文件级整体加密仍为可选设计。
- **聊天性能**：新卡顿样本先对照[富文本基准](../../src/tools/rich-text-renderer/docs/Plan/performance-optimization-investigation.md)和[会话树复查](../../src/tools/llm-chat/docs/Plan/tree-graph-performance-investigation-20261101.md)。跨会话全文检索的索引候选及测试边界见[搜索架构](../../src/tools/llm-chat/docs/architecture/search-system.md#全文索引候选)。
- **桌面架构演进**：[Cordis 插件底座与独立会话](./cordis-modular-architecture-blueprint.md)和[Bun 无头部署与远端接入](./llm-chat-embedded-bun-cs-architecture.md)留作后续方案。现行依赖和平台限制见[后台服务说明](../../src/backend/README.md)。

## 5. 维护约定

先更新所属专项，再更新这里的状态和入口。工具专项放在 `src/tools/{toolId}/docs/Plan/`，跨模块计划放在本目录。交付后把稳定契约写入架构或指南，剩余设备验收并入集中清单。完成或被替代的施工与审查记录从 Git 历史查阅。
