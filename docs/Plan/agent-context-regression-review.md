# 桌面聊天、智能体与档案回归排查

2026-12-29 · 复核版本 `5a24afb56` · 13 项已修复

从[工具发现与原文回读](agent-tool-discovery-and-history.md)和后续预设、思绪改动入手，向前检查到智能体导入 `dcfa3270c` 与档案包 `291a63150`。共复现 13 项，含 5 项 P1、7 项 P2、1 项 P3。复现使用隔离数据，聊天部分检查后台生成的请求内容和工具回执。

## 处理结果

- **混合工具目录**。JS 编排只接受已加载的 AIO 内置方法。VCP 桥接、外部插件和聊天运行时方法走原生直调。误用和重名时回执按当轮声明指出具体调用方式。保留原授权和已执行步骤，后续由模型决定如何继续。
- **智能体导入**。预检、弹窗、批量选择共用[聊天模型候选](../../src/tools/agent-manager/utils/agentImportModels.ts)。保留继承调用方的空绑定，优先采用有效推荐，先匹配完整 ID，再兼容可识别的旧前缀。空渠道自动跳过，模型能力变化只要求受影响的角色重选。VCP 同主机有多个渠道时先查遍可用模型，再回退到首项。已导入的角色缺少原始选择记录，保留现有配置，已错绑的角色需手动重选。
- **思绪范围与触发**。静态参数保留单独的 `all` 或有效 UUID，旧轮次、标签清理后范围为空时仅暂停对应集合。显式空门控在预设实际投递后生效。编辑器回填已有条目，切换集合时清掉旧选择。占位符上限和绑定统一为 100。
- **思绪正文与标签**。按原消息位置批量替换，模板只处理一遍。含英文逗号的标签用 `gate-tags-json`，旧 `gate-tags=rust%2Casync` 仍表示两个标签。已经丢失边界的旧占位符需从原始标签数组重新生成。
- **工具环境、回读与头像**。动态环境随工具说明实际投递。普通发言中闭合代码围栏里的完整回执示例可搜索和回读，保留真实工具节点过滤。头像导出复用本地单文件名与图片扩展名规则。

## 复测记录

- 定向测试共 477 项通过，覆盖后台 9 个文件 342 项、前端和共享模块 15 个文件 135 项。类型检查、Vite 生产构建和 `git diff --check` 通过。构建仍提示部分分包较大、同一模块混用静态和动态导入。
- 用截图中的 B 站方法名和本地方法建立混合目录，实际运行 QuickJS。误用时回执指向可解析的原生函数，同名短名停在派发前，指定完整名称可区分来源。通过应用渠道向 `deepseek-flash` 和 `gpt-6.3-astra` 发出同一条优先使用编排的搜索请求。两者首轮都直接调用 `vcp_BilibiliFetch__BilibiliSearch_a0f0967c3d63`，收到样例回执后都答对「芦苇湾的来客，M-396」。两轮分别合计 2,447 和 1,137 Token。使用合成声明和样例数据，外部 B 站插件未接入这次验证。
- 隔离 Electron 中检查预检、确认参数、模型能力变化和静态编辑器切换。另把四个角色的提交参数交给后台导入任务，从隔离仓库读回 `llama3:latest`、`llama3:latest`、`chat`、`llama3:latest`。同主机多渠道反例先复现误选 `other`，修复后命中后一个渠道的完整 ID。
- 原生思绪库 7 组回放通过。105 条样例在上限 50、51、100 时得到 50、51、80 条，保留原生检索的默认候选预算。检查最终消息中的门控、正文和工具环境位置。头像测试实际写入四个文件名，解包后比对原图字节。
- 再次在测试进程里故意传错 UUID，前端指定条目、后台预览和召回服务均报错。故意丢弃手动改选时，提交测试指出原模型与改选模型的差异。门控测试改用真实触发判断，原生协议用例显式关闭环境增强，默认开启时的工作区内容和位置单独验证。

以下保留修复前的复现条件和旧测试结果，供后续回归对照。

## 混合工具目录

### P2 · BilibiliSearch 可直调，编排却反复提示换方法名

用户截图里，模型先试 `BilibiliSearch`，再试 `vcp_BilibiliFetch__BilibiliSearch_a0f0967c3d63`。两次都显示已派发 0 次，接着又单独调用了 B 站工具。

用模拟的 `vcp:BilibiliFetch` 桥接声明和一个本地查询方法建立原生工具计划，运行实际 QuickJS 编排。生成的原生函数名与截图逐字相同。原生解析可定位到桥接方法，脚本内尝试短名、完整函数名和 `vcp:BilibiliFetch:BilibiliSearch` 均得到截图中的错误，派发记录为空。本地查询对照派发一次。另把本地方法也命名为 `BilibiliSearch`，短名会绑定到本地工具。该对照只验证绑定，现场是否有同名方法未知。本次未连接外部插件。

