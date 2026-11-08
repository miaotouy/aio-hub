# Skill Manager 架构

> 更新日期：2026-11-08。当前处于后台运行时重构阶段，整体进度见[施工计划](../../../docs/Plan/chat-agent-tool-runtime-backend-rebuild.md)。

## 1. 职责与当前接线

`skill-manager` 管理符合 [Agent Skills 规范](https://agentskills.io/llms.txt) 的本地技能、外部扫描目录、内置模板和集合包。Tauri 与 Electron 共用 Bun 后台的文件、包和脚本所有者，窗口负责列表、详情、编辑及人工操作。

当前接线分为两部分：

- **已交后台**：扫描与清单解析、资源读写、目录浏览、内置模板、ZIP／Git 包准备、单技能及集合包安装、重命名、卸载、脚本进程、取消与临时工作区回收。
- **继续交接**：`skillManagerStore` 的配置持久化与跨窗口投影、保存态启用策略、环境变量迁移，以及 `skill:system` 的动态激活方法、权限与 Agent 工具目录。旧 `SkillBridgeFactory`／`SkillManagerProxy` 保留为迁移来源；管理页刷新只更新读取投影。

技能与集合包继续使用既有文件布局，本批沿用原配置结构和安装内容。

## 2. 分层与入口

| 位置                                              | 职责                                             |
| ------------------------------------------------- | ------------------------------------------------ |
| `src/tools/skill-manager/`                        | 双栏工作区、安装弹窗、资源编辑器、配置及目录展示 |
| `src/services/backend-skills-client.ts`           | 将窗口管理操作映射到共享工具客户端               |
| `src/shared/runtime/skills.ts`                    | 管理方法目录、查询／任务分类和服务身份           |
| `src/backend/skills/management.ts`                | 装配管理服务、方法租约、任务及退出生命周期       |
| `src/background-runtime/skills/skill-manager.ts`  | 单进程操作队列、安装事务、包与子进程所有者       |
| `src/background-runtime/skills/skill-files.ts`    | 路径约束、frontmatter、资源索引和有界目录扫描    |
| `src/background-runtime/skills/skill-packages.ts` | 本地／ZIP／Git 包探测、下载解包和准备工作区      |
| `src/background-runtime/skills/skill-runtime.ts`  | 运行时探测、参数拆分及脚本执行                   |

`BackendServices` 注册管理服务。两端宿主只通过私有 `context.skills.builtinRoot` 能力提供打包模板目录；应用数据根沿用后台初始化时的宿主路径。生产代码已移除独立 Electron Skill 实例和 Rust Skill 命令实现。

### 2.1 工作区

- 左栏浏览技能及集合包，保留搜索、来源筛选、启用状态和安装入口。
- 右栏展示说明、资源、脚本与环境变量，空选择时仍保留完整工作区。
- `SkillService` 提供资源及模板操作，`SkillLoader` 提供扫描、包与安装操作；两者调用共享后台客户端。
- 刷新取得技能及集合包后一起更新投影。配置或目录读取失败时保留上次完整目录，报告错误；重试成功后再恢复就绪状态。

## 3. 查询与任务

管理服务 ID 为 `skill-manager`，当前管理方法面向工作台。Agent 能力随后续 `skill:system` 专项接入保存态策略与权限。

### 3.1 临时查询

以下方法通过 `tools.query` 读取：

- `get_all_skill_manifests`、`get_well_known_skill_paths`
- `read_skill_resource`、`list_skill_directory`
- `list_builtin_skills`、`get_builtin_skill_version`
- `preview_skill_manifest`、`detect_skill_package`、`get_installed_bundles`

资源正文直接返回窗口，查询结果保持临时用途。资源编辑所需的 `.env` 内容通过此入口读取。

### 3.2 持久任务

写入、安装、重置、重命名、卸载、包准备与清理、脚本执行通过 `tools.submit` 取得持久回执，由共享客户端观察结果。

- 同操作身份与输入重试取得原回执；窗口刷新后可重新读取任务状态。
- 输入内容和运行环境只参与执行，任务摘要关闭；领域资源文件继续保存实际内容。
- 已开始的写入与安装事务由后台完成。显式取消能停止排队中的操作，并向活动下载和脚本传递取消信号。
- 方法租约保留实际工作。取消回执可先结算，服务退出继续等待底层调用及进程树回收。
- 应用重启时，共享任务仓储将未完成任务标记为中断，并保留已完成任务的回执。

## 4. 数据与扫描

### 4.1 文件布局

| 路径                                       | 内容                             |
| ------------------------------------------ | -------------------------------- |
| `{应用数据根}/skills/<name>/`              | 用户安装技能及资源               |
| `{应用数据根}/skills/_bundles/<name>.json` | 集合包所有权记录                 |
| `{应用数据根}/skill-manager/config.json`   | 既有技能配置，配置所有者继续交接 |
| `{应用数据根}/work/skill-packages/`        | 后台签发的包准备工作区           |
| `{宿主资源目录}/skills/`                   | 只读内置模板                     |

外部目录只扫描显式启用的条目。文件遍历遵循嵌套 `.gitignore`，过滤依赖、版本控制和隐藏资源，限制深度、文件数量和总字节数。资源操作重新按当前保存态扫描解析技能身份。

### 4.2 清单与渐进披露

`SkillManifest` 保留 camelCase 数据契约，包含名称、摘要、完整指令、来源、资源索引及脚本索引。扫描通过 YAML frontmatter 解析清单。

Agent 的目标披露方式继续沿用：摘要进入 `activate_<name>` 方法描述，激活后返回完整指令及资源索引，再通过读取／目录／脚本工具按需消费资源。动态目录与授权生命周期列入后续接线，沿用既有 `skill:system` 方法身份。

## 5. 路径、安装与执行边界

### 5.1 资源与安装

- 应用内目标通过 `applicationPath` 解析真实祖先，资源按技能目录校验，拒绝路径逃逸与目录内重定向链接。
- 外部扫描根允许用户显式选择链接目录；其资源仍受所选真实根约束。
- ZIP 在安装前校验路径、链接类型、大小、数量及大小写碰撞。安装先暂存和校验，再切换完整目录及集合包记录；失败按事务备份恢复。
- 内置模板先复制到用户技能目录再编辑；集合包按所有权记录整体管理。
- 清理只回收后台签发的准备工作区。正常退出排空活动操作后回收未认领的工作区，本地安装来源与已安装技能继续保留。

### 5.2 脚本

脚本入口限定在技能的 `scripts/` 目录内，以技能根目录作为工作目录。按扩展名和显式运行时选择 JavaScript／TypeScript、Python、Shell 或 PowerShell 引擎，参数按字面值拆分。

脚本使用宿主账户权限。安装与运行前应确认来源；工作目录用于解析相对路径。默认超时 60 秒，显式超时范围为 1–1800 秒，输出总量有界。进程服务提供 Windows 隐藏启动、进程树终止及退出排空。Tauri Worker 继承运行时探测及 Windows 解释器所需的基础环境变量。

## 6. 验证入口

- `src/backend/skills/manager.test.ts`：共享扫描、资源、包、安装事务、路径安全、真实脚本及工作区回收。
- `src/backend/skills/management.test.ts`：管理服务的回执恢复、临时资源读取、任务存储隐私、调用边界、取消与物理排空。
- `src/tools/skill-manager/__tests__/skill-manager.refresh.test.ts`：目录刷新失败与成功重试的投影行为。
- 两端真实桌面使用隔离数据验证生产安装弹窗、资源编辑、脚本、刷新重连、取消与 ZIP 下载安装。
