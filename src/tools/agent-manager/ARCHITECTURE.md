# Agent Manager（智能体大厅）：架构与数据契约

> 桌面实现：[角色仓储与后台任务](../../backend/agents/) · [服务装配](../../backend/services.ts) · [主聊天生成](../../backend/chat/generation-runtime.ts) · [子 Agent 调度](../../backend/sub-agents/runtime.ts)

> 相关架构：[模型参数系统](../llm-chat/docs/architecture/model-parameter-system.md) | [工具审批仲裁](../../../docs/architecture/tool-approval-arbitration.md)
> 组件明细：[components/README.md](./components/README.md)

---

## 1. 模块定位与边界

大厅和聊天侧栏共用一份角色配置。改角色名称时，编辑器持有草稿，`useAgentStore` 经 [storage 客户端](./composables/storage/useAgentStorage.ts) 提交字段改动；Bun 的 [AgentRepository](../../backend/agents/repository.ts) 校验保存版本、写入配置并通知窗口重读。主聊天和子 Agent 在后台读取已保存的角色。关闭大厅不会切断这条执行路径。

大厅的「新建智能体」进入「模板库」，与聊天侧栏「添加智能体」共用 [AgentTemplateLibrary](./components/management/AgentTemplateLibrary.vue)。浏览只读随包模板，点击「使用此模板」后才准备技能和资料。两端用 `presetEditorData` 生成独立草稿，保存后导入私有资产。大厅的「从空白创建」直接使用编辑器默认值。

[AgentManager](./AgentManager.vue) 常驻一套顶栏，分别保存「我的智能体」和「模板库」的搜索词与分类。两页共享筛选列宽和主操作位置，正文独立滚动。[大厅选项](./components/lobby/AgentLobbyOptions.vue) 在窄窗收进更多菜单。大厅通过 `externalToolbar` 接管模板库工具栏，读取模板分类和准备状态；聊天侧栏的 [CreateAgentDialog](./components/management/CreateAgentDialog.vue) 使用模板库自带的筛选和空白创建入口。

大厅卡片和聊天列表共用智能体操作菜单。大厅顶部的「导入 / 导出」与聊天侧栏底部的「更多」提供相同的导入、批量导出和世界书库入口。[AgentTransferMenu](./components/management/AgentTransferMenu.vue) 通过 `useFileDrop` 接收大厅两个页签和聊天智能体侧栏的文件拖放，与文件选择共用格式和导入预检。

「我的智能体」由 [AgentLobby](./components/lobby/AgentLobby.vue) 展示。[大厅投影](./utils/agentLobby.ts) 读取 `agentStore.sortedAgents` 的摘要，按固定顺序、个人组顺序、未分组依次排布。每个角色按 ID 展示一次，固定期间仍保留组归属。组内可选最近使用或名称排序。搜索名称、显示名、描述、版本，或按分类筛选时，结果跨组平铺；清空筛选恢复原折叠状态。开聊、编辑、模板对照与更多操作各有独立按钮。

[本机大厅偏好](./composables/useAgentLobbyPreferences.ts) 通过 `createConfigManager` 写入应用数据目录下的 `agent-manager/lobby.json`，记录布局、排序、固定 ID、个人组和折叠状态。移动、固定和分组只修改这份偏好，聊天侧栏沿用自己的排序。共享管理菜单成功删除角色后清理其引用，加载或刷新时暂缺的 ID 继续保留。搜索词和分类保存在当前页面。

「日常」和「列表」共用 [AgentLobbyItem](./components/lobby/AgentLobbyItem.vue)，通过 [大厅样式](./components/lobby/agentLobby.css) 的 `data-skin="hall|desk"` 和容器宽度切换排版。工具栏和固定展架用 `--container-bg`，普通组和横幅用 `--card-bg`，底色、壁纸取色和不透明度由[主题系统](../../../docs/architecture/theme-system-architecture.md)统一计算。

| 要改什么                                 | 从哪里入手                                                                                                                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 大厅、编辑页、分类、从角色开聊           | [页面注册](./agent-manager.presentation.ts)、[大厅](./AgentManager.vue)与 [Pinia 编辑状态](./stores/agentStore.ts)                                                                                     |
| 角色字段、默认值与读写契约               | [共享角色定义](../../shared/agents/types.ts)、[仓储 RPC](../../shared/runtime/agents.ts)；两个桌面宿主使用同一份后台实现                                                                               |
| 复制角色、导入或升级角色卡、导出角色包   | 窗口预检文件、收集选项；后台 [复制](../../backend/agents/copies.ts)、[导入](../../backend/agents/imports.ts)、[导出](../../backend/agents/exports.ts) 各自负责执行并返回任务结果                       |
| 上传私有资源、释出预设资产、生成资源描述 | [私有资源](../../backend/agents/private-assets.ts)、[内置资产](../../backend/agents/preset-assets.ts)、[资产描述](../../backend/agents/asset-descriptions.ts)；资产选择和预览保留在窗口                |
| 聊天时使用角色                           | [主聊](../../backend/chat/generation-runtime.ts)使用保存态配置生成回复；[子 Agent](../../backend/sub-agents/runtime.ts)负责派单与投递。模型可调用的方法以[后台服务装配](../../backend/services.ts)为准 |

## 2. 分层结构

```
AgentManager.vue            主页面：列表、搜索、分类过滤、一键开聊
├── stores/agentStore.ts    Pinia（llmChatAgent）：编辑投影、草稿与任务提交
│   ├── services/*          导入预检、后台任务客户端、旧窗口管理方法
│   └── composables/storage/useAgentStorage.ts   Bun 仓储命令客户端
└── components/
    ├── lobby/              我的智能体：筛选、分组、条目与整理界面
    ├── management/         生命周期对话框（创建/编辑/升级/迷你列表）
    ├── agent-editor/       核心编辑器：agentEditConfig.ts 工作区与分区表 + sections/
    ├── parameters/         模型参数与上下文参数编辑器
    ├── assets/             资产管理器与预设消息编辑
    ├── editors/            专项编辑器（预设消息、Recall 占位符、模型匹配）
    └── selectors/          快速切换、变量、宏选择器
```

职责边界：

- **Store**（[agentStore.ts](./stores/agentStore.ts)）：内存状态 `agents: ChatAgent[]`、按需加载详情（`loadAgentDetails` 以 `parameters !== undefined` 判定详情已加载）、创建时黑名单展开可选字段并补齐默认配置块（`subAgentConfig`、`toolCallConfig`、`recallConfig`、`extensionConfig` 等）。创建／更新时剥离遗留字段 `knowledgeBaseConfig` / `knowledgeConfig` / `knowledgeSettings` 并归一 `knowledgeAccess`。
- **Services**：无状态纯函数为主，导入导出经 Store 入口（`exportAgents` / `preflightImportAgents` / `confirmImportAgents`）调用。
- **Storage 客户端**（[useAgentStorage.ts](./composables/storage/useAgentStorage.ts)）：调用 `agents.*`，携带草稿自身版本和操作标识。**权威仓储**在 `src/backend/agents/repository.ts`，由 Bun 执行校验、迁移、并发写入与原子提交；宿主选择存储根。

