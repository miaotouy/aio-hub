# 插件开发指南

本系列文档介绍如何为 AIO Hub 开发插件。

当前桌面重构已接通共享后台清单、配置仓储及请求型／OCR 作业型 Sidecar 运行；窗口管理投影与插件包预检、安装替换、卸载已接后台任务；包操作已接中断恢复和隔离回收，OCR 作业终态、取消排空及图片／PDF 转写已接共享后台。Native 执行已交后台受管进程；JavaScript 执行、上下文及设置贡献见[JavaScript 插件指南](./js-plugin.md)。

## 插件系统概述

AIO Hub 的插件系统基于现有的服务架构，支持三种类型的插件：

- **JavaScript 插件**: 使用 JavaScript／TypeScript 提供方法与生命周期钩子，由共享 Bun 后台管理独立进程；UI 贡献独立在窗口展示。
- **原生插件 (Native Plugin)**: 通过动态链接库（DLL/SO/Dylib）提供 C ABI，由 Bun 后台持有独立受管进程，适合原生计算与常驻服务。
- **Sidecar 插件**: 独立的后端进程插件，语言无关，适用于计算密集型、需要隔离环境或使用 AIO Hub 未内置语言的场景。

## 插件依赖管理

插件拥有独立的 Git 仓库和 Bun 依赖边界。主仓库 workspace 管理 `packages/*` 与 `mobile`，放在 `plugins/` 下的插件各自维护 `package.json`、`bun.lock` 和 `node_modules`。

在主仓库根目录运行 `bun install` 安装宿主依赖；开发插件时，进入对应插件目录再运行 `bun install`，并在插件仓库提交锁文件。构建和测试需要的依赖应完整声明在插件的 `package.json` 中，方便单独克隆和开发。

### 共用宿主开发服务

插件清单由 Bun 扫描宿主指定的开发目录，开发项使用独立的 `-dev` 身份。插件 UI 使用清单 ID 调用 `aiohub-sdk`；Vite 源码入口自动选择开发实例，已安装包沿用正式 ID。Vite 索引 `plugins/*/*.vue` 展示组件，组件及其相对导入参与宿主 HMR。执行入口由后台按清单和保存策略装配。日常联调只需启动宿主 `bun run dev`，插件无需单独启动 Vite。

独立依赖安装只改变包管理边界。宿主 Vite 通过 `resolve.dedupe` 让插件与宿主共用 Vue 运行时；插件发布时再运行自身的构建脚本。

## 文档导航

| 文档                                             | 内容                                                              |
| ------------------------------------------------ | ----------------------------------------------------------------- |
| [JavaScript 插件开发](./js-plugin.md)            | JS 插件完整开发流程：目录结构、manifest、生命周期、Agent 暴露方法 |
| [原生插件开发](./native-plugin.md)               | Native 插件：ABI 契约、Rust 示例、内存管理、热重载                |
| [Sidecar 插件开发](./sidecar-plugin.md)          | Sidecar 插件：通信协议、持久型模式、Broker 中转                   |
| [钩子与扩展系统](./hooks-and-extensions.md)      | L1-L4 四层扩展能力：结构化钩子、UI 插槽、Service Patch、自由注入  |
| [异步任务与进度汇报](./async-tasks.md)           | 耗时操作的异步执行、进度反馈与取消支持                            |
| [插件 UI 开发](./plugin-ui.md)                   | Vue 组件集成、Vite 构建配置、UI 插槽                              |
| [LLM Chat 插件开发](../llm-chat-plugin-guide.md) | 聊天模块扩展：Context Pipeline、设置面板                          |

## Manifest 通用字段

所有类型的插件都需要一个 `manifest.json` 清单文件。以下是通用必填和可选字段。

### 必填字段

- **id**: 插件的唯一标识符（建议使用小写字母、数字和连字符）
- **name**: 插件的显示名称
- **version**: 插件版本（遵循语义化版本规范，如 `1.0.0`）
- **description**: 插件的简短描述
- **author**: 插件作者
- **host**: 主机要求
  - **appVersion**: AIO Hub 的最低版本要求（semver 格式）
  - **apiVersion**: 必填，当前为 `3`。安装和启动时校验接口版本、应用版本和平台。旧插件保留在管理列表，可更新或卸载。
  - **platforms**: (可选) 支持的系统平台列表。如果不提供，默认支持所有平台。可选值：`win32-x64`、`win32-arm64`、`darwin-x64`、`darwin-arm64`、`linux-x64`、`linux-arm64`。
- **type**: 插件类型：`javascript`、`native`、`sidecar`

### 可选字段

- **icon**: 插件图标
  - 单个 emoji 字符（如 `"🔧"`）
  - 相对于插件根目录的图片路径（如 `"icon.png"`）
  - 或 `appdata://` 协议的路径
