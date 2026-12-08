# Media Generator 输入区重构计划：模型气泡与规格配置面板

> 状态：已实施，类型检查、生产构建与桌面交互验证通过
>
> 创建日期：2026-12-05
>
> 相关目录：`src/tools/media-generator/`
>
> 实施日期：2026-12-05
>
> 收口范围：输入区模型选择、规格面板、共享参数状态和摘要；继续使用现有生成提交与 Provider 链路。

## 1. 背景与目标

当前 `MediaWorkbench.vue` 采用三栏结构，左侧 `ParameterPanel.vue`（320px）承载了全部媒体类型切换、模型选择、上下文开关与模型参数。收起左侧栏后，用户虽然获得了更大的创作画布，但底部 `MediaGenerationInput.vue` 无法切换模型或调整分辨率、质量、时长、批量等常用规格，必须反复展开/收起侧栏。

本次重构目标：

1. **不展开左侧栏即可完成绝大多数高频配置**：在输入区底栏引入「模型胶囊」与「规格摘要胶囊」。
2. **按交互停留时间拆分承载形态**：
   - **模型切换 → 轻量气泡（Popover）**：瞬时点选、即选即走，不顶高输入区，避免画布跳动。
   - **规格参数 → `InputPanelHost` 面板**：与「快捷提示词」「提示词优化」同级，支持边写提示词边对照微调，共用互斥、折叠、高度上限与无障碍键盘交互。
3. **最大化复用现有能力**：直接复用 `useMediaGenParameterState`、`InputPanelHost` / `InputPanelLayout`、`ModelParameterFields` 与 `LlmModelSelector` 的模型过滤逻辑，不维护第二套参数表单。
4. **顺手收口两处现存技术债**：消除 `MediaGenerationInput.vue` 与 `useMediaGenParameterState.ts` 之间重复的上下文开关逻辑，并将 `ParameterPanel.vue` 中的模型切换副作用监听上移至工作台层。

---

## 2. 现状盘点与关键约束

| 文件 | 当前职责 | 改造要点 / 已知暗坑 |
| --- | --- | --- |
| `components/MediaWorkbench.vue` | 三栏主壳、`leftCollapsed` / `rightCollapsed` 持久化、顶栏操作 | 作为顶层容器接管模型/类型切换副作用监听，确保侧栏未来改为按需挂载时仍稳定生效 |
| `components/ParameterPanel.vue` | 左侧 320px 面板：媒体类型、`LlmModelSelector`、上下文开关、`ModelParameterFields` | 当前依赖 `.side-panel.collapsed .panel-container { display: none }` 保活内部 `watch([mediaType, selectedModelCombo])`；应将副作用抽离，避免侧栏和底栏重复触发 |
| `components/ModelParameterFields.vue` | 934 行，按 `mediaType` 与 `supports*` 规则动态渲染图片/视频/语音/音乐及高级参数 | 新增 `layout?: "sidebar" \| "compact"` prop，支持在 `InputPanelHost` 内以紧凑网格布局复用 |
| `components/MediaGenerationInput.vue` | `provideInputPanel`、拖拽/粘贴附件、高度调节、发送/中止 | 1. 内部重复手写了 `resolveSelectedModelInfo` / `updateIncludeContext` / `getIncludeContextForType`，需改由 `useMediaGenParameterState` 统一驱动；<br>2. `watch([activeType, currentSessionId, mode], () => panel.close())` 在切换 `activeType` 时会误关规格面板，需按面板 ID 区分处理 |
| `components/MediaGenerationInputToolbar.vue` | 底栏工具按钮：展开、上下文、参考附件、快捷提示词、提示词优化 | 调整为「左侧胶囊主力区 + 右侧辅助工具区」，注册 `media-params` 面板并支持容器宽度自适应降噪 |
| `composables/useMediaGenParameterState.ts` | 唯一参数状态源（读写 `store.currentConfig`、`sanitizeParams`、上下文开关、各模态计算属性） | 保持为单一事实来源；可补充「重置当前模型默认参数」方法供规格面板调用 |
| `src/components/common/LlmModelSelector.vue` | 通用模型选择器，内置能力过滤、渠道分组、`DynamicIcon` 与渠道跳转 | 提取模型筛选与分组逻辑（或抽为 composable/util），供模型气泡复用，保证与侧栏下拉列表行为完全一致 |
| `src/composables/useInputPanel.ts` & `InputPanelHost.vue` | 单槽位输入面板管理，支持 `scroll: "host" \| "content" \| "layout"`、`maxHeight`、`summary`、`header-actions` | 直接接入 `media-params` 面板定义，无需改动底层面板协议 |

