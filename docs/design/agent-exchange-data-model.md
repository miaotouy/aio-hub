# 智能体数据结构复审：本地角色、交换包与导入决策

2026-12-14 · 核心交换规则已实施。现行行为见[智能体管理架构](../../src/tools/agent-manager/ARCHITECTURE.md)。

## 实施结果

- [字段表与导出投影](../../src/shared/agents/exchange-policy.ts)覆盖 45 个顶层字段。已接入模块声明、资源换址、分组升级、世界书按选择导入和跨端包成员定位。桌面端验证过同名图片、双角色 ZIP → 导入 → PNG、共享世界书及升级来源切换；移动端导入器已读取这批桌面实际导出的 ZIP 与 PNG，核对了角色顺序、头像、素材及世界书归属。设备落盘和重启后的检查见[设备待验证清单](../Plan/device-validation-pending.md)。
- 下文类型为设计示意。实际使用 `AgentBundleEntry` 与按需读取的 `AgentArchive`，窗口对外沿用预检结果结构。`ImportDecision` 与现有后台任务参数衔接，复用目标版本、导入模式和所选书清单。独立世界书按输入包缓存解析结果。模块可声明的资源槽位目前为顶层私有文件路径。
- 导出窗口提示需要重新绑定的本机依赖。历史存档里的内嵌正文保留原件，旧包仍按旧格式读取。消息级全局附件迁移、跨设备依赖逐项匹配和独立包清单留作后续议题。

## 最初的问题

建议保留桌面端的 `ChatAgent`、仓储和私有目录。先把「分享角色」与「保存本机角色」分开：导出明确挑选字段，导入先拆出资源和世界书，再根据用户选择生成目标角色。旧存档可以原地使用。

以“咕咕”为例：日用版和测试版各有一个本地 ID，同一张头像分别在角色根目录和某次导入的子目录。复制配置后，测试版缺少几张历史头像，日用版历史里又出现了测试版的完整地址。两边真正需要交换的是哪张图作头像、带哪些历史图，以及各自的图像内容。两台机器如何存放这些图，由各自的存储层决定。

### 改造前的结构

- [角色定义](../../src/shared/agents/types.ts)的 `AgentBaseConfig` 有 37 个字段，`ChatAgent` 再加 8 个。[窗口侧 ExportableAgent](../../src/tools/agent-manager/types/agentImportExport.ts) 声明 26 个，其中 25 个与本地字段同名，另一个是 `bundledWorldbooks`。`agentVersion`、`defaultGreetingId`、`avatarHistory` 等在类型里缺席，却可以出现在实际文件里。
- [导出器](../../src/backend/agents/exports.ts)从整份角色快照剔除少数字段；[导入器](../../src/backend/agents/imports.ts)接收任意 JSON 配置，再展开到保存对象。预检已把世界书提取出来，原配置里还留着一份。隔离仓库复现：取消导入世界书后，内嵌正文仍写入 `agent.json`，随后只导出配置也会带出正文。
- [桌面预检](../../src/tools/agent-manager/services/agentImportService.ts)用临时 `agent.id` 连接角色、文件、世界书、来源和推荐模型等多张表。[包读取器](../../src/tools/agent-manager/services/readAgentFile.ts)只取第一份配置。批量包里，角色顺序、所属资源目录和世界书基准目录都靠文件名推断。
- [移动端导入器](../../mobile/src/tools/agent-manager/composables/useAgentImporter.ts)已经枚举多份配置并消费 `bundledWorldbooks`；资源归属仍有按目录及递归扫描字符串推断的逻辑。两端适合共享包的解释规则，各自负责文件 IO、存储和展示。

## 1. 三种对象，各回答一个问题

| 对象 | 回答的问题 | 生命周期 |
| --- | --- | --- |
| `ChatAgent` | 本机如何运行这个角色？ | 本机仓储持久化。桌面 `repository/{id}.json` 为权威实体，`agents/{id}/agent.json` 供外部编辑。 |
| `AgentBundle` | 这次分享包含哪些角色、资源和世界书？ | 读写交换格式时使用的内存结构。ZIP、PNG 内的 ZIP、目录和独立配置共用。 |
| `ImportDecision` | 哪一项要写到哪里，保留什么？ | 从预检到后台提交。目标 ID、预期版本、模型选择和世界书勾选随本次操作生效。 |

