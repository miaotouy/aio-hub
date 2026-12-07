# 输入区思考强度快捷控件

日期：2026-12-06（2026-12-07 二次修订）。状态：已完成。范围：`llm-chat` 输入区底栏思考参数快捷控件、临时模型与消息 `@模型` 思考参数解析、渠道模型级默认思考设置、适配层能力透传及后台请求合并。

## 1. 背景与问题

仓库现有模型元数据已支持推理等级、预算和开关控制；输入区需要一个随当前模型切换的快捷入口。

AIO 与单模型客户端存在三处核心差异：

1. **多轨模型入口**：主模型绑定在顶部 `ChatAreaHeader`（修改即持久化写回 Agent）；临时切换模型位于底部输入区（`@临时模型`，生命周期绑定当前会话输入草稿）；此外消息气泡和树图节点上还存在一次性的 `@不同模型重试`（不经输入草稿，直接带 `modelOverride` 发起生成）。
2. **多协议思考能力与白名单语义**：模型能力 `capabilities.thinkingConfigType` 存在 `effort` / `budget` / `switch` / `none` 四态，且请求体受 `enabledParameters` 白名单与 `custom.params` 自定义参数叠加影响，需清晰区分「回退默认」、「显式指定（含显式关闭）」与「被自定义参数覆盖」。
3. **多层参数叠加**：后台请求依次叠加 `agent.parameters`、`session.parameterOverrides`、`custom.params` 与临时覆写，若前端展示与后台请求各算各的，容易出现“控件显示已改，实际发包仍用旧值”的分裂。

方案核心：先统一**唯一真源的生效思考参数计算函数**，再在底栏状态区落地单个自适应思考控件，并在渠道模型设置中补充可选的「模型级默认思考状态」。

## 2. 生效参数解析（唯一真源）

前端控件展示（`useThinkingControl`）与后台发包/统计（`generation-runtime`、`context-runtime`）**必须共同调用同一个共享纯函数** `resolveEffectiveThinking()`（定义于 `src/shared/chat/parameter-config.ts`），并统一采用包含原始分层参数的对象入参，不提前浅合并，确保来源判断与实际发包严格一致。

### 2.1 解析优先级

按从高到低依次解析目标模型的有效思考参数：

1. **自定义参数覆盖（`custom.params`）**：
   - 模型级 `customParameters` 同步参与最终值解析：抽象字段低于显式请求值，原生协议字段覆盖适配器生成值；Agent/会话的同名自定义字段继续优先。控件展示覆盖后的值，并提示到参数面板或渠道模型设置调整。
   - 遵循现有 `buildEffectiveParameters()` 的覆盖语义：当合并后的 `custom` 处于启用态且 `custom.params` 中显式写入了思考相关键（如 `reasoningEffort` / `reasoning_effort` / `thinkingEnabled` / `thinkingBudget` / `thinking`）时，自定义参数最终生效。
   - 此时 `resolveEffectiveThinking()` 返回 `source: "custom"` 及对应实际值，底栏控件按最终结果展示并标示「自定义参数生效中」（引导至参数面板或渠道模型设置调整），守住所见即所发，避免出现控件显示 `low`、实发被自定义参数改回 `high` 的错觉。
2. **请求级临时覆写（`thinkingOverride`）**：
   - 来源：输入草稿的 `temporaryThinking`（或预留给消息 `@模型` 的一次性 `thinkingOverride`）。
   - 若用户显式选择了「恢复默认」（`reasoningEffort === ""` 或 `thinkingEnabled === null`），则**短路跳过第 3 级继承**，直接落入第 4 级兜底。
