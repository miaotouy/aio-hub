# 设置表单、配置状态与异步任务评审及改进方案

> 日期：2026-11-14
>
> 状态：施工与定向验证完成（2026-11-15）；采用自研轻量草稿契约。
>
> 范围：本轮桌面端未提交改动涉及的 LLM / OCR 配置编辑、渠道探测、后台开发监听、运行时资产准备及 Agent 默认迭代上限核对。
>
> 事实基础：源码审查、关联测试与定向复现。本文记录本轮审查时的工作区快照，后续实施前需确认相关代码是否已有变化。

## 1. 结论与处理顺序

配置编辑问题集中在三个边界：编辑草稿与已保存数据的区分、一次写入对应的编辑基准、异步任务所属的渠道与生命周期。现有实现已经具备后台事务、revision 冲突检查和部分探测取消能力，可以在这些基础上直接通过轻量自研契约修正公开行为，无需引入外部异步状态库或表单框架。

建议顺序：

1. **优先修复批量 Key 测试的目的地绑定**，避免渠道 A 的凭证随延迟事件进入渠道 B 的请求，并阻断跨渠道健康状态污染。
2. **统一配置保存契约**：公共读取入口提供后台已确认的数据；编辑器通过轻量草稿会话维护草稿、编辑版本号（`editVersion` / `savedVersion`）、`baseRevision` 与失败状态；单字段功能走局部 patch 接口。
3. **在 LLM 渠道设置落地轻量草稿自动保存契约，并复用于 OCR**，统一两处的已确认快照与失败重试语义。
4. **单独修复开发监听和 ARM64 平台归一化**，保持改动落在对应模块。
5. **对齐 `chat-orchestrator.ts` 的 `maxIterations` 兜底常量与相关单测**，消除执行兜底值与迁移默认值之间的字面偏差。

## 2. 已确认问题

| 编号 | 问题                                                       | 确认程度                      | 主要影响                                                            |
| ---- | ---------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------- |
| F01  | 批量 Key 测试切换渠道后，后续请求绑定到新渠道              | 组件与调用链定向复现          | 凭证可能发送到另一渠道的地址，并污染目标渠道 Key 健康状态，优先修复 |
| F02  | OCR 保存失败后，失败数据留在共享状态，相等判断阻止再次保存 | 组件事件定向复现              | 页面显示已改，磁盘仍为旧值，重启后丢失修改                          |
| F03  | LLM 保存等待期间，公共选择器已经暴露待保存配置             | facade 定向复现               | 公共读模型与后台已确认配置语义不同                                  |
| F04  | 旧设置草稿借用最新 revision，覆盖其他入口已保存的字段      | 编辑器与模拟后台 CAS 定向复现 | 修改渠道名称可能撤销其他功能刚保存的模型能力                        |
| F05  | 新依赖首次构建失败后，修正新文件无法自动触发重建           | 真实文件监听、模拟构建复现    | 开发后台继续运行旧版本，需要额外修改旧依赖                          |
| F06  | ARM64 的本机架构名与 Bun 资产架构名比较不一致              | Bun 子进程模拟架构复现        | 匹配版本的本机 Bun 无法复用，离线开发可能失败                       |

### F01：批量 Key 测试缺少整批任务归属

**位置**：

- [`MultiKeyManagerDialog.vue`](../../src/views/Settings/llm-service/components/MultiKeyManagerDialog.vue)：`handleBatchTest`。
- [`useConnectionTest.ts`](../../src/views/Settings/llm-service/composables/useConnectionTest.ts)：`handleTestKey`、`channelEpoch`。
- [`channel-probe-service.ts`](../../src/views/Settings/llm-service/probe/channel-probe-service.ts)：`withExplicitKey`、`probeBatch`。

**触发过程**：在渠道 A 选择多个 Key 开始测试，关闭弹窗并切到渠道 B。弹窗中的循环每隔 500ms 继续发出 `test-key`，事件只有 Key 和模型 ID。父级处理后续事件时，从当前编辑表单取得 B 的配置：若渠道 B 无同名模型，会连续弹出“未找到测试模型”报错；若渠道 B 存在同名模型（如常见中转站模型 ID），则会将 A 的 Key 与 B 的地址组合发起请求，并通过 `applyKeyHealthResult(snapshot.id, key, result)` 将结果写入渠道 B 的 Key 状态表。

