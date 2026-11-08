# LLM Chat 插件扩展指南

JavaScript 插件的业务入口运行在共享后台的独立 Bun 进程中。聊天上下文处理器由该进程注册和执行，预览与正式生成使用同一套后台管道。插件界面的开发方式见 [插件 UI](./plugins/plugin-ui.md)。

## 1. 注册上下文处理器

在默认导出对象的 `activate(context)` 中注册：

```typescript
export default {
  activate(context) {
    context.chat.registerProcessor({
      id: "my-plugin:add-footer",
      name: "添加页脚",
      description: "在最后一条文本消息末尾添加页脚",
      priority: 700,
      defaultEnabled: true,
      async execute(pipelineContext) {
        pipelineContext.signal?.throwIfAborted();
        const last = pipelineContext.messages.at(-1);
        if (last && typeof last.content === "string") {
          last.content += "\n\n(Powered by My Plugin)";
        }
        pipelineContext.logs.push({
          processorId: "my-plugin:add-footer",
          level: "info",
          message: "已添加页脚",
        });
      },
    });
  },
};
```

ID 参与持久化选择和排序，应使用插件专属前缀并保持稳定。内置 ID 和核心处理器标记由宿主保留；插件间的重复 ID 会使注册失败。每插件最多注册 128 项。`priority` 决定默认顺序，聊天管道设置中保存的顺序优先；插件停用时保留原有选择，重新启用后继续使用。

同一插件再次注册相同 ID 会替换原注册。`context.chat.unregisterProcessor(id)` 撤回当前注册；停用、卸载、配置换代与进程退出也会收回该代的执行入口。在途组装遇到旧注册会中止，请在界面重新发起请求。

## 2. 上下文数据

- **可修改**：`messages`、`logs`、`sharedData`。处理成功且注册代际仍有效时，后台整体提交这三项结果。
- **本次只读快照**：`index`、`detail`、`agentConfig`、`userProfile`、`settings`、`capabilities`、`timestamp`、`previewPurpose`、`isVcpTextChannel`。修改这些副本只影响本次插件函数内的读取。
- **取消**：`signal` 属于本次后台执行。执行预算为 5 分钟，用户取消、服务停用、配置替换或后台退出时结束调用并回收所属进程树。同一插件进程中的并发调用会一起结束。

`sharedData` 支持普通对象、数组、Map、Set、Date、Uint8Array 和 ArrayBuffer。含函数、后台服务实例或循环引用的条目留在执行所有者中，结果提交时保留原值；插件覆盖这些私有条目会使本次处理失败。`traceProcessor` 由后台管道调用，插件只负责业务数据和日志。

媒体上下文通过受管临时文件交换，单份上限 128 MiB，控制通道只传调用身份和文件位置。调用成功、失败与取消均等待交换文件清理；后台重新启动时回收上次崩溃留下的调用目录。配置归档跳过这些临时内容。

插件抛错、返回无效消息、超限或注册失效时，本次上下文组装中止，模型请求等待用户重新发起。插件副本中的部分修改保持隔离。

## 3. 读取配置与界面贡献

处理器通过 `pipelineContext.settings` 读取本次聊天配置，通过激活上下文的 `context.settings` 读取或保存插件配置。保存和私有文件 API 见 [JavaScript 插件指南](./plugins/js-plugin.md)。

动态聊天设置分区与设置项注册仍在接线中，当前 `registerSettingsSection` / `registerSettingItem` 返回受控的待接错误。插件配置页可先使用清单的 `settingsSchema`，展示组件沿用独立 UI 贡献入口。

完整生产管道见 [上下文管道架构](../../src/tools/llm-chat/docs/architecture/context-pipeline.md)，迁移进度见 [后台实施计划](../Plan/chat-agent-tool-runtime-backend-rebuild.md)。
