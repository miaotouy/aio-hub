# 移动端当前施工总表

整理日期：2026-12-04。这里维护剩余开发与模拟器回归事项；Android 真机、iOS 和设备性能统一见[设备待验证清单](../../../docs/Plan/device-validation-pending.md)。

## 已落地范围

聊天会话树、恢复／重试／停止、Agent 与预设、宏与变量、传统关键词世界书、注入编排、文本 Token 预算、SQLite、附件原生发送、文本提取回退、资产 usage outbox、共享媒体预览和富文本 AST 流式管线已有实现。细节由[聊天架构](../../src/tools/llm-chat/ARCHITECTURE.md)、[Agent 架构](../../src/tools/agent-manager/ARCHITECTURE.md)、[资产架构](../../src/tools/asset-manager/ARCHITECTURE.md)和[富文本专项](../../src/tools/rich-text-renderer/docs/Plan/rich-text-renderer-migration-plan.md)维护。

移动端尚未公开发布。当前按可见功能链推进，首次公开发布前结合实际发布形态建立迁移与版本兼容策略；平台报告按对应设备记录。

## 剩余开发与候选

| 事项 | 当前下一步与入口 |
| --- | --- |
| 附件处理 | ready 纯文本发送前文本化、私有音视频内联和 Agent 资产管理 UI 已有实现；PDF 转图、音频转写、图片压缩等按[附件计划](./mobile-attachment-support-plan.md)排期。 |
| Agent 与角色卡 | 会话切换、预设注入、宏和私有附件已接通。其余高级设置按[Agent 计划](./mobile-agent-manager-plan.md)排期，继续推进[角色卡对齐](./mobile-character-card-parity-plan.md)的世界书与导入待办。 |
| 资产能力 | 剩余产品范围见[资产设计](./mobile-asset-manager-design.md)；分享进入 AIO、文件关联、批量转写、PDF／Office 深度提取与跨设备同步按需求安排。 |
| 模型元数据 | 移动端目录管理 UI 仍待实施，见[跨端元数据计划](../../../docs/Plan/model-metadata-system-optimization-plan.md)。 |
| 运行时差异 | 中文 whole-word 匹配、Pipeline 初始化屏障、图片来源治理和完整 VCP 图片 resolver 留待对应跨端任务；当前受管媒体继续限定为当前消息自有附件。 |
| 后续能力 | 工具调用、Knowledge／Recall、RAG、自主工作流及 HTML 沙箱随独立需求设计；Worker 分词与更多原生媒体能力先取得设备数据再决定。 |

## Android AVD 接续

复用[现有 runner 契约](../architecture/mobile-android-avd-e2e.md)和 `tests/mobile-android-e2e/`。`agent` preset 已有 `agent-import`、`chat-agent`、`agent-assets`、`agent-editor` 四个场景。

- 2026-10-03 的前三场景与 2026-10-08 的编辑场景已有单次通过记录；连续运行时宿主出现 `adb shell` 挂起，`adb devices` 仍正常。环境恢复后继续原定 10 次稳定性连跑，通过后并入 `core`。
- 继续覆盖正式角色卡导入和冷启动持久化、Agent 绑定／开局分支、请求中的预设与私有附件、私有资产删除后的引用清理，以及内嵌世界书／正则／分类标签编辑。
- 错误导入样本、私有音频 fixture 按实际回归缺口补充，避免重复已有资产、附件、媒体和恢复场景。

## 维护方式

功能完成后更新模块架构，剩余开发继续写回所属计划，设备验收统一更新集中清单。旧施工、对照审查和逐次运行记录从 Git 历史查阅。