**现有边界为何兜不住**：`channelEpoch` 可以抑制旧请求的展示结果；后续延迟事件会作为当前渠道的新调用进入处理函数。探测服务会将显式传入的 Key 放入执行配置，风险发生在请求构造阶段。

**建议方案**：

- 将整批测试交给服务层；启动时固定渠道 ID、执行配置快照、模型和 Key 列表。
- 为整批任务提供取消信号，切换渠道或结束弹窗会话时停止后续派发，并向在途调用传递取消。
- 复用现有 `probeBatch` 的快照和 signal 思路；Key 批次按实际需要扩展服务接口。
- 取消用于限制后续工作，凭证与目的地的快照绑定始终成立。

**新增成本**：一份批次执行快照和一个取消控制器；可沿现有探测服务维护。

### F02：OCR 将乐观状态当作已保存基线

**位置**：[`profiles.ts`](../../src/tools/smart-ocr/platform/cloud/profiles.ts) 的 `saveProfile` / `saveToStorage`，以及 [`OcrServiceSettings.vue`](../../src/views/Settings/ocr-service/OcrServiceSettings.vue) 的 `saveCurrentProfile`。

**触发过程**：修改配置后使持久化失败；共享列表已提前换成新值。切到另一项再切回，编辑表单和共享对象相等，保存函数直接返回，磁盘始终保留旧值。

**现有边界为何兜不住**：对象相等只能说明两个内存表示一致，无法证明后台已经接受该版本。LLM 新增了失败回滚快照，OCR 仍缺少对应的已确认状态处理。

**建议方案**：保存成功后再更新公共配置；失败时保留编辑草稿、错误与重试入口。dirty 应相对已确认的编辑基线计算，并与 LLM 共享同一套轻量草稿会话契约。

**新增成本**：草稿基线及提交状态；与 LLM 采用同一套契约后可共享基本处理方式。

### F03：LLM 公共读模型提前暴露待保存内容

**位置**：[`useLlmProfiles.ts`](../../src/composables/useLlmProfiles.ts) 的 `saveProfile`、`committedProfiles`、`getProfileById`、`enabledProfiles`。

**已观察行为**：阻塞一次后台保存时，公共 `enabledProfiles` 已经能读到新模型，后台持有的数据仍缺少该模型。当前 `committedProfiles` 主要服务于回滚，公共消费者读取的仍是乐观更新后的 `profiles`。此外，`saveToStorage` 当前仅在 `JSON.stringify(profiles.value) === JSON.stringify(snapshot)` 时回滚；若保存 A 等待失败期间又触发了编辑 B，A 的未落盘修改会残留在共享 `profiles.value` 中并被后续全量写入捎带提交。

**影响边界**：已确认公共可见性与后台接受时点存在差异。具体执行链是否遇到失败，取决于后台事务排队及配置解析时机，需按调用链判断。

**建议方案**：公共 facade 的 `profiles` 仅暴露后台已确认的快照。设置页在本地草稿中即时反馈；保存成功后采用后台返回的规范化配置与 revision 推进公共快照。

**新增成本**：明确公共快照与编辑数据两个所有者，减少各调用方自行猜测配置是否落盘。

### F04：旧草稿和最新 revision 组合，绕过内容冲突识别

**位置**：

- [`useProfileEditor.ts`](../../src/views/Settings/llm-service/composables/useProfileEditor.ts)：选择时克隆整个 profile，自动保存时提交整个表单。
- [`useLlmProfiles.ts`](../../src/composables/useLlmProfiles.ts)：`persistProfiles` 在队列执行时读取全局 `committedSecretRevision`。
- [`useMediaGenParameterState.ts`](../../src/tools/media-generator/composables/useMediaGenParameterState.ts)：修改 `iterativeRefinement` 后调用 `saveProfile`，是现有的另一个配置写入入口。
- [`configurationRuntime.ts`](../../src/llm-apis/configuration/configurationRuntime.ts)：后台事务和 `LLM_CONFIG_CONFLICT` 检查。

**触发过程**：打开设置草稿；其他入口保存模型能力；回到旧草稿只修改渠道名称。保存时全量旧表单配上当前最新 revision，后台检查通过，模型能力被旧内容覆盖。

**现有边界为何兜不住**：后台已经具备事务与版本校验。前端为旧内容附上最新版本，丢失了这份编辑实际基于哪个快照的信息。写队列能保证执行顺序，无法自行识别修改意图。