[编排声明](../../src/shared/tool-calling/native-directory.ts)让模型照抄工具声明中的完整函数名。[注册逻辑](../../src/backend/chat/execution/native-tools.ts)把桥接方法放入原生可调用表，同时复用按需投递的筛选函数，把它排除在脚本可调用表之外。[脚本执行](../../src/backend/chat/execution/native-batch.ts)在派发前绑定方法，查不到和重名共用一条错误。按[原实施范围](agent-tool-surface-cleanup.md)，当时只接入了桌面 AIO 自有工具。

修复后按当轮已声明的方法区分以下情况。

| 模型传入的名称 | 当前处理 |
| --- | --- |
| 唯一命中可编排方法 | 继续走现有参数校验、审批和派发 |
| 唯一命中仅支持直调的方法 | 回执给出本轮原生函数名，提示在脚本外直接调用。用户界面展示工具名和操作建议 |
| 短名同时命中多个来源 | 请模型用完整函数名区分，标明每个候选的调用方式，保留已约定的合并搜索入口 |
| 本轮未声明 | 按现有目录提示加载或重新选择，只引用本轮获准的方法 |

脚本失败后由模型根据已完成步骤继续，避免重复写入。桥接方法进入编排需要另行验证返回值、审批和取消，本次保留脚本外直调。

[旧目录测试](../../src/backend/chat/execution/native-directory.test.ts)在混合目录中只确认 `orchestrate` 出现。已在[脚本测试](../../src/backend/chat/execution/tool-script.test.ts)沿用这组声明，检查错误回执给出的函数名能否通过本轮原生解析并指向正确插件，同时检查同名时的实际派发目标。

## 思绪召回

### P1 · 旧角色切到静态模式后可能卡住整次请求

旧编辑器切换模式时保留 `whenParams`。用一个已启用的集合，保存 `when: "static"`、`whenParams: ["3"]`、`autoInjectIfMacroMissing: false`，预设留普通正文。也可把轮次换成旧标签 `["rust"]`。

[迁移](../../src/shared/agents/agent-schema.ts)清理了旧开关，[自动召回](../../src/backend/chat/pipeline/processors/recall-processor.ts)随即把残留值当成条目 ID。[Electron 原生读取](../../native/knowledge-addon/src/recall.rs)按 UUID 解析失败，`chat.previewContext` 返回 `CONTEXT_DEPENDENCY_FAILED`，错误提示引向 Embedding。换成真实条目 ID 或 `["all"]` 可正常加载，空数组则暂停。

在同一角色挂上另一个有效集合后复测，只有有效集合的条目进入最终消息。

### P1 · 显式空门控被自动召回覆盖

集合设为静态、全部启用条目，在预设写 `{{recall::when=gate}}`。[宏](../../src/backend/chat/macro-engine/macros/recall.ts)返回空串，[处理器](../../src/backend/chat/pipeline/processors/recall-processor.ts)只看剩下的占位符，把同一集合按静态模式补回。原生库里两条内容都进了最终消息。点名集合且宏前后有普通正文时也复现。补上未命中的 `::gate-tags=absent` 后，才会跳过读取。

复测对照包括缺少锚点时恢复默认触发、指定 A 暂停时 B 仍可自动补齐、只写目录宏时两者照常召回。

### P1 · 绑定上限 51 至 100 时静默漏召回

[编辑器](../../src/tools/agent-manager/components/agent-editor/sections/RecallBindingItem.vue)按[检索预设](../../src/tools/recall/core/retrievalPipelineContract.ts)允许填到 100。[占位符解析](../../src/shared/chat/retrieval/recall-placeholder.ts)上限为 50，生成时捕获异常后返回空值。用算法召回、最低分 0、两条命中内容，绑定上限 50 时查到两条，51 和 100 时预览成功但原生检索调用为零。自动位置与显式 `{{recall}}` 都受影响。

仅在测试进程把解析上限调到 100，向原生库写入 105 条可命中的记录。上限 50、51 各得到 50、51 条。上限 100 时，自动位置、宏和手写占位符都得到 80 条，与[原生预设的候选预算](../../src-tauri/src/recall/retrieval_modules.rs)一致。修复后的原生回放得到相同结果。

### P2 · 静态占位符可混用两个集合