---

## 3. 交互与视觉设计

### 3.1 底栏整体布局（`MediaGenerationInputToolbar.vue`）

保持单行紧凑视觉，按重要性分区：

- **左侧主力区（核心配置）**：
  1. **模型胶囊**：`[媒体类型图标] [模型名] ▾`（可按需带模型图标，未选模型时显示「选择模型」）。点击弹出轻量气泡。
  2. **规格摘要胶囊**：`[调节图标] [核心摘要短串] [+N]`（若存在 `sizeValidationError`，胶囊高亮为错误警示态）。点击通过 `useInputPanel().toggle(...)` 开关规格面板。
  3. **上下文 / 上一轮图开关**：会话模式且 `showContextToggle` 为 `true` 时显示，保持轻开关样式，与侧栏完全同步。
- **右侧辅助区（输入增强）**：
  1. 参考图 / 参考素材 / 参考音频（`trigger-attachment`）
  2. 快捷提示词（`quick-prompt` 面板）
  3. 提示词优化（`prompt-optimize` 面板）
  4. 展开 / 收起输入框（`toggle-expand`）
  5. 发送 / 停止按钮（仍位于 `MediaGenerationInput.vue` `.input-bottom-row` 最右侧）

**容器宽度响应式策略**（使用 `@container` 查询，与 `MediaWorkbench.vue` 风格统一）：

- **宽容器（`> 960px`）**：主力胶囊与辅助工具均展示图标 + 短标签。
- **`<= 960px`**：快捷提示词、提示词优化收起文字，保留图标与悬停提示。
- **`<= 760px`**：参考附件进一步收起文字。
- **`<= 600px`**：上下文 / 上一轮图开关进一步收起文字，保留悬停提示、可访问名称和选中态。
- **窄容器（`<= 480px`）**：主力区与辅助区分行，模型名和规格摘要按剩余空间截断，给右侧发送按钮保留空间。各档均以输入容器实际宽度为准，随侧栏收放即时调整。

### 3.2 模型胶囊与轻量气泡（Popover）

新增独立组件 `components/MediaModelPopover.vue`（或 `MediaModelCapsule.vue`）：

- **弹出方式**：使用 `el-popover`（`placement="top-start"`、`trigger="click"`、`width="340"`，`teleported` 保持默认避免被输入容器裁剪）。
- **气泡内容结构**：
  1. **顶部媒体类型分段切换**：图片（`image`）/ 视频（`video`）/ 语音（`speech`）/ 音乐（`music`），直接绑定 `mediaType`。
     - **关键交互**：在气泡内切换媒体类型时**不关闭气泡**，下方列表立即按新的 `modelCapabilities` 刷新，方便连贯切换「类型 → 模型」。
  2. **可选轻搜索框**：当筛选后的可选模型总数较多（例如超过 8 个）时显示关键词过滤框，按模型名 / ID / 渠道名过滤。
  3. **按渠道分组的模型列表**：复用 `LlmModelSelector.vue` 的 `matchesCapabilities`、`sortModelOptions`、`DynamicIcon` 与 `selected-fallback` 逻辑。
     - 当前选中项显示勾选标识与主题高亮。
     - **关键交互**：点击具体模型后写入 `selectedModelCombo` 并**立即关闭气泡**。
  4. **底部渠道入口**：固定轻操作行「前往模型渠道设置」（调用 `navigateToChannels("llm-service")`）；当当前媒体类型无可用模型时，列表区展示空态引导与快捷跳转按钮。

### 3.3 规格摘要胶囊与 `InputPanelHost` 面板

#### 1) 胶囊摘要规则（纯函数 `utils/parameterSummary.ts`）

基于 `useMediaGenParameterState` 的状态派生 `{ text: string; extraCount: number; hasError: boolean; tooltip: string }`，避免在模板中写死繁杂条件：

