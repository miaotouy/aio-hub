# Web Canvas：架构与开发者指南

## 1. 当前所有权

画布以物理项目目录为保存态，支持 VS Code 等外部编辑器。文件读写、Agent 编辑候选、审批保存与候选恢复由共享 Bun 后台持有；各窗口读取同一份文件投影。

| 领域                                     | 当前所有者与入口                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------- |
| 文本文件、目录树、版本快照               | `src/backend/canvas/files.ts`                                                   |
| Agent 文件工具与候选审批                 | `src/backend/canvas/tool.ts`，在 `BackendServices` 注册 `web-canvas`            |
| 窗口文件客户端                           | `src/services/backend-canvas-files-client.ts`，复用 `tools.query/submit`        |
| 单文件草稿                               | `state/fileDraft.ts`；固定文件身份、接受版本及未确认命令                        |
| 候选差异展示                             | `components/CanvasCandidateDiff.vue`；聊天审批、子任务审批和工具任务页共用      |
| 模板、项目创建／删除／修复、元数据与索引 | 窗口 `CanvasService`、`useTemplateRegistry`、`CanvasIndexManager`，待接共享后台 |
| Git 状态、提交与丢弃                     | 窗口 `GitInternalService`，待接版本化检查点                                     |
| 预览运行时错误                           | 窗口 `useCanvasErrors` 与现有消息总线，待接后台                                 |

旧 `CanvasAgentService`、窗口 `CanvasRegistry`、内存审批钩子及文件动作代理已退出。项目／Git／运行时错误继续按[整体实施方案](../../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md)交接；后台 Agent 目录当前提供文件能力。

## 2. 存储与版本

应用数据根由宿主解析，窗口通过 `getAppConfigDir()` 获取同一位置：

```text
{appDataRoot}/
├── backend/canvas-files.sqlite     # 候选、写盘日志与接受回执
└── canvases/
    ├── projects.json               # 现有项目索引
    ├── projects/{canvasId}/
    │   ├── .canvas.json            # 项目元数据
    │   ├── .git/                   # 独立 Git 仓库
    │   └── ...                    # 实际项目文件
    └── templates/{builtin|user}/
```

- 项目 ID 使用 `cp_yyyyMMdd_六位短码`。可移植路径规则共用 `src/shared/canvas/paths.ts`，校验相对路径、保留名称、Windows ADS、控制字符及越界片段；`.git`、`.canvas.json` 留给项目管理。
- 后台校验真实祖先路径，拒绝链接重定向。目录树限制 40 层与 10,000 项，过滤内部元数据与原子替换临时文件。
- 文本按 UTF-8 严格解码，保留 BOM 和原换行，单文件限 16 MiB；二进制资源保留在项目中供预览引用。
- `CanvasFileSnapshot` 包含文件身份、正文与版本。版本联合原始字节摘要、文件身份及纳秒修改／变更时间；同内容的新一次外部发布同样改变版本。
- 外部编辑可直接写项目文件。后台递归监听项目目录，通过双宿主 `canvas-files://changed` 发送无载荷失效通知；窗口重新查询。监听异常写后台日志，页面仍可手动刷新。
- 各应用实例使用自己的数据根与一个 Bun 文件所有者。后台串行处理自身操作；外部编辑与文件替换之间仍存在操作系统级竞态，审批写入前紧邻发布再次复核版本，写后读取确认结果。

## 3. 编辑、审批与恢复

### 3.1. 文件工具

| 方法                  | 调用方      | 契约                                               |
| --------------------- | ----------- | -------------------------------------------------- |
| `read_canvas_file`    | Agent       | 返回带行号的正文及文件版本                         |
| `list_canvas_files`   | Agent       | 返回项目目录树                                     |
| `write_canvas_file`   | Agent／用户 | 全文候选；用户保存提供 `expectedRevision`          |
| `apply_canvas_diff`   | Agent／用户 | Search/Replace 候选；支持 `start_line`             |
| `inspect_canvas_file` | 窗口        | 原始正文及版本，供编辑器草稿使用                   |
| `canvas_file_state`   | 窗口        | 项目元数据、目录树、待处理候选摘要及有效预览覆盖层 |
| `read_candidate`      | 窗口        | 按候选身份读取完整前后内容                         |
| `restore_candidate`   | 用户        | 对照当前文件后，用固定版本恢复已结束的候选         |

Agent 的项目身份取自调用参数 `canvasId`，省略时读取已保存的显式画布绑定。缺少绑定时返回可行动错误，窗口当前选择仅用于阅读。上下文注入从同一后台读取项目名、入口与限量目录树。

### 3.2. 持久候选

```text
提交任务 → 固定当前文件版本 → 保存候选 → 审批与隔离预览
                                           ↓ 批准
                                  复核版本 → 写盘日志 → 原子替换 → 确认回执
```

候选保存完整前后内容。审批前，预览窗口从后台读取覆盖层；物理文件继续保持原内容。批准后按候选固定版本写入一次；拒绝、取消或冲突收起覆盖层，保存候选供用户检查。

任务请求摘要为空，接受结果仅含候选引用、文件身份和版本。正文留在领域候选库；审批审计只携带有截断标记的短摘要，窗口按候选引用加载完整前后内容。

### 3.3. 中断确认

