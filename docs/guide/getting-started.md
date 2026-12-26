# 开发环境搭建

本篇用于快速搭好 AIO Hub 的本地开发环境。项目使用 Bun、Tauri v2、Vue 3、TypeScript 和 Rust；命令以当前仓库 `package.json` 中的 scripts 为准。

## 前置软件

| 软件                 | 用途                       |
| :------------------- | :------------------------- |
| Bun                  | 前端包管理与脚本运行       |
| Rust                 | Tauri 后端编译             |
| Tauri CLI            | 启动和打包桌面应用         |
| WebView2             | Windows 运行 Tauri WebView |
| Android / iOS 工具链 | 仅移动端开发需要           |

Windows 用户建议先安装 Visual Studio Build Tools，并勾选 C++ 桌面开发相关组件。

## 获取依赖

在仓库根目录执行：

```bash
bun install
```

不要改用 npm、yarn 或 pnpm。仓库锁文件和脚本均以 Bun 为准。

## 编译环境排查

在仓库根目录运行 `bun run doctor`。它会列出实际使用的工具版本和路径，检查工作区依赖。Windows 还会查找 Visual Studio、Windows SDK、CMake、Ninja、NASM 和 libclang，核对桌面端与原生扩展的 CMake 缓存。缺少必需工具时命令返回非零退出码。Android 开发使用 `bun run doctor -- --android`，详见[移动端构建说明](./mobile-build.md#环境准备)。

| 首条具体错误 | 处理方式 |
| --- | --- |
| `nasm.targets` 中出现 `MSB4175`、`XamlTaskFactory` | 查看诊断列出的生成器。安装 Ninja 或 Visual Studio 的「用于 Windows 的 C++ CMake 工具」，检查终端是否指定了 Visual Studio 生成器，随后从项目脚本重跑。 |
| CMake 提示生成器与缓存冲突 | 查看诊断列出的缓存文件。若自定义过 `CARGO_BUILD_BUILD_DIR`，可在当前终端取消该覆盖，或给当前生成器分配单独的目录。 |
| `Unable to find libclang` | 确认 LLVM 安装目录中有 `libclang.dll`，将 `LIBCLANG_PATH` 指向所在目录，重新打开终端。 |

桌面 Rust 测试可以直接带过滤词。需要传入自定义 Cargo 参数时，用第二条命令的形式复用开发环境。

```bash
bun run test:backend -- --lib commands::git_committer::tests
bun run native:cargo -- check --locked --manifest-path native/knowledge-addon/Cargo.toml
```

## 常用命令

```bash
bun run dev
```

启动桌面端开发环境。Windows 上优先使用 PATH 或 Visual Studio「用于 Windows 的 C++ CMake 工具」组件中的 Ninja。开发启动的 Ninja 中间产物独立存放，避免和普通 Cargo 构建复用 CMake 缓存。

```bash
bun run tauri:dev
```

直接通过 Tauri 启动真实桌面窗口，可传入 Tauri CLI 参数。Windows 上沿用同一套 Ninja 构建配置。

```bash
bun run docs:dev
```

启动文档开发服务器。

```bash
bun run docs:build
```

构建并验证文档站点。

```bash
bun run check:frontend
```

运行前端类型检查。

```bash
bun run check:backend
```

运行 Rust 后端 Clippy 检查。需要只验证编译时使用
`bun run check:backend:compile`。

```bash
bun run check
```

运行桌面端、移动端和工作区包的静态检查。聚合脚本使用 `&&` 串联，任一检查失败会立即停止。

```bash
bun run check:ci
```

复现 PR workflow 的类型检查、桌面端与移动端 Cargo 编译检查，以及桌面端 Rust 单元测试。

```bash
bun run check:full
```

运行格式、静态检查、全部常规单元测试、桌面端与移动端前端生产构建和文档构建。真实 Tauri
窗口 E2E、原生 UI Automation 和平台安装包构建仍需按对应测试文档单独执行。

格式检查可分别使用 `bun run format:check` 和 `bun run format:rust:check`；完整测试集合可使用
`bun run test:all`。

完整脚本请以根目录 `package.json` 为准。

## 桌面端调试

涉及 Tauri API、窗口、插件、文件系统或 IPC 的功能，必须使用 Tauri 窗口验证。普通浏览器只能用于纯前端外观检查，不能代表真实运行态。

推荐流程：

1. 执行 `bun run tauri:dev`。
2. 在 Tauri 窗口中复现功能。
3. 打开 WebView DevTools 查看控制台和 DOM。
4. 同时观察后端终端输出。

## 移动端开发

移动端代码在 `mobile/` 目录，使用独立的 Tauri 移动端配置。根目录提供快捷脚本：

```bash
bun run mtad
```

启动 Android 开发。

```bash
bun run mtab
```

构建 Android。

```bash
bun run mtid
```

启动 iOS 开发。

```bash
bun run mtib
```

构建 iOS。

移动端工具链依赖 Android Studio、Xcode 和对应平台 SDK。首次配置耗时较长，建议先确认桌面端能正常启动。

Android 本地多架构构建、签名配置、CI 发布密钥和安装问题排查请参阅
[移动端构建说明](./mobile-build.md)。

## 文档开发

用户教程位于 `docs/user-guide/`，开发指南位于 `docs/guide/`，架构文档位于 `docs/architecture/`。

新增文档后记得：

1. 更新 `docs/.vitepress/config.ts` 侧边栏。
2. 使用相对链接连接相关教程。
3. 运行 `bun run docs:build` 检查构建。

## 常见问题

### 为什么不能直接用浏览器打开 Vite 页面验证？

普通浏览器没有 Tauri 注入的 IPC、插件和窗口运行时。只看页面布局可以用浏览器；验证真实功能必须用 Tauri 窗口。

### Rust 编译失败怎么办？

先确认 Rust 工具链、系统构建工具和平台 SDK 已安装。Windows 下重点检查 Visual Studio Build Tools，macOS 下检查 Xcode Command Line Tools。

### 文档构建失败怎么办？

优先查看报错文件和行号。常见原因包括 Markdown 表格格式错误、未包裹 Vue 模板语法、链接路径错误或代码块 fence 没有闭合。

### 应该运行完整 `bun run check` 吗？

改动范围小时可以先运行对应检查。提交前建议运行完整检查；但后端、移动端检查耗时更长，需要根据当前改动范围选择。