## 3. 持久化

### 3.1 物理布局

```
{appConfigDir}/agent-manager/
├── state/usage.json               # 按角色 ID 记录最近使用时间
├── repository/{agentId}.json       # 最近一次有效配置、版本、删除标记与操作回执
├── repository-backups/{agentId}/…  # 迁移原文与外部配置备份
├── agents-index.json              # 历史索引，仅供首次迁移读取
└── agents/{agentId}/
    ├── agent.json                 # 用户直接编辑的角色配置与资产清单
    ├── avatar-*.png
    └── assets/…
```

每个权威实体单文件原子替换，版本、配置与操作回执一起提交。列表从权威实体构建；历史索引保留在原位置。`repositoryRevision` 仅附在编辑快照上，落盘正文和导出文件会剥离该字段。

选择智能体时，`agents.markUsed` 只更新 `state/usage.json`。大厅、聊天侧栏、编辑器切换列表和搜索共用这份排序记录，旧配置里的 `lastUsedAt` 作为首次选择前的回退。最近使用记录独立于配置版本和编辑草稿。

### 3.2 写入契约

- **局部保存**：窗口从已保存快照生成 `agents.patch`，只提交改动字段及关联字段的原值和新值。后台在同一写队列里读取最新配置，合并后校验并返回完整结果。创建、整包导入、显式覆盖和缺少对应编辑基线的写入沿用 `agents.save` 的版本比较；创建使用空预期版本。
- **冲突处理**：[共享合并规则](../../shared/agents/config-merge.ts) 同时服务后台、窗口投影和角色编辑器。参数和工具开关按键、资产按 `entryId`、预设按消息 ID 合并，保留独立的增删改。模型和渠道联动；预设树、单选组与资源分组结构变化时按关联组核对。写入期间的新修改会重新叠加到回执上。
- **保存回执**：后台通信中断且宿主标记可重试时，客户端用原操作标识、原版本和原快照重试一次。收到回执后才推进草稿版本；版本冲突仍交给用户合并。
- **完整性**：后台要求名称、模型绑定、创建时间及核心详情完整；序列化时移除默认压缩提示词，并归一自身头像路径。
- **事务**：Bun 后台按数据根串行排队；原子替换权威实体是接受边界。配置投影同步失败时权威数据继续可读，后续读取或保存会重试；列表返回待处理问题。
- **外部编辑**：用户直接编辑 `agents/{id}/agent.json`。后台监听角色文件和仓储版本变化，按角色合并短时间内的连续事件；读取、列表和局部保存也会核对文件，覆盖应用关闭期间的改动。名称、描述、预设、开场白、模型参数和已有资产说明等改动自动生效。可自动接纳的范围见[文件修改规则](../../backend/agents/file-edits.ts)。资产清单与角色正文继续共用同一份可编辑文件，兼容已有角色和外部脚本。
- **刷新与恢复**：文件与保存内容一致时直接返回最新快照。应用显式导入时检查版本，工具权限、素材库授权等改动需要确认；确认时再次核对版本和文件内容。文件解析失败时沿用最近一次有效配置，保留待修复的文件；手动刷新遇到文件缺失会返回 `missing`。仓储文件还负责恢复中断的发布、识别删除标记和重放保存回执。文件排版或键顺序变化由[文件比对逻辑](../../backend/storage/json-projection.ts)处理。
- **删除**：原子保存删除标记并从列表隐藏；配置、资产和备份保留在本地。重启迁移识别删除标记，避免从历史文件恢复已删除实体。恢复入口和历史清理随后续任务中心完善。
- **复制**：窗口向用户专用持久任务 `agent-copies.copy` 提交源 Agent 标识与预期保存版本。后台读取完整保存态，生成新身份及唯一显示名称，独立复制整个私有目录并等待仓储保存回执，窗口只在完成后加载新实体；源窗口草稿保持原样。名称沿用源值供宏引用，显示名称追加“副本”及序号，创建时间更新、使用时间重置。

普通单体保存、预设保存、显式编辑、删除与外部配置刷新共用当前窗口的 Agent 写队列。队列仅在自己的保存回执成功后更新草稿版本。[角色设置](./components/management/EditAgentDialog.vue)在关闭或切换角色时统一提交，未改动或完全撤销时跳过写入。保存失败保留当前表单。聊天侧栏独立预设编辑仍核对消息版本并合并独立字段修改。

[角色编辑历史](./components/management/useAgentEditorHistory.ts)按当前角色维护改动前后的字段。子窗口保存将一次编辑合入草稿，取消只放弃本次输入。资产管理和外层设置共用撤销、重做及文件待办；外部建组、收图与本地其他字段的编辑独立合入，重新加载或切换角色时重置历史。详见[局部取消与统一撤销](./docs/Plan/agent-settings-undo.md)。

预设组选择由 `utils/presetGroupSelection.ts` 维护；界面和 Store 共用同一份选择规则。

[预设消息的条件角色与本轮指令](../../../docs/Plan/preset-message-native-delivery.md)由整条消息持有。`roleSwitchMatch` 复用模型与渠道匹配规则，在组选择、过滤与工具条件通过后，按本次组装绑定切换 User / System。组合正文保持一条，片段贡献随消息进入请求快照。`turnScopedSystem` 覆盖来源默认值；最终的角色、位置、媒体和物理协议共同决定投递形式。

### 3.3 加载和搜索

`loadAgentsState` 从 Bun 获取完整 Agent 快照、实体计数和问题列表。存在暂不可读的历史实体时保留其计数，避免误建默认 Agent；读取异常保留当前内存状态。Tauri 和 Electron 共用 Bun 保存态搜索，读取权威实体并识别删除标记；历史文件沿仓储初始化的一次性迁移接纳。

当前 Pinia 持有编辑投影、文件解析预检和用户选择，普通导入／升级与导出提交后台任务。后台原子提交后发出 `agents-changed`，Electron／Tauri 转发 `agents://changed`，Worker 就绪后也发出失效通知。归档恢复、回执重放或恢复失败均在释放仓储准入后通知，窗口收到通知时可以读取权威快照。

Store 按 Pinia 实例持有订阅和脱离响应式对象的保存基线；订阅建立后立即补读，释放 Store 时撤销监听。读取合并期间的失效通知，等待本窗口已受理写入，丢弃与新写入竞态的旧快照。自动及后续普通加载替换干净投影、接纳新实体并移除已删除的干净投影；可合并的草稿跟随新版本，冲突草稿保留内容与原保存版本，并提示保存内容已更新或删除。不完整快照保留缺失实体和已有冲突状态，远端清空列表沿空列表投影。

