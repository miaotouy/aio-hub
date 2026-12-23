# Git Committer (Git 提交助手): 架构与技术指南

本文档深入解析 Git Committer 工具的系统架构、设计理念、状态模型与交互设计，为后续功能演进与维护提供技术指引。

---

## 1. 核心定位与设计理念

Git Committer 是面向开发者多仓库并发开发场景设计的轻量级 Git 提交与版本管理工作台。

- **多仓库并发与快速切换**：通过左侧 Edge 风格垂直仓库栏（RepoBar）及全景看板（PanoramaDashboard），支持数十个 Git 仓库的无缝切换、状态监控与批量拉取/推送。
- **状态隔离与会话记忆**：每个仓库拥有独立的运行状态（拉取/推送/生成/提交中）、已打开的差异标签页列表（`openTabs`）、激活的 Tab 及 Commit Message 草稿，切换仓库不丢失上下文。
- **AI 赋能提交信息生成**：基于 Unified Diff 增量差异提取上下文，结合独立仓库级提示词模板与首选语言，智能生成规范的提交信息。
- **专业级可视化与交互**：内建 Git 分支泳道拓扑图谱、全局工作区文件名与 Diff 内容秒级检索、多媒体资产（图片/音频/视频）差异对比以及覆盖全区域的原生右键菜单。

---

## 2. 架构概览

### 2.1 整体分层

```
┌────────────────────────────────────────────────────────────────────────┐
│  View 层 (UI 展现)                                                     │
│  GitCommitter.vue (主容器 + DropZone 仓库拖拽导入)                     │
│  ├── RepoBar.vue (垂直仓库栏) + RepoCard.vue + PanoramaDashboard.vue   │
│  ├── GitHeaderBar.vue (顶部状态栏 + 分支信息 + 搜索栏入口)             │
│  ├── Sidebar.vue (变更区: 暂存/工作区列表 + AI 提交面板)               │
│  ├── MainArea.vue (Monaco Diff / 文件内容 / 多媒体差异标签页)          │
│  ├── RightSidebar.vue (提交历史 + CommitGraphTrack 泳道 + 提交详情)    │
│  └── 弹窗层: RepositoryPromptDialog, RepositoryColorDialog, Settings   │
├────────────────────────────────────────────────────────────────────────┤
│  Interaction & Visuals (交互与可视化增强)                              │
│  ├── GitContextMenu.vue (Teleport 单例右键菜单)                        │
│  ├── GitSearchDropdown.vue (工作区搜索下拉浮层)                        │
│  ├── GitMediaDiffPreview.vue (图像/音频/视频差异预览)                  │
│  └── CommitGraphTrack.vue (分支图谱 Canvas / SVG 紧凑泳道渲染)         │
├────────────────────────────────────────────────────────────────────────┤
│  Logic & Composables 层 (业务逻辑编排)                                 │
│  ├── useGitCommitterState.ts (全局与多仓库状态管理、持久化配置)        │
│  ├── useGitCommitterRunner.ts (状态刷新、暂存/放弃修改、提交与推送)    │
│  ├── useGitRepoWorkflow.ts (AI 提交流程、Unified Diff 组装、Prompt)    │
│  ├── useGitWorkspaceSearch.ts (工作区全文/文件名并发检索与高亮)        │
│  ├── useGitContextMenu.ts + contextMenus.ts (右键菜单状态与项构建)     │
│  ├── useGitRepositoryManagement.ts (仓库增删、改名、选色、拖拽排序)    │
│  └── useCommitDetails.ts / useGitRemoteInfo.ts (提交详情与远端联动)    │
├────────────────────────────────────────────────────────────────────────┤
│  Utils 层 (算法与辅助函数)                                             │
│  ├── gitTimelineGraph.ts (分支图谱拓扑排序与活跃泳道计算)              │
│  └── utils.ts (路径解析、高亮切片、Diff 文本清洗、状态映射)            │
├────────────────────────────────────────────────────────────────────────┤
│  平台 IPC 门面（Tauri / Electron）                                    │
│  git_get_repo_status, git_get_file_diff, git_stage_files,              │
│  git_unstage_files, git_discard_files, git_commit, git_get_repo_overview│
└────────────────────────────────────────────────────────────────────────┘
```

