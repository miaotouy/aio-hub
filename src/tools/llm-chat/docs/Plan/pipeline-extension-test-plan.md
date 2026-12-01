# 上下文管道扩展与聊天设置验收

> 创建：2026-07-11；按现行实现更新：2026-12-01。
> 状态：后台 JavaScript 插件已接入处理器与设置贡献；真实 Tauri 中的完整插件操作验收继续保留。

## 当前实现

JavaScript 插件的业务入口运行在独立 Bun 进程，`activate(context)` 注册上下文处理器和聊天设置。预览与正式生成通过 [`pipeline-runtime.ts`](../../../../backend/chat/pipeline-runtime.ts) 读取当前后台注册与设置快照。

- **处理器**：注册、撤回、排序、任务取消和代际回收由[后台插件运行时](../../../../backend/plugins/runtime.ts) 持有。
- **设置**：插件提交静态 JSON 声明，后台校验，窗口映射到通用设置组件。字段归属、默认值与卸载行为见[插件聊天设置](../architecture/plugin-settings-system.md)。
- **旧窗口入口**：`src/services/plugin-manager.ts` 保留兼容接口，注册调用会提示转到后台 `activate`。开发示例使用[插件扩展指南](../../../../../docs/guide/llm-chat-plugin-guide.md)中的现行写法。

早期窗口注册示例与现行运行时差异较大，本页统一引用维护中的开发指南；原有句式改写示例由注册处理器、注入设置、读取配置和输出诊断四个行为覆盖。

## 已有验证入口

- [`javascript.test.ts`](../../../../backend/plugins/javascript.test.ts)：真实插件进程中的处理器注册、执行、取消、换代，以及设置贡献更新与撤回。
- [`chat-settings.test.ts`](../../../../backend/plugins/chat-settings.test.ts)：聊天设置贡献与字段契约。
- [上下文管道](../architecture/context-pipeline.md)：生产装配、配置与预览边界。

以上列出复用入口，本次文档整理仅核对代码。

## 待补的真实运行验收

在隔离的 Tauri 开发实例中使用公开示例插件，按[开发界面控制指南](../../../../../docs/guide/dev-control.md)操作：

1. 启用后台 JavaScript 插件，确认处理器目录和聊天设置出现相应贡献。
2. 调整启用开关、角色及替换配置，保存后重开设置页，并在上下文预览中检查改写结果与诊断。
3. 实际发送消息，确认正式请求沿用相同的配置和处理器。
4. 停用或重载插件，确认设置与处理器贡献随当前代撤回；重新启用后读取已保存配置。

验收结果写回本页，并注明宿主、示例版本及实际覆盖的操作。
