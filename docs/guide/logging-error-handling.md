# 日志与错误处理系统使用指南

## 概述

应用现在拥有完善的日志记录和错误处理系统，可以帮助你更好地追踪问题和调试。

## 日志系统 (logger.ts)

### 特性

- **分级日志**: DEBUG, INFO, WARN, ERROR
- **自动文件持久化**: 日志自动保存到 `AppData/logs/app-YYYY-MM-DD.log`
- **控制台输出**: 同时输出到浏览器控制台
- **日志缓冲**: 保留最近 1000 条日志在内存中
- **详细上下文**: 支持附加数据和堆栈信息
- **可靠前端持久化**: 所有 WebView 的前端日志通过 Rust 端串行写入；初始化阶段、跨日和多窗口写入不会再各自维护有竞态的文件状态
- **前端轮转与保留**: 默认每 512 KiB 归档为 `app-YYYY-MM-DD.HH-mm-ss-SSS.log`，按日志事件日期切换活动文件，并保留最近 30 天

### 后端日志策略

Rust / Tauri 后端日志与前端 `logger.ts` 的文件日志分开保存，但使用同一个应用数据目录中的 `logs` 文件夹。后端活动文件命名为 `backend-YYYY-MM-DD.log`：每次写入都会根据应用配置的时区检查日期，因此应用跨午夜持续运行时会自动切换到新的一天，而不需要重启。

- **即时可读**：每条后端记录写入后都会 `flush`，错误记录、文件轮转和正常退出额外执行数据同步。
- **大小轮转**：单个后端日志文件默认最大 **5 MiB**；超过阈值时归档为 `backend-YYYY-MM-DD.HH-mm-ss-SSS.log`，不会覆盖旧内容。
- **保留期**：仅清理修改时间超过 **30 天** 的 `backend-*.log` 文件；其它日志和用户文件不受影响。
- **高频依赖过滤**：`hyper` 仅保留 WARN 及以上，`hnsw_rs` 仅保留 INFO 及以上，避免第三方噪音淹没应用日志。

Tauri 的 Bun Worker 标准错误也写入 `backend-YYYY-MM-DD.log`，标签为 `[BACKGROUND_JS_RUNTIME]`。记录包含 Worker 启动、就绪、通信结束、停止与退出状态，并用代次和 PID 关联进程；Windows 退出码附带十六进制表示，便于识别原生崩溃。自动重启前会排空上一代 Worker 的错误输出。排查“后台已重启，本次生成已中断”时，按发生时间查这份日志，可看到 Bun 异常堆栈或崩溃输出。

### 启动耗时

`app-YYYY-MM-DD.log` 中的「主应用初始化成功」记录设置、应用上下文、主题和工具注册耗时。「工具界面加载完成」进一步记录内置界面、后台工具目录和插件界面各用了多久。主题与工具注册并行执行。

排查「配置界面并扫描工具」停留较久时，先看前端的 `backendToolCatalog`，再对照同一时间的「后台服务启动耗时」。这条后台日志记录配置文件、会话与生成、工具任务的恢复耗时，以及各类暂存清理耗时。Worker 的「已就绪」对应通信握手，业务初始化耗时以「后台服务启动耗时」为准。

### 模型请求错误

聊天消息使用统一的模型错误分类：HTTP 鉴权、权限、限流、请求过大及上游故障，连接拒绝、DNS、证书和断流，以及连接、响应头、响应内容等待超时。分类优先读取异常类型、HTTP 状态和嵌套 `cause` 中的错误码。上游错误正文中的 `timeout` 或 `aborted` 保留在详情里，避免误判为本地取消。

消息默认显示错误摘要与处理建议，展开“错误详情”可查看原始异常链；复制按钮同时复制摘要和详情。`metadata.error` 保存摘要，`metadata.errorDetail` 保存可序列化的诊断文本。旧消息继续显示已保存的错误。只有明确收到取消信号才显示“已取消”，单独的 `AbortError` 作为请求异常处理。

前端“聊天生成结束”日志保留消息的具体错误和诊断详情，沿用接管输出的凭证过滤；调用日志与聊天共用分类规则，并从嵌套原因读取流读取失败的错误码。分类只用于展示和诊断，请求重试与渠道回退继续沿各自策略执行。

### 聊天附件诊断