**建议方案**：

- 全量编辑保留对应的 `baseRevision`；后台检测到冲突时保留草稿，提供刷新或重新应用修改的操作。
- 单字段功能以领域操作表达意图，例如在 `useLlmProfiles` 提供队列内基于最新已确认快照演进的局部更新接口（如更新指定模型的 `capabilities`），避免外部功能整份 profile 回写。
- 自动保存链区分自身连续提交与外部修改：按序衔接已确认的自身版本，提交成功时仅推进对应基线，保存期间的新输入仍保留为待保存编辑。

**新增成本**：编辑基准、单次提交快照及少量领域更新接口。字段合并先围绕明确业务操作实现。

### F05：开发监听的源文件发现依赖构建成功

**位置**：[`watch-background-runtime.ts`](../../scripts/watch-background-runtime.ts) 的输入过滤和 `updateWatchers`。

**触发过程**：已知文件加入对新文件的引用，首次构建失败；随后创建或修正新文件。监听器仍按上一次成功构建的 `inputs` 过滤事件，新文件变化被忽略。再次修改旧文件才触发构建。

**建议方案**：将“哪些源码变化应触发重建”与“上一次成功构建的依赖集合”分开。在明确的后端源码目录范围内接收新源码文件与新建子目录事件，同时继续隔离运行数据、产物和暂存目录。

**新增成本**：维护有限的源码范围与过滤规则；沿用现有防抖、重建合并及失败保留旧后台的处理。

### F06：本机架构和资产命名缺少显式转换

**位置**：[`background-runtime-assets.ts`](../../scripts/background-runtime-assets.ts) 的平台表与 `preferLocal` 分支。

**触发条件**：ARM64 主机使用相同版本本机 Bun，并启用本地复用。运行环境使用 `arm64`，资产名使用 `aarch64`，直接拼接比较始终失败，流程进入缓存或下载路径。已以模拟 `process.arch = "arm64"`、禁止下载的子进程确认此分支行为。

**建议方案**：以显式映射转换宿主架构和资产名（与 [`prepare-background-runtime.ts`](../../scripts/prepare-background-runtime.ts) 的 `arm64 -> aarch64` 映射保持一致）。平台转换收在现有资产准备模块，继续区分开发复用与发布资产策略。

**新增成本**：一处平台归一化映射和对应分支验证。

## 3. 已核实结论：Agent `maxIterations` 默认值语义

**位置**：

- [`types.ts`](../../src/shared/agents/types.ts)：`DEFAULT_TOOL_CALL_CONFIG.maxIterations` 为 `20`。
- [`migration.ts`](../../src/shared/agents/migration.ts)：`migrateCoreDetails`（L135–156）。
- [`agent-config-wizard.ts`](../../src/config/agent-presets/agent-config-wizard.ts)：向导预设显式指定 `maxIterations: 10`。
- [`chat-orchestrator.ts`](../../src/backend/chat/execution/chat-orchestrator.ts)：执行入口对缺失字段使用 `executionAgent.toolCallConfig?.maxIterations ?? 5`。

**源码核查结论**：

1. **真实业务链路中旧配置已被统一补齐为 `20`**：[`migration.ts`](../../src/shared/agents/migration.ts) 的 `migrateCoreDetails` 在加载或导入旧版 Agent 时，若缺失 `toolCallConfig` 或其任意子字段，均会遍历 `DEFAULT_TOOL_CALL_CONFIG` 将 `maxIterations` 补齐为 `20`；[`agentStore.ts`](../../src/tools/agent-manager/stores/agentStore.ts) 与 [`import-config.ts`](../../src/backend/agents/import-config.ts) 创建新智能体时同样使用 `20`。
2. **执行入口的 `?? 5` 仅在未走迁移的测试桩对象上触发**：正常持久化的 Agent 进入 `runChatOrchestration` 时 `maxIterations` 均已存在，仅部分直接构造残缺 Agent 对象的单元测试（如 `tool-calling.test.ts`）会命中 `?? 5` 兜底。

**处理方案**：将 [`chat-orchestrator.ts`](../../src/backend/chat/execution/chat-orchestrator.ts) 的兜底值对齐至 `DEFAULT_TOOL_CALL_CONFIG.maxIterations`（`20`），并同步核对依赖默认 5 次上限的关联单测用例，无需额外设计历史版本分叉兼容逻辑。