3. **会话与 Agent 参数（`session.parameterOverrides` → `agent.parameters`）**：
   - 分别传入原始 `sessionOverrides` 与 `agentParameters`：会话覆写优先于 Agent 参数，并结合生效的 `enabledParameters` 白名单判断字段是否启用，精确区分 `source: "session"` 与 `source: "agent"`。
   - **口径 B（继承并按目标模型清洗）**：当存在 `modelOverride`（挂载 `@临时模型` 且 `temporaryThinking` 为空，或消息 `@不同模型` 且未传 `thinkingOverride`）时，先继承当前会话/Agent 的有效思考参数，再按**目标模型**的 `capabilities` 执行严格清洗。
4. **默认兜底（模型级默认 → 上游服务端默认）**：
   - 当第 1–3 级未给出合法且启用的思考参数（或被显式回退到「默认」）时，优先读取目标渠道模型的 `model.defaultThinking`（若已配置且合法，`source: "model-default"`）；
   - 若 `model.defaultThinking` 未配置（`source: "provider-default"`），则请求体**省略对应思考参数字段**，交由上游 API 服务端默认策略决定：
     - OpenAI Compatible / Responses (`effort`)：不传 `reasoning_effort` / `reasoning.effort`；
     - Anthropic Messages (`effort`)：由请求层透传模型能力标志（如 `thinkingConfigType` / `adaptiveThinking`），适配器 `usesAdaptiveThinking()` 优先依据模型能力而非仅靠模型名正则判定，确保即便在自定义模型别名下省略 `reasoningEffort`，仍稳定发送 `thinking: { type: "adaptive" }`；
     - Gemini (`effort`)：不传 `thinkingLevel`；
     - OpenAI 兼容 (`switch`)：不带 `thinking` 字段。

### 2.2 按目标模型严格清洗与输出上限联动

- **严格清洗（不破坏性改写持久化原值）**：
  - `effort` 型：校验 `reasoningEffort` 必须非空且存在于 `capabilities.reasoningEffortOptions` 中；越界值在本次请求中被剔除并回落至第 4 级兜底，同时剔除残留的 `thinkingEnabled` / `thinkingBudget`。
  - `budget` 型：仅保留 `thinkingEnabled` 与 `thinkingBudget`（及联动输出上限），剔除残留的 `reasoningEffort`。
  - `switch` 型：仅保留 `thinkingEnabled`，剔除残留的 `reasoningEffort` / `thinkingBudget`。
  - `none` / 未启用思考：剔除全部思考字段。
- **Budget 输出上限联动（覆盖 `maxCompletionTokens` 与模型默认预算）**：
  - 共享函数 `buildThinkingBudgetPatch()` 统一按**最终生效的输出上限字段**执行 `THINKING_OUTPUT_BUFFER = 4096` 保护：若目标协议支持且当前启用了 `maxCompletionTokens`，其值小于 `budget + 4096` 时优先抬高该字段；否则联动 `maxTokens`（均受 `maxTokensLimit` 上限裁剪）。
  - 当 `budget` 来自 `model.defaultThinking.thinkingBudget` 时，同样经过该保护逻辑，避免模型默认预算超过当前生效输出上限导致上游报错。

## 3. 编辑写入与各入口行为

