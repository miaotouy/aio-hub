# 配置管理指南

本文说明桌面端和移动端 `ConfigManager` 的适用边界。配置 API 的具体签名以 `src/utils/configManager.ts` 与 `mobile/src/utils/configManager.ts` 为准。

## 1. 何时使用

以下数据优先使用 `createConfigManager`：

- 开关、字号、API Key、筛选条件等扁平设置。
- 规模可控的对象或简单列表。
- 需要默认值合并、版本字段和防抖保存的工具配置。

以下场景不应把完整数据塞进 ConfigManager：

- 需要索引、分页、事务或全文检索的数据。
- 多文件关联、内容寻址资产、二进制内容或大文件分片。
- 高频追加且不能每次重写整个对象的日志、会话和任务记录。

这些场景应使用领域数据库、独立文件存储或已有 repository/service。

## 2. 桌面端数据根目录

桌面端应用自身的配置、资产、缓存和临时工作目录统一以 `getAppConfigDir()` 为根目录。它通过 Tauri command 获取后端解析结果，因此会自动遵循 Windows 安装器选择的数据位置、便携模式和平台默认目录。

- 业务模块需要拼接应用私有路径时，从 `src/utils/appPath.ts` 导入 `getAppConfigDir()`。
- 「设置 → 通用 → 数据与存储」可选择工具工作目录，默认位于应用数据根的 `workspace/`。文件操作器将当前目录作为常驻白名单目录，进程工具在调用和工具设置均未指定工作目录时也使用它。更换目录后，已有文件保留在原处。后台通过 `getToolWorkDirectory()` 读取当前配置，旧版应用内相对路径仍以应用数据根解析。
- `@tauri-apps/api/path` 的 `appDataDir()` 只保留在 `appPath.ts` 的后端降级路径中。
- 系统路径展示、用户目录扫描和文件选择器初始目录等场景，使用对应的平台路径 API，避免把系统目录误认为应用数据目录。

## 3. 基本用法

```typescript
import { createConfigManager } from "@/utils/configManager";

interface MyToolConfig {
  version: string;
  enabled: boolean;
  fontSize: number;
}

export const configManager = createConfigManager<MyToolConfig>({
  moduleName: "my-tool",
  version: "1.0.0",
  createDefault: () => ({
    version: "1.0.0",
    enabled: true,
    fontSize: 14,
  }),
});
```

- 初始化时调用 `load()`，并处理它返回的完整配置。
- 明确的低频操作可以调用 `save()` 或 `update()`。
- `update()` 严格读取已有配置；读取或解析失败时保留原文件并抛出错误，调用方应提示重试或修复文件。
- 文本实时输入、滑块、拖拽尺寸等高频变化调用 `saveDebounced()`；默认延迟为 500ms。
- 不要再额外实现一套定时器、默认值补齐和配置路径管理。

## 4. 默认值与迁移

桌面端默认使用浅合并，移动端默认使用深层默认值合并。跨端共享配置或存在嵌套结构时，应提供显式 `mergeConfig(defaultConfig, loadedConfig)`，避免两端产生不同结果。

配置结构变化时：

1. 更新 `version` 和 `createDefault()`。
2. 在 `mergeConfig` 中处理字段重命名、删除和类型变化。
3. 保留未知字段还是清理旧字段，应根据导入兼容性明确决定，不能依赖对象展开的偶然行为。
4. 为旧版本、缺失字段和损坏配置补充测试。

## 5. 错误与测试

- 桌面端 `load()` 默认在读取失败时返回默认配置；需要保护原始数据的恢复流程使用 `load({ throwOnError: true })`，由调用方处理错误并暂停写回。文件首次创建仍按默认配置初始化。
- ConfigManager 内部已经使用模块级 logger 和 error handler；调用方只处理业务失败结果，不要对同一个异常重复记录。显式启用 `throwOnError` 时，由调用方统一记录恢复错误。
- 桌面端在非 Tauri 环境会降级到进程内存储，适合 Vitest 和 Bun 脚本测试。
- 移动端基于 `@tauri-apps/plugin-store`，纯前端测试需要按测试环境 mock 插件调用。
- `saveDebounced()` 是异步触发，不能把它当成需要立即持久化完成的事务边界。