正式编辑器持有独立表单和打开时的版本／投影代次；相同或更低版本的归档恢复也能识别变化。保存或切换时，用打开时的快照合并彼此独立的字段。模型与渠道、预设树与分组等关联字段一起处理。有分歧时展示两列差异，用户可选择重新加载或保留自己的修改。`agents.previewFile` 预览外部文件，确认后 `refreshFile` 核对文件指纹与版本。已删除对象确认后关闭编辑。工具调用权限由 Bun 从已保存 Agent 解析，接收时冻结绑定、审批、预设和知识库范围；聊天按后台当前已保存权限准入，显式固定版本的调用识别旧投影。普通私有资产上传、读取、删除及导入包资产恢复已由 Bun 独占；预设资产本地化接入后台保存态任务；其余窗口编排继续按整体后台重构计划推进。

## 4. 导入导出

字段归属与旧包案例见[智能体数据结构复审](../../../docs/design/agent-exchange-data-model.md)。本机角色、可分享字段、包内资源和用户的导入选择各自维护。仓储、外部编辑投影和交换文件沿用原来的格式。

### 新增字段与模块

- 为 `ChatAgent` 增加顶层字段时，在 [agentFields](../../shared/agents/exchange-policy.ts) 中选择归属，类型检查会提示漏项。`local` 只用于本机；`upgrade` 在深度合并时按字段采用有值的输入；预设、开局和资产等关联字段由 [mergeAgentUpgrade](../../backend/agents/import-config.ts) 成组处理。其他可携带字段在新建和完全替换时随配置生效，深度合并保留目标值。
- 功能模块沿用 [AgentModuleContribution](../../shared/agents/module-contributions.ts)。`exchange.fields` 声明模块顶层的 `portable`（携带）、`local`（保留本机值）和 `resource`（私有文件路径）。模块自行校验内部 JSON；声明为 `portable` 的对象整块携带。`defaults` 只在导入该模块时补齐，`merge: "patch"` 沿用目标未提供的键，默认替换模块的可携带部分。未声明交换规则的命名空间按原有 JSON 保留。已注册的示例见 [VCP](../../shared/vcp/agent-contribution.ts)。
- `resource` 路径和核心资产共用 [agentResourceReferences](../../shared/agents/resource-references.ts)，供打包、恢复、复制和内置资源本地化使用。素材地址、预设附件和消息历史的归属规则见[角色素材命名空间](./docs/Plan/agent-asset-namespaces.md)。


### 4.1 导出（后台 AgentExports）

窗口侧 `agentExportService` 负责原生路径选择、所选预览图输入及任务观察，向后台提交 Agent 标识与预期保存版本。`agent-exports.export` 是用户专用持久任务，后台读取保存态配置与世界书快照，持有私有资源读取、打包、目标写入与收尾。旧版本选择返回可操作错误；受理回执丢失时按原操作标识查回任务。

复制配置与文件导出共用 `portableAgent`，统一挑选可分享字段、清理预设缓存和本机绑定。剪贴板只携带配置，省略历史头像列表；迁移头像历史时使用带资源的 ZIP 或 PNG。

默认导出 `AIO_Agent_Package`，当前 `packageFormatVersion: 1`，`requiredFeatures` 包含 `ordered-message-content-v1`。每份角色配置使用 `agentSchemaVersion: 5`，`agentVersion` 保留作者填写的字符串。桌面和移动端共用[角色结构迁移](../../shared/agents/agent-schema.ts)和[包头校验](../../shared/agents/exchange-format.ts)。旧包 `AIO_Agent_Ordered_Export` v1 和 `AIO_Agent_Export` v1/v2 仍可直接读取；旧角色的 `version` 只在迁移入口读取。

勾选「兼容旧版桌面端」后导出 `AIO_Agent_Export`，普通预设使用文件版本 1，含组合预设时使用文件版本 2。两种格式都通过 `agents[]` 承载角色，组合正文自身使用结构版本 1。JSON 与 YAML 保留正文空白、组合结构和扩展配置，剥离本地标识、仓储版本、Profile 和使用时间，清理预设消息中的 `lastCalcHash` 与 `contentTokens`。

| 类型          | 行为                                                                     |
| ------------- | ------------------------------------------------------------------------ |
| `zip`（默认） | 打包为 `{baseName}.agent.zip`，保留现有配置与资产布局                    |
| `folder`      | 在所选父目录创建带时间戳的完整导出目录；同名目录已有内容时提示重新选择   |
| `file`        | 单个配置文件；批量时在所选目录分别发布配置，支持 `separateFolders`       |
| `png`         | 以 `aiob` tEXt 元数据保存 Base64 编码的 `AIO_Agent_Bundle`，内部仍为 ZIP |

- **字段与本机依赖**：`portableAgent` 按字段表构造输出。用户档案、快捷操作组、渠道、思绪集合和知识库授权由目标设备绑定；导出窗口列出受影响的本机依赖。已保存的旧包字段与编辑器临时字段留在原存档，分享时按本次选项重新取值。
- **资产范围**：按 `assets[].path/thumbnailPath`、头像、头像历史及分组图标读取明确的私有文件引用；描述和预设正文保持原样。历史头像沿用当前头像的路径解析规则。导出包跳过本机缺失的历史头像和指向其他智能体的私有历史引用，原配置保留全部记录。当前头像、分组图标、素材或缩略图缺失时导出失败。路径检查覆盖越界、链接与读取期间的身份／版本变化。头像位于 Agent 根目录，其余资源位于 `assets/`；多 Agent 的资产使用独立目录。网络、内置静态资源等外部图标引用保留。
- **资源名称**：输出时去掉素材路径外层重复的 `assets/import-批次/` 包装，重名文件加序号并回填引用。根头像 `avatar.png` 与普通素材 `assets/avatar.png` 是两个成员。历史头像选择器仅删除本角色根目录实际列出的图片；失效、跨角色和嵌套资源只移除记录。
- **世界书**：包内书使用临时编号。启用世界书时从后台 WorldbooksRepository 单事务读取绑定内容，支持内嵌 `bundledWorldbooks[].content` 或独立 `worldbooks/{name}.{format}` 文件。Agent、世界书和输出文件名按跨平台大小写及规范化规则处理重名，遇到文件与目录冲突时返回明确错误。
- **PNG 预览**：私有头像由后台读取，自定义文件与页面 URL 作为有界临时输入传入。JPEG／WebP 经后台原生编解码器转换为 PNG；PNG 检查分块边界与校验，替换已有 `aiob` 元数据后写入新包。
- **发布**：目标位于应用数据目录外，生成文件与完整目录在同目录暂存后发布。覆盖前复核目标版本，使用新文件默认权限；批量配置逐文件发布，后续失败保留已完成路径。取消与失败清理本次暂存。
- **容量**：每批最多 64 个 Agent、4096 个输出文件。ZIP 和文件夹按桌面导入的资源上限计量，去重后的资产按原始大小合计最多 256 MiB。配置与世界书另计，单文件最多 32 MiB，合计最多 64 MiB。PNG 内嵌包的资产、配置与世界书共用单文件 32 MiB、合计 64 MiB 的额度，预览图最多 16 MiB、3200 万像素。
- **生命周期**：同时最多执行 2 批。关闭或刷新窗口后，已受理的任务继续执行，结果保存输出路径。显式取消沿工具任务取消并排空。任务请求摘要关闭，预览正文只留在当前执行作用域。ZIP 在读取并校验资产后分块压缩写入暂存文件，进度按整数百分比投影。
- **导出反馈**：提交后的常驻提示直接显示后台进度，完成后显示数量与保存位置；失败或取消时关闭进度提示并显示结果。后台任务页继续保留任务记录。

