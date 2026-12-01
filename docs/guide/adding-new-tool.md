# 添加新工具指南

> 桌面业务服务采用 `src/backend/tools/types.ts` 的后台契约，界面通过 `.presentation.ts` 注册展示贡献。服务所有权见[桌面后台说明](../../src/backend/README.md#服务所有权)。

本指南将引导你完成向 AIO Hub 添加新工具的全过程，涵盖桌面端和移动端的开发规范。

## 1. 准备工作

先确认能力能否复用已有服务或由受管脚本完成；核心能力与有明确用户价值的专项能力再建立专用服务。当前内置工具的选择见[施工范围](../Plan/chat-agent-tool-runtime-backend-rebuild.md#11-内置工具取舍)。随后确定后台领域服务、用户操作和展示入口。桌面端业务由共享 Bun 后台持有，页面负责输入、操作和结果投影。注册契约和生命周期见[工具注册指南](./tool-registry-guide.md)。

## 2. 桌面端开发规范 (Desktop)

### 2.1 目录结构

```text
src/backend/tools/my-tool.ts               # 后台服务
src/shared/runtime/                       # 共享 DTO
src/tools/my-tool/
├── MyTool.vue                            # 工作台组件
├── my-tool.definition.ts                 # 页面元数据与手册关联
├── my-tool.presentation.ts               # 展示注册
└── types.ts                              # 页面类型
```

组件使用有辨识度的文件名，界面保留完整工具栏与工作区。数据为空时，用内联状态说明填充内容区。

主窗口将工作区完整交给页面。分栏、编辑器和画布可以铺满工作区；卡片或表单页在自己的根容器上设置内边距。根容器同时使用 `height: 100%` 和 `padding` 时，配上 `box-sizing: border-box`，把内边距算进可用高度。滚动由页面内对应的内容区处理。

连续分栏工作台使用工具栏和面板间的分隔线划分区域，内边距留给表单、列表和内容块。背景与 `backdrop-filter: blur(var(--ui-blur))` 由工具栏、表头、配置区或结果卡片各自持有，页面根容器负责尺寸与布局。画布和图片预览区保留清晰背景，上传提示可使用局部表面。现有页面的适配记录见[工作区表面与留白](../design/workspace-surface-layout.md)。

### 2.2 注册展示

先建立独立的页面定义，供 UI 与手册编译共用：

```typescript
// my-tool.definition.ts
import type { ToolDefinition } from "@/presentation/tool-definition";

export default {
  id: "my-tool",
  name: "配置查看器",
  path: "/my-tool",
  description: "查看与整理配置",
  category: ["开发工具"],
  version: "1.0.0",
  manual: { documents: ["user-guide/tools/my-tool.md"] },
} satisfies ToolDefinition;
```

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

展示模块由前端自动发现。页面、分离组件、表单声明和资产菜单放在此处；后台服务在 `src/backend/services.ts` 的进程装配中登记，执行默认值在服务中声明。

### 2.3 接入后台服务

服务实现 `ToolService`，将方法元数据和执行函数一起注册。即时计算声明查询方法，长任务通过后台客户端提交并观察持久回执。文件、系统和原生能力经后台端口接入。新增宿主方法时同步 Tauri / Electron 协议及白名单。

需要向 Agent 开放的能力由后台注册并声明方法元数据。手动工作台可直接调用共用算法。

### 2.4 导航顺序与图标

在 `src/config/tools.ts` 的 `DEFAULT_TOOLS_ORDER` 中选择工具位置；未列出的工具排在末尾。

图标优先使用贴切的 Lucide 图标。需要新造型时，在共享包 [@aiohub/tool-icons](../../packages/tool-icons/README.md) 中维护，桌面和移动端复用同一组件。

## 3. 移动端开发规范 (Mobile)

移动端工具位于 `mobile/src/tools/` 目录下，遵循**独立重构、全量对齐**原则。

移动端 UI 不是 Varlet 应用框架。新增工具时，页面骨架、导航容器、弹层结构、列表信息架构和业务卡片优先使用 Vue 原生组件、工具内业务组件，以及 `mobile/src/components/base/` / `mobile/src/components/common/` 中沉淀的项目组件。Varlet 的定位类似桌面端 Element Plus：可以用于按钮、输入、选择器、开关、加载态等叶子节点原子件，但不要用 `var-app-bar`、`var-popup`、`var-cell`、`var-card`、`var-paper`、`var-bottom-navigation` 直接搭新页面主结构。

### 3.1 创建目录结构

```
mobile/src/tools/my-new-tool/
├── views/
│   └── MyNewToolView.vue   # 移动端视图
├── locales/                # 多语言包
│   ├── zh-CN.json
│   └── en-US.json
├── my-new-tool.registry.ts # 移动端注册文件
└── ...
```

### 3.2 实现注册逻辑 (`*.registry.ts`)

移动端需要显式注册路由和语言包。

```typescript
// mobile/src/tools/my-new-tool/my-new-tool.registry.ts
import { registerToolLocales, useI18n } from "@/i18n";
import { Braces } from "lucide-vue-next";
import { markRaw } from "vue";
import zhCN from "./locales/zh-CN.json";
import enUS from "./locales/en-US.json";

// 1. 注册语言包（必须在导出前调用）
registerToolLocales("my-new-tool", {
  "zh-CN": zhCN,
  "en-US": enUS,
});

export default {
  id: "my-new-tool",
  // 使用 getter 以支持动态切换语言
  get name() {
    const { tRaw } = useI18n();
    return tRaw("tools.my-new-tool.common.工具名称");
  },
  get description() {
    const { tRaw } = useI18n();
    return tRaw("tools.my-new-tool.common.工具描述");
  },
  icon: markRaw(Braces), // 推荐使用 markRaw 包裹的 Lucide 组件，或 @aiohub/tool-icons 中的工具图标
  // 路由配置需放在 route 对象下
  route: {
    path: "/tools/my-new-tool",
    name: "MyNewTool",
    component: () => import("./views/MyNewToolView.vue"),
    meta: {
      get title() {
        const { tRaw } = useI18n();
        return tRaw("tools.my-new-tool.common.工具名称");
      },
    },
  },
  // 可选：初始化钩子
  async init() {
    // 执行 store 初始化等异步操作
  },
};
```

### 3.3 移动端 i18n 规范

- **Key 命名**: 使用中文作为 Key，例如 `"工具名称": "我的工具"`。
- **命名空间**:
  - **私有文案**: 建议在工具内使用 `common` 或功能模块作为二级命名空间，例如 `tools.my-new-tool.common.名称`。
  - **全局文案**: 移动端提供全局语言包（`mobile/src/i18n/locales/`），包含 `common` (通用按钮/状态)、`nav` (导航) 等。
- **调用方式**:
  - 私有文案：使用 `tRaw('tools.my-new-tool.xxx')`。
  - 全局文案：优先使用 `t('common.xxx')` 以获得类型安全和自动补全。

---

## 4. (桌面端进阶) 添加 Rust 后端命令

如果工具需要调用系统底层能力：

1. **Rust 实现**: 在 `src-tauri/src/commands/` 下创建新模块，并使用 `#[tauri::command]` 标记。
2. **注册命令**: 在 `src-tauri/src/lib.rs` 的 `generate_handler!` 中添加该命令。
3. **宿主接入**：后台领域服务通过宿主端口调用。工作台侧原生展示操作使用平台适配器：
   ```typescript
   import { invoke } from "@/platform/native/core";
   const result = await invoke("my_custom_command", { arg1: "val" });
   ```

---

## 5. 开发建议与测试

1. **错误处理**: 必须使用 `createModuleErrorHandler` 创建独立的错误处理器。
2. **日志记录**: 必须使用 `createModuleLogger` 创建独立的日志记录器。
3. **样式适配**:
   - 桌面端：优先使用 `var(--card-bg)` 等主题变量。
   - 移动端：遵循[移动端 UI 开发指南](./mobile-ui-development.md)，主题以 AIO Hub 项目 token 为主，Varlet 变量只作为兼容输出。
4. **测试与单测覆盖**:
   - 运行 `bun run t:d` (桌面端) 或 `bun run mtad` (Android) 进行实时预览。
   - 验证图标显示、多语言切换及核心逻辑是否正常。
   - **强烈建议**：为你的工具方法编写自动化单元测试，确保 Agent 调用逻辑的可用性。详细步骤请参考 [工具方法测试覆盖指南](./tool-testing-guide.md)。