| 媒体类型 | 主摘要 `text`（最多 2~3 项，以 `·` 拼接） | 次级变动角标 `+N` 统计项 |
| --- | --- | --- |
| **图片 (`image`)** | 1. 尺寸：`sizeMode === "aspectRatio"` 取 `aspectRatio` +（可选）`resolution`，否则取 `size`（如 `2048×2048`）<br>2. 质量：`supportsQuality` 且有值时显示简短标签（如 `High`）<br>3. 批量：`supportsBatch` 时显示 `${n}张`（仅 `n > 1` 或默认显示可配置，推荐 `n > 1` 时必显，否则视空间精简） | 非默认 `background`、`style`、`inputFidelity`、`moderation`、`outputFormat`、`outputCompression > 0`、`partialImages > 0`、非空 `negativePrompt`、`seed !== -1`、自定义 `steps` / `cfgScale` |
| **视频 (`video`)** | 1. 尺寸/比例：`aspectRatio` + `resolution` 或 `size`<br>2. 时长：`supportsDuration` 时显示 `${durationSeconds}s`<br>3. 若开启 `generateAudio` 可显示「有声」 | `style`、`movementAmplitude`、非空 `negativePrompt`、`promptEnhancement`、`cameraFixed`、`watermark`、`seed !== -1` |
| **语音 (`speech`)** | 1. 音色：`speechVoice || "默认音色"`<br>2. 格式：`speechFormat.toUpperCase()`<br>3. 语速：`speechSpeed !== 1` 时显示 `${speechSpeed}x` | 非空 `speechInstructions` |
| **音乐 (`music`)** | - **MiniMax**：模式（歌曲/纯音乐/翻唱）+ 歌词来源（自动/提取/手填/先生成）+ 翻唱流程（一步/两步，仅翻唱）<br>- **Suno**：模式（灵感/自定义）+ 版本（`mv`）+ 纯音乐标记<br>- **其他**：音频质量（`params.quality`） | 非空手填歌词 / 歌词指令 / `tags` / `title` / 非默认音频采样率码率格式 / `output_format === "hex"` |

> 约束：比较“是否偏离默认值”时，优先以当前模型 `paramRules` 中的 `default` 为基准，未定义时回退到常见默认基线，确保刚切换模型时角标为 `0`（不显示 `+0`）。

#### 2) 面板定义与组件（`components/MediaParameterInputPanel.vue`）

- **注册为 `InputPanelDefinition`**：
  - `id: "media-params"`
  - `title: "生成规格"`
  - `icon: SlidersHorizontal`
  - `summary`: 响应式传入当前模型名（或当前媒体类型 + 模型名），显示在 `InputPanelHost` 标题栏右侧
  - `scroll: "layout"`
  - `maxHeight: 340`（受 `MediaGenerationInput.vue` 既有 `viewportHeight * 0.6 - attachmentsHeight - 180` 视口预算约束）
- **面板内部结构**（使用 `InputPanelLayout`）：
  - `#controls`（单行轻工具条）：
    - 左侧：显示提示「参数由模型配置驱动，修改后自动保存到当前会话」（点击可跳模型渠道）或当前 `sizeValidationError` 提示。
    - 右侧：两个轻按钮——「恢复默认」（调用 `resetActiveModelParams()`）与「展开侧栏」（当 `store.settings.leftCollapsed === true` 时显示，点击将 `store.settings.leftCollapsed = false` 并可按需关闭面板）。
  - 默认内容区：直接渲染 `<ModelParameterFields layout="compact" />`。

#### 3) `ModelParameterFields.vue` 紧凑模式（`layout="compact"`）

不拆两份模板，通过给根容器加 `.is-compact` class 与少量语义类名（如 `.span-full`）实现布局切换：

- `layout="sidebar"`（默认）：维持单列布局，宽高输入前分别显示「宽」「高」。
- `layout="compact"`：
  - 外层启用 CSS Grid：`grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr))`，`gap: 10px 14px`。
  - 长输入控件与组合块标记 `.span-full`（`grid-column: 1 / -1`）：
    - `negativePrompt`、`speechInstructions`、MiniMax 歌词与歌词指令 `textarea`、Suno `tags`
    - MiniMax 音频设置 `mini-field-grid`（在 compact 下改为 `grid-template-columns: repeat(3, 1fr)`）
    - 公共「高级参数」`el-collapse` 区块
  - 开关类项（`switch-section`）紧凑化高度，与相邻短控件自然对齐。
  - 分辨率宽高输入与普通参数共用网格列，输入前分别显示「宽」「高」，中间保留交换宽高按钮；标题旁显示随尺寸实时变化的比例矩形与约分后的宽高比，自动尺寸时隐藏预览；窄面板随网格自动改为单列。

---

## 4. 状态收口与联动规则

### 4.1 上移参数同步监听（消除侧栏保活依赖）

目前 `ParameterPanel.vue` 中存在：

```ts
watch(
  () => [mediaType.value, selectedModelCombo.value] as const,
  () => {
    syncActiveTypeIncludeContext(false);
    syncMiniMaxMusicMode();
    // 记录模型参数规则日志
  },
  { immediate: true }
);
```

改造方案：

- 抽离 `useMediaGenParameterSync()`（或直接封装在 `useMediaGenParameterState.ts` 的导出函数中），在 `MediaWorkbench.vue` 顶层调用一次。
- 移除 `ParameterPanel.vue` 内部的同款 `watch`，避免侧栏与工作台重复执行，也解除侧栏必须常驻 DOM 的隐性约束。

