# 宏处理与输入集成

> 核对：2026-12-01。宏语法与内置宏清单统一维护在 [MACRO.md](../../macro-engine/MACRO.md)。

## 输入与插入

[`MessageInput.vue`](../../components/message-input/MessageInput.vue) 根据 `uiPreferences.useNativeTextarea` 选择 CodeMirror 或原生文本框。两种编辑器都保存纯文本，宏以 `{{...}}` 字符串进入草稿；[`MacroSelector.vue`](../../../agent-manager/components/selectors/MacroSelector.vue) 提供分类、搜索和插入入口，输入区由 [`MacroInputPanel.vue`](../../components/message-input/MacroInputPanel.vue) 承载宏面板。

[`useChatInputManager`](../../composables/input/useChatInputManager.ts) 管理按会话隔离的正文、附件、文本材料、Knowledge 引用、临时模型和续写模型。草稿经 [`useChatInputDraftStorage`](../../composables/storage/useChatInputDraftStorage.ts) 保存到 `{appConfigDir}/llm-chat/input-drafts.json`，并通过窗口同步通道交换当前草稿。输入组件及面板关系见 [ChatArea UI](./chat-area-ui.md#5-输入区域-input-area)。

## 生产执行链路

窗口通过 [`sessionGenerationManager`](../../stores/session/sessionGenerationManager.ts) 提交生成命令。后台 [`message-input.ts`](../../../../backend/chat/message-input.ts) 准备输入，[`macros.ts`](../../../../backend/chat/macros.ts) 创建请求作用域内的宏注册表、处理器和服务依赖；预设注入等上下文步骤沿用该作用域。

| 位置 | 职责 |
| --- | --- |
| [共享宏契约](../../../../shared/chat/macros/) | `MacroContext`、定义、类型和执行阶段。 |
| [后台运行时](../../../../backend/chat/macro-engine/runtime/) | 注册、参数解析、分阶段执行及处理结果。 |
| [后台内置宏](../../../../backend/chat/macro-engine/macros/) | 角色、时间、变量、函数、资产、工具、Recall、Knowledge、系统和样式等能力。 |
| [窗口宏入口](../../macro-engine/index.ts) | 编辑辅助与宏目录的适配；复用后台运行时工厂，注入窗口服务。 |

执行阶段为 `PRE_PROCESS → SUBSTITUTE → POST_PROCESS`，各宏通过定义中的 `phase` 声明阶段。例如变量写入在预处理阶段，角色名替换在替换阶段，时间与随机选项在后处理阶段。具体行为以注册定义与宏手册为准。

后台宏作用域持有取消信号和在途异步操作；工具发现、Recall、附件等依赖随上下文任务排空。窗口的宏目录与编辑辅助使用独立实例，发送与预览读取各自任务装配的上下文。

## 维护入口

- 新增宏时更新对应注册函数与 [MACRO.md](../../macro-engine/MACRO.md)，需要宿主服务的能力通过装配端口提供。
- 宏临时变量与消息中的 `<svar>` 状态分别维护，后者见[会话变量系统](./session-variable-system.md)。
- 请求级注入、附件和来源追踪见[上下文管道](./context-pipeline.md)；正则字段的宏处理范围见[正则管道](./chat-regex-pipeline.md)。
