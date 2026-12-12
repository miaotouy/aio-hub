# 文档站维护与教程截图

文档站发布用户手册和精选开发文档。功能说明以当前源码和真实应用操作为依据，截图由 Agent 通过项目开发控制 CLI 准备和采集。

## 发布范围

发布清单位于 `docs/.vitepress/publication.ts`：

| 内容                       | 发布规则                                         |
| -------------------------- | ------------------------------------------------ |
| 站点首页                   | 发布 `docs/index.md`                             |
| 用户手册                   | 发布 `docs/user-guide/` 下的 Markdown 页面       |
| 开发文档                   | 仅发布 `developerPages` 逐篇列出的指南与架构文章 |
| 计划、设计稿和其他仓库文档 | 保留在仓库，供实施与维护时查阅                   |

页面排除规则在 VitePress 发现路由时生效，因此搜索索引、页面打包和站点路由都使用相同范围。公开文档引用范围外的 Markdown 或仓库源码时，链接自动指向 GitHub 中的原文件。

新增用户教程时，在对应工具目录中编写页面并补充导航。新增公开开发文档时，将路径加入发布清单，再添加侧边栏入口。新增、移动或删除文件后重新启动文档开发服务，使页面清单重新计算。

截图与配套资源放在 `docs/public/user-guide/<toolId>/`，正文通过 `/user-guide/<toolId>/<image>.png` 引用。原始截图、批量操作指令和本地调试数据保留在 `.dev-data/`。

## 功能说明更新

修改教程前，阅读目标组件、直接调用及工具注册信息，确认入口名称、实际能力和平台依赖。按使用任务组织说明：在哪里打开、需要准备什么、如何操作、结果如何继续使用、失败后可以采取什么动作。

功能发生变化时，同步更新相关教程、工具总览和必要的入口介绍。涉及布局、操作入口或多步交互时，结合真实截图说明；已有操作说明可以直接由 Agent 补图，沿用项目开发实例与数据隔离规则。

## 从 UI 与配置编译参考资料

运行 `bun run docs:manual`，会在 `.tmp/ui-manual/` 生成当前应用版本的功能目录。`bun run docs:build` 会先运行同一编译步骤。

| 产物                       | 内容                                                                         |
| -------------------------- | ---------------------------------------------------------------------------- |
| `catalog.json`             | 工具名称、真实路由、窗口范围、页内入口、关联文档、工具配置字段及动态条件标记 |
| `index.md`                 | 供向导按主题查阅的总入口                                                     |
| `tools/<toolId>.md`        | 各工具的页面与配置参考                                                       |
| `settings.md`              | 设置分组、页面说明与跳转地址                                                 |
| `operations/<toolId>.json` | 展平的操作节点，包含完整入口路径、继承条件、保存方式、字段和任务流程         |
| `operations/<toolId>.md`   | 按操作组织的完整参考，流程步骤可链接到具体节点                               |
| `operations/<toolId>.html` | 可离线打开的交互预览，支持工作区切换、搜索、展开操作树和按任务查阅           |

工具的可编译数据位于 `src/tools/<toolId>/<toolId>.definition.ts`。展示模块引用它，再补充图标、Vue 组件和交互逻辑。定义模块只依赖可在 Bun 构建环境读取的声明数据；Vue 组件、store、配置读取和宿主 API 放在展示或业务模块中。已有的静态工具表单通过同文件的 `settingsSchema` 导出，展示模块继续引用这份表单。

`manual` 补充当前元数据缺少的操作语义：

```typescript
manual: {
  documents: ["user-guide/tools/my-tool.md"],
  keywords: ["常用别名"],
  destinations: [
    {
      id: "preview",
      label: "预览",
      entry: "选择文件后，点击工具栏中的「预览」。",
      condition: "需要先选择一个支持的文件。",
      documents: ["user-guide/tools/my-tool.md#预览"],
    },
  ],
}
```

`documents` 使用相对 `docs/` 的源文件路径，可附章节锚点。编译器检查文件存在性，章节锚点随教程维护。详细操作沿用关联手册，元数据只补入口、前置条件和必要的导航信息。页面已经支持深链时，在 `location` 中提供 `path` 与字符串值的 `query`；弹窗与页内操作通过 `entry` 说明。渠道页签直接复用 `navigation.ts` 中供 UI 使用的页签与地址生成函数。设置分组、页面和地址生成函数集中在 `src/config/settings-navigation.ts`，`settings.ts` 负责关联实际组件。

