# WebView2 瓶颈与引擎迁移调查报告

**状态**：Electron 迁移已实施，双桌面共享 Bun 后台已接入。本文保留选型依据和 PoC 数据，现行收口见实施清单。\
**创建日期**: 2025-05-20  
**更新日期**：2026-11-29（补记实施状态，PoC 数据沿用原日期）\
**作者**: 咕咕

---

## 1. 当前落点与调查背景

Electron 已接入桌面工作台、宿主桥、插件及原生能力。Tauri 和 Electron 现共用 Bun 后台持有渠道、聊天、Agent 和工具任务。后端通信从早期的 Node utility 试验走到由两宿主管理的独立 Bun Worker。隐藏后台 WebView、CEF 等路线保留为选型记录。

现行任务见[Electron 迁移总纲](../architecture/platform-bridge-architecture.md)、[Electron 剩余功能与验收](device-validation-pending.md#桌面端)和[Bun 后台计划](./llm-chat-embedded-bun-cs-architecture.md)。以下关于 WebView2 卡顿、旧 Rust 代理和 Agent 依附渲染窗口的描述均以调查时的实现为背景。

---

## 2. 已确认的痛点

### 2.1. 复杂富文本内存与回收

- 早期真实长会话曾出现超过 2GB 的进程组占用，历史采样与数据边界见第 5 节。
- 2026-10-25 至 27 日的真实 WebView2 采样通过 CDP 触发诊断 GC、采集堆快照，并定位和修复了前端响应式代理缓存保留；渲染器与对象生命周期同样影响内存。
- 2026-10-27 的 Electron 45 同产物复测显示静态首屏改善，主线程堆与 Electron 39 接近；整会话、Worker 和原生进程组仍需独立对照。详见[富文本性能计划](../../src/tools/rich-text-renderer/docs/Plan/markdown-conformance-and-performance.md)及第 5.3 节。

### 2.2. Rust 代理是 WebView2 限制的 workaround

从 `src/llm-apis/common.ts` 的 `fetchWithTimeout()` 可以看到，整个 Axum 代理服务存在的原因是 WebView2 的限制：

- `relaxIdCerts`（放宽证书校验）→ WebView2 fetch 不支持
- `http1Only`（强制 HTTP/1.1）→ WebView2 fetch 不支持
- CORS 限制 → 跨域 API 请求被拦截
- 大 Body IPC 阻塞 → base64 图片通过 invoke 传输卡死主线程
- `local-file://` 协议 → 浏览器安全沙箱拒绝

如果换成 Electron，Node.js 主进程的 HTTP 模块没有这些限制，代理层可以直接删除。

### 2.3. 跨平台兼容性

- **Linux**: 有用户报告在某些发行版上 WebKitGTK 版本不兼容，导致闪退或白屏
- **macOS**: 少量兼容性报告（WebKit 行为差异）
- **Windows**: 依赖系统安装的 WebView2 Runtime，版本不一致

### 2.4. 难以复现的 Bug

- 用户端 WebView2 Runtime 版本参差不齐
- 同一代码在不同版本上行为不同
- 无法在开发环境复现用户的渲染问题

### 2.5. 新 CSS 特性依赖风险

- `content-visibility: auto` 在旧系统上可能不工作，性能优化策略失效
- 其他现代 CSS/Web API 特性无法放心使用
- 需要为不支持的环境编写 fallback，增加维护负担

### 2.6. 后台 JS 运行时与渲染窗口生命周期耦合

当前 Agent 编排、会话推进、工具调用、流式响应处理、定时任务和取消控制等逻辑，实际上运行在前端渲染进程的 JavaScript 运行时中，而不是独立的后端运行时。这带来一组与 WebView2 渲染能力无关、但更影响架构演进的约束：

- **窗口关闭即任务中断**：渲染窗口销毁会直接终止 Agent 任务，无法支持窗口关闭后继续运行、后台执行或稍后恢复。
- **窗口刷新会丢失运行态**：前端热更新、崩溃、刷新或导航都可能重置 Agent 的内存状态和流式处理链路。
- **UI 与 Agent 争用同一运行时**：消息渲染、响应式更新和大文本处理的负载会影响 Agent 的调度、定时器和工具调用，Agent 的稳定性受 UI 性能牵连。
- **多窗口难以共享所有权**：当主窗口、分离窗口或设置窗口都需要观察同一个 Agent 会话时，任务所有权、重复启动和状态同步容易变得复杂。
- **无法独立测试与演进**：Agent 的生命周期、重试、崩溃恢复和并发策略被 Vue 组件树包裹，难以脱离渲染窗口进行集成测试和版本演进。

因此，迁移目标不能只定义为“换一个更可控的 WebView”。还需要建立 **Renderer（UI）—Backend JS Runtime（Agent）** 的明确边界：Agent 任务、会话状态和后台能力由独立的 Node.js/JavaScript 后端运行时持有，渲染窗口只负责展示、发起命令和订阅状态。

### 2.7. 外部迁移案例与适用边界

**查阅日期：2026-10-16。** Paseo 与 OpenCode Desktop 的作者均记录了从 Tauri 迁往 Electron 的原因，涉及跨平台渲染一致性、JavaScript 后端部署和桌面能力维护，与本报告的问题存在交集。

#### Paseo：跨平台差异与 Node daemon 的维护成本

来源：Mo Boudra，[《I was wrong about Electron》](https://paseo.sh/blog/i-was-wrong-about-electron)，2026-05-28。

作者记录了 Linux 下 WebKitGTK、Wayland/X11 和布局差异，以及通知点击处理需要自行逐平台实现的问题。Paseo 还需捆绑 Node.js daemon，其跨平台产物、权限、进程启动、路径与升级逐渐形成独立的维护负担。迁往 Electron 后，作者认为统一渲染表现、通知能力与内置 Node 降低了维护成本。

这些经历对应本报告 §2.3–2.5 的兼容性问题，以及 Tauri + CEF + Node sidecar 方案需要单独评估的分发与进程管理成本。

#### OpenCode Desktop：TypeScript 服务端与内置 Node 运行时

来源：Brendonovich，[《Moving OpenCode Desktop to Electron》](https://dev.to/brendonovich/moving-opencode-desktop-to-electron-4hip)。

OpenCode 迁移前已采用 TypeScript 客户端—服务端架构，Agent 循环、模型通信和 SQLite 操作由服务端负责；Tauri 桌面端启动捆绑 CLI，为 Web UI 提供本地服务。作者记录了 macOS/Linux 下 WebKit 的渲染性能和样式差异，以及 CLI 启动耗时与偶发失败。迁移过程中移除服务端的 Bun 专用 API 后，服务代码得以在 Electron 内置 Node 中运行。

该案例对应本报告对渲染一致性、JS 后端运行环境和启动链路的评估。对主要业务逻辑已在 TypeScript 服务端中的产品，Rust 桌面壳能提供的性能收益取决于实际承担的工作。

#### 对本项目的参考价值与证据边界

1. **按整套运行环境评估迁移成本。** 两个案例提供了兼容性修补、后台进程分发、启动升级和桌面能力维护的外部经验。包体、内存与这些维护成本应共同纳入方案比较。
2. **Windows 内存问题由本项目实测支撑。** 两篇文章的渲染痛点主要集中在 macOS/Linux 的 WebKit；Paseo 作者明确表示 Windows WebView2 整体符合预期。它们可佐证跨平台维护压力，具体内存表现仍以本报告第 5 节为依据。该节 Electron 1315 MB、WebView2 3322 MB 为当次工作集采样，负载同量级但数据不同，应保留这一比较范围。
3. **Agent 生命周期解耦仍需单独实施。** OpenCode 迁移前已有独立服务端；本项目 §2.6 记录的 Agent 逻辑仍由渲染窗口持有。采用 Electron 后，仍需明确后台进程所有权、命令与事件协议、取消和重连机制，才能实现窗口生命周期与任务生命周期分离。
4. **以文章记录的阶段为准。** 两篇文章用于补充迁移动机和工程经验。框架能力、插件支持与项目发布进度可能继续变化，落地时应核对所用版本。

---

## 3. 当前架构的 Tauri 耦合度分析

### 3.1. 前端与 Tauri 的耦合点

前端核心逻辑（树状对话、上下文管道、宏引擎、正则管道、撤销系统、富文本渲染器等）大多是纯 Vue/TS 代码，与 Tauri 无关。但 Agent 编排和会话运行目前也放在这个前端运行时中，这部分并不应继续依赖 Vue 组件树或渲染窗口。

**实际耦合点**（迁移时需要改的地方）：

| 耦合类型                 | 示例                               | 替代方案                                  |
| ------------------------ | ---------------------------------- | ----------------------------------------- |
| `invoke()` 调用          | 所有 Tauri Command                 | Electron IPC / HTTP                       |
| `@tauri-apps/api/*` 导入 | fs, window, dialog 等              | Electron API / Node.js                    |
| `convertFileSrc()`       | 本地文件 URL 转换                  | Electron `file://` 直接可用               |
| `appDataDir` 等路径      | 数据存储路径                       | `app.getPath()`                           |
| 窗口管理 API             | 多窗口、分离窗口                   | `BrowserWindow`                           |
| 资产协议                 | `asset://`                         | Electron `protocol.registerFileProtocol`  |
| 深度链接                 | `aiohub://`                        | Electron `app.setAsDefaultProtocolClient` |
| 后台 JS 运行时所有权     | Agent 逻辑位于渲染进程，随窗口销毁 | Node.js 后端运行时 + 类型化 IPC           |
| Agent 状态订阅           | 组件/Store 直接持有任务状态        | 后端会话状态 + Renderer 订阅              |

### 3.2. Rust 后端功能清单（逐模块深度评估）

以下基于对 `src-tauri/src/commands/` 下全部 26 个模块的逐一审查：

#### 🔴 强烈建议保留 Rust（性能远超 JS 或深度依赖原生 API）

| 模块                        | 实现方式                                                         | 为什么保留                                                                                                                                               | Node.js 替代难度 |
| --------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| **knowledge/**              | HNSW + rayon 并行向量计算 + nalgebra SVD + jieba 分词            | 4 个检索引擎（Keyword/Vector/Lens/Blender）包含复杂数学算法（SVD 伪逆、残差挖掘、Tag Anchoring），163KB 精心调优的算法代码。并行计算是实时检索的性能保障 | 🔴 极高           |
| **dir_search.rs**           | `ignore` crate 并行遍历 + `regex` + GBK 编码 + 有界 channel 背压 | 多线程并行文件搜索，ripgrep 级性能。Node.js 单线程 + worker_threads 难以匹敌。背压机制防止 IPC 积压也设计精巧                                            | 🔴 高             |
| **content_deduplicator.rs** | `blake3` 哈希 + `ignore` 遍历 + 规范化流式哈希                   | 漏斗式多层过滤（尺寸→指纹→全文哈希），blake3 的 Rust 实现比 JS 快 5-10x。大目录扫描时差距明显                                                            | 🔴 高             |
| **system_pulse.rs**         | `sysinfo` + `nvml-wrapper` + PDH (Windows 实时 CPU 频率)         | PDH 动态加载 pdh.dll 获取真实睿频频率、NVML 获取 GPU 编解码器利用率。`systeminformation` npm 包无法提供同等精度                                          | 🟡 中高           |
| **ocr.rs**                  | `windows` crate 直接调用 WinRT OCR API                           | 零依赖调用系统 OCR 引擎，无需安装额外软件。Node.js 需要 edge-js 或 PowerShell 子进程，延迟高且不稳定                                                     | 🔴 高             |
| **external_player.rs**      | Win32 API (EnumWindows, SetWindowPos, Z-Order 管理)              | 深度操作窗口句柄、DPI 感知、全屏检测、弹幕覆盖层 Z-Order 吸附。纯 Windows 原生能力，Node.js 无法直接实现                                                 | 🔴 极高           |
| **native_plugin.rs**        | `libloading` 动态库加载 + C ABI 调用                             | 运行时加载 .dll/.so/.dylib 并通过 C ABI 调用函数。Node.js 的 ffi-napi 可替代但稳定性和性能不如                                                           | 🟡 中             |

#### 🟡 可替代但 Rust 有明显优势（建议评估后决定）

| 模块                  | 实现方式                                                   | Rust 优势                                                                                      | Node.js 替代方案                                                                    |
| --------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **git_analyzer.rs**   | `git2-rs` (vendored libgit2)                               | 无需系统安装 git，流式加载 + 预计算 tag/branch map 性能好。但 vendored libgit2 贡献 ~30MB 包体 | `isomorphic-git` 或 `simple-git`（调用 git CLI）。CLI 方案依赖系统 git 但包体小很多 |
| **directory_tree.rs** | `ignore` crate 并行遍历 + 树构建                           | 并行遍历 + .gitignore 支持 + macOS Spotlight 集成                                              | `fast-glob` + 手动构建树。性能差距在大目录（>10万文件）时明显                       |
| **skill_manager.rs**  | `rayon` 并行扫描 + `serde_yaml` + `ignore` 遍历            | 并行 YAML 解析 + 智能过滤（跳过 node_modules 等）                                              | Node.js `glob` + `js-yaml`，性能差距不大因为 Skill 数量通常有限                     |
| **llmchat_search.rs** | `tokio` 异步并发 + `regex` + 零拷贝 JSON 解析 (`Cow<str>`) | 50 并发度异步 IO + 预过滤跳过 JSON 解析。对大量会话文件有优势                                  | Node.js `Promise.all` + `JSON.parse`，差距取决于会话文件数量                        |
| **window_effects.rs** | `window-vibrancy` crate                                    | 跨平台窗口特效（blur/acrylic/mica/vibrancy）                                                   | Electron 有 `electron-acrylic-window` 或内置 vibrancy 支持                          |

#### 🟢 可安全用 Node.js 重写（无性能顾虑或本身就是 workaround）

| 模块                          | 实现方式                               | 迁移说明                                                                                                                           |
| ----------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **llm_proxy.rs**              | Axum + reqwest 代理服务                | ❌ **迁移后直接删除**。这是 WebView2 限制的 workaround，Electron 的 Node.js 主进程原生支持 HTTP/HTTPS 请求，无 CORS/证书/HTTP1 限制 |
| **llm_inspector.rs**          | Axum 代理 + 请求/响应记录 + SSE 流转发 | ❌ **迁移后直接删除**。同上，Electron 中可用 Node.js http-proxy 实现，或直接在主进程拦截                                            |
| **file_operations.rs**        | `fs_extra` + `trash` + `walkdir`       | Node.js `fs/promises` + `trash` npm + `glob`。功能完全对等                                                                         |
| **asset_manager.rs**          | 文件读写 + 路径管理                    | Node.js `fs` + `path`。纯 IO 操作                                                                                                  |
| **directory_janitor.rs**      | 递归遍历 + 过滤 + trash 删除           | Node.js `fs` + `trash` npm。逻辑简单                                                                                               |
| **ffmpeg_processor.rs**       | 子进程调用 FFmpeg + stderr 进度解析    | Node.js `child_process.spawn` + readline。本质就是进程管理                                                                         |
| **config_manager.rs**         | JSON 配置读写                          | Node.js `fs` + `JSON.parse/stringify`                                                                                              |
| **window_manager.rs**         | Tauri 窗口 API 封装                    | Electron `BrowserWindow` API 直接替代                                                                                              |
| **window_config.rs**          | 窗口配置持久化                         | Electron `electron-store` 或 JSON 文件                                                                                             |
| **clipboard.rs**              | 轮询式剪贴板监听                       | Electron `clipboard` API + 定时器，或 `clipboard-event` npm                                                                        |
| **system.rs**                 | 打开 URL + 获取本地 IP                 | Electron `shell.openExternal` + Node.js `os.networkInterfaces()`                                                                   |
| **canvas_window.rs**          | 画布窗口管理                           | Electron `BrowserWindow`                                                                                                           |
| **sidecar_plugin.rs**         | 子进程管理                             | Node.js `child_process`                                                                                                            |
| **agent_asset_manager.rs**    | Agent 资产文件管理                     | Node.js `fs`                                                                                                                       |
| **media_generator_search.rs** | 文件搜索                               | Node.js `glob` + `fs`                                                                                                              |

#### 📊 总结

| 分类              | 模块数 | 占比 |
| ------------------ | ------ | ---- |
| 🔴 强烈建议保留    | 7      | 26%  |
| 🟡 有优势，可评估  | 5      | 18%  |
| 🟢 可安全重写/删除 | 15     | 56%  |

**关键发现**：

1. **knowledge 是最复杂的模块**：4 个检索引擎（163KB 代码）包含 HNSW 索引、SVD 分解、残差挖掘等高级算法，且依赖 rayon 并行计算保障实时性能。强烈建议保留为 native addon（napi-rs）。详见 [附录 B](../design/地基迁移调查/appendix-knowledge-base-analysis.md)。

2. **dir_search 是性能王牌**：多线程并行遍历 + 正则匹配 + 有界 channel 背压机制，这套架构在 Node.js 中很难复刻到同等性能。建议保留为 native addon 或 sidecar。

3. **LLM 代理层确认可删除**：`llm_proxy.rs` 和 `llm_inspector.rs` 合计 ~45KB 代码，全部是 WebView2 限制的 workaround。迁移到 Electron 后这两个模块直接消失。

4. **system_pulse 的 PDH 封装很精巧**：动态加载 pdh.dll 获取实时 CPU 频率和磁盘 IO 速率，这是任务管理器级别的精度。`systeminformation` npm 包做不到这个精度。

5. **external_player 是纯 Windows 原生**：EnumWindows、Z-Order 管理、DPI 感知、全屏检测——这些必须保留为 native addon。

6. **git2 vendored 是包体大户**：~30MB 的 vendored libgit2。如果改用 git CLI 调用，可以显著减小包体，但需要用户系统安装 git。

---

## 4. 可选方案

### 4.1. 方案 A：纯 Electron（长期推荐方向）

```
┌──────────────────────────────────────────────┐
│  Electron                                    │
│  ├── Chromium (前端 Vue 代码不变)            │
│  ├── Node.js 后端运行时                      │
│  │   ├── Agent 编排与会话生命周期            │
│  │   ├── HTTP 请求 (替代 Rust 代理)          │
│  │   ├── 文件系统操作                        │
│  │   ├── 系统信息采集                        │
│  │   └── 窗口管理 / 类型化 IPC               │
│  └── 可选: Native Addon (.node)              │
│      ├── Windows OCR (C++ addon)             │
│      └── 向量搜索 (WASM/native)              │
└──────────────────────────────────────────────┘
```

**优势**：

- 彻底解决所有 WebView2 问题
- 提供独立的 Node.js 后端运行时，Agent 生命周期不再依赖渲染窗口
- 删除 Rust 代理层 → 架构简化
- Node.js 生态覆盖 90%+ 后端需求
- 包体可能反而更小（删掉 git2 vendored 等重型 Rust 依赖）
- 单一技术栈（TS/Node.js），长期维护成本低

**劣势**：

- 迁移工作量中等（后端命令重写）
- Electron 基线内存略高（但 GC 行为可预测）
- 移动端仍需 Tauri（但前端代码共享）

### 4.2. 方案 B：Electron + Rust Sidecar

Electron 主进程/Node.js 后端运行时负责 Agent 编排和通用后端能力，同时保留 Rust 二进制作为子进程承载 knowledge、系统原生能力等模块；Electron 不再只是窗口壳。

**优势**：可以先建立独立的 Agent JS 运行时，且 Rust 后端改动最小

**劣势**：仍维护两套技术栈，Node↔Rust 和 Renderer↔Node 两层进程间通信增加复杂度

### 4.3. 方案 C：Tauri 内缓解（保守方案）

不换引擎，针对性优化：

- 消息列表真虚拟化（替代 content-visibility）
- WebView2 版本锁定（Evergreen Standalone）
- Linux 打包改进（Flatpak 锁定 WebKitGTK）
- 运行时特性检测 + fallback

**优势**：成本最低  
**劣势**：治标不治本，60-70% 解决程度

### 4.4. 方案 D：等待 Tauri + Servo

Tauri 官方有计划支持 Servo 作为替代渲染引擎，但时间线不明确。

**优势**：保持 Tauri 生态
**劣势**：时间不可控，可能遥遥无期

### 4.5. 方案 E：Tauri + CEF（双轨发布，渲染引擎专项方案）

#### 背景发现

> **边界说明**：CEF 只能替换渲染引擎，不能自动提供后端 JavaScript 运行时，也不能解决 Agent 逻辑与渲染窗口生命周期耦合的问题。若选择该方案，仍需额外引入 Node.js sidecar 或其他独立 Agent 进程，并设计新的 IPC 边界；因此“前端、后端、IPC 全部保留，只切换渲染引擎”的零改动假设不再成立。

cef-rs 现在是 **Tauri 官方维护的项目**（[tauri-apps/cef-rs](https://github.com/tauri-apps/cef-rs)），已发布到 crates.io（v141.6.0+141.0.11，累计 35.6 万次下载），且 Tauri 主仓库已有 `feat/cef` 分支可用。

这不再是"第三方实验性绑定"，而是 Tauri 团队正在推进的**官方替代 WebView 方案**。

#### 架构

```
┌──────────────────────────────────────────────────┐
│  Tauri + CEF                                      │
│  ├── Chromium (CEF 141+) ← 替代 WebView2/WebKit  │
│  │   └── 前端 Vue 代码完全不变                    │
│  ├── Rust 后端 ← 完全保留，零改动                 │
│  │   ├── knowledge/ (HNSW/SVD/jieba)             │
│  │   ├── dir_search (并行搜索)                   │
│  │   ├── system_pulse (PDH/NVML)                 │
│  │   └── 所有其他模块                             │
│  ├── Tauri IPC ← invoke() 完全不变               │
│  └── （额外需要）Node.js Background JS Runtime sidecar    │
│      └── 与 Renderer 建立独立的会话/任务 IPC       │
└──────────────────────────────────────────────────┘
```

#### 核心策略：双轨发布

由于 CEF 是通过 Cargo feature flag 启用的，同一份代码可以编译出两个版本：

```toml
# tauri.conf.json 或 Cargo.toml 中通过 feature 切换
[dependencies.tauri]
features = ["cef"]  # 启用 CEF 后端
# 不加此 feature → 使用系统 WebView2/WebKitGTK
```

**发布策略**：

| 版本                | 包体预估    | 适用场景                 | 说明                        |
| ------------------- | ----------- | ------------------------ | --------------------------- |
| Standard (WebView2) | ~103 MB     | 追求小体积、系统资源有限 | 现有行为，依赖系统 WebView  |
| CEF Edition         | ~250-300 MB | 追求稳定性、跨平台一致性 | 自带 Chromium，行为完全可控 |

**过渡路线**：

```
Phase 1: CEF 版本作为"实验性"选项提供
         ↓ 收集用户反馈 + 内存/性能对比数据
Phase 2: CEF 版本标记为"推荐"，WebView2 版本降级为"轻量版"
         ↓ 确认 CEF 全面优于 WebView2
Phase 3: 评估是否只发布 CEF 版本（可选，非必须）
```

#### CI/CD 实现

GitHub Actions 并行构建两个版本：

```yaml
strategy:
  matrix:
    webview: [system, cef]
# 产物命名：
# AIOHub-v0.7.0-win-x64.exe          (Standard)
# AIOHub-v0.7.0-win-x64-cef.exe      (CEF Edition)
```

#### 优势

- **渲染层改动较小**：前端、Rust 后端可继续复用，主要切换渲染引擎
- **零风险过渡**：不需要一刀切，用户自行选择版本
- **真实数据驱动**：通过双轨发布收集内存/稳定性对比数据
- **保留全部 Rust 后端**：knowledge、dir_search、system_pulse 等核心模块原封不动
- **统一 Chromium**：CEF 版本彻底解决跨平台渲染不一致
- **版本可控**：不再依赖用户系统的 WebView2 Runtime 版本

#### 劣势与风险

| 风险                | 严重程度 | 说明                                                   |
| ------------------- | -------- | ------------------------------------------------------ |
| 未合入 Tauri 主线   | 🟡 中     | 仍在 `feat/cef` 分支，无明确发布时间线                 |
| CEF 包体大          | 🟡 中     | ~180-220MB Chromium 二进制，但用户可选择 Standard 版本 |
| 内存问题未必解决    | 🔴 高     | Chromium 本身也是内存大户，需实测验证                  |
| CORS/证书限制待验证 | 🟡 中     | CEF 理论上可配置，但需确认 Tauri 层是否暴露了这些选项  |
| LLM 代理层能否删除  | 🟡 中     | 取决于 CEF 模式下 fetch 的限制情况                     |
| 后台 JS 运行时      | 🔴 高     | CEF 不提供 Node.js；需额外引入 sidecar 和 IPC          |
| 上游稳定性          | 🟡 中     | 作为新方案，可能有未知 bug                             |

#### 待验证清单

- [ ] 用 `feat/cef` 分支构建当前项目，验证前端能否正常渲染
- [ ] 验证 invoke() 在 CEF 模式下是否正常工作
- [ ] 实测 CEF 模式下的内存表现（对比 WebView2 同等场景）
- [ ] 验证 CEF 模式下 fetch 是否仍有 CORS/证书/HTTP1 限制
- [ ] 测量 CEF 版本的实际包体大小
- [ ] 确认 CEF 模式下窗口特效（vibrancy/acrylic/mica）是否可用
- [ ] 评估 CEF 版本的冷启动时间

---

### 4.6. 方案 F：Tauri + Hidden Background JS WebView（后台 JS Runtime 过渡方案）

该方案不试图解决 WebView2 的渲染引擎问题，而是在现有 Tauri 进程内创建一个不承载 UI 的隐藏 WebView，专门运行浏览器兼容的后台 JavaScript 任务。主窗口只负责发送命令、订阅事件和展示状态；任务状态、调度、取消、重试和事件聚合由隐藏运行时持有。Agent 编排只是其中一种用法。

#### 运行时拓扑

```text
Tauri 进程
├── main WebView
│   └── UI、交互、消息渲染、状态投影
├── background-js WebView
│   └── Agent 编排、定时任务、协议适配、流式事件聚合
└── Rust
    ├── 文件、数据库和系统能力
    ├── 原生插件与进程管理
    ├── LLM Proxy
    └── WebView 生命周期协调
```

#### 能解决的问题

- 主窗口刷新、导航和 Vue 组件卸载不再直接终止后台任务；
- 主窗口隐藏到托盘后，后台任务可以继续运行；
- 多个窗口可以观察同一个后台任务或会话，而不再由某个窗口持有任务所有权；
- 任务状态机、重试和取消逻辑可以脱离 Vue 组件树进行测试；
- 为未来的 Node.js 后台运行时 或 Electron IPC 提供一套可复用的 `BackgroundJsRuntimeBridge` 协议。

#### 不能解决的问题

- 它仍然依赖 Tauri 和 WebView2/WebKit 的运行时生命周期，不是独立进程；
- 不能直接使用 Node.js 的 `fs`、`child_process`、`net` 等原生模块；
- WebView2 的网络限制仍然存在，当前 Rust LLM Proxy 暂不因该方案删除；
- 应用进程退出后，后台任务不会继续运行；
- 移动端不能直接假设额外隐藏 WebView 能长期驻留，需要单独的 runtime adapter；
- 它主要解决后台任务与 Renderer 的生命周期边界，不等价于 Electron + Node.js 的进程级隔离。

#### 适合放入的任务类型

- Agent 编排、会话推进、工具调用和流式聚合
- 定时作业、重试队列和后台同步协调
- Provider、协议和数据格式适配
- Skill、插件或 VCP 的纯 JavaScript 调度逻辑
- 不依赖 DOM、文件句柄或 Node 原生模块的索引和数据处理

原隐藏 WebView PoC 已转为随桌面包分发的 Bun Worker：Tauri Rust 管理子进程，通过 stdin/stdout 的 JSON Lines RPC 承载调用；Electron 沿用现有 Node utility process，移动端继续当前运行路径。首期迁入渠道候选解析，传递的路由快照仅包含路由所需模型元数据。密钥、网络、文件和持久化仍由各宿主适配器管理，Agent 会话编排待后续迁移评估。

PoC 首先验证以下行为：

1. 主窗口刷新后能重新订阅已有后台任务；
2. 主窗口隐藏到托盘后，后台任务仍能推进；
3. 多窗口可以同时观察同一个后台任务或会话；
4. Background JS Runtime 重建后能报告明确的恢复或失败状态。

---

### 4.7. 方案优先级排序

综合评估后的推荐优先级：

| 优先级 | 方案                            | 改动量 | 风险 | 理由                                                            |
| ------ | ------------------------------- | ------ | ---- | --------------------------------------------------------------- |
| 1️⃣      | **B: Electron + Rust Sidecar**  | 中     | 中   | 先建立独立 Node.js 后台 JS 运行时，同时最大限度复用 Rust 后端   |
| 2️⃣      | **A: 纯 Electron**              | 中高   | 中   | 长期统一到 Node.js 后端，彻底解决渲染与 Agent 生命周期耦合      |
| 3️⃣      | F: Hidden Background JS WebView | 低     | 中   | 先解决后台任务与 Renderer 的生命周期边界，可在现有 Tauri 内验证 |
| 4️⃣      | E: Tauri + CEF                  | 中     | 中高 | 可解决渲染一致性，但不能单独提供后台 JS 运行时                  |
| 5️⃣      | C: Tauri 内缓解                 | 低     | 低   | 短期止血，但无法解决 Agent 与窗口生命周期绑定                   |
| 6️⃣      | D: Servo                        | 零     | 高   | 遥遥无期，且不直接解决后端运行时边界                            |

**建议执行路径**：先在现有 Tauri 内完成方案 F 的最小 PoC，验证 Renderer 刷新/关闭、托盘驻留、多窗口订阅和后台任务 Runtime 重建；随后再做 Electron + Node.js 后台运行时的对照 PoC，比较浏览器运行时限制与进程级隔离收益。CEF PoC 仍作为渲染一致性专项验证，不替代后台 JS 运行时解耦任务。方案 C 的虚拟化等优化可以并行推进，无论最终选哪条路都有价值。

---

## 5. 包体影响评估

当前发布包体（v0.6.1-alpha.2）：

| 平台                | 包体   |
| ------------------- | ------ |
| Windows Portable    | 103 MB |
| Windows Setup       | 71 MB  |
| macOS (x64/aarch64) | ~78 MB |
| Linux AppImage      | 162 MB |
| Linux deb           | 80 MB  |
| Linux Flatpak       | 72 MB  |

Electron 的 Chromium 增量约 80-100MB，但如果删除大量 Rust 依赖（git2 vendored ~30MB、sysinfo、nvml 等），最终包体增幅可能只有 30-50%，完全可接受。

#### Electron PoC 实测数据（2026-10-09，本地 PoC，不入库）

最小 Electron 壳（Electron 39.8.10 + `protocol.handle('app')` 加载现有 `dist/` 产物）在 `.tmp/electron-poc/` 完成，未做任何资源裁剪。以下为旧版历史数据；2026-10-27 PoC 已升级至 45.0.0，新版渲染采样见第 5.3 节，包体及整进程内存待重测：

| 项目                          | 实测值                  | 说明                                                                                           |
| ----------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------- |
| Electron 运行时（解压）       | 326 MB                  | node_modules/electron/dist，含 Chromium + Node.js                                              |
| 应用资源（dist/）             | 99.7 MB                 | 与 Tauri 打包复制的资源一致（tokenizers 15.5MB、tesseract-lang 12MB 等）                       |
| **win-unpacked 总计（解压）** | **425 MB**              | 含 locales 44MB（可裁剪至 ~4MB）、LICENSES.chromium.html 14.4MB（可删）、dxcompiler.dll 24.9MB |
| **NSIS Setup exe（压缩）**    | **149.4 MB**            | 对比 Tauri Setup 71 MB，**约 2.1 倍**；静默安装（/S）后实测占 425.5 MB，与 win-unpacked 一致   |
| **Portable exe（压缩）**      | **125 MB**              | 对比 Tauri Portable 103 MB，**+21%**，好于此前 30-50% 的推算                                   |
| 运行态内存（主页空场景）      | 687 MB WS / 618 MB 私有 | 4 进程合计；主进程 406MB、GPU 133MB、渲染进程 110MB、utility 42MB                              |

**WebView2 同场景对照实测**（同日，release 构建 `aiohub.exe` 110.3MB，主页空场景，启动后 45 秒采样）：

| 引擎                      | 进程数 | 进程构成                                       | WorkingSet | Private |
| ------------------------- | ------ | ---------------------------------------------- | ---------- | ------- |
| Tauri + WebView2          | 9      | aiohub 170MB + msedgewebview2 ×7 + OCR sidecar | 777 MB     | 723 MB  |
| Electron PoC（20 秒采样） | 4      | main + gpu + renderer + utility                | 687 MB     | 618 MB  |

WebView2 侧最大的进程是渲染进程（WS 226MB / Private 293MB）和 browser 进程（WS 143MB）。**空载状态下两者同一水平，WebView2 略高**（多进程数更多 + Rust 主进程本身占 170MB WS），此前「Electron 基线内存略高」的假设在空载场景下不成立。仍需富文本长对话等真实负载场景才能下最终结论。

**富文本负载场景实测**（2026-10-09）：

测试负载由富文本渲染测试预设组装：14 个高负载预设（complex-rendering-test 模拟科幻感量子协议监控台、html-game-snake、katex-formulas、mermaid-diagrams、xml、agent-bubble-test 等）循环 4 轮，共 56 轮 user/assistant 消息、113 节点、约 37 万字符富文本内容（含思考链 metadata），单文件 0.42MB。

| 引擎             | 负载                                | 进程数 | WorkingSet  | Private     | 主要构成                                                      |
| ---------------- | ----------------------------------- | ------ | ----------- | ----------- | ------------------------------------------------------------- |
| Electron PoC     | 37 万字符富文本会话                 | 4      | **1315 MB** | **1306 MB** | 渲染进程 1033MB WS + GPU 124MB + browser 109MB + utility 48MB |
| Tauri + WebView2 | 真实 82K token 长对话（富文本渲染） | 11     | **3322 MB** | **3191 MB** | 渲染进程 1536MB + browser 926MB + 多个 helper                 |

**关键发现**：

1. **历史异负载采样为 Electron 1315MB、WebView2 3322MB WS**。两端分别加载组装预设与真实 82K token 会话，内容、运行时和采样流程均有差异；这两个读数用于记录当时观察，迁移后的内存收益需由同数据、同流程的进程组采样确认。
2. Electron PoC 通过 preload 注入 `__TAURI_INTERNALS__` shim（invoke→IPC→Node fs、transformCallback、metadata、`__TAURI_OS_PLUGIN_INTERNALS__`）+ 独立数据目录，即可让现有前端完整跑通会话加载、富文本渲染、主题壁纸全链路；未知 Tauri command 返回 null 即可糊弄（详见 `.tmp/electron-poc/main.js` 的 command 清单）。
3. 前端与 Tauri 的实际耦合面比预期小：会话加载/持久化只需要 `get_app_config_dir`、`path_exists`、`read_text_file_force`、`create_dir_force`、`llm_chat_atomic_write`、`llm_chat_delete_session`、`plugin:fs|*`、`plugin:path|*` 十余个入口。
4. shim 验证同时确认：`@tauri-apps/plugin-os` 的 `platform()` 走 `window.__TAURI_OS_PLUGIN_INTERNALS__`（同步读取），TitleBar 等组件依赖它，Electron 侧需在 preload 补齐。

**PoC 验证结论**：

1. **前端 Vue 代码可直接跑起来**：`app://` 协议 + importmap + ES Module 全部正常，主页 46 个工具完整渲染，主题/图标正常。
2. **预期报错边界符合分析**：Tauri `invoke` 不可用导致部分初始化失败（"应用挂载失败, Cannot read properties of undefined (reading 'metadata')"），印证 3.1 节耦合点清单。
3. **渲染完成即可测量**：空载内存与文档 2.1 节 WebView2 的 2GB+ 场景不可直接对比（非同等负载），WebView2 同场景对照数据仍待补。
4. **包体优化空间明确**：裁剪 locales + LICENSE 后 Portable 预计可降至 ~110MB；若删掉 dist 中的 tesseract-lang/tokenizers（改用 Rust sidecar 提供），可进一步逼近 Tauri 的 103MB。

测量方法备注：打包用 electron-builder portable + nsis（`files` 必须排除 `node_modules/**`，否则 bun 目录结构导致 electron-builder 把 devDependencies 全量打进 asar，体积膨胀至 1.5GB）；NSIS 包用 `/S` 静默安装到 `%LOCALAPPDATA%\Programs\aiohub-electron-poc` 验证解压后体积；内存采样在启动后 20 秒用进程树 WorkingSet/Private 汇总。

包体对比补充说明：Tauri Setup（71MB）远小于 Tauri Portable（103MB），因为 NSIS 用 LZMA 高压缩且不含自解压开销；Electron Setup（149.4MB）与 Portable（125MB）反而接近，因为 electron-builder 的 NSIS 包内嵌 webview2 引导逻辑且 asar 压缩率有限。**按安装包口径，Electron 是 Tauri 的 2.1 倍；按解压后磁盘占用口径，是 425MB vs 约 110MB（aiohub.exe 110.3MB，前端内嵌；WebView2 运行时为系统共享组件不占应用空间），约 3.9 倍**。

---

### 5.1. Electron 续测（2026-10-14）

在现有 PoC 上继续验证后台运行时、多窗口、文件协议、网络和 Native Addon。环境为 Windows 10 19045，实际运行 Electron 39.8.10 / Node 22.22.1。最终常规运行 **15 项通过，1 项主动崩溃测试默认跳过**，详细方法与证据见 [附录 C：Electron PoC 续测记录](../design/地基迁移调查/appendix-electron-poc-followup.md)。

| 调查项               | 本轮结果                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------- |
| 独立后台 Node 运行时 | utility process 任务在 Renderer 刷新、隐藏、全部关窗与重开后继续推进；取消和新运行时代次的失败语义已验证      |
| 多窗口               | 同一任务幂等启动、双窗口顺序订阅、Tauri shim 广播/定向发送/取消订阅通过；真实工具分离流程待接入               |
| 本地资源协议         | 中文及特殊字符路径、图片、音频、Range、404/403/416 通过；补齐 CSP、跨源响应头和读取范围校验                   |
| Node 网络            | 本地服务验证 CORS 边界、默认 TLS 校验、单请求放宽证书、HTTP/1.1、SSE 与取消                                   |
| 系统信息             | CPU、内存、磁盘容量和 NVIDIA 部分实时指标可取；完整 sysinfo/NVML 契约待补齐                                   |
| 分词                 | nodejieba 3.5.8 针对 Electron ABI 编译后可加载；9,728 字符热态中位数约 1.47ms，冷初始化约 858ms               |
| 耦合盘点             | 桌面 AST 统计 513 个直接 invoke 调用点、315 种静态命令；移动端 36 个调用点；共享 packages 未见 Tauri 直接导入 |
| 测试自动化           | 修复窗口销毁清理读取失效对象引发的 Electron 报错弹窗；自动测试异常写日志并以失败状态退出                      |

这些结果进一步支持 Electron 壳和独立 Node 后台进程的可行性。下一步重点转向真实 Agent 的会话、工具和审批迁移；本轮后台探针用于验证进程与协议边界。严格同数据内存对照、Windows 11 特效和更新后打包仍待实测。

### 5.2. 用户真实长会话回放（2026-10-14）

用用户授权的 64 节点会话继续测试 Electron，正文 144,464 字符，思考字段 15,959 字符，保留分叉和压缩节点。复制 16 个图片原件、16 个缩略图、1 个头像和 19 个正文 Agent 图片到隔离目录，使用离线连接配置回放。

**6 项检查通过**：全文与消息树一致、本地图片解码、当前分支的附件卡片、原图预览、历史滚动与聊天路由刷新恢复。补齐了 PoC 的资产根目录 command 和 Vue history 路由回退；此前聊天路由刷新会按文件路径读取并加载失败。

| 采样阶段 | Electron 工作集 MiB | Electron 私有内存 MiB |
| --- | ---: | ---: |
| 主页等待 5 秒 | 538.4 | 503.9 |
| 长会话加载后等待 5 秒 | 1250.9 | 1234.5 |
| 首次完整浏览后 | 1374.0 | 1400.4 |
| 再浏览三轮并等待 5 秒 | 1462.6 | 1469.3 |
| 路由刷新、重新浏览并等待 5 秒 | 1519.1 | 1519.9 |

采用真实显示窗口、同一前端产物和四进程合计采样。WebView2 尚待使用同一隔离样本补测；本表暂作为 Electron 单侧结果。正文有 1 处表情包引用需核对原 Agent 资产映射，详细方法、边界与证据见[附录 C 第 10 节](../design/地基迁移调查/appendix-electron-poc-followup.md#10-真实长会话与附件回放2026-10-14)。

### 5.3. Electron 45 同产物富文本复测（2026-10-27）

本地 PoC 的依赖声明和锁文件已固定为 **Electron 45.0.0**，实际窗口为 **Chromium 156.0.8078.48 / V8 15.6.75.19**。复用本日早先 Tauri（WebView2 155.0.4283.62）与 Electron 39.8.10 的同一生产静态快照、语料和页面探针。四类约 100 KiB 输入各三周期静态 / 流式，新版正式时序 24 个样本；另补重型内容 6 个、完整流式内存 4 个与单长代码静态回收 1 个，共 **35 个新版样本**，最终 AST 校验全部通过，挂载 / 卸载计数平衡，采样期间页面异常为 0。

静态首屏为非空组件提交后的双 rAF 绘制机会，单位 ms，三周期中位数：

| 输入 | Tauri 155 | Electron 39 | Electron 45 | 45 相对 39 |
| --- | ---: | ---: | ---: | --- |
| 普通混排 | 246.4 | 284.9 | 216.2 | 缩短 24.1% |
| 多个代码围栏 | 1069.7 | 1399.1 | 1029.3 | 缩短 26.4% |
| 引用密集 | 187.4 | 215.1 | 175.4 | 缩短 18.5% |
| 跨空行列表 | 396.2 | 469.1 | 367.3 | 缩短 21.7% |

本轮 Electron 45 静态首屏相对 39 缩短 **18.5%–26.4%**，较早先 Tauri 读数缩短 **3.8%–12.3%**；流式更新等待 P95 约 90–95 ms，十二个正式流式样本均无长任务，多代码围栏帧间隔 P95 为 **25.2 → 18.9 ms**。三组顺序采样且内核仍差一个主版本，这组结果用于当前产物的局部对照。

内存与剩余热点分别记录：

- 主线程 GC 堆与 Electron 39 接近，多代码围栏略高；完整流式卸载后约 45–47 MiB，组件 / 根 DOM 弱引用均释放。Worker、原生进程组和真实整会话仍按各自口径补测。
- Electron 39 的单长代码静态卸载引用保留，在 Electron 45 的重型样本与独立复查中均已释放；保留旧版记录，后续观察长期累计增长。
- 多代码围栏静态首屏仍约 1.03 秒；Mermaid 流式仍有长任务（单周期累计 203 → 226 ms），跨空行列表完成上界为 134.4 → 175.9 ms。迁移实施继续处理渲染器热点与尾部调度。
- 本轮验证范围为富文本组件。第 5.1 节的网络、后台生命周期、系统信息与 Native Addon，第 5.2 节的真实会话回放，以及旧版打包数据继续标注原测试版本；Electron 45 的相关专项待续测，`nodejieba` 需按目标 ABI 重建并验证加载。

详细采样、回收数据与复现入口见[富文本性能计划](../../src/tools/rich-text-renderer/docs/Plan/markdown-conformance-and-performance.md#electron-45-升级复测2026-10-27)及[附录 C 第 11 节](../design/地基迁移调查/appendix-electron-poc-followup.md#11-electron-45-升级与富文本对照2026-10-27)。

---

## 6. 当时建议的执行策略

### Phase 0：解耦准备（现在就能做，零风险）

先定义 Renderer 与后端运行时之间的边界，优先把 Agent 从渲染窗口生命周期中抽离：

- 梳理 Agent 的启动、运行、暂停、取消、重试、恢复和销毁状态机
- 定义 `BackgroundJsRuntimeBridge` / `BackgroundTaskSession` 等类型化接口，Renderer 只发送命令并订阅事件
- 明确会话状态的持有者、事件顺序、流式数据背压和断线重连语义
- 将不依赖 DOM 的 Agent 编排代码迁移到可在 Node.js 中运行的模块，暂时保留 Tauri 适配层

同时把所有 `invoke()` 调用抽象到统一的 service 层：

```typescript
// src/services/backend-bridge.ts
export async function callBackend(cmd: string, args: any) {
  // 当前: Tauri invoke
  return await invoke(cmd, args);
  // 将来: Electron IPC 或 HTTP
}
```

这一步在 Tauri 内就能做，不影响任何现有功能，但为将来迁移铺路。

### Phase 1：Hidden Background JS WebView PoC（现有 Tauri 内验证）

先创建独立的 `background-js` WebView 和类型化 BackgroundJsRuntimeBridge，验证 Renderer 与后台 JavaScript 任务的生命周期边界。该阶段不迁移 Rust 能力，也不删除 LLM Proxy。

当前切入点选择“子智能体交互”作为第一个真实业务闭环：

- Agent 配置增加 `subAgentConfig.enabled`，由 Agent 作者明确授权其可被后台调用；
- 新增 `sub-agent` 工具，提供 `list_available_agents` 与 `ask` 方法；
- `ask` 使用独立聊天会话承载子任务，支持通过 `conversationId` 继续追问，并在调用结束后恢复主会话；
- 工具本身保持通用，后续可复用到定时作业、后台同步、协议适配和其他脱离 UI 的 JavaScript 任务。
- 后台任务的可观察性、调度 Agent 的最近操作摘要、用户追加指导和消息来源设计见 [后台 Agent 可观测性与人工介入设计](../../src/tools/sub-agent/docs/Plan/background-agent-observability-and-intervention.md)。

验证通过后再进入 Electron + Node.js 后台运行时 PoC：

### Phase 2：Electron + Node.js 后台运行时 PoC（对照验证）

搭建最小 Electron 壳和独立 Node.js 后台运行时，加载 `dist/index.html`，验证：

- 前端 Vue 代码能否直接跑起来
- 窗口管理（多窗口、分离窗口）的迁移难度
- 窗口特效（vibrancy/acrylic）的效果
- 内存表现对比
- 验证关闭/刷新渲染窗口后 Agent 任务继续运行，重新打开窗口后可订阅已有会话
- 验证多窗口同时观察同一 Agent 会话时不会重复启动或丢失状态

### Phase 3：后端命令迁移

按优先级把后端能力迁移到 Node.js：

1. Agent 编排、会话生命周期和工具调用协调（首先建立独立后端运行时）
2. 文件系统操作（最常用）
3. HTTP 请求（删除 Rust 代理）
4. 系统信息采集
5. 其他工具命令

### Phase 4：原生能力处理

- Windows OCR → C++ Native Addon 或保留小型 Rust sidecar
- 向量搜索 → WASM 或 hnswlib-node
- TLS 指纹模拟 → 评估是否仍需要

### Phase 5：清理与发布

- 移除 Tauri 依赖
- 配置 electron-builder
- CI/CD 适配
- 性能基准测试

---

## 7. 调查阶段的任务记录

本节保留调查时的勾选状态。后续实现已覆盖桌面宿主、类型化后台协议、任务重连和部分原生领域。当前待办以[现行验收](device-validation-pending.md#桌面端)为准。

### 7.1. 方案 E (Tauri + CEF) 验证任务

- [ ] 用 `feat/cef` 分支构建当前项目，验证基本可用性
- [ ] 实测 CEF 模式下的内存表现（LLM Chat 长对话场景）
- [ ] 验证 CEF 模式下 fetch 的 CORS/证书/HTTP1 限制情况
- [ ] 测量 CEF 版本的实际包体大小和冷启动时间
- [ ] 确认窗口特效（vibrancy/acrylic/mica）在 CEF 模式下的可用性
- [ ] 跟踪 `feat/cef` 分支合入主线的进度和时间线

### 7.2. 方案 F (Hidden Background JS WebView) 调查任务

- [ ] 验证隐藏 Background JS WebView 在主窗口刷新、隐藏和重新打开时的任务存活
- [ ] 验证多窗口订阅同一 Agent 会话时的事件顺序和重复启动行为
- [ ] 验证 Background JS WebView 重建后的状态恢复与失败语义
- [ ] 测量第二个 WebView 对启动时间和常驻内存的影响
- [ ] 明确 后台 JS Runtime capability，避免复用主窗口的全量权限
- [ ] 为移动端定义不依赖隐藏 WebView 的 runtime adapter
- [x] Agent 配置增加 `subAgentConfig.enabled`，支持按 Agent 授权被调用
- [x] 增加 `sub-agent` 工具的 Agent 发现与交互方法
- [ ] 将 `sub-agent` 工具接入 background-js WebView，验证主窗口刷新和后台任务事件订阅
- [ ] 抽出 BackgroundAgentTask 快照、事件流和运行时 registry
- [ ] 在前端提供后台任务中心和 child session 详情入口
- [ ] 为调度 Agent 增加最近操作摘要查询和任务控制方法
- [ ] 为聊天消息增加 metadata.origin，支持用户干预与 Agent 来源区分

### 7.3. 方案 A (Electron) 调查任务

- [x] 统计项目中直接 `invoke()` 调用点的数量和分布（2026-10-14：桌面 513、移动 36；AST 口径与封装边界见附录 C）
- [x] 统计 `@tauri-apps/api/*` 与 plugin 的直接导入情况（2026-10-14：按文件和入口保存清单，见附录 C）
- [ ] 评估 Electron 的窗口特效方案（vibrancy/mica）在 Windows 11 上的效果
- [x] 调研并实测 `systeminformation` 的替代范围（2026-10-14：基础信息与 NVIDIA 部分指标可取，完整契约尚需补齐，见附录 C）
- [x] 初步评估 `nodejieba` 实时分词性能（2026-10-14：Electron 39 ABI 编译和本机热/冷态测量完成，真实语料与打包待测，见附录 C）
- [x] 将本地 PoC 升至 Electron 45.0.0，完成同产物富文本时序与组件回收对照（2026-10-27，35 个新版样本，见第 5.3 节）
- [ ] 补 Electron 45 的 Native Addon ABI 重建、后台 / 协议 / 网络专项与发布打包复测；沿用旧版报告时保留运行时版本
- [ ] 验证 Electron `protocol.handle` 对 Tauri asset 协议的完整替代（2026-10-14：本地文本、图片、音频、Range、CSP 和 scope 已测，视频/UNC/授权流程待测，见附录 C）
- [ ] 评估移动端代码共享策略（前端代码如何同时服务 Electron 桌面端和 Tauri 移动端）
- [ ] 调研 Electron Forge vs electron-builder 的选型
- [ ] 内存基准测试：同等场景下 Electron vs WebView2 的内存占用对比（2026-10-09 已有非严格同数据的初测；2026-10-14 用户真实会话的 Electron 单侧回放与采样完成，见第 5.2 节；WebView2 同样本对照待补）
- [ ] 盘点当前 Agent 入口、会话状态、工具调用和定时器，标注所有与 Vue/渲染窗口绑定的代码
- [ ] 设计 Renderer ↔ Node.js Background JS Runtime 的类型化 IPC 协议（命令、事件、流式数据、错误和取消）
- [ ] 验证渲染窗口关闭、刷新、崩溃和重连时真实 Agent 会话的存活与恢复（2026-10-14：utility 任务探针已验证进程存活、重连和取消，真实业务待接入，见附录 C）
- [ ] 比较 Electron main process、utility process 和独立 Node.js sidecar 的运行时拓扑与安全边界（2026-10-14：main 中转 + utility 隔离探针已验证，独立 sidecar 待比较）

### 7.4. 已完成

- [x] ~~调查 `web_distillery` 模块的迁移影响~~ → 见 [附录 A](../design/地基迁移调查/appendix-web-distillery-analysis.md)
- [x] ~~调查 CEF-RS 生态现状~~ → 见 [方案 E](#45-方案-etauri--cef双轨发布渲染引擎专项方案)

---

## 8. 风险与注意事项

1. **移动端不受影响**：移动端继续使用 Tauri，只是适配层共享部分类型定义和配置文件，大体上还是独立构建
2. **渐进式迁移**：Phase 0 的解耦工作可以立即开始，不影响当前开发节奏
3. **回退方案**：如果 Electron PoC 效果不理想，Phase 0 的抽象层对 Tauri 架构本身也有益（更好的解耦）
4. **社区因素**：Tauri 社区对 Servo 集成的进展值得持续关注，如果官方方案成熟可能改变决策
5. **CEF 双轨策略的额外收益**：即使 CEF 版本最终不成为默认，双轨发布本身也能帮助定位"某个 bug 是 WebView2 特有还是前端代码问题"，对调试有价值
6. **新增 IPC 复杂度**：Agent 移到后端后，需要处理事件顺序、流式数据背压、断线重连、权限控制和进程崩溃恢复；这些应在 PoC 阶段固化为协议，而不是继续依赖组件生命周期
7. **CEF 不能替代后端 JS 运行时**：选择 Tauri + CEF 时，Node.js sidecar 的包体、启动、升级和通信成本必须单独评估

---

## 9. 附录索引

| 编号                                            | 标题                            | 状态   | 说明                                                           |
| ----------------------------------------------- | ------------------------------- | ------- | -------------------------------------------------------------- |
| [附录 A](../design/地基迁移调查/appendix-web-distillery-analysis.md) | web_distillery 模块迁移影响分析 | ✅ 完成 | 确认为最适合作为迁移 PoC 切入点的模块                          |
| [附录 B](../design/地基迁移调查/appendix-knowledge-base-analysis.md) | knowledge 模块迁移影响分析      | ✅ 完成 | 确认为必须保留 Rust 的核心模块，推荐 napi-rs Native Addon 方案 |

---

附录 C：[Electron PoC 续测记录](../design/地基迁移调查/appendix-electron-poc-followup.md)，涵盖 2026-10-14 的后台生命周期、多窗口、文件协议、网络、系统信息、分词与真实会话回放，以及 2026-10-27 的 Electron 45 升级、富文本同产物对照和组件回收复查。

## 10. 变更日志

| 日期       | 变更内容                                                                                              |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 2025-05-20 | 初始版本：问题陈述、耦合度分析、方案 A-D、执行策略                                                    |
| 2025-05-20 | 新增附录 A (web_distillery) 和附录 B (knowledge)                                                      |
| 2026-05-20 | 新增方案 E (Tauri + CEF 双轨发布)，更新方案优先级排序，重组待调查任务列表                             |
| 2026-09-14 | 新增 Agent 后端 JavaScript 运行时需求：补充渲染窗口生命周期耦合问题，调整方案评估、优先级和执行策略   |
| 2026-09-22 | 新增方案 F：在现有 Tauri 内试做隐藏 Background JS WebView；以子智能体交互作为第一个真实业务切入点     |
| 2026-09-22 | 延伸方案 F：规划后台任务观察、调度 Agent 摘要、用户干预和消息来源标记                                 |
| 2026-10-09 | 新增第 5 节 Electron PoC 实测数据：Portable 125MB（+21%）、空载内存 687MB WS、前端可直接渲染          |
| 2026-10-09 | 补充 WebView2 空载对照：777MB WS / 723MB 私有，空载下两者同一水平，Electron 并不更高                  |
| 2026-10-09 | 记录历史异负载采样：Electron 1315MB / WebView2 3322MB WS，整会话内存收益待同样本对照；验证 **TAURI_INTERNALS** shim 可行性                                 |
| 2026-10-09 | 补充安装包实测：Electron NSIS Setup 149.4MB（Tauri 71MB 的 2.1 倍），安装后 425.5MB（约 3.9 倍）      |
| 2026-10-14 | Electron 续测：utility 生命周期与多窗口、本地资源/网络、系统信息、分词 Native Addon、Tauri 耦合盘点；修复自动测试报错弹窗，新增附录 C |
| 2026-10-14 | 补充用户真实长会话回放：隔离复制附件与正文图片，验证全文/消息树、图片预览和刷新恢复，记录 Electron 单侧内存采样；修复 PoC 历史路由回退 |
| 2026-10-16 | 新增 §2.7 外部迁移案例：记录 Paseo 与 OpenCode Desktop 的渲染、JS 后端及维护成本问题，区分跨平台经验、本项目 Windows 内存实测与 Agent 生命周期解耦的适用边界 |
| 2026-10-27 | PoC 固定升级 Electron 45.0.0；新增第 5.3 节同产物富文本三方对照与回收复查，区分主线程堆、进程组及旧版专项范围，更新后续验证项 |
