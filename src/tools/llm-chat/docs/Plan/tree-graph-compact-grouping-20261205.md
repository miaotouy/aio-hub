# 树图紧凑密度与同链过程成组计划（2026-12-05）

> 承接 [树图体验补齐与维护计划](./tree-graph-alignment-20261205.md)，聚焦树图视图（`force-graph`）的空间密度优化与无分叉同链过程成组（A + B 方案）。

## 1. 目标与交付节奏

1. **第一阶段（紧凑密度）**：收紧单张 `GraphNode` 的视觉体积，并同步下调 `useGraphD3Simulation` 的高度下限与布局间距，可独立开关并交付验证。
2. **第二阶段（成组投影、增量与布局闭环）**：实现树拓扑感知的同链成组投影（含过程胶囊）、源节点/画布组双轨增量维护、D3 展示拓扑解耦，以及连线预览/提交统一映射。
3. **第三阶段（组内交互贯通与开关开放）**：打通组内 `selectedMemberId` 在悬停工具栏、右键菜单、双击切分支、详情弹窗、只读透视与跨分支搜索中的透传链，开放 `compactGrouping` 开关并完成回归与桌面窗口走查。

---

## 实施进度

- [x] 补齐展开选择、展示深度、搜索选中和追加分叉说明。
- [x] 紧凑密度、卡片与 D3 布局参数联动。
- [x] 同链分组、源消息／画布组索引、局部更新与展示拓扑。
- [x] 选中分段、过程胶囊、详情与搜索、连线与子树拖拽适配。
- [x] 完成相关回归、类型检查、Vite 构建与独立桌面窗口走查，回写结果。

本轮保留 A+B 范围。删除、移树及一般历史恢复沿用结构对账，通用结构增量优化继续由性能专项安排。组内展开和选中选择仅保留在当前会话的视图实例中。

## 2. 配置项与入口

在 [`src/shared/chat/types/settings.ts`](../../../../shared/chat/types/settings.ts) 与 [`src/shared/chat/default-settings.ts`](../../../../shared/chat/default-settings.ts) 的 `graphView` 中新增两项（由 [`mergeContextDefaults`](../../../../shared/chat/settings.ts) 自动补全旧配置）：

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `nodeDensity` | `"comfortable" \| "compact"` | `"comfortable"` | 节点卡片密度与对应布局间距基数 |
| `compactGrouping` | `boolean` | `false` | 将无分叉同身份连续节点与静默工具过程合并成组卡 |

入口位于 [`FlowTreeGraph.vue`](../../components/conversation-tree-graph/flow/FlowTreeGraph.vue) 右上角视图设置 `el-popover`：密度选项在阶段一开放，成组开关在阶段二、三全部打通后开放。

---

## 3. 阶段一：紧凑单卡与 D3 间距联动（A 方案）

### 3.1 卡片瘦身（`GraphNode.vue` + `GraphNodeContent.vue`）

`FlowTreeGraph.vue` 向容器或节点传入密度状态（如 `.is-compact-density`），紧凑态样式收紧如下：

- **外框与内边距**：`GraphNode.vue` 的 `min-width` / `max-width` 从 `200px–300px` 收紧至 `184px–264px`；内边距从 `16px 16px 24px` 改为 `10px 12px 12px`（移除底部 `24px` 硬占位，`GraphNodeMenubar` 本身绝对定位在 `bottom: -48px`）。
- **头部与信息行**：`Avatar` 尺寸从 `48px` 降至 `24px`；名称、模型短名与相对时间/状态压缩至单行或多行紧凑排布。
- **内容与附件**：思考标签改为单行截断；正文预览由 6 行（`-webkit-line-clamp: 6`）收紧至 3 行；`AttachmentCard` 降为紧凑尺寸（如 `medium`），避免单条附件撑高整层。

### 3.2 D3 高度下限与密度刷新（`useGraphD3Simulation.ts`）