设置项已有的 `label`、`hint`、`keywords`、静态选项、数值范围和表单默认值会自动进入参考资料。需要解释动态条件或生效时机时，在 `SettingItem.manual` 中补 `condition`、`effect` 和 `documents`。编译器将动态的 `visible`、`options` 与 `props` 标记为运行时信息，保持回调由实际界面上下文执行。表单默认值仅说明界面初始显示，执行默认值由领域服务定义。

当前编译范围覆盖桌面工具入口、设置页面和独立声明的工具配置表单。Vue 内部临时构造的表单可逐步提取其稳定说明到定义模块。生成资料已接入使用向导的随包 Skill，随应用构建重新生成；应用内导航工具和离线帮助部署沿各自功能安排。

### 模块完整操作 Map

当前已为渠道与模型、智能体大厅、技能管理、知识资料库、LLM 对话、媒体生成中心、文件交互工具和 AI 调用日志维护操作 Map。编译器按同目录的 `<toolId>.operation-map.ts` 自动发现可选 map，独立于应用展示模块读取。操作元数据与 UI 位于同一模块维护；渠道页签和地址、provider 专用字段、后处理规则、知识文档支持格式直接复用现有声明。下一批选题见 [aio-guide 覆盖盘点](../Plan/aio-guide-coverage.md)。

操作树使用稳定的 `id`，按 `workspace`、`group`、`dialog`、`action` 组织。`entry` 记录实际入口，`condition` 记录使用条件，`result` 说明操作结果，`persistence` 说明草稿、自动保存或显式确认的生效方式，`confirmation` 记录点击后是否需要确认。`inputs` 补充字段说明、条件、选项和范围。`sources` 指向对应 Vue 组件与直接业务调用。`workflows` 通过节点 ID 引用操作并补充任务步骤。

编译后的每个节点携带完整的 `entryPath`、`breadcrumb`、继承条件、最近一层保存方式和来源，向导检索到单个叶子节点时仍能解释从哪里进入、何时可用、怎样保存。工作区的真实 `location` 随节点继承；对话框和操作通过入口路径定位。编译时检查操作 ID、流程引用、页面路由及源码路径。

新增操作时按实际 UI 补声明；调整入口、条件或保存语义时同步修改 map。当前结构由人工核对源码后声明，编译器负责组合与输出。复杂控件按用户任务分组描述，动态选项复用声明或注明运行时来源。预览统计中的输入项按声明条目计算，共用编辑器在每个实际入口分别计入。组件内部新增按钮仍需维护者确认 map 覆盖情况。

### 渐进式阅读资料

`bun run docs:manual` 同时生成 `.tmp/ui-manual/manual/<toolId>/`：

```text
index.md             # 工作区、任务与专题导航
tasks/<taskId>.md     # 独立任务的步骤、入口、条件、保存与确认
topics/<operationId>.md  # 功能组或弹窗及其直接操作
references/<operationId>.md  # 对应专题中的输入字段、选项和范围
lookup.json          # 操作 ID → 文件及锚点
```

专题按操作树中的功能组和有子级的弹窗拆分。嵌套编辑器单独生成专题，上层通过链接继续查阅；工作区直属的零散按钮集中在同一专题。每个操作在专题或模块导航中有一个主位置，字段参考按所属专题聚合。任务页保留完整导航、条件、最近的保存规则和上层确认提示，可直接搜索正文后读取，再沿链接展开字段。

新模块的声明按功能放在各自 `manual/`，根 `.operation-map.ts` 负责组装与任务流程。共用 helper 位于 `src/shared/manual/builders.ts`。增加 Map 即可接入同一编译过程。

应用目录 `catalog.json` 使用 `schemaVersion: 2`，模块的 `manual.operations` 提供摘要与 `index`、`lookup`、`data` 文件路径。完整节点留在 `operations/<toolId>.json`；原有 Markdown 全集与离线 HTML 预览继续生成。编译器完成来源和引用校验后整体替换专用输出目录，撤下的旧生成文件随之清理。

`bun run docs:guide` 将渐进式 Markdown、`docs/user-guide/` 用户文档和当前配置类型与默认值打包为 `public/skills/aio-guide/`。入口模板位于 `scripts/docs/aio-guide/SKILL.md`，类型选取位于 `scripts/docs/guide-api.ts`；Vite 开发与构建入口自动执行生成。资料版本由应用版本及内容摘要组成，生成目录加入 Git 忽略，日常修改对应源码和用户文档。创建使用向导时通过现有内置技能安装入口准备手册并绑定，后续资料更新复用内置技能更新机制。