### 4.2 统一上下文开关数据源

- 删除 `MediaGenerationInput.vue` 中重复的 `resolveSelectedModelInfo`、`getIncludeContextDefault`、`updateIncludeContext`、`getIncludeContextForType` 以及同步 `watch`。
- `MediaGenerationInput.vue` 直接使用 `useMediaGenParameterState()` 暴露的 `includeContext`、`showContextToggle`、`contextToggleUi`；写回 `patchProfileModel` 失败时的错误提示统一收敛进 `useMediaGenParameterState.ts` 的 `includeContext` setter 中。

### 4.3 面板自动关闭策略细化

修改 `MediaGenerationInput.vue` 中的面板关闭监听：

- `store.currentSessionId` 或 `props.mode` 变化 → 无条件 `panel.close()`。
- `store.currentConfig.activeType` 变化 →
  - 若 `panel.activePanel.value?.id === "media-params"`：**保持打开**，面板内容随 `mediaType` 响应式切换为新模态参数。
  - 其他面板（`prompt-optimize`、`quick-prompt`）保持关闭行为（`quick-prompt` 如需也可后续按需放开，本次默认维持既有行为，降低回归面）。

### 4.4 侧栏与底栏并存一致性

- 无论 `leftCollapsed` 是展开还是收起，底栏模型胶囊与规格胶囊均正常展示与可用。
- 两处完全共享 `useMediaGenParameterState()`，任意一端修改都会实时反映到另一端。
- 不改变 `leftCollapsed` 的默认持久化机制；后续如希望新用户默认收起侧栏，只需调整 `useLocalStorage("media-gen-left-collapsed", ...)` 的默认值，不影响本次架构。

---

## 5. 预计文件改动清单

### 新增文件

1. `src/tools/media-generator/utils/parameterSummary.ts`：各模态参数摘要与次级改动计数纯函数。
2. `src/tools/media-generator/components/MediaModelPopover.vue`：模型胶囊 + 轻量类型切换/模型选择气泡。
3. `src/tools/media-generator/components/MediaParameterInputPanel.vue`：`InputPanelHost` 规格配置面板容器（封装 `InputPanelLayout` + 操作条 + `ModelParameterFields`）。
4. `src/tools/media-generator/__tests__/parameterSummary.test.ts`：摘要生成、默认值比对与 `+N` 角标单元测试。

### 修改文件

1. `src/components/common/LlmModelSelector.vue`（及可选抽离的 `src/composables/useSelectableLlmModels.ts`）：抽取 `matchesCapabilities`、`sortModelOptions`、渠道分组逻辑供 `MediaModelPopover.vue` 复用。
2. `src/tools/media-generator/composables/useMediaGenParameterState.ts`：补充 `resetActiveModelParams()`、规范 `includeContext` 写入异常提示、导出顶层同步 watcher 辅助函数。
3. `src/tools/media-generator/components/MediaWorkbench.vue`：顶层挂载参数同步监听。
4. `src/tools/media-generator/components/ParameterPanel.vue`：移除重复的模型/类型同步 `watch`。
5. `src/tools/media-generator/components/ModelParameterFields.vue`：新增 `layout?: "sidebar" | "compact"` prop 与双列紧凑网格样式。
6. `src/tools/media-generator/components/MediaGenerationInput.vue`：移除重复上下文开关逻辑，精细化 `panel.close()` 监听条件，透传或处理 `media-params` 面板 summary。
7. `src/tools/media-generator/components/MediaGenerationInputToolbar.vue`：接入 `MediaModelPopover`、规格摘要胶囊（注册 `media-params` 面板）、重构左右分区与 `@container` 窄宽折叠样式。

---

## 6. 分阶段实施顺序

1. **Phase 1 · 状态收口（低风险先行）**
   - 抽离模型同步监听到 `MediaWorkbench.vue`，移除 `ParameterPanel.vue` 重复监听。
   - 收口 `MediaGenerationInput.vue` 上下文开关到 `useMediaGenParameterState()`。
   - 补充 `resetActiveModelParams()` 与 `parameterSummary.ts` + 单元测试。
2. **Phase 2 · 模型胶囊与轻量气泡**
   - 从 `LlmModelSelector.vue` 抽离模型能力过滤与分组逻辑。
   - 实现 `MediaModelPopover.vue`（类型分段切换不关气泡、选模型自动关闭、渠道跳转与空态）。