| 场景                                | 读取来源                                                                                                   | 写入目标与冲突处理                                                                                                                                                                                                                                                                                                                                                          | 持久化与生命周期                                                                                                                                                                                              |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **常规态**（未挂 `@临时模型`）      | `resolveEffectiveThinking()`（按原始两层传入 `agentParameters` 与 `sessionOverrides`）                     | 通过 `useChatParameterActions` 的 `edit-parameters`（扩展可选 `sessionId` 与会话思考覆写清理指令）直写 `agent.parameters`；**同步清理当前会话 `session.parameterOverrides` 中的冲突思考字段，并按需同步更新或清理 `session.parameterOverrides.enabledParameters`**（避免会话旧白名单继续盖住刚启用的 Agent 思考参数）；若当前处于 `source: "custom"` 则提示由自定义参数接管 | 经 Agent 仓储持久化，按 `agentId` 串行队列防竞态；分离窗口通过带 `sessionId` 的 `bus.requestAction("llm-chat:parameters")` 由主窗口代理一并完成 Agent 更新与会话覆写清理；与右侧 `ParametersSidebar` 双向同步 |
| **临时模型态**（已挂 `@临时模型`）  | `resolveEffectiveThinking()`（按口径 B 继承并清洗，叠加 `temporaryThinking` 与临时模型 `defaultThinking`） | 写入 `ChatInputDraft.temporaryThinking`，不碰 Agent 与 Session                                                                                                                                                                                                                                                                                                              | 随 `ChatInputDraft` 按会话持久化并跨窗口同步；清除或更换 `temporaryModel` 时自动清空 `temporaryThinking`                                                                                                      |
| **消息 `@不同模型` 重试**（方案 1） | 同后台 `resolveEffectiveThinking()`（按口径 B 继承并按目标模型清洗）                                       | 保持 `ModelSelectDialog` 点完即发，本期不改弹窗；`GenerationOptions` 与后台命令预留可选 `thinkingOverride` 透传位，供后续按需扩展“换档位重试”                                                                                                                                                                                                                               | 一次性请求，不写入草稿或 Agent                                                                                                                                                                                |

## 4. 渠道模型级默认思考设置（可选）

为了给「默认」提供可控的本地预设（解决不同中转站/模型服务端默认不一致的问题），在 `LlmModelInfo` 顶层新增可选字段 `defaultThinking?: ModelDefaultThinking`：

- **独立于 `capabilities`**：属于用户可配的渠道模型运行偏好，避免在模型元数据刷新或预设重物化时被覆盖。
- **编辑入口**：在 `src/views/Settings/llm-service/components/ModelEditDialog.vue` 中，当模型开启 `capabilities.thinking` 且 `thinkingConfigType !== "none"` 时，展示可选的「默认思考状态」设置项：
  - 未设置（默认）：跟随上游 API 服务端默认；
  - `effort` 型：可从 `reasoningEffortOptions` 中指定默认档位；
  - `switch` 型：可指定默认开启或默认关闭；
  - `budget` 型：可指定默认开启及默认预算值。
- **UI 透传提示**：当底栏控件当前处于「默认」且生效模型配置了 `defaultThinking` 时，胶囊与弹层档位的 Tooltip 显示实际生效预设（如 `默认（模型预设：高）`），无预设时显示 `默认（服务端决定）`。

## 5. UI 落点与四态交互规范

### 5.1 底栏位置与布局迁移

- 在 `InputToolbarStatusId` 中新增 `"thinking-control"`，默认排在 `"temporary-model"` 之后、`"context-tokens"` 之前（紧邻 Token 胶囊与发送键）。
- `INPUT_TOOLBAR_LAYOUT_VERSION` 由 `2` 升至 `3`：升级函数仅将 `"thinking-control"` 补入 `v2` 及更早版本已保存的 `statusIds`；用户后续在工具栏自定义中手动关闭后不再强制恢复。

### 5.2 四态自适应呈现

