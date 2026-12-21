# JavaScript 插件开发

JavaScript／TypeScript 插件由共享 Bun 后台加载，每个插件使用独立受管进程。Tauri、Electron 和多个窗口共用同一实例、保存配置与工具任务。Vue 组件通过 `ui.component` 在窗口加载。

## 目录与清单

```text
my-plugin/
├── manifest.json
├── index.ts
└── public/Panel.js
```

```json
{
  "id": "my-plugin",
  "name": "文本处理",
  "version": "1.0.0",
  "description": "给文本添加时间戳",
  "author": "你的名字",
  "host": { "appVersion": "*", "apiVersion": 3 },
  "type": "javascript",
  "main": "index.ts"
}
```

`main` 是插件目录内的入口，支持 Bun 可加载的 TypeScript 与 ESM JavaScript，以及相对模块依赖。旧构建包的清单指向 `.ts`、仅提供同名 `.js` 时，后台沿用编译文件回退。路径经过插件来源与重定向检查。

通用清单字段见[插件开发总览](./index.md#manifest-通用字段)。带界面的插件另行声明 `ui`，打包方式见[插件 UI 开发](./plugin-ui.md)。

## 默认导出与方法目录

入口默认导出包含业务方法和生命周期钩子的对象。类型可从 SDK 导入；运行时代码使用 Bun／Node API 或插件自身依赖。Vue、DOM、界面提示和窗口 SDK 留在展示组件中。

```typescript
import type { PluginContext, ServiceMetadata, ToolContext } from "aiohub-sdk";

let context: PluginContext;

export default {
  async activate(value: PluginContext) {
    context = value;
    await context.storage.writeText("last-start.txt", new Date().toISOString());
  },
  async deactivate() {
    // 在这里结束插件自行创建的资源，并等待需要保存的数据。
  },
  getMetadata(): ServiceMetadata {
    return {
      methods: [
        {
          name: "addTimestamp",
          displayName: "添加时间戳",
          description: "为文本添加当前 ISO 格式的时间戳",
          agentCallable: true,
          parameters: [{ name: "text", type: "string", required: true }],
          returnType: "Promise<string>",
        },
      ],
    };
  },
  async addTimestamp(params: { text: string }, tools: ToolContext) {
    tools.reportStatus("正在处理文本", 0.5);
    const prefix = (await context.settings.get<string>("prefix")) ?? "";
    return `${prefix}[${new Date().toISOString()}] ${params.text}`;
  },
};
```

后台优先读取 `getMetadata()`。缺少该钩子时，合并清单 `methods` 与自身导出的函数；界面可通过 `execute` 调用已注册方法；开放给 Agent 的方法需显式声明 `agentCallable: true`。生命周期函数和原型相关名称保留给宿主。方法目录按进程代缓存，并在业务调用完成后同步更新到后台工具目录；忙碌调用期间目录查询保持可用。运行中返回无效目录时，后台收回可调用方法并保留插件错误状态，修复后刷新恢复。

业务方法接收参数对象及 `ToolContext`，返回可序列化结果；`undefined` 统一为 `null`。`reportStatus(message, progress?)` 投影到持久任务，调用的 Agent 权限快照由后台注入。

## 生命周期

- 保存态启用策略与工具可用策略均在模块加载前生效。启用后导入模块、执行 `activate(context)`，再发布动态方法。
- 刷新或关闭观察窗口保留已受理任务和插件实例。窗口重连后读取运行快照与任务结果。
- 配置面板的保存、包替换及停用会排空旧代资源。正常停用与应用退出等待 `deactivate()` 及已发起的私有存储操作。
- 显式取消、超时或进程崩溃回收对应进程树；后续调用重新加载模块。并发调用共用一个插件进程，强制回收会结束该进程中的其他调用。
- 激活或方法目录校验失败时，管理页显示失败状态。修复入口、依赖或清单后刷新重试。

插件是用户安装并信任的本机代码，拥有 Bun 的系统访问能力。独立进程负责生命周期与崩溃隔离，安装前应确认代码来源。

## PluginContext

### 配置

- `settings.get(key)`：读取单个保存值，缺少时返回 `undefined`。
- `settings.getAll()`：取得合并默认值后的配置拷贝。
- `settings.set(key, value)`：交后台权威仓储按当前版本保存单个键，保留其他键和配置审计。插件自身写入保持当前实例；设置面板的外部修订重建实例。

保存冲突或类型错误会拒绝操作，插件可捕获错误并提示重试。界面配置仍使用清单的 `settingsSchema`，详见[插件配置系统](./index.md#插件配置系统)。

### 私有存储

数据继续存放于 `plugins-data/{pluginId}`，开发身份使用独立的 `-dev` 数据目录。

| API                                            | 用途                                      |
| ---------------------------------------------- | ----------------------------------------- |
| `getDataDir()`                                 | 获取插件数据目录                          |
| `readText(path)` / `writeText(path, text)`     | UTF-8 文本读写                            |
| `readBinary(path)` / `writeBinary(path, data)` | `Uint8Array`／`ArrayBuffer` 二进制读写    |
| `exists(path)`                                 | 查询文件或目录                            |
| `readDir(path)`                                | 列出名称与目录类型；空串或 `.` 指向数据根 |
| `remove(path)`                                 | 删除数据目录中的文件或子目录              |

路径相对于插件私有目录，越界路径、Windows 特殊名称和重定向链接会被拒绝。写入采用临时文件与原子替换。大文件留在插件进程内处理，控制协议只传方法与结果。

### 运行环境

读取本次加载或调用的公开运行环境快照，返回值可安全修改：

- `environment.get()`
- `environment.getPath("ffmpeg" | "ffprobe" | "git")`
- `environment.getRuntimeCommand("javascript" | "python" | "shell" | "powershell")`
- `environment.getDocumentConverterPath("libreOffice" | "abiWord")`

### 聊天扩展

上下文处理器已接入后台：通过 `context.chat.registerProcessor()` 注册，预览与正式生成按同一保存顺序执行；停用、换代及取消覆盖执行租约和进程树。数据快照、共享黑板和错误处理见 [LLM Chat 插件扩展指南](../llm-chat-plugin-guide.md)。

动态聊天设置通过 `context.chat.registerSettingsSection()` / `registerSettingItem()` 提交内置控件的数据声明；窗口同步分区、字段与可见性，后台为本次上下文补齐默认值。`context.pluginId` 提供当前运行身份，聊天字段保存到 `settings.plugins[context.pluginId]`。注册更新、撤回与字段约束见 [LLM Chat 插件扩展指南](../llm-chat-plugin-guide.md#动态聊天设置)，自定义组件沿用窗口 UI 贡献。

## 开发与分发

开发插件使用 `-dev` 身份。Vue 展示组件沿用 Vite HMR；修改业务入口后在管理页重新启停插件，取得新的后台实例。

发布时可保留 TypeScript，或编译为 ESM 并同步 `main`；运行依赖随插件分发。UI 组件单独构建，使用[窗口 SDK](./plugin-ui.md) 的 `execute` 提交业务调用。后台仅向窗口发布运行状态、方法目录与可行动错误，插件原始输出由进程通道消费。