先在内存里划清边界。沿用现有 JSON/YAML、ZIP 和 PNG 协议，避免多维护一份与角色配置重复的清单。写入仍走 `AgentImports`、`AgentPrivateAssets`、世界书仓储与 `AgentRepository.save`。

```ts
// 示意类型。key 只在这次读取中有效；字节留在现有文件表或暂存区。
type AgentBundle = {
  entries: Array<{
    key: string;
    definition: PortableAgent;
    resources: Array<{ slot: string; member: string }>;
    books: string[];
    source: AgentImportSourceMeta;
  }>;
  files: Map<string, FileSource>;
  books: Map<string, BookSource>;
};
type BookSource =
  | { kind: 'inline'; content: STWorldbook }
  | { kind: 'file'; member: string };
type ImportDecision = {
  key: string;
  destination: { mode: 'create' }
    | { mode: 'update' | 'merge' | 'overwrite'; id: string; revision: number };
  model: { kind: 'inherit' } | { kind: 'keep' }
    | { kind: 'bind'; profileId: string; modelId: string };
  selectedBooks: string[];
};
```

`entries` 保留选文件顺序、配置顺序及配置内的角色顺序。可用“输入序号 + 配置序号 + 角色序号”生成 `key`。文件与书的键也限定在各自输入源内，两个 ZIP 都有 `avatar.png` 时仍指向两份内容。共享一本书的角色各自持有引用，正文只解析一次。窗口用 `key` 关联选择；提交时转成现有任务需要的普通 JSON 和二进制清单。

### 身份与版本

- `id` 是本机仓储主键。`name` 参与宏，`displayName` 用于展示，两者都可能重复。覆盖操作在选定目标时固定 `id + revision`，提交时按名称重新查找会选错同名角色。
- `AgentAsset.id` 是角色内的素材 Handle。预设附件、封面和宏沿用这个 Handle。`path` 是本机位置，`member` 是包内完整文件名。三个值可分别变化。
- `packageFormatVersion` 只描述外层包格式，`agentSchemaVersion` 只描述单个角色结构。`agentVersion` 是作者填写的版本字符串，`repositoryRevision` 用于本机并发修改检查。
- 新包的 `type` 固定为 `AIO_Agent_Package`，从 `packageFormatVersion: 1` 开始。旧客户端有按名称识别 `AIO_Agent_Export` 后直接读取字符串的实现，使用独立类型可以避免误读有序正文。新包逐角色校验结构版本；遇到未来版本或新旧版本键混用时在导入前提示。
- [共享迁移器](../../src/shared/agents/agent-schema.ts)读取旧角色 `version` 1–4 和缺少版本号的历史数据。旧编号来自不同的创建入口和 Recall 迁移，无法单凭编号判断正文类型。迁移时检查实际内容，统一为有序块，保存时写入 `agentSchemaVersion: 5`。

## 2. 桌面端 45 个字段的归属建议

下表按现有字段名分组。`PortableAgent` 从共享类型中挑选可携带字段，对路径、绑定和消息单独转换。新增字段时，建议用 `satisfies Record<keyof ChatAgent, …>` 在开发期提醒维护者选定归属。运行时按明确字段构造输出，避免整对象展开使历史残留再次外流。