### 4.2 导入与升级（后台 AgentImports）

桌面 ZIP、PNG 内包与升级目录共用 [配置枚举和相对路径规则](../../shared/agents/package-paths.ts)。默认批量布局用配置文件名定位同名资源目录，独立目录布局相对配置所在目录查找，世界书按配置引用解析。先按用户选文件及包成员顺序构建 `AgentBundleEntry`，再用独立临时键投影给预检窗口。升级窗口有多个候选时需明确选中一个来源。普通更新显式传入目标 ID 和版本。

读取包时拆出 `bundledWorldbooks`，各角色按选择提交书的内容；导入后台剥离源端世界书 ID 和包字段。新建、更新、替换使用本机返回的绑定，深度合并保留目标原有绑定并追加去重。预设消息、分组、来源与展示数量同时更新；整组省略时保留原值。开局列表与默认开局同步更新。预检阶段生成待保存快照，发布阶段只回填资源路径和世界书绑定。

1. **预检** `preflightImportAgents` / `preflightParsedAgentImportBundle` 解析输入并产出 `AgentImportPreflightResult`，包括显示名冲突自动编号、模型匹配、世界书查重、来源元信息与模型推荐。显示名避让在副本上完成。窗口为每个角色维护内存草稿，允许调整显示名称、本机用户档案、默认开局、工具开关和审批模式，保留角色名与宏。重置仅还原当前角色（含模型和世界书），取消丢弃整批。
   - 预检、弹窗和批量选择共用[聊天模型候选](./utils/agentImportModels.ts)，从启用渠道中排除 Embedding、Rerank 和裁决模型。优先采用有效的渠道与模型推荐，普通匹配先查完整 ID，再解析可识别的旧渠道前缀。VCP 推荐先在同主机的所有可用渠道查找原模型。
   - 初次匹配失败时列入 `unmatchedModels`，有候选时预选首个可用模型。继承调用方的空绑定保持为空。渠道或模型能力变化时保留草稿，只要求失去有效绑定的角色重选。
2. **提交** `confirmImportAgents` → `commitImportAgents`：窗口捕获所选模型／名称、目标保存版本及包内容，经 `agentImportClient` 一次写入专用暂存目录后按路径提交用户专用持久任务 `agent-imports.import`。最终草稿带有 `toolCallConfig.approveAll: true` 时，预检列出受影响的智能体及跳过人工、AI 审批及进程逐次确认的影响，保留底层禁止规则，列表标为需确认；提交按钮显示「确认导入并保留审批模式」，确认后写入草稿所选设置。

后台先校验整批配置、目标版本和世界书，执行共享配置迁移、分类映射与预设整理。每个智能体依次恢复显式资源引用、原子解析世界书重名及同内容复用，最后等待 `AgentRepository.save` 回执。普通更新保留目标标识、创建时间与名称；升级合并保留当前名称、头像与模型绑定，替换采用导入配置及默认值并延续目标标识和使用时间，缺失或空白的模型字段沿用当前值；继承调用方模型的子智能体保留其空绑定语义。导入预校验与最终保存遵循同一模型策略。目标保存版本或外部 `agent.json` 已变化时保留当前实体。

资源恢复复用 `AgentPrivateAssets` 的暂存路径交付、发布日志与新 `assets/import-<批次>/` 目录，原值校验补丁只应用于后台快照。更新、深度合并和完全替换时，随包文件写入新批次。预检先按名称和原始文件名找同类型的本地条目；改名时可按两侧唯一的原始文件名匹配。文件大小相同再核对实际内容，一致时沿用目标设备的 `entryId`，随后按最终身份重映射包内引用。仅有资产引用时，后台按 ID、原始文件名和类型匹配目标智能体的已保存资产，核实本地文件后沿用原图或音视频及其缩略图路径，分组和描述采用新配置。旧配置误带其他实例的导入批次目录时，后台也会检查去掉批次前缀后的本地路径。

普通更新和完全替换单独处理头像。配置只给出文件名或 `assets/文件名` 且对应文件缺失时，优先沿用目标角色已有的同名头像；再从该角色的 `assets/`、导入批次根目录及批次内的 `assets/` 查找唯一同名文件。多个候选时保留传入引用。随包提供的头像优先。

世界书命名、同名同正文复用和创建在后台同一事务内完成，编辑与导入回执分别在世界书数据库保留最近 64 条，下一次接受写入时裁剪存量，近期同身份重试复用回执；酒馆内嵌内容执行宏转换，原生随包内容保留原文。

窗口等待持久任务完成后刷新 Agent／世界书投影；关闭或刷新释放观察，受理后的整批执行继续。任务保存已完成、失败和待处理项，失败项记录已发布目录及新建世界书标识。资源、世界书和 Agent 保存分属独立存储，后续保存失败或取消时保留已完成副作用并在详情说明；文件发布现场沿统一恢复入口处理。每批最多 128 个 Agent、16 MiB 请求、256 MiB 资源，单 Agent 最多 4096 个资源与 512 本世界书，同时最多执行 2 批；任务摘要关闭。

支持的输入来源（`source: "aio" | "silly-tavern" | "vcp-chat"`）：

- **AIO 包**：`.agent.zip` / `.agent.json` / `.agent.yaml` / 内嵌 `aiob` 数据的 `.agent.png`（`parsePngMetadata` 读取后解压）；
- **SillyTavern 角色卡**：`isCharacterCard` / `parseCharacterCard`（含卡内嵌世界书）；
- **VCP Chat 配置**：[vcpChatAgentImportService.ts](./services/vcpChatAgentImportService.ts) 扫描 VCP 智能体目录，转换系统提示词（original/preset/modular 三模式）、参数、stripRegexes，并按 VCP 主机同源优先给出模型推荐（`vcp-host` / `exact-model` / `fallback`）。