## 4. 共同的状态与所有权契约

### 4.1 配置编辑的四类信息

| 信息                      | 所有者                                      | 作用                                                                  |
| ------------------------- | ------------------------------------------- | --------------------------------------------------------------------- |
| 后台已确认配置与 revision | 后台配置服务；前端 store 维护对应已确认快照 | 为工具执行和公共选择器提供一致的配置依据                              |
| 草稿及编辑基线            | 当前编辑会话（`useDraftSession`）           | 承接输入、校验、`editVersion`、dirty 和冲突后的继续编辑               |
| 本次提交快照              | 单次保存操作                                | 固定实际提交内容、`submittedVersion`、`baseRevision` 及成功或失败结果 |
| UI 选择与布局状态         | 组件或现有 Pinia store                      | 当前渠道、面板展开等界面交互                                          |

建议数据流：

```text
已确认快照 + revision → 编辑草稿 + baseRevision + editVersion
                              ↓ 提交固定快照 (submittedVersion, baseRevision)
                       后台事务 / 版本检查
                         ↙              ↘
              成功：推进已确认基线     失败：保留草稿与可重试状态
              及 savedVersion
```

自动保存需要尊重编辑水位线时序：提交 A（`submittedVersion = 1`）等待期间产生输入 B（`editVersion = 2`），A 成功只能将 `savedVersion` 推进到 `1` 并更新 `baseRevision`。只有当 `editVersion === savedVersion` 时才清空 dirty 并对齐表单规范化值；若期间已有新输入 B，则保留当前草稿并继续调度 B 的保存。

### 4.2 异步探测的所有权

任务在启动时确定所属编辑会话及执行目标。切换页面或渠道影响展示和取消；请求中的凭证与地址保持配对。结果过期过滤、取消后续派发和固定执行快照承担不同职责，三者需要在完整调用链上衔接。

## 5. 自研轻量草稿契约设计（替代外部库引入）

### 5.1 放弃引入第三方异步缓存与表单库的依据

本轮评估了 `@pinia/colada`、`@tanstack/vue-query` 与 `vee-validate`，结论为**不引入新依赖，直接采用自研轻量 Composable + 既有 Store 契约**：

1. **数据形态决定无需服务端查询缓存框架**：`llm-profiles` 与 `ocr-profiles` 属于全仓多工具同步读取（`enabledProfiles`、`getProfileById`）的常驻内存小体量配置单例，并非需要分页、垃圾回收或聚焦重拉的远端 HTTP 资源。引入 Query 库仍需自行桥接跨窗口通知与同步计算属性，反而造成 Pinia 与 Query 缓存的双轨同步负担。
2. **复杂嵌套编辑与防抖自动保存不适合重型表单抽象**：`LlmProfile` 包含模型列表弹窗、多密钥管理弹窗与动态 `options`，且采用 1 秒防抖自动保存。在 Element Plus 之上叠加 `vee-validate` 处理深层数组变更与“保存中继续输入不重置基线”，胶水代码复杂度高于直接维护版本号状态机。
3. **仓库已有成熟模式可循**：[`agentStore.ts`](../../src/tools/agent-manager/stores/agentStore.ts) 的 `saveAgentDraft` 已实现基于 `repositoryRevision` 的草稿基线保存与合并；结合 VS Code `TextFileEditorModel` 的 `versionId` 水位线模型，可用轻量 TypeScript Composable 实现编辑水位线和保存回执契约。

### 5.2 轻量草稿自动保存模型（`useDraftAutoSave`）

为设置页提取通用的轻量草稿会话原语，供 LLM 与 OCR 设置页共用：

- **核心状态**：
  - `committedSnapshot` / `baseRevision`：当前草稿所基于的已确认配置快照与后端版本号。
  - `draft`：当前表单绑定的深拷贝可编辑对象。
  - `editVersion`（单调递增整数）：每次用户修改草稿时自增。
  - `savedVersion`（整数）：最近一次成功持久化对应的 `editVersion`。
  - `inFlightVersion` / `lastError`：当前在途保存的版本与最近一次保存错误（用于保留失败重试状态）。