在[占位符编辑器](../../src/tools/agent-manager/components/editors/RecallPlaceholderEditor.vue)下方选集合 A 与条目 A1，再从上方改成 B，仍能提交 `collection=B::when=static::entries=A1`。编辑已有指定条目时，上方有集合，下方选择器为空，重选集合又会清除原条目。组件实测覆盖了这两条路径。

### P2 · 正文经模板替换后失真

静态条目写入 `$$x^2$$`、`{score}`、`$&`、`{tags}`。预览分别得到 `$x^2$`、`1.00`、`{content}`、空串。[格式化](../../src/shared/recall/retrieval-policy.ts)将内容用作替换字符串，后续步骤又把已填正文当模板。

### P2 · 单个含英文逗号的标签被拆成两个

集合只设一个标签 `Saved,missing`，历史只有 `Saved history`，实测触发原生检索并返回两条内容。[序列化与解析](../../src/shared/chat/retrieval/recall-placeholder.ts)把数组拼接后再编码，丢掉了标签边界。

### P2 · 同一消息第二处召回改写了第一处正文

在原生库保存一个静态条目，正文为 `BEGIN ENTRY 【recall::collection=<本集合 UUID>::when=static::entries=all】 END ENTRY`。绑定该集合的全部条目，预设写 `HEAD {{recall}} MIDDLE {{recall}} TAIL`。预览时，第一份正文中嵌入了第二份，`MIDDLE` 后仍是原始占位符。直接写两次相同的完整占位符也会复现。把条目内容换成普通文字，两处位置都正确。

[处理器](../../src/backend/chat/pipeline/processors/recall-processor.ts)每次从已改写的消息开头查找占位符，`86171a2ee` 的上一版已有这段逻辑。现有测试分别核对分隔符两边的完整正文和份数。

## 智能体导入

### P1 · 自动匹配能把聊天角色绑定到选择器已过滤的模型

[手动选择](../../src/composables/useSelectableLlmModels.ts)过滤 Embedding、Rerank 和裁决模型。[预检弹窗](../../src/tools/agent-manager/components/management/ImportAgentDialog.vue)却从已启用渠道的全部模型生成草稿、检查可用性。在同一个渠道放入专用模型和聊天模型，导入指定专用模型的角色。三类专用模型均可直接确认。弹窗打开后，将原聊天模型的能力改成 Embedding 并保留 ID，也能提交。

### P1 · 完整 ID 已匹配，确认时却换成首个模型

[预检服务](../../src/tools/agent-manager/services/agentImportService.ts)先按完整 ID 查找。`llama3:latest` 存在时可直接匹配。[弹窗](../../src/tools/agent-manager/components/management/ImportAgentDialog.vue)又调用 [getPureModelId](../../src/utils/modelIdUtils.ts) 截掉首个冒号前的部分，用 `latest` 查找，找不到就回退到首个模型。仅放 `wrong`、`llama3:latest` 时，两个指定后者的角色均提交了 `wrong`。`dcfa3270c` 之前已有截断和首项回退逻辑。

两项联合复现使用同一渠道，依次放置 `embed`（Embedding）、`llama3:latest`、`chat`。通过预检、挂载 Vue 弹窗、点击确认，在传输层截取提交参数。将同一批参数交给[后台导入任务](../../src/backend/agents/imports.ts)，空资源转换为空文件列表，任务完成后按角色 ID 从隔离仓库读回。

| 角色原模型 | 保存后的模型 | 观察 |
| --- | --- | --- |
| `llama3:latest` | `embed` | 完整 ID 已存在，仍换成第一项 |
| `embed` | `embed` | 接受了选择器过滤的模型 |
| `chat` | `chat` | 普通 ID 对照正常 |
| 空 | `embed` | 首项回退也选中专用模型 |

首个渠道为空、后续渠道有可用模型时，旧弹窗也需要手动选择才能确认。

## 工具投递与原文回读

### P2 · 工具说明锚点缺席，开启缓存优化后仍带上文件工具环境

只保留一条用户消息，关闭环境增强，启用文本投递和文件工具。把工具说明来源设为 `WRAPPER {{tool_prompt}} {{tool_context::aio-file-operator}}`，分别挂在最后一条用户消息和助手消息之前。检查后台预览的最终消息。

| 锚点 | 上下文缓存优化 | WRAPPER 次数 | 工具定义数 | 文件工具环境数 |
| --- | --- | ---: | ---: | ---: |
| `last_user` | 关 / 开 | 1 | 10 | 1 |
| `last_assistant` | 关 | 0 | 0 | 0 |
| `last_assistant` | 开 | 0 | 0 | 1 |