- **tags**: 标签数组，用于插件的分类和搜索（如 `["工具", "文本处理"]`）
- **settingsSchema**: 插件配置项的定义（详见下文 [插件配置系统](#插件配置系统)）
- **dependencies**: 插件依赖的其他插件及其版本范围（如 `{"chat-core": ">=1.0.0"}`）
- **optionalDependencies**: 可选依赖的插件（如 `{"theme-manager": "*"}`）
- **incompatibleWith**: 冲突的插件 ID 数组（如 `["old-chat-plugin"]`）
- **ui**: UI 组件配置（详见 [插件 UI 开发](./plugin-ui.md)）
- **contributions**: 插件向宿主应用声明的扩展能力数组
- **permissions**: 权限声明（未来功能）

### contributions 示例：注册 Smart OCR 引擎

`contributions` 是通用字段，不绑定某个具体模块。Smart OCR 只会消费其中 `type` 为 `ocr-engine` 的条目：

```json
{
  "contributions": [
    {
      "type": "ocr-engine",
      "id": "paddle-ocr",
      "name": "Paddle OCR",
      "description": "通过插件 sidecar 提供本地 OCR 识别",
      "method": "submitOcrJob",
      "modelProfiles": [{ "id": "ppocr-v5-mobile", "name": "PP-OCRv5 Mobile" }],
      "defaultModelProfile": "ppocr-v5-mobile",
      "capabilities": {
        "batch": true,
        "batchMode": "plugin",
        "executionMode": "job",
        "maxBatchSize": 4,
        "streamingResults": true,
        "progressEvent": "ocrJobProgress",
        "completionEvent": "ocrJobCompleted",
        "failureEvent": "ocrJobFailed",
        "cancelledEvent": "ocrJobCancelled",
        "cancelMethod": "cancelOcrJob",
        "idleTimeoutMs": 300000
      }
    }
  ]
}
```

`executionMode: "job"` 是 API v3 长任务契约：提交方法快速返回确认，插件通过声明的事件报告进度和终态，并由 `cancelMethod` 处理取消。未声明时仍使用等待方法最终响应的 request 模式。完整契约见 [Smart OCR 架构](../../../src/tools/smart-ocr/ARCHITECTURE.md)。

## 调用插件

所有插件的方法都会被自动发现并注册到服务注册表，可以通过统一的 `execute` 执行器调用：

```typescript
import { execute } from "aiohub-sdk";

const result = await execute({
  service: "my-plugin", // 插件的 id
  method: "addTimestamp", // 插件导出的方法名
  params: { text: "hello from executor" },
});

if (result.success) {
  console.log(result.data); // "[2025-12-13T...] hello from executor"
} else {
  console.error(result.error);
}
```

### 只读状态查询

录制预览等高频状态读取可在清单对应方法上声明 `"kind": "query"`，窗口通过 `aiohub-sdk` 的 `query({ service, method, params })` 直接获得结果。查询失败会抛出错误。查询共用已启用的插件实例，跳过任务历史。启动、停止、写文件和需要审批的操作使用 `execute`。

## 插件配置系统

插件配置由共享 Bun 后台读取和保存。`manifest.json` 中的 `settingsSchema` 定义公开字段和默认值，插件私有状态与公开设置共用独立配置文件。

### 声明配置 Schema (`settingsSchema`)

```json
{
  "id": "my-translator-plugin",
  "settingsSchema": {
    "version": "1.1.0",
    "properties": {
      "defaultLanguage": {
        "id": "defaultLanguage",
        "modelPath": "defaultLanguage",
        "component": "ElSelect",
        "label": "默认目标语言",
        "defaultValue": "en",
        "options": [
          { "label": "英文", "value": "en" },
          { "label": "中文", "value": "zh" }
        ]
      },
      "enableCache": {
        "id": "enableCache",
        "modelPath": "enableCache",
        "component": "ElSwitch",
        "label": "启用缓存",
        "defaultValue": true
      }
    }
  }
}
```

`version` 是配置版本。每项设置声明 `id`、`label`、`component` 和 `modelPath`，其中 `modelPath` 与 `properties` 的顶层键一致。可用 `defaultValue` 设置默认值，用 `hint` 补充说明。私有设置用 `internal: true` 或 `layout: "hidden"` 隐藏；密码输入框使用 `ElInput` 和 `props: { "type": "password" }`。

### 配置存储与隔离

- **存储路径**: `{appDataDir}/plugins-config/{plugin-id}/config.json`
- **启停策略**: `{appDataDir}/plugin-manager/plugin-states.json`，离线插件的既有记录继续保留。
- **保存与备份**: 窗口提交插件身份、配置修订、Schema 修订及操作身份，后台校验并原子保存。首次后台保存前备份原始字节；POSIX 配置与备份权限为 0600。
- **卸载后的配置**: 配置目录独立保留，便于重装恢复。

### 插件包操作与恢复

安装与卸载由共享后台串行执行。预检回执绑定 ZIP 内容和当前安装来源，确认后完整暂存新包，排空旧运行资源再发布。替换期间读取等待目录事务完成，已有配置、启停策略和插件私有数据继续保留。

后台重新启动时按恢复记录和目录身份处理未完成操作：已发布的新包继续使用，尚未发布的替换恢复旧包；卸载只回收本次操作的独立暂存目录。来源冲突会显示故障，检查并修复文件后可在插件管理中刷新重试。每插件保留最近两份自有旧包备份，原有历史备份保留供人工恢复。

### 配置自动迁移

读取配置时按当前 Schema 补齐默认值，用户保存后写入当前配置版本：

1. **保留用户数据**: 用户已修改的配置项值会被保留。
2. **添加新配置**: 新增的配置项及其默认值会被自动加入。
3. **保留私有与历史字段**: 插件私有状态、离线字段与扩展元数据继续保留。公开表单按当前 Schema 展示，`internal` 或隐藏项通过插件内部 API 使用。

配置表单保留未保存编辑；外部变更、版本冲突和未确认保存提供重试与重新加载入口。Schema 更新后重新加载最新字段再保存。

### 插件内部 API

通过 `PluginContext` 对象的 `settings` 属性与配置系统交互：

```typescript
// 获取配置
const apiKey = await context.settings.get("apiKey");

// 获取所有配置
const allSettings = await context.settings.getAll();

// 更新配置，等待后台持久保存回执
await context.settings.set("enableCache", false);
```

## 开发模式

### 自动加载与热重载 (HMR)

使用 `bun run dev` 时，Bun 读取 `plugins/` 下的开发清单，窗口使用独立的 `-dev` 身份展示保存策略及实际状态。修改清单后在插件管理中刷新，后台重新校验配置与平台入口，并按来源修订收敛运行资源。Vue 展示组件沿用 Vite HMR。

当前请求型 Sidecar 与声明完整 API v3 协议的 OCR 作业已接后台运行。Native 动态库与 JavaScript 加载、生命周期及方法调用也已接后台受管进程；聊天上下文处理器已接后台目录、预览及正式生成，动态聊天设置贡献继续接线，具体进度见本页开头的实施计划。开发源码可在管理界面修改启用策略；包安装与卸载面向应用安装目录。

### 调试

后台持有插件进程的输出通道，窗口观察运行状态、动态方法与任务进度。带 UI 的组件继续使用浏览器开发工具排查展示问题。

## 生产环境

### 编译与打包

- **JavaScript 插件**: 后台入口支持 TypeScript 与 ESM JavaScript，依赖随包提供；Vue 展示组件独立构建。
- **原生/Sidecar 插件**: 需提供预编译好的二进制文件。

所有插件最终打包为 `.zip` 文件分发：

```
my-plugin.zip
├── manifest.json
├── index.js      (编译后的插件逻辑)
├── MyUI.js       (编译后的 UI 组件)
├── style.css     (可选)
├── icon.svg      (可选)
└── README.md
```

## 示例插件仓库

| 插件               | 仓库                                                                                       | 描述                |
| ------------------ | ------------------------------------------------------------------------------------------ | ------------------- |
| 纯逻辑 JS          | [example-text-processor](https://github.com/miaotouy/aiohub-plugin-example-text-processor) | 基础 JS 插件，无 UI |
| 带 UI 的 JS        | [example-hello-world](https://github.com/miaotouy/aiohub-plugin-example-hello-world)       | Vue UI 集成示例     |
| Sidecar (Rust+Vue) | [example-file-hasher](https://github.com/miaotouy/aiohub-plugin-example-file-hasher)       | Rust 后端 + Vue UI  |
| Native (Rust)      | [native-example](https://github.com/miaotouy/aiohub-plugin-example-native)                 | 高性能原生插件      |

## 最佳实践

### 类型安全

```typescript
interface ProcessOptions {
  text: string;
  caseSensitive?: boolean;
}

async function process(options: ProcessOptions): Promise<string> {
  const { text, caseSensitive = false } = options;
  // ...
}
```

### 错误处理

```typescript
async function myMethod({ input }: MyMethodParams): Promise<string> {
  try {
    return processInput(input);
  } catch (error) {
    logger.error("处理失败", error);
    throw new Error(`处理失败: ${error.message}`);
  }
}
```

### 异步操作

所有插件方法都应该是异步的 (`async`)，返回 `Promise`。

## 注意事项

1. **插件 ID 必须唯一**: 避免与其他插件冲突。
2. **遵循语义化版本**: 使用 semver 格式（如 `1.0.0`）。
3. **完整的文档**: 提供 README.md 说明插件用途和使用方法。
4. **插件升级**：保留插件 ID，按当前接口更新清单与运行文件。

## 技术细节

### 插件加载流程

1. 共享后台发现清单、读取保存策略并校验插件来源。
2. 工具工厂按保存态装配，独立进程加载 JavaScript、Native 库或 Sidecar。
3. JavaScript 执行 `activate(context)` 并提供动态方法，其他类型读取清单声明。
4. 窗口展示运行状态，UI 组件通过 `execute` 提交后台任务。
5. 停用、替换与退出等待资源排空；窗口销毁只解除观察。

### 服务架构集成

插件方法与内置工具共用后台目录、任务和审批。插件 UI 从 `aiohub-sdk` 导入 `execute`，按 `success` 读取 `data` 或 `error`。`pluginManager.getPlugin(id)` 读取安装信息，`pluginManager.createPluginContext(id).storage` 读写插件数据。JavaScript 插件在后台 `activate(context)` 中注册聊天扩展并访问设置和环境。Agent 调用由后台检查绑定与方法开放策略。
