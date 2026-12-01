# Chat 正则管道

> 核对：2026-12-01。本文按当前请求处理器与渲染入口说明行为。

聊天正则分为请求和渲染两个阶段。请求规则改写发给模型的上下文；渲染规则改变消息的显示结果。两者共用配置类型，各有执行入口和能力范围。

## 1. 配置与编辑

类型及默认工厂位于 [`shared/chat/chat-regex.ts`](../../../../shared/chat/chat-regex.ts)：

| 对象 | 主要字段 |
| --- | --- |
| `ChatRegexConfig` | `presets`，以及渲染侧使用的 `bindingMode: message / session`。 |
| `ChatRegexPreset` | 预设身份、启用状态、规则列表、`priority` 和 `order`。 |
| `ChatRegexRule` | `regex`、`flags`、`replacement`、阶段开关 `applyTo`、`targetRoles`、`depthRange`、规则顺序。另有脚本、宏替换和捕获组清理配置供渲染侧使用。 |

配置来自全局聊天设置、Agent 的 `regexConfig` 和用户档案的 `regexConfig`。各来源的已启用规则合并执行；按预设 `priority`（默认 100）及规则 `order` 排序，再按角色与深度过滤。最新消息深度为 0。

编辑器为 [`ChatRegexEditor.vue`](../../components/common/ChatRegexEditor.vue)，单条规则表单为 [`ChatRegexRuleForm.vue`](../../components/common/ChatRegexRuleForm.vue)。默认新规则启用渲染、关闭请求阶段，目标角色为 system / user / assistant，流式实时应用默认关闭。配置随所属设置、Agent 或用户档案保存。

## 2. 请求阶段

生产实现为 [`createRegexProcessor`](../../../../backend/chat/pipeline/processors/regex-processor.ts)，默认 ID 为 `primary:regex-processor`、优先级为 200。它从 `context.settings`、`context.agentConfig` 和 `context.userProfile` 读取当前任务的配置快照。

处理流程：

1. 收集 `applyTo.request` 开启的规则，完成排序和角色、深度过滤。
2. 每个规则在本次执行中编译并复用正则，每条消息前重置 `lastIndex`。表达式支持普通 pattern 或 `/pattern/flags`，显式 `flags` 优先，缺省使用 `gm`。
3. 通过 [`requestBody` / `editRequestBody`](../../../../shared/chat/request-content.ts) 读取正文并把替换区间映射回有序内容块，保留其他内容及多模态部分。带 `nativeToolExchange` 的协议消息直接跳过。
4. 正文改变后调用 `invalidateRequestReplay` 清理失效的精确回放信息；替换计数和规则异常写入 `context.logs`。单条异常后继续处理其他规则。

请求处理器执行正则及 `replacement` 字符串替换。脚本替换、`substitutionMode`、`trimStrings` 和按历史作者绑定的规则解析目前由渲染侧实现。维护时需分别核对两个入口。

## 3. 渲染阶段

[`MessageContent.vue`](../../components/message/MessageContent.vue) 解析显示规则，使用 [`chatRegexUtils.ts`](../../utils/chatRegexUtils.ts) 完成收集、过滤、宏处理和替换：

- `bindingMode: message` 默认按消息元数据中的 Agent / 用户档案身份解析配置；`session` 使用当前会话身份。绑定保存的是身份引用，实际规则读取对应实体的当前配置。
- `processRulesWithMacros()` 在规则副本上处理 `regex` 与 `trimStrings`。`NONE` 保留原文，`RAW` 直接展开，`ESCAPED` 转义宏值中的正则特殊字符。
- `replacementType: script` 使用脚本替换入口；普通替换支持捕获组和 `trimStrings`，并展开替换字符串中的 `\n` / `\t`。
- 流式期间，`applyInStreaming === false` 的规则延后应用。
- `applyRegexRulesToMessageParts()` 将显示文本的编辑映射回有序正文块，保留思考块等其他内容，并绕开 VCP 工具批次文本。

渲染使用派生内容，编辑表单和会话保存继续以消息原文为准。脚本导入与风险提示复用现有编辑器和 `scanScriptForRisks()`。

## 4. SillyTavern 导入

格式转换保留在 [`chatRegexUtils.ts`](../../utils/chatRegexUtils.ts) 的 `convertSillyTavernScriptToRule()`、`convertSillyTavernArrayToPreset()` 等入口。导入将外部的表达式、替换内容、生效位置、深度、宏替换和清理配置映射到项目规则；角色卡与预设的整体兼容范围见 [SillyTavern 兼容性](./sillytavern-compatibility.md)。

## 5. 相关入口

- [请求处理器说明](./context-processors/regex-processor.md)
- [上下文管道](./context-pipeline.md)
- [宏处理与输入集成](./llm-chat-placeholder-feature.md)
- [共享有序正文编辑](../../../../shared/chat/regex-edits.ts)
