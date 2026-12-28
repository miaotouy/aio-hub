# AGENTS.md - AIO Hub 智能体协作规范

> 本文件只记录全仓库稳定约束、高风险边界和文档入口。版本、脚本、依赖、目录细节与 API 用法以仓库当前文件和链接文档为准。

## 1. 工作边界

- 修改前读取目标文件和直接相关调用，确认当前实现、注册入口与相邻写法。
- 版本、依赖与脚本直接从根目录与移动端的 `package.json`、`tauri.conf.json`、相关 `Cargo.toml` 和实际源码中读取。
- 优先复用已有组件、composable、service、registry 和工具函数。改动保持聚焦且确保实现完整。
- 完整保留与当前任务无关的主人改动，修改范围仅聚焦于任务目标。
- 防御性设计围绕具体用户风险：先确认损失、现有边界与必要保证，再增加状态、日志或校验。用户原文件与应用专用暂存分开管理；临时资源优先使用明确所有者、任务占用和清理。
- 防御升级前写清具体故障场景、影响、发生条件、现有实现为何兜不住，以及新增机制的状态与维护成本；缺少明确风险或公开契约依据时，优先沿用轻量方案，或记录为后续候选，别把理论风险直接升级成必要实现。总之就是不要过度扩展防御，过度工程化。
- 长途施工在每次上下文压缩、阶段切换或开始清理时，重新阅读本文件和当前计划的范围、收口与已撤回事项，并把当前边界写回计划或交接摘要；不要只按旧对话记忆继续扩展防御。
- 新增跨重启状态、全文回读、逐块授权或通用恢复协议前，确认轻量方案无法满足已确定的公开契约。罕见环境增强单独安排，测试用例随产品契约取舍同步调整。
- 一次性补丁脚本、排查脚本、日志和中间产物统一放在系统临时目录或已忽略的 `.tmp/<任务名>/`；长期复用的脚本放入 `scripts/` 并维护正式入口。
- 虚拟机开发的机器专属配置（宿主/客体绝对路径、VMX、SSH 别名、账户和局域网地址）统一保存在已忽略的 `.agents/local/`，本机入口为 `.agents/local/vm-development.md`；Git 跟踪文件使用配置变量、占位符和通用步骤。
- AI开发时不主动读取可能包含对外连接的key、token等凭证文件，避免llm上下文被提取时泄漏。
- 仅在获得主人明确许可后创建 Git 提交。需要提交时遵循[贡献指南](docs/guide/contribution-guide.md)中的提交规范。

## 2. 任务与文档同步

- 主人基于 plan、architecture 或 spec 发起实施任务且未要求确认时，无实质性疑问直接开工。
- 实现与原文档存在偏差时，完成代码后同步修正文档或标记偏差，保持文档与代码一致。
- 遇到重大偏差或影响后续步骤的阻塞问题，写回原文档后告知主人；微小偏差可直接静默回写。
- 工具计划放在 `src/tools/{toolId}/docs/Plan/`，工具架构放在 `src/tools/{toolId}/ARCHITECTURE.md`；跨模块计划、架构和设计分别放在 `docs/Plan/`、`docs/architecture/`、`docs/design/`。
- 文档站按显式发布清单收录用户手册和精选开发文档；教程截图由 Agent 通过 Dev Control CLI 自行采集，可添加编号、箭头或临时引导叠加层，具体流程见[文档站维护与教程截图](docs/guide/docs-maintenance.md)。

## 3. 命令与验证