当前 [`useGraphD3Simulation.ts`](../../components/conversation-tree-graph/flow/composables/useGraphD3Simulation.ts) 在静态布局与初始估高中使用硬编码常量（`baseHeight = 140`、`levelGap = 280`、`nodeHorizontalPadding = 120`、`verticalGap = 60`、静态层高下限 `140`、`collide` 额外半径 `40`）。

- 按 `nodeDensity` 提供两套布局参数：
  - `comfortable`：保持现有基数（估高与静态层高下限 `140`、`levelGap = 280`、`nodeHorizontalPadding = 120`、`verticalGap = 60`、`collidePadding = 40`）。
  - `compact`：估高与静态层高下限降至 `72`、`levelGap = 180`、`nodeHorizontalPadding = 72`、`verticalGap = 32`、`collidePadding = 22`。
- 监听 `viewSettings.nodeDensity` 变化时，**主动重新配置并应用 D3 布局**（即使部分节点实测尺寸未变，层间距和水平间隔也必须即时刷新）。

---

## 4. 阶段二：树图同链成组投影与增量链路（B 方案）

### 4.1 共享规则抽离与树拓扑投影（`graphPresentation.ts`）

从 [`messagePresentation.ts`](../../utils/messagePresentation.ts) 导出 `boundary`、`actorKey`、`ownsTool`、`isQuestion` 等纯判定函数，由新建的 `flow/composables/graphPresentation.ts` 复用并叠加树拓扑约束：

1. **分叉即封口**：节点在 `session.nodes` 中的有效子节点数 `> 1` 时，允许作为组尾，但**禁止**其子节点继续并入该组，保证所有分叉连线从卡片底部 `source Handle` 发出。
2. **根节点与特殊节点隔离**：`session.rootNodeId`、`boundary()` 命中的节点（压缩摘要、开局消息、预设显示、知识库引用）强制独立成组。
3. **压缩归属精确比对**：[`buildCompressionRenderState`](../../components/conversation-tree-graph/flow/composables/useFlowTreeGraph.ts) 除 `compressedNodeIds` 外，需维护 `compressedOwnerById: Map<string, string>`（记录成员归属的具体生效压缩摘要 ID）。仅当相邻节点的 `compressedOwnerById.get(id)` 完全一致时才允许并组，防止不同摘要下的压缩成员跨边界合并。
4. **组 ID 锚定**：每组固定以组首节点 ID（`headId = members[0].id`）作为画布节点 ID；单成员组直接退化为原节点 ID。
5. **输出结构**：同时产出：
   - `groups: GraphNodeGroup[]`（含 `id`、`headId`、`tailId`、`members`、`actor`、`slots`、`activityNode`）
   - `memberToGroupId: Map<string, string>`
   - `groupEdges`（按组外父子关系生成的画布边集合）

### 4.2 过程胶囊范围（与线性整轮折叠的边界）

当前 [`messageProcesses.ts`](../../utils/messageProcesses.ts) 同时包含 L2 连续静默步骤（`kind: "process"`）和 L3 基于 `generationSnapshots` 的整轮折叠（`kind: "turn"`）。

- **树图本次范围**：组内仅引入 **连续静默步骤胶囊（对应 `messageProcesses.ts` 的 `silent` / `exposed` / `stepsTitle` 规则）**。带可见正文、附件、生成图片、消息级异常诊断、禁用状态或待审批工具的节点留在胶囊外作为独立分段；连续 `>= 2` 个静默节点（`tool` 或仅含思考/工具请求的无正文 `assistant`）折为过程胶囊。
- **不引入 L3 `turn` 折叠**：树图需保留中间文本分支与跳转对照，本次不把含中间过场正文的整轮折叠进单一“用时”入口。
- **历史工具失败**：同组已有后续助手消息时，完成态工具调用中的失败、拒绝和取消随静默过程一起折叠，入口显示按调用 ID 去重的异常数量；末端工具失败和消息级错误保留独立分段。
- **展开选择**：由 `useFlowTreeGraph` 按当前会话作用域维护 `processExpansionChoices: Map<string, boolean>`（会话切换时清理）。有值时遵从用户手动展开／收起选择，无值时运行中默认展开、完成后收起。