[组装器](../../src/backend/chat/pipeline/processors/injection-assembler.ts)提前拆出了工具环境，最后直接插入。按[工具说明的生效规则](../user-guide/advanced/agent-tool-calling.md)，锚点缺席时应一起跳过。复测同时检查工具定义和工作区信息，并保留只含环境宏的有效锚点。

### P2 · 代码块里举例工具回执，整条发言无法回读

助手普通发言由 `above`、Markdown 代码块、`below` 组成，代码块中放 `wrapToolResultBatch("example")` 生成的示例。按节点调用 `read_session` 返回错误，搜索 `example` 为零条。单独放旧式回执示例同样被过滤。换成围栏内的 `TOOL_REQUEST` 后读取成功，搜索命中一条。

[回读逻辑](../../src/backend/chat/execution/branch-history.ts)在解析正文前，发现[回执标记](../../src/utils/vcpToolBatch.ts)就跳过整个节点。[原文回读约定](../../src/tools/llm-chat/docs/architecture/context-compression.md)写明围栏中的协议示例按原文保留。复测覆盖普通示例、带工具来源的回执和跨越围栏边界的回执。旧消息若丢失来源且真实回执被完整包在代码围栏内，仅凭正文难以区分两者。

## 用户档案

### P3 · 旧档案的本地头像文件名带中文或空格时导出失败

将同一张 PNG 写到隔离的档案目录，依次用四个文件名作为当前头像。`avatar-1.png` 导出并解包得到 68 字节原图，`头像.png`、`头像 1.png`、`avatar copy.png` 均提示换成本地图片。[头像路径解析](../../src/tools/user-profile-manager/utils/profileAssetUtils.ts)接受这些本地文件名，[导出](../../src/tools/user-profile-manager/utils/profileTransfer.ts)用 `[\w.-]+` 限制了文件名。常规上传会生成新文件名，影响集中在保留原名的旧档案和自定义档案。

## 旧测试复核

- **传错条目 ID 仍通过。** 仅在 Vitest 加载时将[指定条目读取](../../src/backend/recall/placeholder-runtime.ts)的 `getEntries(entryIds)` 改为 `getEntries(["wrong-id"])`。[检索测试](../../src/tools/recall/logic/__tests__/placeholderRetrieval.test.ts) 4 项、[后台预览](../../src/backend/chat/context-runtime.test.ts)与[召回服务](../../src/backend/chat/recall.test.ts)筛选出的 5 项仍全绿。模拟读取忽略了传入 ID，且用例中的 `entry` 本身也过不了真实 UUID 解析。真实原生库对照已确认指定一条时只读到该条。
- **门控用例把结果写死。** [处理器测试](../../src/backend/chat/pipeline/processors/recall-processor.test.ts)中名为“honors their triggers”的场景用 `history`、`query` 触发 `rust`，模拟服务固定返回激活。该例只覆盖了参数传递和位置。宏测试仅看到空串，漏掉了下游的自动补齐。
- **9 个失败源于环境配置。** 本轮 6 个后台测试文件共 322 项，313 项通过。9 个失败集中在[原生工具协议测试](../../src/backend/chat/single-node-runtime.test.ts)。测试角色沿用默认环境增强，实际请求多出含 Shell 和工作区说明的系统消息，旧断言要求首轮只有用户历史。仅在测试进程关闭角色环境增强，保留断言，同组 13 项全部通过。
- **导入测试只覆盖了普通模型 ID。** [弹窗测试](../../src/tools/agent-manager/components/management/__tests__/ImportAgentDialog.test.ts)直接触发选择器更新，检查确认事件。删除模型已有覆盖，保留 ID 改变能力、冒号 ID 和首项回退仍有缺口。
- **故意丢掉手动改选，20 项旧测试仍全绿。** 仅在 Vitest 加载时把 [commitImportAgents](../../src/tools/agent-manager/services/agentImportService.ts) 的提交值从 `finalModelId` 改成 `config.modelId || finalModelId`。弹窗、[导入服务](../../src/tools/agent-manager/services/__tests__/agentImportService.test.ts)和[提交客户端](../../src/tools/agent-manager/services/agentImportClient.test.ts)的原有用例全部通过。弹窗只验了确认事件，服务测试的提交样例恰好缺少原模型。临时补一个原值为 `original`、改选为 `replacement` 的样例，检查发给后台的模型。原实现 21 项通过，故意改坏后只有这个样例失败。这项实验验证的是旧测试的检出能力，当前实现能提交手动改选的值。
- **回读测试只举了工具请求的例子。** [现有用例](../../src/backend/chat/execution/branch-history.test.ts)覆盖围栏中的请求，回执走了另一条提前返回路径。现已成对检查普通发言中的回执示例和真实工具节点，分别验证搜索与按节点阅读。