资产导入的阶段计时保存于应用数据目录的 `logs/asset-import.log`（JSON Lines，2 MiB 轮转，上一份为 `.1`）。按 `assetId` 或 `importId` 查询，可比较目录排队、复制、哈希、文档转换、媒体检查、索引写入与清理耗时；同时记录文件大小、目录规模和新建／重复／失败结果。新资产的 `metadata.importTiming` 保留首次入库的提交前处理样本。窗口 `AssetImport` 日志另外记录序列化和请求总耗时，便于观察任务与通信等待。字段边界见[资产导入耗时观测](../../src/tools/asset-manager/ARCHITECTURE.md#导入耗时观测)。

Bun 后台将附件解析摘要和上下文处理器错误写入应用数据目录的 `logs/chat-context.log`，Tauri 与 Electron 共用此行为。该日志独立于检查器开关，单文件上限为 2 MiB，轮转时保留上一份 `chat-context.log.1`。时间使用带 `Z` 的 UTC 时间。

用户提交的资产附件在读取、图片解码或编码失败时中止本次发送，并提示失败的文件名。日志包含会话、智能体、渠道、模型、附件来源与路径、失败阶段、已读取字节数及原始异常链；处理成功时记录附件数、媒体块数和编码字节数。工具媒体沿用回执降级，并记录失败阶段及原因。

排查“只有文件名、模型看不到图片”时，在应用日志目录中取出上述两份文件，按发生时间或资产 ID 搜索。统计预览使用附件元数据估算，完整上下文分析与实际发送才执行媒体读取及解码。

若日志显示图片字节已读取，随后 `knowledge-addon.node` 加载报 `MODULE_NOT_FOUND`，检查运行库路径是否带 Windows `\\?\` 前缀。随包 Bun 无法直接通过该路径加载原生模块；Tauri Worker 在接收宿主运行库目录时通过文件 URL 转换为普通磁盘或 UNC 路径，再交给各后台服务。

### 使用方法

#### 1. 创建模块日志器

```typescript
import { createModuleLogger } from "@/utils/logger";

const logger = createModuleLogger("MyModule");

// 使用
logger.debug("调试信息", { data: "some data" });
logger.info("普通信息");
logger.warn("警告信息", { warning: "details" });
logger.error("错误信息", error, { context: "data" });
```

#### 2. 日志级别

```typescript
// DEBUG - 调试信息
logger.debug("函数被调用", { params: { id: 123 } });

// INFO - 一般信息
logger.info("配置加载成功", { profileCount: 5 });

// WARN - 警告
logger.warn("API密钥未配置", { profileId: "xxx" });

// ERROR - 错误
logger.error("请求失败", error, {
  url: "https://api.example.com",
  status: 500,
});
```

#### 3. 设置日志级别

```typescript
import { logger, LogLevel } from "@/utils/logger";

// 仅记录 INFO 及以上级别
logger.setLevel(LogLevel.INFO);

// 开发环境显示所有日志
if (import.meta.env.DEV) {
  logger.setLevel(LogLevel.DEBUG);
}
```

## 错误处理系统 (errorHandler.ts)

### 特性

- **统一错误处理**: 标准化所有错误
- **自动用户提示**: 根据错误级别显示相应提示
- **错误队列**: 保留最近 100 个错误记录
- **友好错误消息**: 自动翻译技术错误为用户可理解的消息
- **与日志系统集成**: 错误自动记录到日志

### 使用方法

#### 1. 创建模块错误处理器

```typescript
import { createModuleErrorHandler } from "@/utils/errorHandler";

const errorHandler = createModuleErrorHandler("MyModule");

// 基础使用
try {
  // 可能出错的代码
  await riskyOperation();
} catch (error) {
  errorHandler.error(error, "操作失败，请重试");
}
```

#### 2. 不同错误级别

```typescript
// INFO - 信息性提示
errorHandler.info(error, "这是一条信息");

// WARN - 警告
errorHandler.warn(error, "配置可能有问题");

// ERROR - 错误（默认）
errorHandler.error(error, "操作失败");

// CRITICAL - 严重错误（不自动关闭提示）
errorHandler.critical(error, "系统遇到严重错误");
```

#### 3. 异步函数包装

```typescript
// 自动捕获异步错误
const result = await errorHandler.wrapAsync(
  async () => {
    return await fetchData();
  },
  {
    userMessage: "获取数据失败",
    context: { userId: 123 },
  }
);

// result 为 null 表示出错
if (result) {
  // 成功处理数据
}
```

#### 4. 同步函数包装

```typescript
const result = errorHandler.wrapSync(
  () => {
    return parseComplexData(data);
  },
  { userMessage: "数据解析失败" }
);
```

### 提示摘要与完整错误复制

提示详情默认最多显示 500 个字符。点击消息卡片或复制按钮会复制完整原始错误，并附上模块和操作标题；日志与错误队列同样保留原始内容。

模块可通过 `formatDisplayMessage(message)` 提供展示摘要，该函数仅影响提示详情。例如 Git 提交助手会优先展示 Git、远端或推送钩子的失败原因，完整警告、源码片段与错误输出仍用于复制和日志。

## 全局错误捕获

系统已在 `main.ts` 中配置全局错误捕获：

### 1. Vue 错误捕获

```typescript
// 自动捕获 Vue 组件中未处理的错误
app.config.errorHandler = (err, instance, info) => {
  // 自动记录和处理
};
```

### 2. Promise 错误捕获

```typescript
// 自动捕获未处理的 Promise rejection
window.addEventListener("unhandledrejection", (event) => {
  // 自动记录和处理
});
```

### 3. 全局 JavaScript 错误

```typescript
// 自动捕获全局错误
window.addEventListener("error", (event) => {
  // 自动记录和处理
});
```

## 最佳实践

- 每个业务模块创建自己的 logger 和 error handler。
- `errorHandler` 会记录错误；同一个 `catch` 不要再调用 `logger.error()`。
- 成功、进度和普通提示使用 `customMessage`，不要在业务代码中直接调用 `ElMessage`。
- `wrapAsync()` / `wrapSync()` 失败时返回 `null`，调用方必须显式处理。

### 1. 在 Composables 中

```typescript
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";

const logger = createModuleLogger("MyComposable");
const errorHandler = createModuleErrorHandler("MyComposable");

export function useMyFeature() {
  const loadData = async () => {
    try {
      logger.info("开始加载数据");
      const data = await fetchData();
      logger.info("数据加载成功", { count: data.length });
      return data;
    } catch (error) {
      errorHandler.error(error, "无法加载数据，请重试");
      return [];
    }
  };

  return { loadData };
}
```

### 2. 在组件中

```typescript
<script setup lang="ts">
import { createModuleLogger } from '@/utils/logger';
import { createModuleErrorHandler } from '@/utils/errorHandler';
import { customMessage } from '@/utils/customMessage';

const logger = createModuleLogger('MyComponent');
const errorHandler = createModuleErrorHandler('MyComponent');

const handleSubmit = async () => {
  try {
    logger.debug('提交表单', { formData });
    await submitForm(formData);
    logger.info('表单提交成功');
    customMessage.success('保存成功');
  } catch (error) {
    errorHandler.error(error, '保存失败，请重试');
  }
};
</script>
```

### 3. 在 API 调用中

```typescript
async function callApi() {
  const logger = createModuleLogger("ApiCall");

  logger.debug("发送API请求", { url, method });

  try {
    const response = await fetch(url, options);

    if (!response.ok) {
      const errorText = await response.text();
      logger.error("API请求失败", new Error(errorText), {
        status: response.status,
        url,
      });
      throw new Error(`请求失败 (${response.status})`);
    }

    logger.info("API请求成功", { url });
    return await response.json();
  } catch (error) {
    logger.error("API调用异常", error, { url });
    throw error;
  }
}
```

## 调试技巧

### 1. 查看日志文件

日志文件位于：`AppData/aiohub/logs/app-YYYY-MM-DD.log`

在 Windows 上通常是：

```
数据目录\logs\（Windows 默认：`C:\Users\你的用户名\AppData\Roaming\com.mty.aiohub\logs\`）
```

### 2. 查看内存中的日志

```typescript
import { logger } from "@/utils/logger";

// 获取所有日志
const logs = logger.getLogBuffer();
console.table(logs);

// 清空日志缓冲
logger.clearBuffer();
```

### 3. 查看错误队列

```typescript
import { errorHandler } from "@/utils/errorHandler";

// 获取所有错误
const errors = errorHandler.getErrorQueue();
console.table(errors);

// 清空错误队列
errorHandler.clearErrorQueue();
```

### 4. 导出日志

```typescript
import { logger } from "@/utils/logger";

// 导出日志到文件
await logger.exportLogs("/path/to/export.log");
```

## 常见问题

### Q: 如何禁用某个模块的日志？

A: 设置更高的日志级别：

```typescript
import { logger, LogLevel } from "@/utils/logger";

// 生产环境只记录错误
if (import.meta.env.PROD) {
  logger.setLevel(LogLevel.ERROR);
}
```

### Q: 如何避免在控制台显示错误提示？

A: 使用 `showToUser: false` 选项：

```typescript
errorHandler.handle(error, {
  showToUser: false,
  context: { silent: true },
});
```

### Q: 如何自定义错误消息？

A: 使用 `userMessage` 参数：

```typescript
errorHandler.error(error, "自定义的用户友好消息", {
  additionalContext: "data",
});
```

### Q: 日志文件会占用大量空间吗？

A: 每天一个日志文件，建议定期清理旧日志。未来版本将添加自动清理功能。

## 迁移指南

### 从旧代码迁移

**之前：**

```typescript
try {
  await operation();
} catch (error) {
  console.error("操作失败:", error);
  ElMessage.error("操作失败");
}
```

**现在：**

```typescript
import { createModuleErrorHandler } from "@/utils/errorHandler";

const errorHandler = createModuleErrorHandler("MyModule");

try {
  await operation();
} catch (error) {
  errorHandler.error(error, "操作失败");
}
```

或者更简洁：

```typescript
const result = await errorHandler.wrapAsync(() => operation(), {
  userMessage: "操作失败",
});
```