### 4.3 源节点与画布组双轨增量（`useFlowTreeGraph.ts`）

成组后画布节点集合（`flowNodeById`）仅包含组首 ID，必须与源节点集合严格区分：

1. **纯追加判定（`tryAppendNodes`）**：
   - 将现有判断基准从 `flowNodeById.keys()` 改为**源节点索引**（`renderedParentById.keys()`），避免组内第 `2..N` 个成员被反复误判为新增节点。
   - 若开启成组，新节点追加后可能触发三种情况：
     - **原地并入已有单尾组**：父节点原为某组尾、此前无其他子节点且身份/归属满足并组条件 → 仅通过 `nodeDataUpdater` 原地更新该组卡 `data` 与 `memberToGroupId`，不新增画布节点与边；
     - **触发原组内部或尾部切分**：父节点已有其他子节点，或向组内中间成员追加导致分叉 → 走结构重投影与增量对账；
     - **形成新独立组卡**：走 `addNodes` / `addEdges` 并同步更新源节点与组节点双索引。
2. **结构与分组规则变化监听**：
   - 除 `parentId` 与压缩签名外，结构/投影监听器需覆盖决定分组边界与胶囊归属的字段：`role`、`isEnabled`、`status`（仅影响 `exposed`/运行态判定）、`agentId` / `agentDisplayName` / `agentName` / `modelId` / `profileId` / `userProfileId` / `origin`、`vcpResponse?.requestId`、`toolCallsRequested`、`toolCall` / `toolCalls`、`isPresetDisplay`、`isGreeting`、`knowledgeReference*`、附件与诊断字段变化。
   - 当节点变化**不改变组拓扑与成员归属**时，经 `dirtyNodeIds -> memberToGroupId` 定点刷新所属组卡 `data`；一旦重投影前后组的成员列表或父连接发生变化，则按影响集合重建受影响组与邻边，或进入结构对账。
3. **压缩摘要展开/收起与搜索定位顺序**：
   - `toggleCompressionExpanded` 切换摘要展开态后，若影响成员代表映射或组间连边，重投影受影响组与连边并同步 D3 拓扑。
   - `locateNode(messageId)` 执行顺序：
     1. 通过 `memberToGroupId` 找到目标所属画布组节点 `groupId`；
     2. 始终将 `messageId` 写入 `selectedMemberByGroupId`；若位于收起的过程胶囊内，先展开对应胶囊；
     3. 等待 `nextTick()` 与节点尺寸回写（如有展开高度变化）后，调用 `fitView({ nodes: [groupId], ... })`；
     4. 将组内过程滚动区滚动至 `[data-message-id="${messageId}"]` 并高亮选中段。

### 4.4 D3 展示拓扑解耦（`useGraphD3Simulation.ts`）

- 将 [`useGraphD3Simulation.ts`](../../components/conversation-tree-graph/flow/composables/useGraphD3Simulation.ts) 中直接消费 `session.nodes` 的 `stratify()` 与 `calculateDirectChildrenCount(session.nodes)` 改为消费**当前画布展示拓扑**（由 `nodes.value` 与 `edges.value` 构建父子关系；存在多棵孤立组件时使用虚拟根挂载后再剥除）。
- 保证成组隐藏的中间成员不再参与 D3 树布局计算、层级计数与碰撞占位。
- `buildNodeDepthMap`、`data._nodeDepth` 与 `D3Node.depth` 统一使用展示拓扑深度，静态布局据此累计层高；使用虚拟根时扣除其额外深度。

---

## 5. 阶段三：动作链贯穿与连线统一映射

### 5.1 动作目标贯穿整个事件链

当前 [`FlowTreeGraph.vue`](../../components/conversation-tree-graph/flow/FlowTreeGraph.vue) 将复制、切换启用、删除、查看详情、重生成、创建分支、截图全部直接传入画布 `id`；`handleNodeDoubleClick` 与 `handleNodeContextMenu` 同样直接消费画布 `id`。

