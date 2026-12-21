# 工具注册与后台服务

桌面工具分为后台业务服务和本地展示贡献。聊天、Agent 与工具任务由[共享 Bun 后台](../../src/backend/README.md#服务所有权)持有。移动端使用独立注册契约。

## 1. 文件与所有权

| 位置                                          | 职责                                              |
| --------------------------------------------- | ------------------------------------------------- |
| `src/backend/tools/`                          | 服务实例、方法分派、工厂、依赖和生命周期          |
| `src/backend/services.ts`                     | 进程级业务装配                                    |
| `src/shared/runtime/`                         | JSON DTO、任务回执、游标、配置版本及客户端协议    |
| `src/presentation/tools.ts`                   | 展示契约与展示注册表                              |
| `src/tools/{toolId}/{toolId}.definition.ts`   | UI 与手册编译共用的页面元数据、操作说明和静态表单 |
| `src/tools/{toolId}/{toolId}.presentation.ts` | 页面、图标、分离视图、设置表单和资产菜单          |
| `src/tools/{toolId}/`                         | 组件、输入处理和客户端投影                        |

`autoRegisterServices()` 独立扫描全部 `.presentation.ts`，将视图贡献加入展示注册表，并将 `toolConfig` 加入工具导航。分离组件从展示注册表解析。服务的启停与页面是否加载分别管理。

桌面 Agent 的可调用目录由后台注册与发现决定。插件 SDK 通过 `src/services/plugin-ui.ts` 从同一批展示声明按需加载工具页面。

## 2. 展示注册

```typescript
import { markRaw } from "vue";
import { Braces } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";
import definition from "./my-tool.definition";

export default {
  id: definition.id,
  toolConfig: {
    ...definition,
    icon: markRaw(Braces),
    component: () => import("./MyTool.vue"),
  },
} satisfies ToolPresentation;
```

页面名称、路径、说明、分类、版本和窗口范围在同目录的 `.definition.ts` 中导出，类型使用 `ToolDefinition`。定义模块可直接由 Bun 编译为向导参考资料，详细约定见[手册编译](./docs-maintenance.md#从-ui-与配置编译参考资料)。

展示注册可以附加：

- `detachableComponents`：组件加载、视图逻辑 hook 和视图环境准备。
- `settingsSchema`：复用 `SettingListRenderer` 的表单声明。
- `getAssetSidecarActions()`：资产菜单的可见条件、图标和用户操作入口。

表单默认值用于显示；执行默认值由领域服务定义。后台执行链通过服务配置及显式参数确定行为。

## 3. 后台服务

服务实现 `src/backend/tools/types.ts` 中的 `ToolService`。每个方法将元数据和执行函数放在同一声明中：

```typescript
import type { ToolService } from "./types";

export function createExampleTool(): ToolService {
  return {
    id: "my-tool",
    name: "配置查看器",
    defaultSettings: { indentSize: 2 },
    methods: [
      {
        kind: "query",
        metadata: {
          name: "inspect",
          agentCallable: true,
          parameters: [{ name: "text", type: "string", required: true }],
          returnType: "object",
        },
        invoke(args) {
          if (typeof args.text !== "string") throw new Error("请输入配置文本");
          return { length: args.text.length };
        },
      },
    ],
  };
}
```

在后台装配入口调用 `registry.register(service)`。注册先登记定义，运行时加载已保存设置后统一调用 `configureAvailability()`，再按依赖顺序执行初始化与启动。动态工厂后来产生的服务沿用同一可用策略。

后台方法只接收和返回可序列化数据。方法名经过声明校验；Agent 调用还要求 `agentCallable: true`。参数合并顺序为领域默认值、调用配置快照、显式参数，之后补充方法声明中的默认参数。业务方法负责领域类型和取值校验。

## 4. 生命周期、工厂与扩展

- `dependencies`：先启动依赖，停止和回收按相反顺序进行。
- `initialize(scope)`：创建资源并用 `scope.defer()` 登记清理。
- `start()`：初始化成功后的服务启动。
- `dispose()`：服务资源回收。
- `getExtraPromptContext(settings, signal)`：Agent 上下文扩展，使用与方法调用相同的取消和资源租约。
- `ToolServiceFactory.create(scope)`：生成一组服务；注册失败时回收已启动服务及工厂作用域。

方法通过 `context.signal` 接收取消，通过 `reportProgress()` 上报进度。统一层按方法 `defaultTimeoutMs`、Agent 的默认调用超时、30 秒兜底的顺序选取预算；声明 `maxTimeoutMs` 时再应用该硬上限。Agent 的默认调用超时保留 `ToolCallConfig.timeout` 存储字段，旧值 `0` 按 30 秒缺省处理。等待常规审批和领域审批时暂停方法预算。

领域完整管理执行期限时声明 `timeoutPolicy: "domain"`，同时保持 `defaultTimeoutMs`、`maxTimeoutMs` 为空。进程与会话 Shell 使用本次 `timeoutMs` 参数，省略时 60 秒，允许范围 100 毫秒到 1 小时；排队与审批等待排除，按单次调用重新计时。普通插件默认 5 分钟，Skill 脚本默认 30 分钟，其他 Skill 方法默认 2 分钟。网页、媒体生成、子智能体等任务沿用各领域计时规则。分布式协议的独立总期限继续约束整次请求。执行与取消契约见[工具调用架构](../../src/tools/tool-calling/ARCHITECTURE.md)。

调用超时先请求停止，实际计算仍由后台持有；实际调用退出后再释放服务资源。`completionBound` 方法等待真实执行及补偿收尾后结算。涉及进程、浏览器或可失控脚本的服务需要可终止的受管执行器。

## 5. 客户端与配置

页面使用 `src/services/backend-tools-client.ts`：

```typescript
const result = await backendToolsClient.query("my-tool", "inspect", { text });
const receipt = await backendToolsClient.submit({
  operationId: crypto.randomUUID(),
  toolId: "my-tool",
  method: "run",
  args: { text },
});
```

`query` 只开放声明为查询的方法。长任务先取得持久回执，再按任务引用观察、取消和恢复。客户端结束观察时后台继续执行；取消使用显式命令。相同操作标识与参数返回原回执，参数变化返回冲突。

工具设置通过 `getSettings()` / `saveSettings()` 读取和提交，提交携带预期 `revision`。服务启停应用失败或持久化失败时恢复先前的可用配置。

有固定取值的 `settingsFields` 字段可声明 `options: [{ value, label }]`。字符串、数字和整数字段会显示为下拉框，数组字段会显示为复选框。`value` 使用实际保存的值，`label` 用于界面展示。Agent 配置在沿用全局设置时显示全局保存值，未配置的字段使用 `defaultValue`。第一次勾选或取消会从当前显示的选择生成覆盖值。显式保存空数组表示一项也未选。新选择按勾选顺序追加，已有选择保留原顺序。

需要人工确认时，后台方法调用 `context.requestApproval(prompt, context.signal)`。客户端用 `listApprovals()` 读取待处理任务，并以 `resolveApproval({ taskId, approvalId, decision })` 结算；决策保存成功后恢复调用。取消、停用和退出会结束等待，重启后原待审批失效。

### Agent 调用

`submitAgent()` 增加工具绑定、方法开放、预设与规则审批。后台在接受前校验并捕获配置，按参数元数据转换协议字符串。当前策略由调用方提供配置快照；Agent 仓储与权威权限读取继续迁移。

桌面目录投影位于 `src/services/tool-catalog.ts`。自动注册只加载展示模块并读取后台目录，`src/services/executor.ts` 直接调用后台客户端。窗口之间共用 Bun 所有者。

`waitForTask()` 可同时观察状态和处理审批。审批回调接收独立失效信号，其他窗口处理同一请求后应关闭当前提示。回调缺省时保留待审批，用户可从工具测试界面的后台任务页处理。

## 6. 宿主与验证

Bun 直接执行领域逻辑。文件、系统、原生和受管浏览器能力通过后台端口及 Rust / Electron 宿主适配接入。新增 RPC 时同步共享类型、两端方法白名单及后台分派。

优先复用相关行为测试。后台专项入口为 `bun run test:backend-runtime`；展示改动运行类型检查和 Vite 构建。涉及真实 IPC、窗口关闭与刷新重连时，通过 Dev Control 在相应桌面宿主验证。详见[工具测试指南](./tool-testing-guide.md)。