| 分组 | 字段 | 交换规则 |
| --- | --- | --- |
| 身份与诊断 | `id`、`repositoryRevision`、`createdAt`、`lastUsedAt`、`recallMigrationIssues` | 留在本机。导入目标从决策取得。 |
| 角色说明 | `agentSchemaVersion`、`agentVersion`、`name`、`displayName`、`description`、`tags`、`category` | 携带作者内容，按现有迁移规则解析。 |
| 预设 | `presetMessages`、`presetGroups`、`presetSources`、`displayPresetCount` | 一起处理。保留组合正文全部备选、消息顺序、组状态和显式接管的来源。清除计算缓存。 |
| 开局 | `greetings`、`defaultGreetingId` | 一起处理。默认项须属于新列表。逐项区分私有附件和本机全局附件。 |
| 资源 | `icon`、`avatarHistory`、`assets`、`assetGroups` | 私有文件转换为包内引用；表情、内置图标、网络地址按原类型保留。 |
| 生成与表现 | `parameters`、`llmThinkRules`、`richTextStyleOptions`、`streamEffect`、`toolDisplay`、`virtualTimeConfig`、`regexConfig`、`interactionConfig`、`visualGuideline`、`variableConfig` | 随角色携带。旧 `defaultToolCallCollapsed` 只映射工具详情；兼容旧版导出时按显式工具偏好附加该字段。继续复用默认参数清理、版本迁移及各端能力提示。 |
| 模型与委派 | `profileId`、`modelId`、`subAgentConfig` | 传模型偏好和继承语义。本机渠道由用户选择；继承调用方时允许空绑定。内置身份由本机判断。 |
| 世界书 | `worldbookIds`、`worldbookSettings` | 扫描设置随角色携带。源 ID 仅用于源端查书，目标绑定按导入结果生成。 |
| 本地依赖 | `userProfileId`、`quickActionSetIds`、`knowledgeAccess`、`recallConfig`、`recallSettings` | 分开处理功能设置和实体绑定。分享时说明依赖，已确认可用的本地目标才能接入；知识库访问、思绪绑定沿用各自权限语义。 |
| 工具与模块 | `toolCallConfig`、`extensionConfig`、`moduleConfig` | 保留现行工具审批提示和用户确认。模块按命名空间交接；可分享参数与本机连接配置由模块区分。 |

两个细节容易遗漏：

1. `presetMessages` 复用了 [ChatMessageNode](../../src/shared/chat/types/message.ts)。`presetAttachments[].assetId` 引用角色素材；`attachments`、`localMedia` 和 `knowledgeReference` 有各自的所有者。导出时逐类判断，有依赖缺口就提示具体消息。保留现行 [组合预设](../../src/shared/chat/preset-content.ts) 的源结构，避免把运行时拼装结果写回。
2. `bundledWorldbooks`、文件清单、预览图、临时推荐模型、`modelCombo` 属于交换或编辑过程。旧存档中已有这些字段时，先在导出边界过滤。旧内嵌正文可能是唯一副本，批量删除会造成损失；历史数据整理另行决定。

## 3. 一次往返如何解析资源

下面是桌面端已能写出的默认批量结构。两个角色都叫自己的图 `avatar.png`，A 还带了一张同名普通素材。

```text
A.agent.yaml                 B.agent.yaml
A/avatar.png                 B/avatar.png
A/assets/avatar.png          B/assets/pic.png
worldbooks/共同设定.yaml
```

| 使用位置 | 配置中的引用 | 最终读取的包成员 |
| --- | --- | --- |
| A 当前头像 | `avatar.png` | `A/avatar.png` |
| A 普通素材 | `assets/avatar.png` | `A/assets/avatar.png` |
| B 当前头像 | `avatar.png` | `B/avatar.png` |
| A、B 关联设定 | `worldbooks/共同设定.yaml` | `worldbooks/共同设定.yaml` |