### 2.2 前端核心文件职责

| 模块 / 文件 | 职责说明 |
| --- | --- |
| `useGitCommitterState.ts` | 状态真源。管理仓库列表、当前激活仓库、全局配置（自动推送/拉取、色盘、默认模型等）及各仓库会话记忆（`repoSessions`） |
| `useGitCommitterRunner.ts` | 核心执行器。封装文件暂存/取消暂存、放弃修改、物理删除未跟踪文件、拉取、推送及提交操作 |
| `useGitStatusPolling.ts` | 跟随页面激活状态管理状态轮询与窗口聚焦刷新，停用与卸载时清理定时器和监听 |
| `useGitRepoWorkflow.ts` | AI 提交流程编排。负责组装 unified diff、注入提示词、调用模型流式生成、剔除 Markdown 围栏并写入草稿 |
| `useGitWorkspaceSearch.ts` | 工作区搜索核心。异步并发检索文件名与文件 Diff 文本，提供内存缓存与防抖匹配 |
| `gitTimelineGraph.ts` | 纯数学/拓扑算法。将线性提交历史解析为分支泳道矩阵，计算连线拐点与合并节点 |
| `useGitContextMenu.ts` | 右键菜单控制器。管理右键菜单激活位置、单例 Teleport 挂载及视口边界碰撞校正 |
| `contextMenus.ts` | 纯函数菜单项构建器。根据点击的目标类型（仓库/Tab/变更文件/提交节点）生成标准菜单模型 |

---

## 3. 关键子系统机制

### 3.1 分支泳道与图谱可视化 (Branch Timeline Graph)

在右侧边栏（RightSidebar）的提交历史中，为了让多分支协同、分叉与合并流向清晰可见，工具实现了拓扑泳道算法与渲染组件：

1. **拓扑排序与活跃槽位复用 (`gitTimelineGraph.ts`)**：
   - 接收按时间倒序排列的提交列表（`commits: GitCommitSummary[]`）。
   - 维护一个**活跃泳道数组**（`activeLanes: (string | null)[]`），数组的索引即为视觉列（Lane Index）。
   - 当遍历到某个 commit 时：
     - 若该 commit 已在 `activeLanes` 中被先前的子节点跟踪，则当前 commit 接入该泳道；
     - 若未被跟踪（如多个分支 HEAD），在空闲槽位或末尾分配新泳道；
     - 处理合并提交（`isMerge = parents.length > 1`）时，为每个父提交建立出向连接（`outgoingConnections`），并占用或分配对应槽位。
   - 首条泳道采用应用主题色，其他分支使用主题色偏移生成的循环色板（`GIT_GRAPH_COLORS`）。沿上游提交的父关系识别共同历史，主线在上游节点处切换为独立远端颜色；旁支保持各自颜色。入线保留子提交配色，使颜色切换对齐节点。
2. **紧凑行内渲染 (`CommitGraphTrack.vue`)**：
   - 统计每行实际涉及的泳道数（`rowLanes`），避免全局最大泳道宽度带来的过度留白。
   - 渲染节点圆点、穿越线（`passThroughLanes`）与贝塞尔拐角连接线（`fromLane -> toLane`），直观呈现分支分叉与 Merge 节点。
3. **分支位置标记**：根据仓库状态的 `headCommitHash` 和 `upstream`，在提交摘要右侧分别显示当前本地分支与远端跟踪分支标签，使用分支、云朵图标及各自泳道颜色；两者指向同一提交时并列显示。当前分支头使用主题色圆环，上游与合并节点使用对应泳道色圆环。位置和配色随状态刷新更新，提交详情展开后连线继续贯穿文件列表。上游落在尚未加载的历史或包含本地尚未合入的提交时，列表顶部显示位置提示。远端数据来自本地跟踪引用，获取、拉取或推送后更新。

### 3.2 完整右键菜单体系 (Context Menu System)