- **核心不变量**：
  - `isDirty = editVersion !== savedVersion || lastError !== null`（不再仅靠 `draft` 与共享乐观 `profiles` 的 `JSON.stringify` 相等判断跳过保存，彻底解决 F02）。
  - 提交时固定 `{ payload: clone(draft), submittedVersion: editVersion, expectedRevision: baseRevision }`。
  - 提交成功时：更新 store 的已确认快照与 `baseRevision = receipt.revision`，令 `savedVersion = submittedVersion`，清空 `lastError`。若此时 `editVersion > savedVersion`，说明保存等待期间用户继续进行了输入，不覆盖 `draft`，并立即衔接下一轮防抖保存。
  - 提交失败时：公共 store 的已确认快照保持不变（彻底解决 F03），记录 `lastError`；草稿保留在界面中，允许用户直接重试或修改后再次触发保存。
  - 检测到外部更新（如跨窗口通知或同进程局部 patch 推进了 revision）：若当前 `!isDirty`，直接将草稿与 `baseRevision` 刷新到最新已确认快照；若当前 `isDirty`，按字段或显式冲突提示处理。

### 5.3 Store 侧的配套收口（`useLlmProfiles` / `useOcrProfiles`）

- **公共读取只暴露已确认状态**：`profiles` 始终对应已完成持久化（或初始加载完成）的 `committedProfiles`，移除“先改共享 `profiles.value`、失败再条件回滚”的脆弱乐观写入。
- **显式传递 `expectedRevision`**：编辑器保存时将草稿持有的 `baseRevision` 传给 `saveProfile(draft, { expectedRevision })`，由后端 `configurationRuntime.save` 执行真实的 CAS 冲突检测（解决 F04）。
- **新增队列内局部更新接口**：为非设置页的单字段修改（如 `useMediaGenParameterState.ts` 更新模型 `iterativeRefinement` 能力）提供 `patchProfileModel(profileId, modelId, patch)`，在写队列内基于最新 `committedProfiles` 与 `revision` 原子演进并落盘，避免外部模块用陈旧全量对象覆盖设置草稿。

## 6. 建议落地切片与收口范围

| 切片                    | 内容                                                                                            | 收口依据                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| A：凭证目的地绑定       | 修复 F01，服务层持有批次快照和取消信号                                                          | 切换渠道后，旧批次保留原目的地或结束派发，不跨渠道写健康状态                       |
| B：轻量草稿与保存契约   | 实现轻量草稿会话原语，在 LLM 与 OCR 设置统一修复 F02 / F03 / F04，并补充局部模型能力 patch 接口 | 保存失败可重试；公共读取与后台确认一致；改名称保留外部已更新的模型能力             |
| C：开发工具与默认值修复 | 修复 F05（源码目录监听）、F06（ARM64 架构名映射）并对齐 Section 3 的 `maxIterations` 兜底值     | 修正新依赖能触发重建；同版本 ARM64 本机 Bun 可正常复用；`maxIterations` 默认值统一 |

本轮施工范围围绕这些可复现风险，沿用后台已有的事务、revision、配置存储和宿主通信机制，不引入任何新的第三方运行依赖。

## 7. 已有验证与后续验证重点

本轮前序审查已运行 8 个关联测试文件、49 个用例，均通过；同时成功构建后台 Worker，得到 704 个源码输入。关联用例通过后仍复现上述问题，说明需要补充对应行为场景。该结果对应当时工作区，后续并行修改需按影响重新判断。

定向复现使用模拟传输和虚构 Key；凭证问题的结论来自请求参数组合，未使用真实凭证发起网络探测。配置问题通过可控的持久化失败、等待中的保存以及模拟后台版本检查观察；开发监听使用真实临时文件事件。一次性复现材料位于已忽略的 `.tmp/review-current-changes/`，本文的触发过程用于保留可复现依据。

后续修复优先复用相关测试并补充公开行为断言：

- 批量探测中切换渠道，核对每次调用的凭证、目的地与健康状态归属绑定。
- 保存失败后草稿仍可继续编辑和重试，公共配置保留已确认值。
- 保存等待期间继续输入，完成旧提交后新输入仍待保存。
- 设置草稿与外部模型能力更新并存，保存名称时保留外部修改，或明确提示版本冲突。
- 新增依赖导致构建失败，修正该文件能自动重建。
- 平台匹配时复用本机 Bun，版本或目标不匹配时沿用资产准备流程。

涉及前端实现的切片按仓库要求运行相关测试、类型检查和 Vite 构建；涉及真实 IPC 与窗口生命周期的行为在实际桌面宿主复核。