3. **Phase 3 · 规格配置面板与紧凑表单**
   - 为 `ModelParameterFields.vue` 增加 `layout="compact"` 网格布局。
   - 实现 `MediaParameterInputPanel.vue` 并接入 `InputPanelHost`。
   - 调整 `MediaGenerationInput.vue` 面板关闭策略，支持开着规格面板切媒体类型。
4. **Phase 4 · 底栏重排与响应式验收**
   - 重构 `MediaGenerationInputToolbar.vue` 排布与容器宽度降噪。
   - 联合验证侧栏展开/收起、会话模式/快速模式、四模态切换与无障碍键盘流。

---

## 7. 验收清单

- [ ] **侧栏收起全流程**：收起左侧栏后，仅靠底栏即可完成「切媒体类型 → 切模型 → 调分辨率/质量/批量/时长/音色/音乐模式 → 开关上一轮图 → 发送生成」。
- [x] **模型气泡交互**：点击模型胶囊向上弹出气泡；在气泡内切换图片/视频/语音/音乐时气泡不关闭；点选模型后立即关闭气泡并刷新模型默认参数。
- [x] **规格面板同屏体验**：点击规格胶囊在输入区上方展开面板，可同时在 `textarea` 编辑提示词；与「快捷提示词」「提示词优化」点击互斥切换；支持重复点击折叠/关闭与 `Esc` 关闭回焦。
- [x] **跨模态面板联动**：规格面板打开状态下，通过模型气泡切换媒体类型或模型时，规格面板不误关且字段即时更新；切换会话或切换「创作会话 / 快速生成」模式时面板自动关闭。
- [x] **摘要准确性**：图片（含 `aspectRatioMode` 与标准尺寸）、视频、语音、音乐（含 MiniMax / Suno）四模态摘要准确；未修改次级参数时不显示 `+0`；触发 `sizeValidationError` 时规格胶囊出现警示态。
- [x] **双端同步**：侧栏展开时，侧栏与底栏任意一处修改媒体类型、模型、上下文开关或具体参数，另一处即时同步，无重复日志或状态覆盖。
- [x] **窄宽度表现**：收窄窗口或同时展开左右侧栏时，右侧辅助按钮优先退化为纯图标，模型胶囊合理截断，底栏不出现错位或遮挡发送按钮。


## 8. 实施记录（2026-12-05）

- Phase 1～4 已落地。模型筛选提取至 `src/composables/useSelectableLlmModels.ts`，类型默认参数从会话管理器提取至 `utils/mediaParameterDefaults.ts`，摘要和恢复默认共用同一套基线。
- `useMediaGenParameterSync()` 由工作台挂载一次；输入组件删除了重复的模型解析和上下文写入。模型切换时保留兼容的用户输入，应用模型声明的默认规格并实际删除规则清洗掉的字段；显式恢复默认时重建当前类型参数。自由尺寸模型同样采用 `size.default`。
- 面板标题通过输入组件的响应式投影更新，沿用现有 `InputPanelDefinition` 协议。面板提示采用“修改后自动保存到当前会话”，配置来源继续由侧栏现有入口说明。
- 根据用户截图修正模型列表的图标布局：弹性宽度只作用于名称节点，图标固定宽度，长名称省略显示。
- `bun run check:frontend`、`bun run build:vite` 通过。定向 Vitest 共 23 项通过，覆盖参数摘要、默认值与旧字段清理、共享上下文、翻唱模式、提示词插入及公共输入面板键盘行为。
- 真实 Electron 窗口走查：四模态切换、模型名与规格字段联动、恢复默认、面板互斥、Esc 关闭回焦、会话/工作台模式切换关闭、两处表单同步。
- 按后续窄宽度反馈，标签改为 960 / 760 / 600px 逐级收起，480px 及以下分行；上下文图标补齐可访问名称。使用长模型名在真实 Electron 中检查 300～1100px 与各断点前后宽度，标签显示符合各档规则，发送按钮完整可见且无横向溢出。
- 侧栏收起后的配置流程已验证；验收清单第一项中的真实服务生成仍待带服务端完成，当前走查使用隔离实例的示例模型配置。
- 审查修正：切换模型保留歌词、朗读指令及兼容的翻唱预处理结果；全量重置由“恢复默认”触发。尺寸为 `auto` 时显示“自动尺寸”，切换自定义后显示并提交具体宽高，恢复默认可回到模型声明的自动尺寸。
- 修正验证：13 项参数状态与摘要测试、类型检查和 Vite 构建通过；隔离 Electron 窗口确认侧栏与规格面板自动尺寸、自定义宽高和恢复默认同步，模型气泡切换翻唱模型后保留歌词、特征 ID 与两步流程。本轮范围限于上述两处回归修正。