Git Committer 采用基于 **Teleport 单例模式** 的独立右键菜单（`GitContextMenu.vue`），统一覆盖四个高频交互区域：

1. **仓库列表 (RepoBar)**：
   - 支持快速切换仓库、在系统文件管理器中打开、手动刷新状态、触发拉取/推送。
   - 提供修改仓库别名、调整仓库个性化图标颜色、编辑专属 AI 提示词、从列表中移除等操作。
2. **文件差异标签页 (MainArea Tab 栏)**：
   - 标签管理：关闭、关闭其他、关闭右侧、全部关闭；预览标签提供“固定标签页”操作。
   - 文件列表（工作区、暂存区、提交历史）及工作区搜索默认使用预览标签；每个仓库会话保留一个预览位，连续打开文件在原位置替换，固定标签再次单击时保持固定。
   - 预览标签名以斜体显示；双击文件行或标签页可固定。文件行内的操作按钮与右键“打开”操作直接打开固定标签，概览与提示词标签维持固定行为。
   - “文件查看”设置中的 `singleClickOpensPermanentTab` 默认 `false`；开启后单击直接固定，并将各仓库已有预览固定；Alt + 单击文件行或搜索结果可临时使用预览，保持全局设置。标签的 `isPreview` 随会话保存，历史标签缺省为固定。
   - 文件操作：复制文件内容、复制相对仓库路径或完整物理路径、在文件管理器中定位。文件内容标签复制工作区当前内容，差异标签复制该差异对应的文件版本。
   - 模式切换：差异模式（Diff View）与单文件原始内容查看（File View）无缝切换；暂存/取消暂存。
3. **更改列表 (Sidebar 与 ChangesDiffView)**：
   - **安全操作区分**：
     - 已跟踪文件的修改：提供“放弃更改（git checkout / restore）”；
     - **未跟踪文件（Untracked / "?"）**：显式区分**物理删除到系统回收站**与清理，并在操作前弹出风险确认，杜绝误删未提交代码。
   - 暂存区与工作区文件的就地暂存/取消暂存、打开差异、查看文件内容、复制各自版本的文本。
4. **提交历史 (RightSidebar)**：
   - 提交节点（Commit Node）：查看该次提交所有更改总览、展开/折叠文件、复制 Commit Hash、复制提交消息、通过远端信息（`useGitRemoteInfo`）在浏览器直接打开 GitHub/GitLab 提交页面。
   - 提交历史与提交更改总览的文件行共用菜单，可打开文件差异、复制该提交中的文件内容，以及复制完整或相对路径。

已删除的文件复制差异中删除前的版本。

### 3.3 全局工作区搜索 (`useGitWorkspaceSearch`)

为了在大型项目中快速定位被改动的文件或代码段：

1. **双向联合匹配**：
   - 检索关键词同时在**文件路径/文件名**和**文件 Diff 变更文本**中执行匹配。
2. **精准高亮与摘要截取**：
   - 单文件最多提取展示前 3 个内容匹配行（避免单文件过多结果撑爆下拉），并在右侧明确标注剩余未展示命中数（`+N`）。
   - 高亮切片（`highlightTextParts`）智能划分命中文本与常规文本，保证高亮样式精准。
3. **缓存与性能保护**：
   - 建立 `diffContentCache` 内存缓存，键为 `${repoPath}:${isStaged}:${filePath}`。
   - 监听仓库状态刷新事件，当仓库产生新变更或切换时，自动使当前仓库缓存失效。
   - 结合 200ms 防抖，保障在数十个改动文件时输入依然如丝般顺滑。

### 3.4 媒体文件差异对比 (`GitMediaDiffPreview`)

Git 仓库中常包含图片、音频、视频等资产。传统 Diff 视图仅显示“二进制文件已更改”，Git Committer 对此提供了开箱即用的多媒体可视化对比：