- **组内选中态管理**：`useFlowTreeGraph` 维护 `selectedMemberByGroupId: Map<string, string>`（节点被删除、移出该组或会话重置时回退到组尾 `tailId`；默认优先级为显式选中 > 组内 `activeLeafId` > `activityNode` > `tailId`）。用户手动点击选中某个分段后持续保留，直到目标失效或再次切换。
- **全入口解引用**：
  - `GraphNode.vue` 向外 emit 动作事件时显式附带目标 `memberId`（与 `GraphNodeMenubar` 所绑定的当前选中成员一致）。
  - `FlowTreeGraph.vue` 的 `handleNodeDoubleClick`、右键 `handleNodeContextMenu`、以及 `readonly` 模式下的只读“查看详情”按钮统一通过 `resolveGroupActionTargetId(groupId)` 获取当前目标 `memberId`。
  - 多成员组卡片的悬浮 `GraphNodeMenubar` 与右键菜单顶部标明当前作用域（如 `分段 2/4`），`copy` / `delete` / `regenerate` / `create-branch` / `view-detail` / `screenshot` 均精准落到该源节点。

### 5.2 组卡内部展示与防误触（`GraphNodeContent.vue`）

- 组卡头部复用 `group.actor` 展示（含活动成员状态与段数徽章，如 `4 段`）。
- 组内分段列表顺序渲染普通分段与过程胶囊：
  - 普通分段点击切换选中态（`.is-segment-selected`），虚线分隔；非末段仅在选中或存在异常诊断时展开详细统计。
  - 过程胶囊展开后使用限高滚动容器（如 `max-height: 220px; overflow-y: auto;`），挂载 **`nodrag nowheel`** 类，防止内部滚动和点击步骤被 Vue Flow 拦截为画布平移或缩放。
  - 组尾复用 `MessageGroupFooter`，摘要展示最近一段请求的统计，可展开查看各段数据；悬停或选中分段提示当前操作对象。

### 5.3 连线预览与提交统一映射（`useGraphConnectionPreview.ts` 与 `useGraphSubtreeDrag.ts`）

修正 [`useGraphConnectionPreview.ts`](../../components/conversation-tree-graph/flow/composables/useGraphConnectionPreview.ts) 中 `handleNodeMouseEnter`（先传 `sourceNodeId` 后传 `nodeId`）与 `handleEdgeConnect`（先传 `targetId` 后传 `sourceId`）预检参数顺序不一致的问题，收口为统一映射函数：

- **共用端点解析**：
  - 源组（连线 `source` 侧，即从底部 `source Handle` 拖出）→ **`newParentId = sourceGroup.tailId`**。
  - 目标组（连线 `target` 侧，即连入顶部 `target Handle`）→ **`nodeIdToMove = targetGroup.headId`**。
  - `handleNodeMouseEnter` 预览校验与 `handleEdgeConnect` 实际提交调用同一套端点解析与 `checkConnectionValidity(nodeIdToMove, newParentId)`（同时按拖拽起点 `handleType` 兼容正向/反向起手）。
- **多成员组移动边界**：
  - 当 `targetGroup.members.length > 1` 且未按住 `graftSubtree` 修饰键时，禁止单点 `moveNode`（避免组首移动导致后续成员被旧父节点收养而撕裂组结构）：预览阶段即判定为无效目标，松手时给出提示引导使用子树嫁接修饰键或在详情中处理。
  - 按住 `graftSubtree` 修饰键时，对 `targetGroup.headId` 执行 `graftBranch(headId, newParentId)`，整体嫁接整组及下游子树。
- **子树拖拽适配（`useGraphSubtreeDrag.ts`）**：计算拖动后代集合时，将原树所有后代 ID 经 `memberToGroupId` 映射到画布组节点 ID（排除当前被拖组自身），确保连带拖动所有下游组卡。

---

## 6. 验证计划

每个阶段完成后依次执行对应回归与检查，最终全部通过后再默认开放相关开关或合并交付：