原生导入通过 `importPresetMessage` 校验和迁移正文结构，保留普通正文、公共片段和全部备选中的原始文本。酒馆宏转换在酒馆角色卡与预设解析入口执行。

旧窗口注册器还保留 YAML/JSON 文本导入实现；它与大厅的后台文件导入任务分开，执行范围见第 7 节。

## 5. 资产与跨域迁移

### 5.1 私有资产与 agent-asset:// 协议

本机文件选择直接提交绝对路径；剪贴板和内存资源一次写入 `tmp/agent-asset-inputs/` 后按路径提交。写入前等待后台初始化完成，后台在任务受理至物理排空期间独占该输入，失败、取消或完成后清理。应用启动清扫上次遗留输入，外部来源原文件始终保留。资源读取继续按有界桥接读取提供给窗口。

[agentAssetUtils.ts](./utils/agentAssetUtils.ts) 提供资产路径的统一解析：

- **目录映射**：窗口通过 `getAgentStorageSubdirectory(agentId, sub?)` 构造展示及兼容导入所需的相对子目录；普通资源访问提交 Agent 标识和相对路径，由后台 `AgentPrivateAssets` 校验并解析 `agent-manager/agents/{id}`。
- **角色身份**：`AgentRepository` 在本机分配唯一的 8 位 `shortId`，创建和复制时分配、存量角色初始化时补齐，改名、升级保留原码。配置备份恢复后，下一次仓储访问重建身份索引。角色包用 `assetNamespace` 和 `assetDependencies` 记录来源。批量导入先预留新角色的短码，再处理包内引用；缺少的外部来源显示为待绑定。
- **地址**。新地址 `aio-asset:/组/名称` 由发言者或当前编辑的库解析，`aio-asset://短码/组/名称` 显式指定库。[共享解析器](../../shared/agents/asset-refs.ts) 先拆段再解码。旧 `agent-asset://` 地址保留历史匹配规则。
- **条目身份**。每项有独立 `entryId`，改名、换组、换图时保留。消息优先找原条目，移除后可在原库按原地址显示新图。固定附件只找原条目，跟随型附件按当前角色的素材名查找。
- **查询、建组与收藏**。[资产库服务](../../backend/agents/asset-library.ts) 沿用工具方法开关和调用审批。新角色默认开启 `allLibraries`，存量角色确认后可按短码选择角色、用户和公共库。原 `assetLibraries` 沿用于旧模式。新模式的 `assetListLibraries` 单独控制素材宏中列出的外部角色分组。聊天表情固定项随用户档案保存。
- **角色自主整理**。`update_asset` 和 `delete_assets` 按完整地址定位条目。换图先写独立副本，改名联动跟随型预设附件。删除组时将组员移到未分组。详见[工具调用示例](../llm-chat/docs/architecture/agent-assets.md)。
- **最近删除**。角色仓储里 `trash` 与 `document`、`operations` 并列。普通保存、操作回执裁剪和删除角色保留已有批次。保存时按最终差异保留原件，30 天后由后台核对文件版本和剩余引用，再把闲置文件移交系统回收站。恢复换图时只还原图片及媒体信息，当前图片另记一批。
- **角色图片**：查看、转写和生图沿用各自的工具开关与模型绑定。后台在素材所属角色的私有目录读取原图，模型请求前复核条目身份和路径。消息预览会将引用的图片渲染进截图。旧版 `assetImageAccess` 渠道列表随角色正常保存清理。
- **按用途取图**：[后台读取器](../../backend/agents/image-access.ts)接受 `self` 和获准的角色短码，按当前有效分组核对读取范围。读取私有文件后，本次工具调用保留条目身份、路径与用途。每次发送前重新核对条目和实际渠道，包括虚拟渠道的成员及回退目标。
- **预设投递**：[解析器](../../shared/chat/pipeline/preset-attachments.ts)根据角色快照解析附件，私有来源携带所属角色、条目和路径。后台在读取文件前复核最新条目与分组权限；读取过私有附件的上下文在后续压缩时重新组装。
- **缺失占位**：无法解析的引用渲染为带文件名的紫黑棋盘占位卡片（`createMissingImagePlaceholder`），保留原始 URL 供排查。
- **头像路径解析**：`resolveAgentAvatarPath` 将旧前缀 `appdata://llm-chat/agents/` 动态重定向到 `appdata://agent-manager/agents/`，嵌套 `assets/` 私有路径和纯文件名（疑似内置文件名）自动拼接智能体目录。

### 5.2 内置预设资产导入

后台用户专用持久任务 `agent-preset-assets.import` 从保存态 Agent 扫描头像、头像历史、分组图标、资产及缩略图的显式资源槽位。Electron／Tauri 由宿主提供可信随包根目录，开发、预览及打包均部署 `agent-presets`；窗口只提交 Agent 身份与预期版本。当前 `/agent-presets/` 和旧 `/agent-icons/` 图标／资产路径沿各自规则转换，百分号编码解码后统一校验相对路径。

后台按读取句柄和路径身份校验二进制，拒绝越界、链接、特殊文件及读取中变化；最多 4096 个资源、总量 256 MiB，同时最多 2 批。复用私有资产恢复发布器的新批次目录、原值引用补丁与文件恢复日志，保留嵌套路径及旧私有文件，随后等待 Agent 仓储 CAS 保存。后续保存冲突或取消在任务中保留目录及已保存结果；提示词、描述、外部资源和原有相对路径保持原值。

`agentStore.ensurePresetAssetsImported` 等待既有保存队列与持久任务，读取权威结果，并以操作前保存态为基线保留窗口草稿。大厅／聊天侧栏创建均等待资源及配置保存后提示成功；创建配置已受理而资源失败时，编辑器保留相同身份与版本供重试。Sub-Agent 内置基线由后台 `SubAgentBaseline` 释出，当前基线使用 Emoji 图标。

### 5.3 迁移链

Bun 首次使用仓储时扫描当前 `agent-manager/agents`、旧 `llm-chat/agents` 与 `agents.migrated.bak`，兼容目录实体和旧平文件。当前模块优先；详情损坏时尝试可读的历史来源，原文保存至备份。原有源文件和索引继续保留，私有目录资产按缺失文件补齐，链接路径由应用路径检查拒绝。

共享 `src/shared/agents/migration.ts` 执行核心默认值、模板锚点、分类兼容、Recall 和 Knowledge 权限迁移；前端导入预览通过同一纯迁移器处理。模板锚点元数据由调用端注入，内置用户档案模板共用同一常量。既有外部绝对头像引用保留，迁入私有资产可通过头像选择界面显式完成。

### 5.4 资产短描述

