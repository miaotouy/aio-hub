# 桌面聊天的视觉化输出指南

## 指南怎样进入模型上下文

```mermaid
flowchart LR
    Default[共享默认指南] --> Editor[智能体编辑器]
    Editor -->|切换自定义时复制| Custom[智能体自定义指南]
    Custom -->|有内容| Macro[visual_guideline 宏]
    Default -->|继承默认| Macro
    Preset[启用的预设提示词] -->|引用宏| Macro
    Macro --> Names[展开角色与用户名] --> Request[模型请求]
    Default -->|实际使用默认指南| Theme[历史后附上本轮配色]
    Window[窗口主题快照] --> Theme --> Request
```

- [共享预设](../../../shared/chat/visual-guideline-presets.ts)是编辑器预览和后端注入共同使用的 `DEFAULT_VISUAL_GUIDELINE`。[编辑器](../../agent-manager/components/agent-editor/components/VisualGuidelineEditor.vue)切换到自定义时复制一份文本，恢复默认时清空 `visualGuideline`。已有自定义文本随智能体保存，更新时保留。
- [请求组装](../../../backend/chat/pipeline/processors/injection-assembler.ts)处理启用的预设消息。提示词中的 `{{visual_guideline}}` 由[核心宏](../../../backend/chat/macro-engine/macros/core.ts)在 `PRE_PROCESS` 展开，取 `agent.visualGuideline || DEFAULT_VISUAL_GUIDELINE`。默认文本保留 `{{agent}}`、`{{user}}` 和 CSS 变量名，实际色值由[配色宏](../../../backend/chat/macro-engine/macros/css-variables.ts)从[窗口主题快照](../../../services/chat-theme-variables.ts)读取。
- 默认指南进入请求时，组装器在历史之后添加一份 `{{visual_theme}}` 参考数据。显式放置此宏时尊重预设位置。自定义指南里的 `{{cssvar::--primary-color}}` 等取值宏照原位置展开，想保留稳定前缀时可将它们移到历史后的独立预设。
- 图片与工具也有各自的就地提示：[附件列表](../../../backend/chat/image-references.ts)带 `asset_id` 和引用示例，[生图回执](../../../backend/media-generation/tool.ts)提供 `display`，[文件工具](../../../backend/file-operator/runtime.ts)提示工作区写法。指南负责示范如何组合这些内容。示例使用“图片ID”等占位文字，避免被[附件转写](../../../backend/chat/pipeline/processors/transcription-processor.ts)认作本条消息的真实附件。

## 回复中的交互由谁处理

| 用户要做的事   | 模型写法                                                                 | 执行入口                                                                                                                                                                                                                                                                           |
| -------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 对照原图与作品 | 正文 `<img src="【file::图片ID】">`、`![成品](workspace:art/result.png)` | [MessageContent](../components/message/MessageContent.vue) 把资源解析交给 [useMessageResources](../composables/features/useMessageResources.ts)，按当前消息及祖先节点查附件和工具资产，按来源会话查工作区。                                                                        |
| 打开文件       | 正文 `<a href="workspace:art/result.svg">原稿</a>` 或 Markdown 链接      | [渲染器资源处理](../../rich-text-renderer/utils/messageResources.ts)交回聊天窗口，按文件类型打开图片查看器或[文件弹窗](../components/message/MessageFileDialog.vue)。工作区 HTML 与脚本按源码查看。                                                                                |
| 接话或复制     | `<Button type="input" value="把背景改成">改背景…</Button>`               | 默认解析器将 `input`、`send`、`copy` 转为 `action_button`。[ActionButtonNode](../../rich-text-renderer/components/nodes/ActionButtonNode.vue) 调用 [useMessageAction](../../rich-text-renderer/composables/useMessageAction.ts)。`send` 携带当前草稿和附件，按分支设置选择父消息。 |
| 播放音频       | `<audio src="workspace:test-01.wav" layout="compact"></audio>`          | [AudioNode](../../rich-text-renderer/components/nodes/AudioNode.vue) 按消息所属会话解析工作区音频。                                                                                                                                                                                |
| 运行交互网页   | 顶格的 `html` 围栏，内容以 `<!DOCTYPE html>` 开始                        | [CodeBlockNode](../../rich-text-renderer/components/nodes/CodeBlockNode.vue) 识别完整页面，使用 [HtmlInteractiveViewer](../../rich-text-renderer/components/HtmlInteractiveViewer.vue) 在 iframe 中预览。跨消息图片、工作区链接和聊天选项写在围栏外。                              |

相关说明：[富文本渲染架构](../../rich-text-renderer/ARCHITECTURE.md) · [会话资源交付](../../../../docs/Plan/chat-resource-delivery-investigation.md) · [自定义指南示例](../../../../docs/user-guide/tools/llm-chat/macro-system/css-variables-guide.md#chat-resources)