## 8. 参考资料

1. [VS Code：`TextFileEditorModel`](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/services/textfile/common/textFileEditorModel.ts)，参考 `versionId`（编辑版本）、`bufferSavedVersionId`（已保存版本）与连续保存的时序衔接。
2. 仓库现有实现对照：[`agentStore.ts`](../../src/tools/agent-manager/stores/agentStore.ts)（`saveAgentDraft`）、[`configurationRuntime.ts`](../../src/llm-apis/configuration/configurationRuntime.ts)（`LLM_CONFIG_CONFLICT` 事务校验）与 [`migration.ts`](../../src/shared/agents/migration.ts)（`migrateCoreDetails`）。

## 9. 施工记录（2026-11-15）

### 范围与实现

本轮按 A / B / C 三个切片实施，沿用现有配置事务、密钥仓库和宿主通信。草稿状态限于当前设置页会话。

- **A 已完成**：弹窗一次提交整批 Key，由 `probeKeyBatch` 固定渠道、模型、Key 列表和执行快照，串行等待每次请求完成。切换渠道、关闭弹窗和离开设置会话会取消批次，并向在途调用传递 signal；健康状态始终写回启动渠道。
- **B 已完成**：`useDraftAutoSave` 统一编辑水位线、提交快照、失败重试与规范化回执。LLM 和 OCR 的公共配置在持久化成功后更新。渠道切换时保留各渠道草稿和失败状态；保存期间的新输入沿自身成功回执继续保存。
- **版本冲突**：全量草稿携带编辑基线。当前渠道发生外部更新时，干净表单自动刷新；脏表单保留输入并提示冲突，可显式放弃草稿后刷新。其他渠道更新且当前渠道基线内容保持一致时，可安全推进集合 revision。
- **领域更新**：新增 `patchProfileModel`，两个媒体上下文开关均在写队列内修改模型能力。排序、启停和删除同样在队列中从最新已确认配置演进；导入和元数据刷新调用方移除了旧的乐观回滚逻辑。
- **C 已完成**：源码范围接收新文件和新子目录事件；根目录配置输入使用浅监听。ARM64 本机名显式转换为资产名 aarch64。执行迭代兜底复用 `DEFAULT_TOOL_CALL_CONFIG.maxIterations`，保留测试中显式指定的独立上限。

### 实施细节与收口

- 草稿原语保留渠道级会话，便于切换后继续重试失败输入；原先的 60～80 行估算已调整，实际实现包含计时器、会话清理和规范化回执处理。
- 新建唯一渠道 ID 作为队列内插入处理；现有渠道全量保存继续使用编辑时 revision。OCR revision 为进程内的已确认版本水位，持久化继续复用现有 ConfigManager。
- 实跑发现构建输入包含根目录 `package.json`。递归监听该父目录会把运行数据和构建产物纳入监听，引发反复重建；现将根配置与递归源码目录分开，并加入真实文件事件回归。
- 失败保存保留公共已确认数据；显式刷新失败也保留已有公共快照。删除成功后再清理草稿，删除失败可继续编辑。
- 日志、验证输出和构建中间产物位于 `.tmp/settings-state-management/`；界面样例使用独立 Electron 开发实例。

### 验证

- 相关 Vitest：10 个文件、78 个用例通过，覆盖已确认快照、失败重试、连续编辑、冲突、草稿刷新、删除失败、Key 批次、ARM64 和真实文件监听。
- 后台编排单测：1 个文件、2 个用例通过，覆盖缺失迭代上限时的共享默认值和显式上限。合计 11 个文件、80 个用例通过。
- `bun run check:frontend` 与 `bun run build:vite` 通过；修改文件的定向 oxlint 通过。Vite 保留现有的大 chunk 提示。
- 后台 Worker 实际构建成功，返回 704 个源码输入；开发实例在源码变化后完成重建与后台重启。根配置与产物目录隔离后运行稳定。
- 真实 Electron：LLM / OCR 新建与防抖保存通过；输入期间公共列表保持已确认值。通过可控的单次保存失败确认草稿保留、重试成功。另一个配置入口保存模型能力后，旧草稿保存收到真实后台版本冲突；显式刷新后改名成功，后台仍保留新能力。
- 本轮沿用原有工作区改动继续实施，未创建 Git 提交。