资产管理工具栏提供「描述生成」，可补全当前列表或所选资产的空描述，也可显式重新生成；资产编辑弹窗支持生成、修改后保存。批量结果写入智能体编辑草稿，沿用智能体保存流程。

- **配置**：后台 `AssetDescriptionSettingsRepository` 独占 `agent-manager/asset-description.json`，通过 `assetDescriptionSettings.read/save` 提供版本快照和幂等保存回执。历史原字节备份与未知字段保留，归档恢复和退出排空复用文档所有者。窗口编辑器独立持有草稿，跨窗口冲突、保存回执丢失均保留原编辑和操作身份，确认重新加载后读取保存态。设置弹窗从后台查询各类型的模型来源，可直接打开转写服务配置。
- **模型继承**：后台 `AgentAssetDescriptions` 由转写共享的 `resolveTranscriptionModelIdentifier()` 解析「该类型模型 → 转写默认模型」。每批读取保存态转写配置、提示词及模型作用域快照，后续保存供下一批使用。资产描述使用独立请求及提示词，候选选择与回退由统一渠道执行层负责。
- **内容输入**：静态图片从原图等比缩放至长边 1024 像素内并遵守模型尺寸限制，使用完整画面；GIF、动态 WebP 和 APNG 保留原始文件、尺寸与动画帧发送，默认交由模型处理，格式或尺寸限制沿用请求错误反馈。音频、视频发送原始媒体内容，音频仅有 ASR 能力时提示配置音频理解模型。文件支持 PDF、DOCX、PPTX、XLSX 与 UTF-8 文本；Office 文件提取正文，纯图文档可能需要转换为 PDF。PDF 优先原生文档输入，否则最多抽样 12 页文本，无可提取文字且模型支持视觉时分析前 4 页预览。长文本使用首尾节选。
- **执行与资源**：`agent-asset-descriptions.bindings` 为后台只读查询，`generate` 使用持久工具任务；两者仅向用户操作开放。每批最多 256 个资产、同时最多 4 批，每批并发 2；读取限定到该 Agent 的私有 `assets/` 目录，拒绝路径穿越及链接重定向，检查普通文件、32 MiB 上限及读取前后身份变化。图片编解码和 PDF 子进程由后台持有，取消和退出等待实际收尾。PDF 抽样模式覆盖首尾页，默认全文提取契约保持原样。
- **输出**：进度和结果按输入序号投影每项状态，并携带资产 ID 与文件名供任务详情识别，失败项隔离。每项结束后即时发布状态，后台进度值使用完成项数 / 总项数（0～1），窗口随之更新计数，整批结束时再把成功描述合为一步填入草稿。通过共用 `textResult` 契约提交 `description` 字段，按实际模型能力使用专用工具或 JSON，提取后压平多余空白。空结果、拒绝结果、格式错误、截断和超过 120 字的结果作为失败处理；默认提示词要求 60 字内。任务请求摘要关闭，媒体内容留在当前请求作用域。
- **写入边界**：后台仅返回结果，生成期间资产被移除、改名或描述被修改时，窗口按原元数据快照跳过旧结果；每项成功结果只应用一次。关闭资产管理、切换智能体和卸载仅释放观察，已接受任务继续在后台运行，结果可从工具任务查看；显式取消提交后台取消命令。单项编辑沿相同边界处理，迟到回复保持当前输入。失败项可查看原因并单独重试，成功项保留，关闭角色设置或切换角色时统一写入。

### 5.5 后台私有资源所有者

后台 `AgentPrivateAssets` 统一拥有普通资产的路径检查、MIME 识别、列举、分段读取、上传命名、缩略图发布及回收站删除。工具栏原生多选后先核对来源和文件版本，剪贴板与拖入文件由编辑会话保留 `File` 及预览 URL。提交时才把需要发布的内存文件写入专用暂存，由后台在任务排空后清理。选择期间切换智能体或关闭工作区时丢弃返回结果。`agent-assets.import/remove/restore` 为用户专用持久任务；窗口保存原操作身份，接收回执丢失后查询已有任务。关闭或刷新窗口结束观察，已接受任务继续执行。原 Electron 所有者、Tauri 资源管理模块及七个命令已撤下；宿主继续提供私有媒体检查与系统回收站叶子能力。

- **输入和容量**：单资产最多 256 MiB。原生路径由后台进行有界稳定读取，应用私有目录与链接来源受路径规则保护。File／Blob 输入等待后台启动清扫结束后，一次写入 `tmp/agent-asset-inputs/<uuid>.bin`，随后按路径提交。提交失败且任务查询确认无回执时，窗口删除本次自建暂存；已受理或查询失败时保留输入，由后台在物理排空后或下次启动清理。外部原文件始终沿只读来源交付，任务请求摘要关闭。
- **发布和命名**：写入复用独占发布、预期空目标和文件替换日志；不同扩展名共用大小写／Unicode 归一化后的名称主体空间，例如 `photo.png` 后上传 `photo.jpg` 得到 `photo-1.jpg`。同一所有者串行化修改；路径、读取版本与目录身份检查覆盖资源根、祖先和发布阶段。路径查询兼容根目录头像，列举和读取为有界查询。
- **预览**：复用宿主图片和音频检查，大于 400 像素的图片生成 JPEG 缩略图，音频提取内嵌封面。窗口的私有资产路径查询共享 8 路并发队列，批量挂载时为后台其他请求留出容量；路径查询或图片加载失败时提供重试。原文件发布后预览失败仍返回有效原文件和警告；取消或并发替换保留已保存路径。发布现场沿统一文件恢复入口回挂并显式确认。
- **文件待办**：[素材草稿](./services/agentAssetDraft.ts)按条目身份记录新增输入与待移除文件版本。[头像草稿](./services/agentAvatarDraft.ts)管理角色专属头像与历史。编辑期间文件留在原处，资产和预设附件使用同一份草稿；提交时先发布仍被选用的新文件，再保存整份配置。保存失败后重试可复用已准备的文件。保存成功才回收本轮明确移除且已无引用的旧件，核对原件与缩略图版本，保留仍被头像、历史或分组引用的文件。回收失败单独提示，已保存的配置继续生效。
- **导入与升级的资源恢复**：包内资产先合并为一份有成员偏移清单的暂存文件，沿同一路径交付与受理清理契约提交后台。后台校验最多 4096 个成员、合计 256 MiB、配置 8 MiB、8192 个显式资源引用，以及连续字节区间、可移植路径、大小写／Unicode 别名和文件／目录冲突。仅 Agent 头像、头像历史、分组图标、资产原图与缩略图参与匹配；提示词、描述和扩展数据保持原文。被引用成员去重后通过共享目录发布器写入全新 `assets/import-<批次>/`，此前配置与资源保持原样。头像类返回 `appdata://`，资产返回私有相对路径。分组图标复用 `Avatar` 展示，Agent 私有头像缓存经后台分块读取并核对整次读取版本，覆盖 Electron 与 Tauri。
- **资源补丁**：任务仅保留目录和有界的字段槽位／原值／新值补丁（最多 4 MiB），窗口把结果应用到受理前配置副本并校验原值。普通导入与升级由 `AgentImports` 在后台复用资源发布器并应用补丁，窗口递归扫描字符串和逐文件原生命令已撤下。发布中断沿文件恢复入口回挂；发布后取消保留资源目录及补丁，等待用户检查。嵌套导入资产删除沿自身路径处理，保留根目录同名缩略图。