- 包管理器与脚本运行统一使用 Bun。
- 运行检查、测试、构建或开发服务前先读取对应 `package.json` 的 scripts，并优先使用已有脚本。
- 桌面 Rust 定向测试用 `bun run test:backend -- --lib <过滤词>`，自定义 Cargo 命令用 `bun run native:cargo -- <子命令及参数>`。Windows 下这些入口会查找 CMake、Ninja 并隔离生成器缓存。遇到 `MSB4175`、工具缺失或缓存冲突，先运行 `bun run doctor`（Android 用 `bun run doctor -- --android`），结合首条具体错误修复后重跑原命令。详见[环境排查](docs/guide/getting-started.md#编译环境排查)。
- 前端改动确认前除类型检查外同步运行 Vite 构建，以覆盖打包期导入、插件和 CSS 检查。
- 普通浏览器用于验证明确具有 mock 或 browser fallback 的纯前端场景；涉及 Tauri WebView、IPC、插件或真实窗口运行态的功能，在真实环境中进行验证。
- 排查当前正在运行的 Tauri / Electron dev 或日用安装版，优先使用 `bun run control -- instances` 发现目标，再用 `--pid <进程号>` 连接；dev 始终开启本机调试接管，安装版在“设置 → 高级与维护 → 日志与诊断”开启。连接、页面操作和现场导出见[CLI 接管指南](docs/guide/production-control.md)。
- Electron dev 自动按源码产物变化重启主进程或 Bun 后台。需要手动应用改动时，使用 `bun run electron:restart`；重启整个 Electron 使用 `bun run electron:restart -- host`，隔离实例追加 `--agent-instance <名称>`。原生扩展和启动器脚本改动需重新运行开发命令，见[Electron 开发指南](docs/guide/electron-development.md#调试与后端更新)。
- 需要独立数据实例、PNG 截图或批量页面指令时，使用 `--agent` 启动和 Dev Control CLI，见[开发界面控制指南](docs/guide/dev-control.md)。该 CLI 的实例列表仅覆盖 `--agent` 实例；列表为空时，继续用 `bun run control -- instances` 查找日常运行实例。
- `--agent` 隔离实例和截图超过 72 小时会自动清理。需要长期复现时，AI 在实例退出后把必要样例和截图单独保存到 `.dev-data/saved-instances/<任务名>/`，在交接中注明路径，避开凭证和无关个人数据。
- Windows 原生文件/目录选择、另存为和取消优先复用现有 helper，资源管理器文件操作先评估 Shell/UIA 定向方式；操作前阅读 [Windows UI Automation 说明](tests/windows-ui-automation/README.md)中的输入占用边界。通用桌面接管须有明确覆盖缺口。
- Tauri 单测、真实窗口 E2E、原生文件对话框和 Windows UI Automation 的边界与运行方式见[工具测试指南](docs/guide/tool-testing-guide.md)、[Tauri E2E 说明](tests/tauri-e2e/README.md)和[Windows UI Automation 说明](tests/windows-ui-automation/README.md)。
- 默认仅运行与当前改动相关的测试用例，保持执行高效。
- 新增和迁移测试时，先判断它能抓住哪个具体回归。断言面向用户行为或公开契约，允许内部实现重构。保存、重试、清理与跨库迁移的历史故障见[回归测试反例](docs/guide/regression-counterexamples.md)。
- 验收时也审查相关测试。假设功能已经坏了，现有用例还会全绿吗？重点看跳过的用例、被模拟掉的关键步骤和断言遗漏的结果。按风险选取反例验证，顺手合并重复场景、清理失去用途的测试。取舍见[工具测试指南](docs/guide/tool-testing-guide.md#review-tests)。
- UI 自动化承担可确定验证的交互状态、数据写入边界和关键可访问性契约。视觉质量、信息层级、响应式布局与交互体验在真实运行态中走查；展示性 UI 通过类型检查、生产构建和界面走查验收。

### 真实渠道测试与额度使用

- 主人已授权 AI 在 AIO Hub 开发、调试和验证时，直接使用主人在应用中配置的真实渠道、模型及相关服务。常规测试可消耗 API 额度，无需逐次询问。当前任务另有费用、次数或渠道限制时，按任务要求执行。
- 改动涉及模型协议、工具调用、Agent 行为与提示词、上下文压缩、缓存、记忆召回或媒体生成时，具备条件就主动实测到用户能拿到结果。按需进行多轮对话、多模型对照、完整派工与交付，发现问题后修复并复测。通用场景优先选经济型模型；兼容性、质量和实际体验用目标模型验证。
- 文本、Embedding、Rerank、常规搜索、图片生成与编辑、短音频等日常验证可直接执行。大规模批量生成、长视频、高价模型长时间连续调用、压力测试等显著超出日常开发规模的消耗，先向主人确认。
- 通过应用的渠道管理、后台服务或 Dev Control 发起请求，凭证由应用内部使用，禁止读取、复制或输出明文密钥。优先用独立会话、隔离数据和专门准备的测试材料。外发真实个人资料或执行发帖、发送邮件等对外操作前，另行确认。
- 额度耗尽、服务端持续报错、重复尝试没有进展或费用异常增长时，暂停对应测试并说明原因。交付时简述实测模型、场景、结果和发现的问题，有现成用量统计就附上；受阻时写明具体缺少的条件。

## 4. 工具、插件与专项模块

- 桌面端和移动端工具分别位于 `src/tools/` 与 `mobile/src/tools/`。桌面展示注册使用 `{toolId}.presentation.ts`，后台服务在 `src/backend/` 装配；移动端注册文件使用 `{toolId}.registry.ts`。新增或修改工具前阅读[添加新工具指南](docs/guide/adding-new-tool.md)和[工具注册指南](docs/guide/tool-registry-guide.md)。
- `plugins/` 下的插件是独立 Git 仓库，拥有独立版本和生命周期。修改插件时在对应插件仓库中操作，并遵循该仓库规范与 [`plugins/AGENTS.template.md`](plugins/AGENTS.template.md)。
- Native / Sidecar 插件的构建脚本将当前平台产物部署到稳定相对路径，manifest 统一引用该路径。验证时以运行 manifest 对应平台键指向的文件为准。
- 涉及 VCP 时，阅读 [`tool-calling` 架构](src/tools/tool-calling/ARCHITECTURE.md)与 [`vcp-connector` 架构](src/tools/vcp-connector/ARCHITECTURE.md)，以文档规范为唯一协议依据。
- 模型元数据规则在模型创建、导入、刷新或显式应用预设时固化写入模型对象。`media-generator` 运行时直接读取模型自身的 `mediaGenParams`。
- 模型候选选择、自动替换与回退统一归渠道管理；下游工具按显式绑定或配置的继承关系提交请求。虚拟渠道组合与现有下游回退的迁移顺序见 [实施方案](docs/Plan/llm-virtual-channel-investigation.md)。
- 移动端特有的文档入口、验证边界和实现约定见 [`mobile/AGENTS.md`](mobile/AGENTS.md)；处理 `mobile/**` 时先读取该局部指引。

## 5. 前端规范

- `@tauri-apps/*` 仅允许由 `src/platform/native/` 适配器导入；业务代码通过 `src/platform/` 门面或该目录下的适配入口调用。新增宿主能力先落到隔离层，并保持 `bun run check:platform-isolation` 通过。
- 模块使用 `createModuleLogger` 和 `createModuleErrorHandler`；在同一 `catch` 块中保持单一记录方式。`wrapAsync` / `wrapSync` 的调用方需妥善处理 `null`。详见[日志与错误处理指南](docs/guide/logging-error-handling.md)。
- 常规扁平持久化配置优先使用 `createConfigManager`；高频修改使用 `saveDebounced`。复杂索引、多文件关联、二进制和大文件存储使用领域专用方案。详见[配置管理指南](docs/guide/config-management.md)。
- 桌面端应用自身的持久化文件、缓存和临时工作目录统一通过 `src/utils/appPath.ts` 的 `getAppConfigDir()` 解析根目录；业务代码不得直接调用 Tauri 的 `appDataDir()`。系统路径展示、用户目录扫描等不属于应用持久化的场景可使用对应的平台路径 API。
- 主人提示使用平台封装：桌面端优先使用 `src/utils/customMessage.ts`，移动端使用 `mobile/src/utils/feedback.ts`。使用 `ElMessageBox` 时设置 `lockScroll: false`；`BaseDialog` 的属性契约见[通用组件说明](src/components/common/README.md)。
- 背景、边框、文字、模糊等视觉值使用项目主题变量。容器背景按用途使用 `--card-bg`、`--input-bg`、`--sidebar-bg`、`--container-bg`；图标底色、选中和悬停染色使用主题色与 `transparent` 混合。`--el-color-*-light-*` 是不透明色阶，直接用于装饰背景会盖住透明质感；仅引用主题变量仍需确认其透明度语义。毛玻璃使用 `backdrop-filter: blur(var(--ui-blur))`。新增背景在真实窗口检查深浅主题与低透明度外观。详见[主题系统架构](docs/architecture/theme-system-architecture.md)。
- 卡片和列表项悬停时保持位置、尺寸稳定，使用边框、背景或文字颜色反馈；避免上浮、缩放和外扩阴影，选中描边优先放在元素内部。
- 移动端以原生 Vue 结构、项目组件和 AIO Hub token 为主，Varlet 只作为可替换的底层原子组件库。详见[移动端 UI 开发指南](docs/guide/mobile-ui-development.md)。
- Tauri WebView 内部列表排序复用 `VueDraggableNext`，启用 `:force-fallback="true"` 并设置专用拖拽柄；跨容器浮层可配置 `:fallback-on-body="true"`。窗口原生文件拖放配置保持原样，实际拖动在真实 Tauri 窗口验证。详见[开发界面控制指南](docs/guide/dev-control.md#tauri-内部拖拽排序)。
- 使用 `DropZone` 时，默认通过内置“选择文件”按钮或拖放区域交互；整块区域需要点击时才配置 `click-zone`。内置按钮的原生点击与键盘交互保持独立可用。
- 界面按专业桌面软件交互设计：默认即展示完整工作区（工具栏、面板、编辑区、操作入口），仅内容区留白并用内联占位、禁用态或默认示例填充。禁止 web 式「先打开/上传才出现完整界面」的引导式空页面，空数据与未选择状态同样保留可操作的整体框架。

## 6. Rust、Tauri 与数据处理

- 返回前端的 Rust 结构体使用 `#[serde(rename_all = "camelCase")]`。
- 新增 Tauri command 后，在对应端 `src-tauri/src/lib.rs` 的 `tauri::generate_handler![]` 中注册。
- Rust 模块优先使用 `commands.rs` 等文件模块命名风格。
- 解码 base64 data URL 时使用 `atob()` 与 `Uint8Array` 等纯 JavaScript 方式，以适配 Tauri CSP 策略。

## 7. 版本与发布

- 版本文件、tag 规则和发布流程以当前 workflow 与[应用内更新发布说明](docs/guide/release-updater.md)为准。
- 桌面应用版本以根 `package.json` 为唯一来源，移动应用版本以 `mobile/package.json` 为唯一来源；两端 `tauri.conf.json` 通过路径读取对应 `package.json`。
- `src-tauri` 中的 Cargo package 使用固定内部版本，仅在桌面与移动端对应 `package.json` 中维护发布版本。
- 使用 `bun run version:set -- <desktop|mobile> <version>` 修改应用版本，发版前运行 `bun run version:check`。桌面发布 tag 使用 `v<version>`，移动端使用 `mv<version>`，iOS 测试构建使用 `miv<version>`。
