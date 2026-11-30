# LLM Chat 计划索引

> 更新：2026-11-30。跨模块优先级见[桌面端计划总览](../../../../../docs/Plan/README.md)。

## 仍需推进

| 事项 | 当前状态和下一步 |
| --- | --- |
| [工具后回复落空恢复](./tool-followup-recovery-investigation.md) | 调研完成，待实施。本地与 VCP 均从已有工具结果后有限重试最后一轮回复；部分输出与执行状态不明时提供提醒和恢复入口。 |
| [消息导航器刻度与压缩历史](./message-navigator-ticks.md) | 交互方案已记录，待实施。涵盖两种布局的刻度、滚过摘要展开历史、区内浏览与归位。 |
| [工具执行中插话](./tool-boundary-interjection-investigation.md) | 分支等待区、本地工具及直连 VCP 托管流交接已实现；Electron 隔离实例已验证服务端让位。 |
| [VCP 托管工具调用](./vcp-hosted-function-calling.md) | 隔离 VCPToolBox 接真实模型已通过单批、拆分双批及续聊重放。日用 VCP 渠道本次未收到调用帧；缓存收益留待对照测量。 |
| [上下文管道扩展验收](./pipeline-extension-test-plan.md) | 宿主与示例插件已接线；在真实 Tauri 验证启停、设置、持久化、上下文改写与日志。 |
| [有序消息内容](./ordered-message-content.md) | 桌面首轮已完成，真实渠道样本见[复测记录](../../../../../docs/Plan/llm-agent-ordered-shell-retest.md)；其余供应商和数据兼容证据见专项。 |
| [动态消息注入锚点](./dynamic-message-injection-anchors-todo.md) | 桌面与移动共用定位逻辑，桌面窗口走查通过；移动原生界面待走查。 |
| [上下文变化诊断](./context-change-cache-analysis-investigation.md)与[缓存优化](./context-cache-auto-optimization-investigation.md) | 实发投影、快照对比和动静分离首期已上线到开发分支。已采到真实渠道的缓存用量；界面细节和优化前后对照待补。 |
| [子会话交互](../../../sub-agent/docs/Plan/subagent-interaction-redesign-2026-11-19.md) | 左栏导航、派发定位和结果阅读已交付；剩紧凑任务条目、任务选择、审批、任务中心定位和人工续聊。 |
| [会话树性能复查](./tree-graph-performance-investigation-20261101.md) | 两阶段优化已交付。删除、移树和通用历史对账待实测；100+ 节点样本出现可复现瓶颈时再扩展渲染。 |
| [输入区操作面板](./input-composer-panel-slot-plan.md) | 六组面板已接线；分离输入窗等运行态交互待复验。 |
| [VCP 拆分历史合并](./vcp-split-history-cache-investigation.md) | 新历史发送合并已实施；实际缓存收益待新对话样本，协议扩展按需。 |
| [跨会话全文搜索索引](../architecture/search-system.md#全文索引候选) | 字段投影已落地，FTS5 与短查询策略待评估。 |
| [会话元数据缓存复用](./session-metadata-cache-reuse-investigation.md) | 调研完成，待排期。 |

## 现行实现与发布前复验

- **工作区与后台生成**：左侧会话／智能体导航、右侧功能标签区、整体分离及跨窗操作均已落地。后台持有生成、分支调度、取消和工具审批。见 [Chat 架构](../../ARCHITECTURE.md)与 [UI 结构](../../../../../docs/architecture/llm-chat-ui-structure.md)。
- **历史数据**：Agent 和用户档案解耦已随 `v0.6.6-r.1` 发布；会话持久化的协调写入、故障隔离和恢复基础也已实现。真实升级、进程中止后恢复生成状态、多会话按需加载、Windows 文件占用和多窗竞争的补充验收见[桌面计划总览](../../../../../docs/Plan/README.md)。当前仓储边界见[数据持久化](../architecture/data-persistence.md)。
- **工具投递**：[原生工具调用闭环](../../../../../docs/Plan/native-tool-calling-adapter-and-orchestration-plan.md)已完成四种协议的真实渠道复验。
- **请求诊断**：[会话上下文轨迹](../architecture/context-trajectory.md)说明分支对照和请求记录保留范围。
- **性能记录**：[消息管线](./message-pipeline-performance-investigation.md)、[消息滚动](./message-scroll-investigation.md)、[上下文管线](./context-pipeline-performance-investigation.md)和[动态导入](./dynamic-import-investigation.md)保留基准及修复依据，出现新样本时复用。

## 相关专项

- [模型元数据](../../../../../docs/Plan/model-metadata-system-optimization-plan.md)
- [Knowledge](../../../knowledge-base/docs/Plan/README.md)与[Recall](../../../recall/docs/Plan/recall-retrieval-pipeline-modularization-plan.md)
- [Agent 模型参数规则草案](../../../agent-manager/docs/Plan/agent-model-parameter-rules-draft.md)