| `thinkingConfigType` | 底栏形态                                               | 交互行为                                                                                                                                                                                                                                                                                           | 「恢复默认」与白名单处理                                                                                                                                                              |
| -------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `none` / 未配置      | 隐藏                                                   | `v-if` 不渲染，零占位                                                                                                                                                                                                                                                                              | 无                                                                                                                                                                                    |
| `switch`             | 纯图标按钮（无气泡）                                   | **左键单击二态直切**：未指定/显式关闭 → 显式开启（`true`）；显式开启 → 显式关闭（`false`）。<br>**三态视觉区分**：<br>• 未指定（默认）：中性描边态（若模型有 `defaultThinking` 则按预设提示）<br>• 显式开启：主题色高亮<br>• 显式关闭：熄灭态                                                      | **右键直接恢复「默认」**（常规态移除白名单中的 `"thinkingEnabled"` 并同步处理会话覆写白名单；临时模型态写入 `thinkingEnabled: null`），Tooltip 提示当前真实状态、来源及“右键恢复默认” |
| `effort`             | 紧凑胶囊（图标 + 简短标签，如 `默认` / `高` / `极高`） | 点击向上弹出紧凑圆角 `el-popover`：<br>• 居中显示当前档位，下方一行模型图标与名称，临时模型附「临时」标记<br>• 底部圆角离散滑轨 `["默认", ...reasoningEffortOptions]`，拖动时预览档位，松手或键盘切换后保存<br>• 档位统一中文显示（`xhigh` → `极高`，`max` → `最高`）                              | 选「默认」→ 常规态清空 `reasoningEffort` 并移出白名单（含会话覆写清理）；临时态写入 `reasoningEffort: ""`（跳过继承直落第 4 级兜底）                                                  |
| `budget`             | 紧凑胶囊（图标 + `默认` / `关` / `8k` / `16k`）        | 点击向上弹出轻量 `el-popover`：<br>• 顶部启用开关 + 「恢复默认」文字按钮 + 快捷预设（`4k` / `8k` / `16k` / `32k`，受输出上限过滤）<br>• 精细滑块（上限同 `ModelParametersEditor` 的 `maxTokensLimit - 1024`）<br>• 复用 `buildThinkingBudgetPatch()` 自动联动 `maxCompletionTokens` 或 `maxTokens` | 开启并调预算 → 写入 `thinkingEnabled` / `thinkingBudget`（及联动输出上限）并加入白名单；点击「恢复默认」→ 常规态移出白名单并清理会话覆写，临时态写入 `thinkingEnabled: null`          |

### 5.3 视觉细节与响应式收敛

- 弹出层使用轻量 `el-popover`，不占用会撑高输入区的 `InputPanel` 插槽。
- 弹层与胶囊背景使用 AIO 外观变量，轨道和高亮底色使用主题色透明混合；模型图标复用 `useModelMetadata()` 与 `DynamicIcon`。弹层常态只保留档位、单行模型与调节控件，保存作用域放在 Tooltip 中说明。
- 挂载 `@临时模型` 时，胶囊采用与临时模型胶囊一致的暖色描边/浅底，明确提示当前调节作用于临时模型。
- 处于 `source: "custom"` 时，胶囊显示实际生效值并带弱提示标记，悬停或点击气泡明示“自定义参数生效中，请在参数面板或渠道模型设置中调整”。
- 底栏进入 `compact` 窄宽度模式时，胶囊收敛为「图标 + 激活色点」，悬停 Tooltip 展示完整模型名、来源与当前生效档位。

## 6. 数据契约

### 6.1 共享类型（`src/shared/chat/llm.ts` 与 `src/types/llm-profiles.ts`）

```ts
/** 请求级 / 草稿级思考参数覆写 */
export interface ThinkingOverride {
  /** effort 型：非空字符串为具体档位，"" 表示显式回退到默认（跳过继承，落入模型默认/服务端默认） */
  reasoningEffort?: string;
  /** switch / budget 型：boolean 为显式开关，null 表示显式回退到默认 */
  thinkingEnabled?: boolean | null;
  /** budget 型：思考 Token 预算 */
  thinkingBudget?: number;
  /** budget 联动保护：按生效输出上限字段附带抬高 */
  maxTokens?: number;
  maxCompletionTokens?: number;
}

/** 渠道模型级默认思考预设（挂在 LlmModelInfo.defaultThinking，独立于 capabilities） */
export interface ModelDefaultThinking {
  reasoningEffort?: string;
  thinkingEnabled?: boolean;
  thinkingBudget?: number;
}
```

### 6.2 统一解析与合并函数（`src/shared/chat/parameter-config.ts`）

统一使用包含原始分层参数的对象入参，避免调用方提前浅合并导致来源失真：

