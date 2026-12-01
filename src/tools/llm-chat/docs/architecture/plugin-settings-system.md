# 插件聊天设置

> 核对：2026-12-01。JavaScript 插件在后台业务入口注册设置，窗口消费可序列化贡献。

## 注册与配置

在后台插件的 `activate(context)` 中使用 `context.chat.registerSettingsSection()` 和 `registerSettingItem()` 提交分区与设置项。字段、控件、条件、默认值、限制及完整示例统一见 [LLM Chat 插件扩展指南](../../../../../docs/guide/llm-chat-plugin-guide.md#动态聊天设置)。

配置绑定到 `settings.plugins[context.pluginId]`。相对 `modelPath` 由宿主补齐插件身份；默认值同时用于界面和后台请求快照，已有保存值优先。插件处理器通过 `pipelineContext.settings` 读取本次请求快照。

窗口旧插件上下文的注册方法提示转到后台 `activate`。当前执行入口与贡献由[后台插件运行时](../../../../backend/plugins/runtime.ts) 持有，窗口的 [`usePluginSettings`](../../composables/settings/usePluginSettings.ts) 仅暴露投影。

## 窗口呈现

[`createPluginSettingsSections`](../../composables/settings/plugin-settings-projection.ts) 将后台贡献映射为现有 `SettingsSection[]`：

- 为分区、项目和可折叠组添加插件身份，跨插件同名分区附加插件名称。
- 将静态控件名和图标名解析为窗口组件，按声明生成字段绑定和可见性判断。
- 标签、提示和其他展示数据按普通文本呈现；自定义交互使用插件 UI 贡献入口。

[`ChatSettingsDialog.vue`](../../components/settings/ChatSettingsDialog.vue) 将插件分区接到内置设置之后，统一交给 [`SettingListRenderer`](../../../../components/common/SettingListRenderer.vue) 渲染。聊天设置保存继续使用现有后台配置命令。

## 更新与撤回

同一插件重新注册同名分区会替换整区；项目按 ID 替换或追加，缺少分区时自动创建。`unregisterSettingItem()` 和 `unregisterSettingsSection()` 分别撤回单项和整区。

停用、卸载、激活失败或后台退出时收回该代贡献，已保存的设置字段继续保留。所有聊天设置窗口随后台目录变化更新。
