# 服务与插件系统架构

桌面页面、后台服务和插件组件各有入口。以资产管理器把图片发到对话为例，窗口只需把资产交给 `llmChatService.addAssets()`。如果操作需要跨窗口共享任务、访问持久数据或供 Agent 调用，就交给后台服务。

## 页面与调用

| 场景 | 入口 | 职责 |
| --- | --- | --- |
| 打开工具页面 | `src/services/auto-register.ts` | 扫描 `.presentation.ts`，把页面加入导航，按需加载组件。 |
| 在插件里嵌入工具页面 | `src/services/plugin-ui.ts` | 从展示声明解析 SDK 组件名。`RichTextRenderer` 直接加载渲染器本体。 |
| 从窗口执行工具 | `src/services/executor.ts` | `execute()` 把服务、方法和参数交给 `backendToolsClient`，将执行结果交还窗口。 |
| 让 Agent 发现并调用方法 | `src/backend/services.ts`、`src/backend/tools/` | 装配服务，按角色开放方法，处理执行、审批、取消和任务回执。 |

展示声明能把页面放进导航。要向 Agent 开放业务方法，还需在后台注册服务并配置可调用范围。具体步骤见[工具注册与后台服务](../guide/tool-registry-guide.md)。

## 插件执行

`PluginCatalog` 读取清单和平台入口，`BackendPluginRuntime` 管理加载、调用及卸载。JavaScript 和 Native 插件各有独立的 Worker 入口。Sidecar 由 `src/background-runtime/host/sidecars.ts` 的 `SidecarEngine` 负责启动、通信和退出。一次性调用和常驻进程都由后台管理。

窗口里的 `plugin-manager.ts` 负责启停请求、UI 注册和状态展示。需要添加插件方法、配置或界面时，参见[插件开发指南](../guide/plugins/index.md)。