- **类型智能分流**：根据文件扩展名与元数据识别 `image`、`audio`、`video`、`binary` 四种预览类型。
- **双侧并排预览**：
  - **图片**：并排渲染“工作区/暂存版本”与“HEAD/基础版本”，直观对比视觉变化，点击可展开高分辨率大图预览。
  - **音频/视频**：内嵌轻量级播放器组件（`AudioPlayer`、`VideoPlayer`），支持分别试听修改前后的音频轨道或播放视频切片。
  - **尺寸与元数据**：头部清晰展示双方文件的字节大小（Byte Size）差异。

### 3.5 提示词与外观个性化定制

针对团队中不同仓库规范不同的痛点（例如有的仓库要求 Angular 提交规范，有的要求纯中文，有的要求带 Issue 编号）：

- **仓库级 AI 提示词覆盖**：
  - 全局默认提示词（`systemPrompt`）作为底座。
  - 每个仓库可配置专属的 `systemPrompt`（存储在 `RepositoryConfig` 中）；存在专属提示词时优先应用，未设置时继承全局配置。
- **首选提交语言 (`commitLanguage`)**：
  - 请求组装时用选定的提交语言替换提示词中的 `${language}` 宏。
- **仓库专属调色板与配色选择**：
  - 支持在设置中自定义候选色盘数组（`repoAvatarPalette`）。
  - 新增仓库时根据色盘哈希自动分配初始色；用户可通过 `RepositoryColorDialog` 自定义选取颜色，便于在多仓库垂直栏中一眼识别。

### 3.6 提交流程与 Prompt 优化

提交信息生成使用共用 `textResult` 的 `message` 字段，流式回调接收解码后的提交正文。格式错误和截断沿既有失败路径处理，完整结果再归一化为提交草稿。

- **展开编辑提交信息**：仓库侧栏在主工作区打开「提交信息」标签；全景卡片在右侧详情区打开编辑标签，也可打开暂存或工作区更改列表，再进入单文件差异。全景详情的标签按仓库保留在本次看板内，草稿与单仓库页面共用。编辑器的自动换行只影响显示。
- **默认提交格式**：简版系统提示词采用 Conventional Commits。简单改动只写标题，需要说明时空一行，再逐条列出要点。具体格式由生效的系统提示词决定；旧内置提示词自动更新，自定义提示词保留。

- **仓库导入**：首次打开显示全景看板。仓库栏常驻的「添加仓库」、空看板和单仓库指引共用目录选择入口，和拖入文件夹一样支持扫描上级目录。添加首个仓库后自动进入该仓库，后续添加保留当前视图。
- **仓库身份与请求关联**：添加仓库时分配 UUID 并随配置持久化；加载历史配置时补齐缺失、无效或重复的 UUID。已有合法 UUID 在重启及修改名称、别名后保持稳定，路径继续用于 Git 命令和既有会话数据关联。模型请求 ID 由仓库 UUID 与本次请求 UUID 组成，支持同仓库连续及并发操作，适配器将该 ASCII 标识写入 `X-Request-ID`。仓库名称用于展示和日志上下文。

- **Unified Diff 替代全量快照**：
  - 弃用传统的读取整个文件内容发送给 LLM 的做法，改为仅提取 `git diff` 生成的 unified diff 文本块。大幅缩减 Prompt Token 开销，并使 LLM 能够专注于实际代码增量。
- **Markdown 围栏自动剥离**：
  - 针对大语言模型常常在提交信息外层包裹 ````markdown ... ```` 或 ````gitcommit ... ```` 的习惯，在数据清洗层使用专用正则表达式自动剔除首尾围栏，保证填入 Commit Message 输入框的内容纯净可用。
- **未暂存文件可选包含 (`aiIncludeUnstaged`)**：
  - 当工作区没有执行 `git add`（暂存区为空）但用户需要直接生成提建议时，可配置允许 AI 读取未暂存文件生成提交信息，满足快节奏小步提交习惯。

### 3.7 历史分页与缓存页面生命周期

