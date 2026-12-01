# Skill Manager 架构

> 更新日期：2026-12-01。Skill 执行接入[共享 Bun 后台](../../backend/README.md#工具服务)。

技能清单、脚本、运行时与包安装的数据契约见 [`shared/skills/types.ts`](../../shared/skills/types.ts)。

## 1. 职责与当前接线

`skill-manager` 管理符合 [Agent Skills 规范](https://agentskills.io/llms.txt) 的本地技能、外部扫描目录、内置模板和集合包。Tauri 与 Electron 共用 Bun 后台的文件、包和脚本所有者，窗口负责列表、详情、编辑及人工操作。

当前运行所有者统一在共享后台：

- **已交后台**：扫描与清单解析、资源读写、目录浏览、内置模板、ZIP／Git 包准备、单技能及集合包安装、重命名、卸载、脚本进程、取消与临时工作区回收；配置读取、版本保存、兼容备份与跨窗口通知；安装领域联动、环境变量迁移及版本编辑、脚本保存态。
- **Agent 目录**：`skill:system` 的技能摘要和保存态绑定、资源／脚本授权共用管理服务的文件、配置及进程所有者。旧窗口工厂、代理和激活标记已移除，工作台刷新只更新读取投影。

技能与集合包继续使用既有文件布局，本批沿用原配置结构和安装内容。

## 2. 分层与入口

| 位置                                                 | 职责                                             |
| ---------------------------------------------------- | ------------------------------------------------ |
| `src/tools/skill-manager/`                           | 双栏工作区、安装弹窗、资源编辑器、配置及目录展示 |
| `src/services/backend-skills-client.ts`              | 将窗口管理操作映射到共享工具客户端               |
| `src/shared/runtime/skills.ts`                       | 管理方法目录、查询／任务分类和服务身份           |
| `src/backend/skills/settings.ts`                     | 配置仓储、兼容读取、版本保存、备份及保存回执     |
| `src/shared/runtime/skill-settings.ts`               | 配置类型、默认投影与保存契约                     |
| `src/backend/skills/agent-tool.ts`                   | Agent 动态方法、能力关联授权及持久任务接线       |
| `src/background-runtime/skills/skill-agent.ts`       | 激活指令、资源索引及后台宿主环境披露             |
| `src/backend/skills/management.ts`                   | 装配管理服务、方法租约、任务及退出生命周期       |
| `src/background-runtime/skills/skill-manager.ts`     | 单进程操作队列、安装事务、包与子进程所有者       |
| `src/background-runtime/skills/skill-files.ts`       | 路径约束、frontmatter、资源索引和有界目录扫描    |
| `src/background-runtime/skills/skill-packages.ts`    | 本地／ZIP／Git 包探测、下载解包和准备工作区      |
| `src/background-runtime/skills/skill-environment.ts` | 环境快照、dotenv 解析及无损序列化                |
| `src/background-runtime/skills/skill-runtime.ts`     | 技能脚本路径、字面参数及输出适配                 |
| `src/background-runtime/host/process-execution.ts`   | 共用的解释器解析、PATH 和一次性进程执行          |

`BackendServices` 通过 `createSkillTools` 注册管理和 Agent 服务；`skill:system` 声明对 `skill-manager` 的依赖，复用同一个所有者。两端宿主只通过私有 `context.skills.builtinRoot` 能力提供打包模板目录；应用数据根沿用后台初始化时的宿主路径。生产代码已移除独立 Electron Skill 实例和 Rust Skill 命令实现。

### 2.1 工作区

- 左栏浏览技能及集合包，保留搜索、来源筛选、启用状态和安装入口。
- 右栏展示说明、资源、脚本与环境变量，空选择时仍保留完整工作区。
- `SkillService` 提供资源及模板操作，`SkillLoader` 提供扫描、包与安装操作；两者调用共享后台客户端。
- 刷新取得技能及集合包后一起更新投影。配置或目录读取失败时保留上次完整目录，报告错误；重试成功后再恢复就绪状态。

## 3. 查询与任务

管理服务 ID 为 `skill-manager`，方法面向人工工作台。Agent 服务 ID 为 `skill:system`，提供 `skill_get`、`skill_read_file`、`skill_list_dir`、`skill_run_script` 及单独授权的 `skill_create`、`skill_update`。在智能体的「技能」页管理绑定；脚本执行还需要在工具调用页启用对应方法。

### 3.1 临时查询

以下方法通过 `tools.query` 读取：

- `get_skill_settings`：当前保存态配置与版本
- `get_all_skill_manifests`、`get_well_known_skill_paths`
- `read_skill_resource`、`list_skill_directory`、`read_skill_environment`
- `list_builtin_skills`、`get_builtin_skill_version`
- `preview_skill_manifest`、`detect_skill_package`、`get_installed_bundles`

资源正文和环境快照直接返回窗口，查询结果保持临时用途。

### 3.2 持久任务

配置保存、资源写入、环境变量迁移／保存／同步／重置、安装、重置、重命名、卸载、包准备与清理、脚本执行通过 `tools.submit` 取得持久回执，由共享客户端观察结果。

- 同操作身份与输入重试取得原回执；窗口刷新后可重新读取任务状态。
- 输入内容和运行环境只参与执行，任务摘要关闭；领域资源文件继续保存实际内容。
- 已开始的写入与安装事务由后台完成。显式取消能停止排队中的操作，并向活动下载和脚本传递取消信号。
- 方法租约保留实际工作。取消回执可先结算，服务退出继续等待底层调用及进程树回收。
- 应用重启时，共享任务仓储将未完成任务标记为中断，并保留已完成任务的回执。

## 4. 数据与扫描

### 4.1 文件布局

| 路径                                       | 内容                         |
| ------------------------------------------ | ---------------------------- |
| `{应用数据根}/skills/<name>/`              | 用户安装技能及资源           |
| `{应用数据根}/skills/_bundles/<name>.json` | 集合包所有权记录             |
| `{应用数据根}/skill-manager/config.json`   | 后台持有的技能配置与保存回执 |
| `{应用数据根}/work/skill-packages/`        | 后台签发的包准备工作区       |
| `{宿主资源目录}/skills/`                   | 只读内置模板                 |

外部目录只扫描显式启用的条目。文件遍历遵循嵌套 `.gitignore`，过滤依赖、版本控制和隐藏资源，限制深度、文件数量和总字节数。资源操作重新按当前保存态扫描解析技能身份。

### 4.2 配置所有权与编辑投影

- `SkillSettingsRepository` 沿用 `skill-manager/config.json`，补齐旧字段默认值与内置安装记录别名。首次保存先备份原始字节到同模块 `backups/`，保留未知根字段和原环境变量内容。
- 保存携带操作身份、期望版本和完整编辑投影。后台串行化、持有文件锁并原子替换；旧版本冲突保留原文件，同操作重试返回原保存版本。每次接受保存生成新版本，即使设置恢复原值也能识别期间发生的编辑。
- 配置读取属于临时查询，保存任务只返回版本。配置和环境变量内容保持领域用途，变更通知 `skill-settings://changed` 只携带失效信号。
- 窗口退出 ConfigManager 写入，仅维护可编辑投影。干净投影收到通知后重新读取；未保存编辑和未确认操作继续保留，保存失败时显示重试与重新加载入口。保存期间新增的本地编辑在当前回执确认后继续提交。
- 安装、重置、重命名、卸载与集合包变更由后台联动配置，同锁准备并与资源共同提交及回滚。内置记录、禁用状态和旧环境映射随领域身份更新；窗口只刷新读取投影。
- 环境迁移读取最新旧配置，仅在缺失 .env 时独占创建并清理旧映射。已有空文件仍为保存态。环境保存、同步与重置携带文件及示例内容版本，冲突保留编辑并提供重载。同步补缺项，重置保留自定义变量；显式保存清理旧映射。
- 环境解析与序列化归后台，写入前验证精确往返。外部技能通过目标旁临时文件跨盘原子发布，配置／资源文件提交期间保持可读。联合回滚依赖活进程，崩溃恢复日志继续交接。

### 4.3 清单与渐进披露

`SkillManifest` 保留 camelCase 数据契约，包含名称、摘要、完整指令、来源、资源索引及脚本索引。扫描通过 YAML frontmatter 解析清单。

当前 `skill_get` 返回已绑定技能的指令、实际目录绝对路径及公开资源索引。目录取自本次调用解析的 `manifest.basePath`；文件交互工具启用后，可用 `aio-file-operator.search_content` 在该目录搜索正文，再按返回的相对路径和行号调用 `read_file` 读取完整章节。文件工具独立沿用现有路径权限；`skill_read_file` 和 `skill_list_dir` 继续按技能公开索引提供读取和浏览。

Agent 通过技能列表取得已绑定技能的名称和摘要，再调用 `skill_get` 获取完整说明，通过读取／目录／脚本工具按需消费资源。目录读取在资源租约内按当前保存的总开关、技能／集合禁用项和显式外部目录生成；同一上下文装配持有发现时快照。执行前重新解析技能及保存态策略，审批等待或排队期间停用的技能会拒绝执行。脚本运行期间目录读取独立进行。同名技能以本地目录、外部路径配置顺序解析，禁用状态与实际调用保持同一身份。

技能资源／脚本方法检查当前 Agent 的显式技能绑定。移除某技能绑定后，技能方法也会拒绝访问该技能；审批策略和 Agent 版本沿用已接受任务的保存态快照。`skill_get` 返回的指令与结果归相应生成上下文，工作台只展示技能启用状态。

## 5. 路径、安装与执行边界

### 5.1 资源与安装

- 应用内目标通过 `applicationPath` 解析真实祖先，资源按技能目录校验，拒绝路径逃逸与目录内重定向链接。
- 外部扫描根允许用户显式选择链接目录；其资源仍受所选真实根约束。
- Agent 文件读取限定为 SKILL.md 及已扫描资源，目录浏览仅列出公开索引；隐藏文件、依赖目录及忽略项保持管理侧用途。脚本参数采用 scripts/ 下的相对路径，嵌套脚本保留完整路径。文本读取继续执行 UTF-8、二进制及大小检查。
- ZIP 在安装前校验路径、链接类型、大小、数量及大小写碰撞。安装先暂存和校验，再切换完整目录及集合包记录；失败按事务备份恢复。
- 内置模板先复制到用户技能目录再编辑；集合包按所有权记录整体管理。
- 清理只回收后台签发的准备工作区。正常退出排空活动操作后回收未认领的工作区，本地安装来源与已安装技能继续保留。

### 5.2 脚本

脚本入口限定在技能的 `scripts/` 目录内，以技能根目录作为工作目录。按扩展名和显式运行时选择 JavaScript／TypeScript、Python、Shell 或 PowerShell 引擎，参数按字面值拆分。

引擎配置与环境变量由后台读取保存态，窗口只提交技能、脚本、参数和执行选项；调用者覆盖运行环境会被拒绝。脚本使用宿主账户权限。安装与运行前应确认来源；工作目录用于解析相对路径。默认超时 60 秒，显式超时范围为 1–1800 秒，输出总量有界。进程服务提供 Windows 隐藏启动、进程树终止及退出排空。Tauri Worker 继承运行时探测及 Windows 解释器所需的基础环境变量。

## 6. 验证入口

- `src/backend/skills/manager.test.ts`：共享扫描、资源、包、安装事务、路径安全、真实脚本及工作区回收。
- `src/backend/skills/agent.test.ts`：保存态动态发现、程序集快照、能力关联授权、索引边界、审批复核、保存态脚本、取消排空及回执恢复。
- `src/backend/skills/domain.test.ts`：领域配置联动、联合回滚、环境迁移与独占竞争、无损往返、版本编辑及保存态脚本。
- `src/backend/skills/settings.test.ts`：旧数据读取与备份、版本冲突、保存回放、路径约束及退出排空。
- `src/tools/skill-manager/__tests__/skill-settings-state.test.ts`：未确认回执重试、保存期间编辑、跨窗口失效、冲突及迟到读取隔离。
- `src/backend/skills/management.test.ts`：管理服务的回执恢复、临时资源读取、任务存储隐私、调用边界、取消与物理排空。
- `src/tools/skill-manager/__tests__/skill-manager.refresh.test.ts`：目录刷新失败与成功重试的投影行为。
- 两端真实桌面使用隔离数据验证生产安装弹窗、资源编辑、脚本、刷新重连、取消与 ZIP 下载安装。

## 脚本引擎

技能工作台与 Agent 的 `skill:system.skill_run_script` 共用「进程与脚本」保存的 JS/TS、Python、Shell 和 PowerShell 引擎。后台按脚本扩展名选择引擎，将脚本路径和字面参数交给共用进程执行服务，工作目录为技能根目录。原有技能授权、取消、超时和 4 MiB 输出上限保留；技能自身的环境变量只注入本次进程。

启动时从旧 Skill 配置补齐未设置的共享引擎路径；旧字段仅供兼容迁移。技能管理的扫描设置提供「配置脚本引擎」入口。通用进程权限适用于 `process.run`、`process.run_js` 和 `process.shell`；技能 Agent 方法继续按已绑定技能和 `scripts/` 索引校验，等待审批结束后重新读取启用状态。