### 5.6 后台智能体复制

后台 `AgentCopies` 串行受理同一所有者的复制任务，按保存态生成显示名称并剥离遗留配置。资源复制复用 `AgentPrivateAssets` 的修改车道与共享目录事务：源树身份／文件版本检查、链接拒绝、独占新目录发布、取消排空及崩溃恢复保持同一契约。采用逐文件复制，单文件最多 256 MiB；普通文件、未绑定资源、嵌套用户文件和空目录一并保留。根 `agent.json` 是仓储投影，由新实体保存生成，Windows 大小写别名沿同一规则识别。

复制时，[资源目录整理](../../backend/agents/asset-layout.ts) 将 `assets/import-<UUID>/` 下的文件和内层 `assets/` 的内容直接复制到副本的 `assets/`，保留子目录结构。遇到文件或目录重名时整批保留原路径。复制同步更新显式资源槽位中的相对路径、自身私有 URI 和绝对路径，失效的头像短路径沿用导入时的同名匹配规则。源目录、外部引用、提示词、描述和扩展正文保持原样。

目录发布后再次检查源版本，再等待新实体保存；源发生更新、取消或保存失败时保留已发布目录及可行动结果，文件现场进入共享恢复确认。双宿主旧 `copy_directory_in_app_data` 命令与窗口复制编排已撤下。其余窗口业务继续按整体后台重构计划迁移。

## 6. 模型与上下文配置

智能体编辑器由 `agentEditConfig.ts` 定义 6 个工作区、18 个分区。共享位置类型位于 `src/presentation/agent-editor.ts`，聊天入口、搜索与内部跳转使用 `AgentEditorLocation`。模型与上下文继续复用参数编辑器，定位通过 `revealSetting()` 展开配置项。分区按需挂载，本次编辑期间保留已访问内容；时间线预览按当前分区可见状态启停。

“模型与生成”（`model.generation`）管理模型绑定、基础与高级参数、安全设置、特殊功能和自定义参数；“上下文处理”（`model.context`）覆盖上下文管理、压缩、后处理、缓存和图片压缩。两者共用 `ModelParametersEditor` 与同一份 `parameters` 草稿，跨分区保留嵌套配置。

- [useAgentModelContext.ts](./composables/useAgentModelContext.ts) 按目标智能体的 `profileId` / `modelId` 解析渠道、模型、提供商类型和上下文上限；OpenAI 兼容渠道中的 Gemini 模型继续识别为 `gemini`。
- [parameterEditorConfig.ts](./components/parameters/parameterEditorConfig.ts) 维护参数分组、搜索元数据与可见性。思考开关按 `thinkingConfigType` 区分 switch、budget、effort；安全设置按模型能力或 Gemini 家族显示。
- [模型参数适配规则草案](./docs/Plan/agent-model-parameter-rules-draft.md) 保留后续构想，现行实现沿用单一 `parameters` 对象和请求前能力过滤。

「工具与方法」的 AIO 工具调用开关同时控制工具投递和执行。已声明工具说明来源的预设自行管理锚点，关闭、删除或条件跳过时沿用作者选择。其余预设按实际落位的工具宏、手写 VCP 定义和请求示例决定是否补齐说明。技能目录按绑定和读取权限独立生成。若包含 `{{skill_list}}` 的消息因锚点缺失、世界书未命中或原生投递收起文本说明而跳过，目录回到历史前。

思绪召回按功能开关、集合绑定和触发条件执行，预设可指定全部或个别集合的位置。切换激活模式时重置 `whenParams`。静态范围接受单独的 `all` 或有效条目 UUID。迁移和读取时滤掉遗留的轮次或标签，空范围仅暂停对应集合。编辑已有静态占位符时回填集合及条目，主动切换集合时清空旧选择。角色结构迁移清理工具和思绪的 `autoInjectIfMacroMissing` 及技能的 `skillAccess.autoInject`，保留原有位置、绑定和审批设置。