- 提交历史首屏读取 30 条，后续由列表向下滚动至底部附近触发下一页；视口高度、路由切换和组件激活均不触发自动补页。统计图沿用近两周的独立数据读取。
- 工具进入 KeepAlive 缓存时暂停状态轮询与窗口聚焦刷新。返回工具后刷新一次状态，并按自动刷新设置恢复单个定时器；异步初始化结束时检查页面是否仍激活、是否已卸载。
- 历史列表停用或卸载时使当前请求代次失效，丢弃迟到的历史与统计结果并停止后续统计分页。已有列表和交互状态继续保留。
- 停用期间的仓库、分支或 HEAD 变化延迟至下次激活处理；被停用打断的读取在返回时重新同步。已完成加载的列表在普通切回时沿用缓存。

### 3.8 Git 命令失败诊断

模块错误处理器为后端调用提取展示摘要，优先显示 Git、远端和钩子的错误原因、推送拒绝信息与操作提示。完整原始报错用于日志、错误队列和提示框复制，展示摘要单独限长，避免重复 TLS 警告遮住具体失败原因。

### 3.9 本地仓库同步

从仓库右键菜单、仓库操作菜单或顶部「更多」打开，选中的目录默认为目标。弹窗可交换方向，本次运行期间记住上次成功同步的仓库配对。两边均使用当前检出的本地分支，来源只提供已提交的历史。

`git_compare_local` 临时读取来源对象库，计算双方独有提交数。`git_sync_local` 核对预览中的分支与提交，按指定提交从本地路径 fetch，保留原有远程、标签和 `FETCH_HEAD`。执行合并前再次核对目标分支、提交和 Git 操作状态。正在合并、变基等操作的目标仓库需先完成当前操作。

- **快进**：由 `git merge --ff-only --no-autostash --no-overwrite-ignore` 判断能否保留目标仓库的本地改动，包括暂存内容。Git 拒绝覆盖时，弹窗展示涉及的文件。
- **分叉**：用户确认创建合并提交后，要求目标暂存区与 HEAD 一致。用 `git merge-tree --write-tree` 预检冲突，并检查结果树中新增的路径，防止同名忽略文件被覆盖。无关的未暂存改动、未跟踪文件和忽略文件可保留。

同步成功后，双方分别核对当前分支的跟踪配置。远程路径指向对方仓库、跟踪分支也与对方当前分支一致时，按 Git 的 fetch 映射只更新对应的远程跟踪引用。来源跟踪目标时，会取回目标新建的合并提交。最后刷新两边的仓库状态和历史。

两个分支已经指向同一提交、跟踪引用仍有差异时，弹窗提供「刷新上游」。此操作只更新匹配的跟踪引用，保留工作区、暂存区和本地分支。

---

## 4. 数据结构与持久化

### 4.1 核心数据接口

```typescript
export interface RepositoryConfig {
  path: string;
  name: string;
  alias?: string;
  systemPrompt?: string;
  color?: string;
}

export interface RepoSession {
  openTabs: DiffTabRef[];
  activeTabPath: string;
  commitDraft: string;
}

export interface GitCommitterConfig {
  repositories: RepositoryConfig[];
  currentRepoPath: string;
  sidebarWidth: number;
  rightSidebarWidth: number;
  isRightSidebarExpanded: boolean;
  isRepoBarPinned: boolean;
  hideUnchangedRegions: boolean;
  diffWordWrap: boolean;
  singleClickOpensPermanentTab: boolean;
  repoSessions: Record<string, RepoSession>;
  autoPushAfterCommit: boolean;
  autoPullOnSwitch: boolean;
  aiIncludeUnstaged: boolean;
  defaultModel: string;
  commitLanguage: string;
  systemPrompt: string;
  enableAutoRefresh: boolean;
  autoRefreshInterval: number;
  repoAvatarPalette: string[];
}
```

配置采用 `createConfigManager` 管理并持久化至应用配置目录下的 `git-committer-config.json`，确保用户重启应用后布局、草稿和仓库设置完好保留。

### 标签创建与推送

顶部菜单、仓库概览和提交右键菜单统一使用 `CreateTagDialog.vue`。提交右键固定目标提交，其他入口使用 HEAD。默认创建附注标签，消息留空时使用标签名称；轻量标签只记录引用。

仓库概览的标签卡片和顶部「更多 → 推送标签」共用 `RepoTagList.vue`。概览按标签名倒序合并本地和远端标签，推送弹窗只列出本地标签，优先显示仅本地的项。两处都能切换远程、刷新、搜索和按状态筛选。删除操作仅作用于本地标签。

