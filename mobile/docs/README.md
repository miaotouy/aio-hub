# 移动端文档

当前功能施工见[施工总表](./plan/mobile-development-checklist.md)，真实设备与发布候选包的剩余验收统一见[设备待验证清单](../../docs/Plan/device-validation-pending.md)。

| 入口 | 内容 |
| --- | --- |
| [Agent 计划](./plan/mobile-agent-manager-plan.md)、[角色卡对齐](./plan/mobile-character-card-parity-plan.md) | Agent、导入与聊天协作的开发待办 |
| [资产设计](./plan/mobile-asset-manager-design.md)、[附件计划](./plan/mobile-attachment-support-plan.md) | 资产、媒体处理及附件消费的剩余功能 |
| [聊天架构](../src/tools/llm-chat/ARCHITECTURE.md) | SQLite、会话与附件持久化、上下文预算及聊天运行时 |
| [资产架构](../src/tools/asset-manager/ARCHITECTURE.md) | 资产内核、受控预览与共享媒体组件 |
| [富文本计划](../src/tools/rich-text-renderer/docs/Plan/rich-text-renderer-migration-plan.md) | 渲染引擎及消费者的开发事项 |
| [Android AVD E2E](./architecture/mobile-android-avd-e2e.md) | runner、设备所有权、selector 与产物契约 |
| [UI 开发指南](../../docs/guide/mobile-ui-development.md)、[页面设计规范](../../docs/guide/mobile-ui-design-spec.md)、[设计语言](../../docs/guide/mobile-design-language.md) | UI 组件、布局与主题约定 |

`plan/` 保留开发队列，`architecture/` 和工具 `ARCHITECTURE.md` 维护稳定契约；历史调查位于 `archive/`，被实现取代的施工记录从 Git 历史查阅。