「工具与方法」在自动和原生模式下为内置方法提供关闭、按需、常驻三项。关闭写入 `methodToggles`，按需和常驻开启原方法并在 `methodDelivery` 保存 `deferred` 或 `always`，两者共用 `toolId_methodName` 键。免审批、展示偏好及自定义提示各自保留。新建空白角色默认按需加载素材分组管理、删除和恢复、搭档名单、工作流发布。已有角色保留原有选择。预览按当前草稿、可用技能绑定和模型的看图能力筛选。实际聊天还会核对宿主能否提供画面和当前会话的处理器。首轮与按需声明见[工具调用](../tool-calling/ARCHITECTURE.md#目录精简和脚本读取查询结果)。

当前 Agent 的执行权限与审批策略位于“能力与执行 → 执行与权限”，写入 Agent 草稿。全局审批模型由工具调用模块的 `ApprovalSettingsDialog` 独立编辑保存；Agent 编辑器提供快捷入口及已保存模型摘要。模块配置贡献通过 `targetSectionId` 指定分区，VCP 记忆挂在 `memory.recall`，配置继续存于 `moduleConfig["vcp-connector"]`。

「功能联动」按当前角色、模型与已授权方法展示可用入口。工具列表、方法详情与投递页在 [toolPreview.ts](./components/agent-editor/toolPreview.ts) 中先加入聊天运行时方法，再划分首轮和按需目录。联动条目只用于搜索和定位原设置，常规授权、待接入列表和批量操作仍使用原始目录。「会话历史回读」保存在角色的 `toolCallConfig.branchHistory`，默认关闭。该开关授予当前会话的回读权限，外部会话的回读权限来自本轮提及。

### 工具与记录展示

「回复呈现 → 工具与记录展示」的三项偏好分别保存在 `toolDisplay.tool`、`record`、`failure`，缺省时各自跟随全局。旧的 `defaultToolCallCollapsed` 显式布尔值只迁移到 `tool`。工具与方法行的展示方式保存在 `toolDisplay.tools[toolId]` 的 `mode` 与 `methods[methodName]`。含日记或思绪写入方法的工具可选「书写时展开」，其中普通方法跳过该模式。导入导出按展示偏好处理，兼容旧桌面的导出包会为显式工具调用详情附上旧布尔字段。

### 流式文字特效

编辑分区「交互与呈现 → 回复呈现」中的 `streamEffect` 随 Agent 配置保存，支持六种动效、`none`（关闭）和 `inherit`（跟随聊天全局）。旧 Agent 缺少该字段时默认继承；编辑表单加载时也回落为跟随全局，切换编辑对象时重置。消息渲染使用消息绑定 Agent 的配置，截图模式统一关闭；全局节点进入动画开关与系统减少动态效果偏好继续生效。

## 7. 大厅操作与模型可调用方法

后台 [agent-manager 工具](../../backend/agents/agent-tool.ts) 向模型开放 `list_agents`、`get_agent`、`list_models`、`list_tools`、`create_agent`、`update_agent` 和 `add_asset`。工具沿用已保存调用角色的绑定与审批策略。创建默认沿用调用角色的模型，显式选择按可用渠道目录校验；系统提示词与开场白提供字符串便捷入口，其余配置通过 `config` 递归合并对象、整体替换数组。更新携带当前保存版本，继续使用权威仓储的原子提交与窗口失效通知。

`get_agent`、`update_agent` 和 `add_asset` 的 `agent_id` 接受角色完整 `id` 和素材列表里的 `shortId`。工具通过角色索引精确匹配，随后按完整 ID 读写。若同一个值对应两个角色，可用 `list_agents` 核对两者并换用目标角色的另一个标识。

`create_agent` 和 `update_agent` 可用 `greeting` 直接传开场白，或用 `greeting_file` 复制当前会话工作区里的 UTF-8 正文。两者共用同一条默认开场白。工作区原稿可通过 JS 编排生成，模型在脚本外调用 `render_preview` 的 `message` 模式看图。读稿与文件工具共用 `FileOperationLanes`，同一路径上已排队的写入完成后再读。后续编辑和删除原稿都与已保存的角色独立。聊天端在创建会话时展开宏并按普通消息渲染。

修改 `toolCallConfig` 需要独立本地确认，创建时显式配置工具权限同样适用。`add_asset` 接受本地原始文件路径或当前聊天可访问的图片资产 ID，复制为角色私有文件后追加素材配置，可同时设为头像。文件读取复用现有路径权限；聊天图片沿用当前轮附件范围。可选参数 `sheet` 指定行列、从 1 开始的格号、底色与容差。拼图在独立进程处理，与手动切图共用像素边界和边缘连通去底，选中格按指定顺序一次写入角色配置。素材通过 `AgentPrivateAssets.restoreBytes` 发布，后续保存冲突时返回保留文件与素材引用，供重新读取后合并。

`add_asset` 给自己存图时沿用 `agent-asset://self/组/名称`，给其他角色存图时，`asset_url` 和切图的 `asset_urls` 使用 `aio-asset://目标短码/组/名称`。预览按发言角色的读取权限访问目标库，开场时目标角色按自己的短码读取同一素材。完整入口与示例见[角色自举基础实现](./docs/Plan/agent-self-authoring-foundation.md)。

大厅的批量导入、导出、复制及底层私有资源任务仍标记为 `agentCallable: false`，页面按各自任务契约调用。寻找可受派角色、派活或续聊使用 [sub-agent 工具](../../backend/sub-agents/tool.ts)。

## 8. 相关文档

- [components/README.md](./components/README.md)：组件目录结构与入口说明
- [模型参数适配规则草案](./docs/Plan/agent-model-parameter-rules-draft.md)：未实施的按模型家族参数规则构想
- [预设消息合并组草案](./docs/Plan/preset-message-composition-draft.md)：公共正文复用、局部单选与两端上下文接入调研
- [模型参数系统](../llm-chat/docs/architecture/model-parameter-system.md)：llm-chat 侧参数体系与请求前过滤
- [Sub-Agent 架构](../sub-agent/ARCHITECTURE.md)：`subAgentConfig` 的消费方与后台内置基线释出

组合消息卡片复用 `PresetMessageCard`；内部片段以正文预览识别，正文编辑进入既有消息弹窗。普通正文与片段正文复用 `PresetBodyToolbar`，提供宏、Agent 变量、检索占位符及剪贴板操作；片段工具栏绑定当前片段或备选的 Monaco 实例，剪贴板使用 Tauri 平台接口。

### 消息内部组合

两端批量管理列表通过 `materializePresetMessage` 生成当前正文摘要，结构错误显示修正提示；批量保存继续保留组合结构与空 `content`。配置工具的 `setOptionName` 使用稳定片段、版本 ID 重命名版本，保持当前选择和正文。

两端组合编辑器的结构撤销由 `@aiohub/agent-preset-core` 统一处理：恢复参与状态、顺序、备选选择及连接符，按稳定 ID 保留仍在的片段与备选的最新正文、名称。撤销删除时恢复删除前的内容。新增片段或备选随对应创建操作的撤销一起移除，正文输入沿用编辑器自身的撤销。

共享包 `@aiohub/agent-preset-core` 在单条宿主消息内按顺序编排统一的片段，每个片段保存版本列表与当前使用版本，单版本直接承担正文。列表左侧勾选框通过 `enabled` 控制条目是否参与，取消勾选保留正文及单选状态；单选组使用 `selectedOptionId` 指向一个备选。内容条目和备选支持名称，统一使用组合层的 `separator` 连接。正文结构固定为 v1，导出 requiredFeatures 标明 `preset-composition-v1`。先拼装宿主正文再执行宏处理，其他消息保持原有边界。两端编辑器支持条目勾选、组内单选、名称、排序和完整正文预览。桌面组合卡片默认折叠，展开后可勾选条目或切换单选备选；保存失败保留原状态并支持重试。移动端沿用卡片展开状态，展开后展示全部条目。折叠仅影响展示。

两端消息编辑器常驻普通正文与组合编排切换；组合编排直接创建并选中一个片段，原正文保存在首个版本中，空正文可直接填写。桌面端保留普通正文选区提取快捷入口，切回普通正文需确认拼接与其他版本移除。

桌面编辑器以提交时的深拷贝快照推进保存基线，异步保存期间的后续编辑保留草稿状态。侧栏组合卡片通过持久化回调写入后，由 modelValue 同步最新消息及单选状态。本地编辑草稿继续通过更新事件同步。原生预设文件与消息配置剪贴板保留正文原文，酒馆宏转换集中在对应格式解析入口。

组合编辑器的列表首行展示序号与片段名称，多版本片段同时显示切换控件，正文预览占下一行。创建入口统一为“添加片段”，所有片段均可直接管理版本。内部拖动排序显式启用 `forceFallback` 与 `fallbackOnBody`，配置与真实窗口验证边界见[开发界面控制指南](../../../docs/guide/dev-control.md#tauri-内部拖拽排序)。