## 字符画排版

仓库提供字符画整理脚本，扫描项目中的 Markdown 文档，支持中文混排、ASCII 框线和 Unicode 矩形框线。文档站在解析代码块时运行相同算法，开发预览、构建页面和代码复制使用整理后的文本，源文件保持原样。

```powershell
# 预览项目中待整理的文档
bun run docs:format

# 将可识别的字符画写回文档
bun run docs:format -- --write

# 只整理指定文件或目录
bun run docs:format -- --write src/tools/weather/docs/Plan/weather-feature-plan.md
bun run docs:format -- --write docs/architecture

# 只检查；有待整理内容时返回退出码 1
bun run docs:format -- --check
```

`bun run format` 会在常规格式化之后自动整理项目文档中的字符画。扫描范围遵循 Git 工作区及忽略规则，涵盖 `docs/`、工具文档、移动端文档和项目其他 Markdown；独立插件仓库由各插件维护。

字符画放入空语言标记或 `text`、`txt`、`plain`、`plaintext`、`ascii`、`ascii-art`、`diagram` 代码块。脚本保留文字、符号、行序、换行格式和 Markdown 容器缩进，根据完整横框确定边界，再调整空格和框宽。边界缺失、连接线复杂或对应关系有歧义的代码块保留原样；批量脚本会提示文件及代码块位置，便于人工查看。实现入口位于 `scripts/docs/`。

显示宽度采用英文一格、汉字通常两格的字符列规则。查看结果时使用支持中英混排的等宽字体；遇到 `★`、Emoji 等字体回退字符时，实际字形宽度可能偏离字符格，可按文档语义选用字体覆盖的符号。

## 文档图标

页面使用 `<LIcon name="..." />` 引用 Lucide 图标或项目工具图标。图标名称以对应图标库的实际导出为准；新增名称时，在 `docs/.vitepress/theme/icons.ts` 中添加具名导入与注册项，供文档正文和顶部操作菜单共同使用。显式注册可让打包器移除其余图标，减少每次打开文档时加载的资源。

## Agent 自行准备截图

使用 [Agent 开发界面控制](./dev-control.md) 操作真实 Tauri 窗口：

1. 查看现有实例，选择合适的开发实例；需要新建时使用独立实例名启动。
2. 使用可公开的示例数据准备目标场景，通过现有 store、service 或开发适配器填充必要内容。
3. 导航到目标工具，实际完成教程中的操作，确认页面和结果加载完成。
4. 调整窗口尺寸与面板宽度，让关键控件和内容可见，然后保存截图。
5. 查看原图，再制作需要的标注并放入文档资源目录。

查看与截图的基本命令：

```powershell
bun scripts/dev-control/cli.ts instances
bun scripts/dev-control/cli.ts windows --instance docs-demo
bun scripts/dev-control/cli.ts navigate /web-distillery --instance docs-demo
bun scripts/dev-control/cli.ts observe --instance docs-demo
bun scripts/dev-control/cli.ts screenshot --instance docs-demo
```

需要启动专用实例时：

```powershell
bun run dev -- --agent --agent-instance docs-demo
```

具体控件定位、批量步骤、截图范围和遮罩参数见 [CLI 指南](./dev-control.md)。含私人内容的界面使用公开示例或遮罩后采集，检查最终图片中的可见文字。

## 引导叠加层与标注

Agent 可以自行给真实截图添加编号、箭头、描边、文字气泡和局部放大。按内容选择制作方式：

- **截图后标注**：在原始 PNG 上叠加 SVG 或图片标注层，导出适合文档展示的 PNG / WebP。适合编号、框选和放大细节。
- **临时页面叠加层**：通过开发控制的显式求值，在当前开发窗口添加只负责展示的引导层，再截图。引导元素使用独立根节点、固定定位和 `pointer-events: none`；完成后移除该节点及配套样式。

标注指向实际存在的控件，文字使用教程中的步骤名称。保留关键按钮文字、菜单和结果，避免遮挡读者要找的内容。涉及多步操作时，每张图围绕一个操作或一组紧密相关的操作制作。

原始截图保留在本地，文档资源目录保存最终展示图。后续界面变化时，重新采集真实状态并更新对应标注。

## 构建与预览

```powershell
bun run docs:build
bun run docs:preview
```

构建后打开修改过的页面，检查图片清晰度、标注位置、链接和窄屏布局。发布清单变化时，核对产物页面与搜索结果。推送到主分支后的部署行为以 `.github/workflows/deploy-docs.yml` 为准。