```ts
export interface ResolveThinkingInput {
  agentParameters?: LlmParameters | null;
  sessionOverrides?: Partial<LlmParameters> | null;
  thinkingOverride?: ThinkingOverride | null;
  model?: LlmModelInfo | null;
  profile?: LlmProfile | null;
}

export type EffectiveThinkingSource =
  | "custom"
  | "override"
  | "session"
  | "agent"
  | "model-default"
  | "provider-default";
```

- `resolveEffectiveThinking(input: ResolveThinkingInput)`：返回按目标模型严格清洗后的 `effective` 思考字段、`source` 及 `customOverrideKeys`（若存在自定义参数覆盖），供 UI 展示与后台合并共用。
- `applyThinkingOverride(input: ResolveThinkingInput): LlmParameters`：基于 `resolveEffectiveThinking()` 生成最终写入请求体的参数副本，同步维护 `enabledParameters` 白名单，并对 `budget`（含 `model.defaultThinking.thinkingBudget`）执行 `buildThinkingBudgetPatch()` 输出上限保护。
- `buildThinkingBudgetPatch()`：按目标协议支持且当前启用的输出上限字段执行 `THINKING_OUTPUT_BUFFER = 4096` 与 `maxTokensLimit` 上限裁剪。`resolveEffectiveThinking()` 使用渠道与模型路由解析实际协议，确保跨协议切换时联动字段能通过后续参数过滤；底栏与后台共用该解析，共享编辑器传入自身支持参数。

## 7. 文件改动清单

### 7.1 共享契约、模型配置与协议适配层

- `src/types/llm-profiles.ts`：定义 `ModelDefaultThinking`，在 `LlmModelInfo` 顶层增加可选 `defaultThinking?: ModelDefaultThinking`。
- `src/views/Settings/llm-service/components/ModelEditDialog.vue`：开启思考且 `thinkingConfigType !== "none"` 时渲染可选「默认思考状态」配置项。
- `packages/llm-core/src/types/request.ts` & `packages/llm-core/src/providers/anthropic-messages.ts`：请求结构补充模型思考能力标志（如 `thinkingConfigType` / `adaptiveThinking`），`usesAdaptiveThinking()` 优先依据模型能力判定（保留模型名正则兼容），确保 Claude 自定义别名省略 `reasoningEffort` 时仍发送 `thinking: { type: "adaptive" }`。
- `src/shared/chat/llm.ts`：定义 `ThinkingOverride`（含 `maxTokens` / `maxCompletionTokens`）。
- `src/shared/chat/parameter-config.ts`：补齐 `filterParametersForModel()` 的 `reasoningEffortOptions` 越界校验；新增 `resolveEffectiveThinking()`、`applyThinkingOverride()`、`buildThinkingBudgetPatch()`（统一对象入参，感知 `custom.params` 覆盖与 `maxCompletionTokens` 联动）。
- `src/shared/runtime/chat-generation.ts`：生成命令类型补充可选 `thinkingOverride?: ThinkingOverride`。
- `src/shared/chat/context.ts`：`PendingInputData` 补充可选 `thinkingOverride?: ThinkingOverride | null`。
- `src/shared/chat/types/input-toolbar.ts` & `src/shared/chat/input-toolbar.ts`：`InputToolbarStatusId` 新增 `"thinking-control"`，`INPUT_TOOLBAR_LAYOUT_VERSION` 升至 `3`，补充 `v2 → v3` 迁移逻辑。

### 7.2 后台执行层（`src/backend/chat/`）

- `generation-command.ts`：命令参数白名单放行可选 `thinkingOverride` 并做结构校验。
- `context-command.ts`：`pendingInput` 放行可选 `thinkingOverride` 校验。
- `generation-runtime.ts`：直接将原始 `agent.parameters`、`session.parameterOverrides`、`command.thinkingOverride` 与目标 `model`、`profile` 传入 `applyThinkingOverride(...)`，并向 `llm-core` 请求透传目标模型的思考能力标志（覆盖常规发送、临时模型发送与消息 `@模型` 重试）。
- `context-runtime.ts`：上下文预览与统计路径同步传入原始两层参数调用 `applyThinkingOverride(...)`。