1. **单元测试**：
   - 新增 `graphPresentation.test.ts`：覆盖分叉截断、身份/工具归属合并、不同压缩摘要隔离、静默过程胶囊归集、组尾/组首指针。
   - 扩充 `useGraphD3Simulation.test.ts`：覆盖紧凑密度参数刷新、静态层高下限、展示拓扑 `stratify()` 与多连通分量兜底。
   - 扩充 `useFlowTreeGraph.test.ts`：覆盖成组态下 `tryAppendNodes`（不重复识别组内成员）、流式内容定点刷新、分组规则变更重投影、过程胶囊展开与 `locateNode`、选中段动作透传与只读边界。
   - 扩充连线预览/提交单测：验证 `handleNodeMouseEnter` 与 `handleEdgeConnect` 端点映射一致及多成员组普通移动阻断。
2. **静态检查与构建**：`bun run build:tsc`、`bun run build:vite`、改动文件 Oxlint。
3. **桌面窗口走查**：在隔离 Electron 实例中验证紧凑单卡、多轮工具调用成组、组内过程滚动与分段操作、跨分支搜索定位和连线嫁接，核对控制台无异常及实机截图。

## 7. 实施与验证记录（2026-12-05）

- A+B 三阶段已完成，默认保持舒适密度，成组由视图设置独立开启；架构、用户手册和计划索引已同步。
- 相关回归通过 13 个文件、66 项用例，覆盖分组规则、展示深度、流式更新、追加与拆组、搜索选中、只读详情和连线映射。最终类型检查、Vite 生产构建、改动文件 Oxlint 均通过。构建保留现有依赖 eval 与大分块提示。
- 隔离 Electron 实例使用合成会话验证：10 条源消息投影为 6 张卡；关闭成组恢复 10 张独立卡；舒适／紧凑切换同步更新卡片与布局。工具步骤搜索定位后选中 tool1、展开过程胶囊，详情目标同为 tool1，阅读分支仍为 final。
- 组尾追加保持画布节点数组及无关卡片数据引用；向组内中间步骤追加分叉后拆分为正确的上下游组。嫁接经真实页面回调提交，预览有效性与组首移至新父节点的结果一致，后续工具链父子关系保留。连线端点及正反向起手另由单测覆盖。
- 运行态截图与诊断已检查。快速切换过程中诊断记录了一次 ResizeObserver 通知提示，随后复核未再新增异常；保留本次产物供复查。性能验证覆盖局部更新与引用保持，大规模会话耗时采样沿性能专项继续维护。

本轮收口仍为紧凑密度和同链成组；删除、移树及一般历史恢复继续使用现有结构对账。

### 截图反馈修正：历史工具失败阻断折叠

- 复核截图对应的 45 段记录：7 个批量结果节点包含 8 项失败调用，原先会将整个批次留在外层，同时切碎相邻静默步骤。
- 完成态批次已有后续助手消息时，与其他静默步骤一并折叠；入口按调用 ID 去重显示异常数量。当前末端失败、待审批、附件产物与消息级诊断沿用独立展示。调用异常计数变化定点刷新所属卡片，搜索仍可展开并选中原始步骤。
- 同一记录复投影后为一个 44 步过程入口和最终正文。隔离 Electron 的 45 段复现场景收起高度为 214px，展开区限高 220px 并独立滚动；选中失败步骤、收起和定位最终正文均通过。
- 本轮相关回归 10 个文件、54 项用例通过；类型检查、Vite 构建与 Oxlint 通过，窗口诊断为空。

### 截图反馈修正：智能体头像路径

- 树图原先自行拼接头像路径，漏掉智能体的 `assets/…` 相对路径，导致图片退回名称首字。`getRoleDisplay` 统一复用智能体和用户档案已有的头像解析函数，涵盖消息快照、当前配置与旧目录迁移。
- 使用截图会话实际引用的头像文件，在隔离 Electron 中确认普通卡片与 45 段成组卡片均显示图片。相关回归 3 个文件、26 项用例，类型检查、Vite 构建和 Oxlint 通过。