1. **先列配置，再按引用取文件。** 独立目录 `A/A.agent.yaml` 以 `A/` 为资源和世界书基准；扁平多角色包 `A.agent.yaml` 的私有资源优先在 `A/`，独立世界书按配置所在目录查找。单人根配置兼容根头像和旧 `assets/` 写法。以归档中已消歧的配置文件名定位目录，避免按显示名猜测。目录和 ZIP 走同一套规则，PNG 先解出 ZIP。
2. **区分包成员与本机位置。** 复用 [agentResourceReferences](../../src/shared/agents/resource-references.ts) 枚举头像、头像历史、组图标、素材和缩略图。先精确匹配，再兼容旧布局。头像和素材可同名；多个引用也可指向同一个文件。引用有歧义时具体列出所属角色和文件，避免串用其他角色的同名资源。
3. **每轮从逻辑资源生成新的包名。** 例如 `assets/import-旧批次/assets/pic.png` 经 Handle 分配为 `assets/pic.png`，同名按稳定顺序消歧。后台落到新的私有批次目录。下一次导出仍是 `assets/pic.png`。保留作者的 `filename` 与 Handle，已有磁盘文件留在原位。
4. **显式区分缺失和省略。** 历史头像缺失按现有规则跳过。完整包里当前头像或必需素材缺失时，指出具体角色和文件。纯配置升级优先复用目标本地已有资源，沿用 [relinkImportedAssets](../../src/backend/agents/private-assets.ts) 的匹配条件。新建时缺少实体文件要提示用户，避免保存外机地址后下次打包才报错。
5. **每次生成随包世界书。** 读取时把 `bundledWorldbooks` 移出角色定义。选中的书交给本机世界书仓储去重、保存，用返回 ID 重新绑定。未选书的原文和源 ID 都留在输入侧。导出从当前绑定重新读取，关闭「包含世界书」或选择仅配置时，输出中没有随包正文。单独文件与内嵌正文只影响存放方式。

## 4. 升级时先决定保留范围，再补默认值

四种入口沿用现有名称。下表区分普通更新的默认值策略与升级合并。

| 模式 | 身份和模型 | 角色内容 | 世界书 |
| --- | --- | --- | --- |
| `create` 新建 | 新 ID；绑定所选模型或继承调用方 | 采用导入定义，补齐缺省项 | 仅本次选中并成功解析的本机 ID |
| `update` 普通更新 | 保留目标 ID、名称、创建时间；使用所选模型 | 沿用普通更新现有缺省重置策略 | 仅本次选中并成功解析的本机 ID |
| `merge` 深度合并 | 保留目标身份、名称、头像和模型 | 更新约定内容块；参数按项合并，标签并集，模块按命名空间替换 | 现有绑定加选中的新绑定，按目标 ID 去重 |
| `overwrite` 完全替换 | 保留 ID、创建与使用时间；采用导入名称，缺模型沿用当前绑定，显式继承优先 | 完整替换并补齐默认值 | 使用本次确认的目标绑定 |

合并时，先区分“包里没提供这组数据”和“作者明确给了空列表”。例：源包省略 `presetMessages`，现有预设保留；提供 `presetMessages: []`，预设清空，配套组与来源同步更新。换入新消息时，新分组与消息一起校验，再执行分组启用规则。将来如允许单改分组，应单独声明该操作。开局列表和默认开局、素材与分组也要成对检查。

升级一次只对应一个源角色和一个目标。读到多个候选时，让用户选定源角色；预检、预览和提交都用同一 `key`。后台依据原始区段和目标快照生成一次合并结果，资源与世界书发布完成后仅回填本机引用，沿用已有保存版本检查和部分成功回执。

## 5. 兼容与分阶段实施依据

1. **先收住读写边界。** 在现有类型上加入明确的导出投影、导入拆包和成组升级逻辑。优先解决世界书残留、失效绑定和预设组丢失。旧文件继续按原版本读取。
2. **再统一包解析。** 桌面大厅和升级共用多配置读取、目录索引与资源定位。聊天入口维持单角色语义。先兼容已有扁平包及独立目录，再改写出路径。复用已有后台文件发布和导入暂存机制。
3. **统一两端交换格式。** 两端共用包版本和能力校验、配置枚举、文件定位、PNG 角色卡解码与有序预设处理，各自负责本机存储。移动端直接读取默认 `AIO_Agent_Package`，保留 `AIO_Agent_Ordered_Export` 与 `AIO_Agent_Export` 读取能力；旧版桌面端可选兼容输出。若未来要表达跨角色共享文件、显式外部依赖等旧格式装不下的关系，再讨论独立清单和版本升级。

优先用两组往返样例验证改动：双角色同名图、共享世界书，覆盖两种目录布局和二次导出；单角色带禁用预设组与内嵌书，分别走合并和取消导入世界书，再检查本机保存结果与仅配置导出。比较角色顺序、资源内容、实际生效的预设与绑定关系，允许本机 ID 和存储路径变化。
