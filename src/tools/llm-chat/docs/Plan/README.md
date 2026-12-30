# LLM Chat 计划索引

> 更新：2026-12-30。现行实现见[模块架构](../../ARCHITECTURE.md)；跨模块优先级见[桌面端计划总览](../../../../../docs/Plan/README.md)，真实宿主与设备验收统一见[设备待验证清单](../../../../../docs/Plan/device-validation-pending.md)。

## 待实施与待补验证

| 事项 | 当前状态和下一步 |
| --- | --- |
| [原生工具历史编辑与重新解析](./native-tool-history-edit-reparse.md) | 已实现原生参数编辑、回放修正和按项重跑。记录卡的消息列表走查见[独立记录卡](./record-stream.md)，树图入口待核对。 |
| [后台迁移交互兼容性复查](./backend-migration-feature-audit-20261207.md) | 静默执行、在途审批超时更新、普通续写模型选择与历史文本工具重新解析共 4 项兼容性修复已完成，相关回归及 Windows Electron 隔离实例验证通过。 |
| [输入框上方面板与工具开关](../../../../../docs/Plan/chat-input-panels-and-tool-settings.md) | 已实施面板自适应、工具设置与三档审批。拖拽仍只调整文字输入区。 |
| [输入区思考强度快捷控件](./input-thinking-control-20261206.md) | 快捷控件、模型默认偏好、草稿与请求透传、会话覆写清理及预算联动已实施，相关回归与 Electron 界面走查通过；窄屏 compact 视觉效果待单独走查。 |
| [截点异步压缩后续观察](./context-compaction-async-cutoff-plan.md#9-实施记录与接续范围) | 本地异步整理、显式模型跟随与共用摘要请求已实施；待真实长任务 Usage 对照，VCP 托管循环提前捕获需完整材料支持。 |
| [VCP 压缩真实模型联调](./agent-proactive-context-compaction-investigation.md#5-实施与验证记录) | AIO 单侧复用现有预约、中止和压缩续跑，待真实模型持续工作验证。 |
| [会话元数据缓存复用](./session-metadata-cache-reuse-investigation.md) | 调研完成，方案待实施；标题持续更新和可选标签仍为建议。 |
| [有序消息内容](./ordered-message-content.md) | 桌面首轮已完成，真实渠道样本见[复测记录](../../../../../docs/Plan/llm-agent-ordered-shell-retest.md)；其余供应商及数据兼容待补证据见专项 §10.3。 |
| [上下文变化诊断](./context-change-cache-analysis-investigation.md)与[缓存优化](./context-cache-auto-optimization-investigation.md) | 实发投影、快照比对与动静分离首期已实现；界面剩余细节及优化前后真实缓存收益待对照。现行记录范围见[上下文轨迹](../architecture/context-trajectory.md)。 |
| [VCP 拆分历史合并](./vcp-split-history-cache-investigation.md) | 新拆分历史发送合并已实施，2026-11-29 已复核固定输入的上游请求前缀；真实缓存收益待新对话样本。 |

## 已交付与实施记录

| 事项 | 交付范围与记录 |
| --- | --- |
| [原生工具参数全文预览与独立记录卡](./record-stream.md) · [交互样例](./record-stream.html) | 保留流式参数全文；日记与思绪独立展示。已在隔离 Electron 验收分类继承、工具与方法覆盖、书写时展开、手动阅读和历史重载。 |
| [树图紧凑密度与同链成组](./tree-graph-compact-grouping-20261205.md) | 紧凑布局、同链过程成组、分段操作与搜索、组端点映射已交付，相关回归与隔离 Electron 窗口走查通过。 |
| [多步工具过程折叠与滚动](./turn-process-collapse-investigation.md) | 过程内部滚动、整轮自动收起、搜索展开和阅读位置保持已实现，并完成隔离 Electron 真实窗口走查。 |
| [动态消息注入锚点](../architecture/context-processors/injection-assembler.md) | 桌面与移动共用定位逻辑，桌面窗口走查通过；移动端原生验收已移入设备清单。 |
| [输入区操作面板](../../ARCHITECTURE.md#输入区上方面板插槽) | 六组面板和公共容器已交付；分离输入窗的剩余交互验收已移入设备清单。 |
| [VCP 无正文连续工具批次](./vcp-consecutive-tool-batches-investigation.md) | 已修复后续调用漏记、结果卡显示与回复收尾误判；历史原文回放和隔离 Electron 界面验证通过。 |
| [Agent 主动压缩与交接](./agent-proactive-context-compaction-investigation.md) | 本地及混合原生调用沿 AIO 轮次边界交接；VCP 托管流沿现有批次预约、中止、保存和摘要后续跑，实施记录见 §5。 |
| [工具后回复落空恢复](./tool-followup-recovery-investigation.md) | 本地与 VCP 从已有工具结果后有限重试，网络失败与空回复共用额度；已补累计工具轮次限制及回复分支的持久历史边界。 |
| [工具执行中插话](./tool-boundary-interjection-investigation.md) | 分支等待区、本地工具和直连 VCP 托管流交接已实现，隔离 Electron 实例已验证服务端让位。 |
| [VCP 托管工具调用](./vcp-hosted-function-calling.md) | 隔离 VCPToolBox 接真实模型已通过单批、拆分双批与续聊重放。日用渠道当时未收到调用帧，适用条件见原记录。 |

## 性能复查与后续候选

- [会话树性能复查](./tree-graph-performance-investigation-20261101.md)：保留测量方法与独立窗口走查结果。节点展示、尺寸差量、追加和压缩映射优化已交付；删除、移树与通用历史恢复仍使用全图对账，进一步优化随实际瓶颈推进。
- [连续消息布局](../architecture/chat-area-ui.md#81-消息外观与连续分组)：过程整体折叠已形成[专项调研](./turn-process-collapse-investigation.md)；跨请求用量累计继续按实际需求评估，需明确请求归属、去重与数据覆盖范围。
- [前端加载边界](../../../../../docs/Plan/frontend-chunk-size-investigation.md)：后续窗口加载和编辑器性能调查统一在跨模块计划维护。

## 相关专项与候选

- **[会话提及与拖放](./session-mentions-investigation.md)**：桌面首版已实现。会话历史回读覆盖当前会话各分支，外部来源按本轮提及直接读取，发送或入队时固定分支。手动转发沿用「导出分支 → 复制内容」。
- **工作区与后台生成**：左侧会话／智能体导航、右侧功能标签、整体分离及后台生成均已落地。见[模块架构](../../ARCHITECTURE.md)与[工作区结构](../../../../../docs/architecture/llm-chat-ui-structure.md)。历史升级、进程中止、多会话按需加载和多窗竞争的补充验收沿用[桌面端计划总览](../../../../../docs/Plan/README.md)。
- **子会话交互**：状态与剩余项统一见[子会话计划](../../../sub-agent/docs/Plan/subagent-interaction-redesign-2026-11-19.md)。
- **工具投递**：[原生工具调用闭环](../../../../../docs/Plan/native-tool-calling-adapter-and-orchestration-plan.md)记录四种协议的真实渠道复验。
- **全文索引候选**：保存态字段投影已实现，FTS5 与短查询策略见[搜索系统](../architecture/search-system.md#全文索引候选)。
- **跨工具能力**：[模型元数据](../../../../../docs/Plan/model-metadata-system-optimization-plan.md)、[Knowledge](../../../knowledge-base/docs/Plan/README.md)、[Recall](../../../recall/docs/Plan/recall-retrieval-pipeline-modularization-plan.md)与[Agent 模型参数规则草案](../../../agent-manager/docs/Plan/agent-model-parameter-rules-draft.md)。
