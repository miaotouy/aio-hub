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

桌面端通过 `getAppConfigDir()` 取得当前宿主锁定的数据根目录。前端只缓存成功的结果，通信失败后下次访问会重试。

Windows Tauri 在启动时解析一次路径。命令行 `--data-dir`、环境变量 `AIO_DATA_DIR` 和开发隔离目录优先，其次是便携版的 `data/` 和安装器登记的 `DataDir`。缺少这些设置时使用系统默认目录。安装位置记录读取失败、路径无效或磁盘无法写入时，启动窗口会提示检查路径和权限。Electron 的解析规则见[开发指南](./electron-development.md#数据目录)。

- 业务模块需要拼接应用私有路径时，从 `src/utils/appPath.ts` 导入 `getAppConfigDir()`。
- 「设置 → 通用 → 数据与存储」可分别选择资产目录和全局工具工作目录，默认是数据根下的 `assets/` 和 `workspace/`。文件操作器将全局目录加入白名单。聊天会话各自使用数据根下的 `chat-workspaces/` 子目录。进程工具优先使用调用参数或工具设置指定的目录。
- 共享后台从 `app-settings/settings.json` 读取自定义路径。字段缺省或空字符串表示使用默认值。设置文件损坏或路径无效时，相关操作报错。修复文件后重新加载设置即可。
- Windows Tauri 主窗口和分离窗口共用数据根下的 `webview2-profile/`。原生 HTTP 下载插件关闭自动 Cookie 存储，浏览器页面仍使用自己的配置目录。
- 系统路径展示、用户目录扫描和文件选择器初始目录等场景，使用对应的平台路径 API，避免把系统目录误认为应用数据目录。

### Windows Tauri 换盘

1. 安装版可在「设置 → 通用 → 数据与存储 → 应用数据目录」选择「迁移数据…」。按安装器约定，选定父目录后追加 `com.mty.aiohub`。迁移要求目标尚未创建，原目录和它的子目录不能作为父目录。便携模式和启动覆盖优先于安装器设置，此时页面显示当前路径及其来源。
2. 旧版正式版的浏览器本地存储位于 `%LOCALAPPDATA%\com.mty.aiohub\EBWebView`。若要保留该实例的网页本地状态，在应用退出且新配置目录尚未使用时，将整个 `EBWebView` 文件夹复制到新数据根的 `webview2-profile\` 下。首次直接启动会生成全新的浏览器配置。原目录保留供核对。
3. 自定义资产目录和全局工具工作目录保存的是绝对路径。迁移这些目录时，先复制完整目录（含资产索引和缩略图），再到「数据与存储」选择新位置。核对历史会话、附件和新导入文件的实际位置后，再处理旧副本。

迁移由 `src-tauri/src/data_migration.rs` 处理。退出前只在内存中记录父目录，后台完成退出后由同一可执行文件启动新进程。新进程等待旧进程结束，在初始化日志、数据库和 WebView2 前重新取得源目录锁。它把文件复制到目标盘上的临时目录，跳过运行锁和本机接管描述文件，遇到目录链接或云端占位文件会提示具体路径。复制完成后先将临时目录改名，再更新当前用户注册表里的 `Software\com.mty.aiohub\DataDir`。取消或复制失败时释放临时目录，原数据保留。若登记失败，完整副本留在新位置供核对。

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