`git_get_remote_tags` 通过 `git remote get-url --push --all` 解析所选远程的推送目标，用 `git ls-remote --tags --refs` 读取原始引用。远端查询独立于本地概览和提交历史。比较时使用标签对象 `objectId`，历史关联继续用目标提交 `hash`。仅本地标签可以单独推送，已同步和同名冲突的标签隐藏推送操作。查询失败或同一远程有多个推送地址时，状态显示为未确认，仍可尝试常规推送。推送成功后刷新对应仓库和远程的标签状态。

创建或删除标签后，仓库概览和最近提交历史共用更新后的标签，历史列表保留当前分页、展开状态和滚动位置。概览尚未打开时，历史列表独立读取标签。

创建标签时可勾选「创建后推送」，远程列表读取当前操作仓库的配置，优先选择 origin。`git_push_tag` 使用完整的标签 refspec 并关闭 follow-tags，只推送选中标签。本地创建成功后锁定名称、类型和消息；推送失败保留弹窗，可切换远程重试或保留本地标签，重试只执行推送。创建与推送期间保持操作目标固定并阻止重复提交和关闭。

名称输入框从已有 SemVer 标签中选择最高版本并预填下一版本：正式版递增补丁号，预发布版递增末尾数字或追加 `.1`，保留版本前缀并移除构建元数据。混合发布仓库优先使用 `v` 序列，其次为无前缀、`mv`、`miv`；无有效版本标签时保持空白。预填值选中便于改写，异步读取完成后保留用户已编辑的输入。


## Electron 宿主后端（2026-11-05）

共享前端通过 `src/platform/` 保持原命令契约。`electron/main.ts` 显式注册 Git 命令，由 `electron/git.ts` 管理系统 Git 调用、仓库写队列与窗口生命周期；`git-files.ts` 处理文本/媒体差异与快照，`git-history.ts` 处理历史、refs、详情和概览。分析器的异步事件位于 `git-streams.ts`。

- 系统 Git 使用独立 argv、literal pathspec、输出/超时上限和进程树回收；交互式凭据提示关闭。当前 Git 累计 44 个命令，涵盖基础工作区、分析流、远端同步、分支/标签/stash、pick/revert、提交消息修改、导出/格式化和终端入口；运行验收按迁移待办接续。
- 根路径必须为真实 worktree 根。文件路径拒绝越界、Git 元数据与中间目录链接；链接目录需选择真实路径。历史文本上限 1 MiB，历史二进制预览上限 64 MiB，工作区媒体使用本地资产 URL。
- 状态保留 index/worktree 两层并单独解析 rename。放弃 tracked 文件从 index 恢复，untracked 文件进入系统回收站；空 HEAD 取消暂存保留工作文件。
- 已接受的写操作按真实仓库根串行，窗口关闭后继续执行；普通退出和应用内显式退出均等待写队列收尾。读操作随所属页面导航、刷新、渲染进程退出和关窗取消。
- Windows 实机覆盖目录拖放、暂存/取消暂存、Monaco 文本差异、历史展开/概览、PNG Blob 快照与刷新恢复，并通过真实慢 Git filter 验证关窗续写和退出等待。提交命令参数使用拦截运行器验证，实际创建提交留待明确许可。


### 远端与引用写入

git-mutations.ts 实现分支、标签、stash、amend/soft undo 与 push/pull，复用同一仓库写队列；git-network.ts 从应用设置投影代理配置，网络进程限定 30 秒，提示交互关闭。git-terminal.ts 将显式的终端操作交给系统终端，使用独立 argv 和 cwd，交互进程由用户持有。

标签推送使用完整的源/目标标签 refspec，并关闭 follow-tags；合并通过 Git index 的 unmerged 条目区分冲突和其他失败。概览 composable 把成功的 void/null IPC 回复映射为显式成功值，再进入 wrapAsync，保证异常哨兵与正常返回可区分，随后刷新状态或关闭操作弹窗。