写入前先保存 `prepared` 日志。重启或读取恢复状态时，后台按当前物理文件分类：

- 文件已发布为候选内容且版本已变化：补记接受回执。
- 文件仍处于原版本：标为中断，保留候选供用户重新确认。
- 文件存在其他变化或读取失败：标为冲突并保留现场。

恢复分类只读取现场。用户在工作台“候选与恢复”中查看当前内容与候选内容，显式保存会创建新操作，复核所展示的当前版本；恢复成功的回执与原候选的已恢复状态在同一数据库事务中确认。候选与操作回执的归档保留策略并入整体方案后续施工。

## 4. 窗口草稿与预览

`CanvasEditorPanel` 为每个打开文件保留 `CanvasFileDraft`，保存命令固定原文件与版本。防抖保存期间的继续输入沿本次精确回执续存；回执未确认时重试复用操作身份。远端通知保持脏草稿并提示冲突，窗口提供重试与确认重新加载。切文件、关闭标签和返回先处理草稿，迟到读取按请求代次和文件身份丢弃。

预览窗口优先使用自身明确的画布 ID，订阅通知后读取后台覆盖层。切换与迟到响应保持隔离；主工作台离开后，已受理候选及预览仍从后台获取状态。

`useCanvasPreview` 读取入口文件，并将候选 HTML、CSS、JS 应用到隔离预览；`refreshPreview` 防抖 300ms。Tauri 沿用受限 asset／srcdoc 链路，Electron 使用独立 `aiohub://canvas-preview` 来源。iframe、CSP、来源检查和消息限额沿用 `CanvasPreviewPane` 与宿主 HTML preview 能力，预览代码按不可信内容处理。

`CanvasMonacoEditor` 共用 `src/utils/monaco.ts` 的 ESM 加载器及 `MonacoModelManager`。外部 `modelValue` 同步保持静默，实际编辑才触发草稿保存。真实窗口需检查布局、加载与文件切换。

## 5. 项目与模板

每个项目有独立 `.canvas.json` 与 Git 仓库。元数据包含 ID、名称、创建／更新时间、相对根目录、入口文件、模板 ID、文件数量及扩展配置；项目索引保存列表字段和 `projects/{id}` 相对位置。

模板系统当前由窗口维护：

1. `useTemplateRegistry.initBuiltinTemplates()` 从随应用部署的 `canvases/templates/builtin` 同步模板到应用数据目录。
2. 按 `template.json` 的版本更新内置模板，用户模板保存在 `templates/user`。
3. `CanvasService.createCanvas()` 递归复制 `files/` 中的文本及二进制资源。
4. 初始化项目 Git、创建首次提交，然后保存元数据与索引。

健康检查比较索引与项目目录，识别丢失、未索引和损坏项目；删除沿用安全回收站。模板资源装配、项目命令的版本与幂等回执、索引修复及目录所有权是下一阶段主线。2026-11-09 隔离 Electron 开发实例的内置模板列表为空，随该主线检查资源路径；本批文件闭环使用既有项目验证。

## 6. Git 与运行时错误

`GitInternalService` 适配宿主文件 API，提供 init、add、commit、checkout、log 与 statusMatrix。`canvasStore` 当前据 `[filepath, HEAD, WORKDIR, STAGE]` 计算变更，更新列表及文件数量缓存。Git 提交和丢弃继续走现有窗口入口，后续迁入具备固定工作区版本和幂等确认的后台检查点。

预览注入脚本捕获 console、window.onerror 和 unhandledrejection。`CanvasWindow` 校验来源后记录本窗口错误，并沿 `canvas:runtime-error` 回传到现有窗口投影；`useCanvasErrors` 负责去重、限量与过期处理。后台上下文当前只注入项目与文件信息，运行时错误上下文随该领域接管恢复。

## 7. Search/Replace 引擎

纯算法位于 `src/shared/tools/search-replace-diff.ts`，画布 `utils/diff.ts` 保留转导出。匹配支持精确、行尾空白、空白归一化和模糊策略；返回策略、置信度、匹配范围、重复次数与警告。`start_line` 用于搜索定位及重复消歧义；输出恢复原始主换行风格。

模糊匹配使用 Bigram Dice 相似度。引擎只处理文本，文件版本、候选、审批与物理保存由 `CanvasFiles` 和工具运行时负责。

## 8. 配置

- `canvasStore.config` 当前通过 `useLocalStorage<CanvasConfig>("aio-canvas-config", DEFAULT_CANVAS_CONFIG)` 保存窗口偏好，包括预览行为、编辑器设置、VS Code 路径及默认模板。
- 项目配置保存在 `.canvas.json`，列表索引保存在 `canvases/projects.json`。
- Agent 文件工具读取其已保存的 `canvasId` 绑定；配置、运行时错误和项目管理的剩余归属迁移在整体方案中跟踪。

## 9. 相关验证

后台测试覆盖审批前物理文件、批准／拒绝／取消、外部同内容更新、竞争候选、原字节与 BOM、非法编码与链接边界、写盘中断的现场分类、重启回执、候选恢复和公开 RPC。窗口测试覆盖固定版本草稿、回执丢失重试、保存期间继续输入、迟到状态隔离与候选资源内联；真实宿主走查检查编辑、审批、恢复及独立预览。