### 7.3 前端状态与发送链路（`src/tools/llm-chat/`）

- `composables/ui/useChatParameterActions.ts`：`edit-parameters` 动作扩展可选 `sessionId?: string` 及会话思考覆写清理参数，由 `executeChatParameterAction` 在主窗口代理侧一并完成 Agent 更新与会话 `parameterOverrides`（含 `enabledParameters`）同步清理。
- `composables/input/useChatInputManager.ts`：`ChatInputDraft` 与 `syncState` 新增 `temporaryThinking`；新增 `setTemporaryThinking()`；在 `setTemporaryModel()` 切换模型或清空时重置 `temporaryThinking`；完整覆盖草稿的 `clone`、持久化恢复、剪贴板（剪切/粘贴草稿）与跨窗口同步路径。
- `stores/messageInputStore.ts`、`LlmChat.vue`、`stores/llmChatStore.ts`：透传 `temporaryThinking` 至发送与上下文分析入口。
- `stores/session/sessionGenerationManager.ts`：`SendMessageOptions`、`GenerationOptions` 及实际组装后台命令处透传 `thinkingOverride`（同时为消息 `@模型` 重试预留透传位）。
- `composables/features/useChatContextStats.ts`：底栏统计请求的 `pendingInput` 带入 `temporaryThinking`，并将其纳入刷新依赖。
- 新建 `composables/input/useThinkingControl.ts`：向 `resolveEffectiveThinking()` 传入原始 `agent.parameters`、`session.parameterOverrides`、`temporaryThinking` 与生效 `model`，封装写入分流（常规态走带 `sessionId` 的 `useChatParameterActions`；临时态写 `inputManager.setTemporaryThinking`）。

### 7.4 UI 组件层（`src/tools/llm-chat/components/message-input/toolbar/`）

- `inputToolbarStatuses.ts`：登记 `"thinking-control"` 元信息，供自定义工具栏设置页排序与显隐控制。
- 新建 `ToolbarThinkingControl.vue`：实现四态自适应渲染、`switch` 三态视觉 + 右键恢复默认、`effort` 步进气泡、`budget` 开关+预设+滑块气泡、默认来源提示及 `custom` 覆盖提示。
- `ToolbarStatusCapsules.vue`：挂载 `ToolbarThinkingControl`，接入 `compact` 窄屏模式。

## 8. 验证清单

1. **越界与跨类型清洗一致性**：Agent 保存了 `xhigh`，切至仅支持 `low/medium/high` 的模型（或通过 `@临时模型` / 消息 `@模型` 切换）时，控件展示与实际发包均回落至 `model.defaultThinking` 或服务端默认，不透传 `xhigh`，且 Agent 持久化原值保持完好。
2. **Claude 别名自适应思考保留**：配置非标准命名的 Claude 渠道别名且 `thinkingConfigType: "effort"`，在控件选「默认」（省略 `reasoningEffort`）后，Anthropic 请求体仍正确发送 `thinking: { type: "adaptive" }` 且不带 `output_config.effort`。
3. **口径 B 继承与显式回退默认**：Agent 配有 `high`，挂载支持 `high` 的 `@临时模型` 时初始显示并发送 `high`；在底栏显式切回「默认」后，显示与发包均落回 `model.defaultThinking` 或服务端默认，且清除临时模型后 Agent 仍为 `high`。
4. **会话覆写与白名单同步清理（含分离窗口）**：会话存在 `parameterOverrides.reasoningEffort = "high"` 且 `session.parameterOverrides.enabledParameters` 未包含新思考键时，常规态控件遵循该白名单显示模型或服务端默认；白名单包含 `reasoningEffort` 时显示 `high`（来源为 `session`）；在主窗口或分离窗口的底栏改为 `low` 后，Agent 更新为 `low`，会话的冲突思考键与 `enabledParameters` 同步修正，实发请求为 `low`。
5. **自定义参数覆盖感知**：当 `custom.enabled = true` 且 `custom.params` 写入了思考参数时，控件正确反映最终生效值并标示「自定义参数生效中」，与实际发包完全一致。
6. **模型级默认思考与 Budget 输出上限联动**：在 `ModelEditDialog` 为某模型配置 `defaultThinking`（含 `budget`）后，默认态按预设发包且元数据刷新不覆盖；当目标协议支持且当前启用的 `maxCompletionTokens` 小于 `budget + 4096` 时（无论手动调滑块还是走模型默认预算），优先自动抬高该字段（不超输出上限），其余情况联动 `maxTokens`。跨协议切换后检查序列化请求中的输出上限仍能容纳思考预算。
7. **`switch` 三态与恢复默认**：左键单击正常在开/关间直切；常规态与临时模型态右键均可恢复「默认」，请求体省略 `thinking`（或按模型预设发送）。
8. **草稿全路径、跨窗口同步与布局迁移**：`temporaryThinking` 在切换会话、刷新恢复、剪切/粘贴草稿及分离输入框窗口操作中不丢失；`v2` 布局升级到 `v3` 自动补入 `"thinking-control"`，手动隐藏后刷新不再复现。

## 9. 实施记录（2026-12-07）

范围按本计划收口：输入区四态控件、草稿与发送/预览链路、会话冲突清理、模型默认偏好及协议能力透传。消息模型选择弹窗继续点选即发，沿用既有草稿存储与跨窗口同步。

实施时明确了以下细节：

- 会话白名单存在且未启用思考字段时，保存的 `high` 暂不生效；验证清单第 4 项已按实际白名单语义修正。
- 预算尝试预留 4096 tokens；达到模型输出上限时，将预算裁剪到输出上限以下，至少保留 1024 tokens，与预算滑块的可选上限一致。
- 请求层透传模型的 `thinkingConfigType`，并让显式 effort 能力支持 OpenAI 兼容模型别名；自定义 `thinking` 原生字段通过既有扩展参数链路生效。
- 临时模型和思考设置同时更新草稿快照与同步状态，覆盖同一轮会话切换后设置模型的操作；分离窗口编辑回执一并携带清理后的会话参数。

已验证：相关 13 个测试文件共 196 项通过，llm-core 生成参数契约 13 项及包类型检查通过，前端类型检查、Vite 生产构建和 `git diff --check` 通过。Electron 隔离实例已走查默认模型预设、常规等级编辑、临时预算选择、开关点击与右键恢复默认，并确认模型设置弹窗中的默认思考值。等级与预算面板已查看截图；模型设置局部截图因控制工具超时未完成，窄屏 compact 视觉效果尚未单独走查。本次验证使用无凭证样例，未请求真实上游 API。

复查修复（2026-12-07）：预算联动按目标模型路由后的协议支持表选择输出字段；思考状态解析纳入模型级 `customParameters`，按实际覆盖关系展示生效值。新增回归用例检查跨协议切换后的序列化输出上限，以及模型原生参数、抽象字段与请求自定义参数的优先级。本轮相关测试、前端类型检查、Vite 生产构建通过。

后续复查补充：虚拟渠道在物理成员选定前保护 `maxTokens` 与已有的 `maxCompletionTokens`，渠道管理继续负责选路。Gemini 显式关闭映射为 `thinkingConfig.thinkingBudget: 0`，恢复默认则省略思考配置；型号限制交给上游返回错误，沿用现有错误展示。元数据细化 Gemini 3 Pro、3.1 Pro 与 3.8 Flash 的可选思考等级；2.5 系列继续使用预算配置，其中 Pro 的关闭请求由上游校验。原生自定义参数保持现有覆盖优先级。

补充修复验证：相关 4 个测试文件共 103 项通过，llm-core 与前端类型检查、Vite 生产构建通过。本轮通过序列化请求和元数据物化用例验证，未调用真实上游 API。
