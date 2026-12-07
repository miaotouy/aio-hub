# 左侧描边与强调样式视觉重构方案

日期：2026-12-07
状态：四阶段实施完成
来源盘点：`.tmp/left-accent-audit/report.md`（桌面 54 处、移动 6 处、测试与示例 14 处，共 74 处）
关联文档：
- `docs/design/semantic-decoration-style-mapping.md`（2026-08-24 早期语义映射规范）
- `docs/design/workspace-surface-layout.md`（2026-12-01 工作区表面与局部模糊规范）
- `src/composables/useThemeAppearance.ts`、`src/styles/variables.css`、`mobile/src/assets/styles/theme.css`

---

## 1. 重构背景与目标

2026-08-24 的旧规范已经收敛过一批高密度监控卡片，本次按独立样式位置盘点到 74 处左侧描边或色条，包含粗边、短胶囊、内阴影与测试示例（典型如 `VcpDailyNoteNode.vue:184`）。集中呈现四个视觉问题：

1. **圆角叠粗边畸变**：容器已有 `border: 1px solid` 与 `border-radius: 6px~8px`，再叠加 `border-left: 3px~4px` 时，边框转角在上下两端顺着圆角弯折，形成突兀的括号钩。
2. **提示块手搓泛滥**：信息说明、警告和错误提示分散维护左侧描边与浅色底；现有 `el-alert` 覆盖主要处理暗色配色，尚缺统一的提示块表面配方，且多处残留硬编码 hex（如 `PresetManager.vue`、`AlertNode.vue`）。
3. **选中态语法分裂**：同样是列表选中项，全库同时存在全高贴边条、`box-shadow: inset`、`border-left`、内缩居中短胶囊四种写法。
4. **双态主题适配缺口**：默认主题为实色（亮/暗），用户日常开启壁纸、透明背景、UI 模糊与低边线透明度（如卡片不透明度约 0.35、`--border-opacity` 约 0.1）时，旧写法里的 `calc(var(--card-opacity) * 0.1)` 会把语义底色压成空气，纯 `transparent` 混色在壁纸上可读性塌陷，纯 `var(--border-color)` 描边则会融进背景。

本次重构按 **增量式改造** 推进，分 4 个 Phase 独立交付；每个 Phase 改动仅涉及展示层样式与局部标记，保持既有业务逻辑与外部 props 契约不变。

---

## 2. 双态主题底层配方（实色默认 × 透明毛玻璃）

以下公式作为本轮初始配方，在 **默认亮色、默认暗色、壁纸 + 透明模糊 + 低边线** 三种环境核对后调整。可读性结合壁纸、父层背景与文字颜色判断。

### 2.1 语义底色与边框混色公式

```css
/* 独立表面（直接落在页面/壁纸/消息流上） */
.surface-semantic {
  --tone: var(--el-color-warning);
  background-color: color-mix(in srgb, var(--tone) 9%, var(--card-bg));
  border: var(--border-width) solid
    color-mix(in srgb, var(--tone) 28%, var(--border-color));
  border-radius: 8px;
  backdrop-filter: blur(var(--ui-blur));
}

/* 嵌在已有卡片/弹窗内部的次级提示块（不重复加模糊） */
.surface-semantic--nested {
  --tone: var(--el-color-warning);
  background-color: color-mix(in srgb, var(--tone) 9%, transparent);
  border: var(--border-width) solid
    color-mix(in srgb, var(--tone) 26%, var(--border-color));
  border-radius: 6px;
  backdrop-filter: none;
}
```

- **实色默认态**：`--card-bg` 为实色（`#f7f7f7` / `#2a2a2a`），`--ui-blur` 为 `0px`，渲染结果是柔和实底 + 清晰细边。
- **透明毛玻璃态**：`--card-bg` 由 `useThemeAppearance.ts` 动态注入（已融合壁纸叠色与透明度），`color-mix` 自动继承基底通透度，同时由 28% 语义色混入 `--border-color`，提高 `--border-opacity` 调低时的轮廓辨识度；实际效果以界面核对为准。
- **禁止系数连乘**：清理 `rgba(var(--el-color-*-rgb), calc(var(--card-opacity) * 0.1))` 写法，避免透明度越低语义色越不可见。
- **模糊分层原则**：遵循 `docs/design/workspace-surface-layout.md`，只有直接承载在透明背景或消息流上的独立容器加 `backdrop-filter: blur(var(--ui-blur))`；位于弹窗、侧栏或父卡片内部的嵌套块不重复叠加模糊。`backdrop-filter` 直接写在组件 `scoped` 样式或基础语义类中，保持标准属性写法。

---

## 3. 四套目标视觉原语与豁免边界

| 编号 | 视觉原语 | 适用场景 | 规范写法 |
| :--- | :--- | :--- | :--- |
| **P1** | **结构卡片 + 轻染顶栏** | 日记卡片、折叠内容卡、推理块、独立面板 | `1px` 完整边框 + `8px` 圆角 + `backdrop-filter: blur(var(--ui-blur))`；头部用 `color-mix(in srgb, var(--primary-color) 7%, transparent)` 与图标定调，零左侧粗边 |
| **P2** | **语义提示块（`.aio-callout`）** | 信息说明、警告、错误提示、校准/过期横幅 | 整圈 `1px` 语义细框 + 低饱和混色底 + 左侧图标/状态标签；分 `default`（独立表面，含模糊）与 `nested`（卡内嵌套，无模糊）两档，支持 `info / primary / success / warning / danger` |
| **P3** | **WinUI 内缩圆头短胶囊** | 导航菜单、侧栏条目、列表/记录选中态 | 取消全高贴边条、取消圆角框叠 `border-left`；统一用 `::before` 悬浮胶囊：`left: 4px; top: 50%; transform: translateY(-50%); width: 3px; height: 14px~50%; border-radius: 99px; background: var(--primary-color)` + 选中淡底色（`color-mix(in srgb, var(--primary-color) 10%, transparent)`） |
| **P4** | **低面积状态标 + 纯排版标题** | 状态卡片、步骤类型、日志级别、区块标题 | 状态改用 `7px` 状态圆点（可配 `box-shadow: 0 0 0 3px color-mix(...)` 光晕）或轻量胶囊 Tag；区块标题直接移除左侧竖杠，改用字重、图标与细底线建立层级 |

胶囊统一表达选中语义，坐标与高度随行高调整；预留稳定的指示条空间，避免覆盖图标、拖拽柄或文字。紧凑表格允许用完整行高亮。所有新增装饰伪元素设置 `pointer-events: none`。

### 明确豁免范围（10 处，保留左引线或保持原设计）

1. **标准 Markdown / HTML 引用块（6 处）**：仅统一宽度为 `3px`、去除外圈圆角边框碰撞，保留引用左线语义。
   - `src/styles/base.css:92`（需修：去掉 `blockquote` 继承的全周 `border`，消除括号钩）
   - `src/composables/useIframeTheme.ts:173`
   - `src/views/PluginManager/components/PluginDetailPanel.vue:590`
   - `src/tools/rich-text-renderer/components/nodes/GenericHtmlNode.vue:639`
   - `src/tools/rich-text-renderer/components/nodes/BlockquoteNode.vue:33`
   - `mobile/src/tools/rich-text-renderer/RichTextRenderer.vue:300`
2. **原生级导航短胶囊基准（3 处）**：已有正确 WinUI 短胶囊形态，仅在 Phase 3 核对圆角和内缩距离参数。
   - `src/components/SidebarMenu.vue:457`
   - `src/views/Settings/shared/ProfileSidebar.vue:222`
   - `src/views/Settings.vue:697`
3. **刻意风格化彩蛋（1 处）**：不动。
   - `src/views/Home/HomeDoodle.vue:770`（赛博朋克文字双侧彩边）

---

## 4. 分阶段实施清单（全量 74 处映射）

> 计数核对：Phase 1（13 处，含 6 处引用块校准） + Phase 2（19 处） + Phase 3（23 处，含 3 处导航基准核对） + Phase 4（19 处，含 1 处彩蛋豁免） = **74 处**（桌面 54 + 移动 6 + 测试与示例 14）。

---

### Phase 1 · 富文本高频面与基础引用校准（13 处）

优先改动聊天主视野与公共基础样式，改完后日常对话界面立即可见效果。

#### 1.1 重点改造（7 处）

| 端 | 组件与位置 | 现状问题 | 目标改法 |
| :--- | :--- | :--- | :--- |
| 桌面 | `src/tools/rich-text-renderer/components/nodes/VcpDailyNoteNode.vue:184` | 外框 `1px` + `border-inline-start: 3px` + `8px` 圆角（截图对应项） | 移除 `border-inline-start: 3px`；保持 `1px` 完整外框与 `backdrop-filter: blur(var(--ui-blur))`；`.diary-header` 增加极淡主题色底 `color-mix(in srgb, var(--primary-color) 7%, transparent)`，展开时与正文用 `1px` 细线隔开 |
| 桌面 | `src/tools/rich-text-renderer/components/nodes/VcpDailyNoteNode.vue:264` | 更新对比 `.diary-before` / `.diary-after` 使用 `2px` 左边框 | 移除左边框，改为双列微底色子卡片：原文用 `color-mix(in srgb, var(--text-color) 4%, transparent)` + `1px` 边框；替换为用 `color-mix(in srgb, var(--primary-color) 8%, transparent)` + `color-mix(in srgb, var(--primary-color) 28%, var(--border-color))` 细框，`.diary-side-label` 保留文字色区分 |
| 桌面 | `src/tools/rich-text-renderer/components/nodes/AlertNode.vue:76` | `border-left: 4px`；上方残留硬编码亮色 `#ddf4ff` / `#dafbe1`，深浅与透明混色不统一 | 改用 P2 整圈 `1px` 细框 + `color-mix(in srgb, var(--alert-tone) 9%, var(--card-bg))` + `backdrop-filter: blur(var(--ui-blur))`；保留分类型 `--md-alert-{note,tip,important,warning,caution}-*` 变量；补齐通用 `--md-alert-{color,bg-color,border-color}` 回退读取，与 `styleOptions.alert` 注入通路对齐，分类型覆写优先，删掉死代码硬编码块 |
| 桌面 | `src/tools/rich-text-renderer/components/nodes/DetailsNode.vue:395` | `.variant-ghost` 使用 `border-left: 3px solid var(--details-accent)` | 改为极轻量无外框折叠：去除 `3px` 粗线，展开内容区沿用 `inlineDisclosure.css` 的 `1px` 柔和对齐线（`color-mix(in srgb, var(--details-accent) 35%, var(--border-color))`），标题栏靠图标与 tone 文字色定调 |
| 桌面 | `src/tools/media-info-reader/components/StCharacterInfo.vue:423` | `.assistant-msg` 使用 `border-left: 3px solid var(--el-color-success-light-5)` | 改为 `nested` 语义微底色块（`color-mix(in srgb, var(--el-color-success) 7%, transparent)` + `1px` 柔和细框 + `6px` 圆角），移除绿色粗左杠 |
| 移动 | `mobile/src/tools/rich-text-renderer/components/AlertBlock.vue:69` | `border-left: 4px` + 不对称圆角 `0 8px 8px 0` + 实色 container 背景 | 改为全周 `1px` 语义细框 + `var(--app-radius-md)` 对称圆角 + `color-mix(in srgb, var(--alert-tone) 10%, var(--card-bg))` + `backdrop-filter: blur(var(--ui-blur))` |
| 移动 | `mobile/src/tools/llm-chat/components/MessageContent.vue:507` | `.reasoning-container` 使用 `border-left: 3px` + 不对称圆角 `0 8px 8px 0` | 改为全周 `var(--border-width) solid var(--border-color)` + `border-radius: var(--app-radius-md)` + `background: var(--card-bg)` + `backdrop-filter: blur(var(--ui-blur))`，与桌面端折叠卡片质感一致 |

#### 1.2 标准引用块校准（6 处 · 豁免保留左线，消除畸变与过粗）

| 端 | 组件与位置 | 现状问题 | 目标改法 |
| :--- | :--- | :--- | :--- |
| 桌面 | `src/styles/base.css:92` | `pre, blockquote` 合并设置了 `border: 1px` 与 `border-radius: 4px`，又叠 `border-left: 4px` 产生括号钩 | 拆分 `blockquote` 规则：移除四周细框，改为 `border: none; border-left: 3px solid color-mix(in srgb, var(--primary-color) 65%, transparent); border-radius: 0 4px 4px 0; padding: 8px 14px;` |
| 桌面 | `src/composables/useIframeTheme.ts:173` | `blockquote` 左侧 `4px` 实心主色 | 降为 `3px` 并降低饱和度 `color-mix(in srgb, var(--primary-color) 65%, transparent)` |
| 桌面 | `src/views/PluginManager/components/PluginDetailPanel.vue:590` | README `blockquote` 左侧 `4px` + `border-radius: 4px` | 降为 `3px` + `border-radius: 0 4px 4px 0`；背景改用 `color-mix(in srgb, var(--text-color) 4%, transparent)` |
| 桌面 | `src/tools/rich-text-renderer/components/nodes/GenericHtmlNode.vue:639` | `.markdown-blockquote` 左侧 `4px` | 降为 `3px`，与 `BlockquoteNode.vue` 视觉对齐 |
| 桌面 | `src/tools/rich-text-renderer/components/nodes/BlockquoteNode.vue:33` | 默认 `border-left: 4px` + `border-radius: 4px` | 默认左线降为 `3px`，默认圆角改 `0 4px 4px 0`，完整保留 `--md-blockquote-*` 变量覆写能力 |
| 移动 | `mobile/src/tools/rich-text-renderer/RichTextRenderer.vue:300` | `:deep(blockquote)` 左侧 `4px` | 降为 `3px`（保持 `0 var(--app-radius-sm) var(--app-radius-sm) 0`） |

---

### Phase 2 · 建立 `.aio-callout` 原语并批量替换提示与错误块（19 处）

#### 2.1 新增公共原语样式

- **桌面端**：在 `src/styles/components.css` 新增 `.aio-callout` 基础类及变体：
  - 语义修饰符：`.aio-callout--info`（默认）、`.aio-callout--primary`、`.aio-callout--success`、`.aio-callout--warning`、`.aio-callout--danger`
  - 表面修饰符：默认（独立表面，含 `var(--card-bg)` 混色与 `backdrop-filter: blur(var(--ui-blur))`）、`.aio-callout--nested`（卡内/弹窗内嵌套，用 `transparent` 混色且不叠模糊）、`.aio-callout--compact`（高密度行内紧凑内边距 `6px 10px`）
- **移动端**：在 `mobile/src/assets/styles/theme.css`（紧邻 `.aio-action-button`）提供同构 `.aio-callout` 原子类，共用相同变量公式与圆角 token。

#### 2.2 逐文件替换清单（桌面 17 处 + 移动 2 处）

| 端 | 组件与位置 | 现状选择器 | 目标映射与要点 |
| :--- | :--- | :--- | :--- |
| 桌面 | `src/views/Settings/llm-service/components/LlmServiceInfoDialog.vue:321` | `.info-note` | 改用 `.aio-callout.aio-callout--primary.aio-callout--nested`（弹窗内嵌套） |
| 桌面 | `src/views/Settings/llm-service/components/LlmServiceInfoDialog.vue:362` | `.config-note` | 改用 `.aio-callout.aio-callout--warning.aio-callout--nested` |
| 桌面 | `src/views/PluginManager/components/PluginCard.vue:367` | `.plugin-diagnostics` | 改为 `.aio-callout--danger.aio-callout--nested`（已有 `diagnostic-heading` 危险色标题与图标，去左粗线） |
| 桌面 | `src/tools/regex-applier/components/PresetManager.vue:1274,1287,1300` | `.rust-error-hint` / `.rust-warning-hint` / `.rust-success-hint` | 全面移除硬编码 `#f56c6c` / `#e6a23c` / `#67c23a`，改用 `.aio-callout--{danger,warning,success}.aio-callout--nested.aio-callout--compact` |
| 桌面 | `src/tools/recall/components/KnowledgeBackupDialog.vue:282` | `.scope-note` | 改用 `.aio-callout--warning.aio-callout--nested`（原 `background: var(--input-bg)` 改为语义微染底） |
| 桌面 | `src/tools/symlink-mover/components/SettingsPanel.vue:429` | `.field-help` | 改用 `.aio-callout--primary.aio-callout--nested`（与同文件 `.setting-help` 视觉收敛） |
| 桌面 | `src/tools/symlink-mover/components/LogDialog.vue:202` | `.log-item-warnings` | 改用 `.aio-callout--warning.aio-callout--nested`，清理 `calc(var(--card-opacity) * 0.1)` |
| 桌面 | `src/tools/symlink-mover/components/LogDialog.vue:235` | `.log-item-errors` | 改用 `.aio-callout--danger.aio-callout--nested`，清理 `calc(var(--card-opacity) * 0.1)` |
| 桌面 | `src/tools/embedding-playground/components/RetrievalSimulator.vue:626` | `.edit-dialog-tip` | 改用 `.aio-callout--warning.aio-callout--nested`，清理不透明亮色 `--el-color-warning-light-9` |
| 桌面 | `src/tools/tool-calling/components/ParserPane.vue:787` | `.req-errors` | 改用 `.aio-callout--danger.aio-callout--nested.aio-callout--compact` |
| 桌面 | `src/tools/agent-manager/components/management/AgentUpgradeDialog.vue:554` | `.agent-target-info` | 改用 `.aio-callout--primary.aio-callout--nested`（去 `4px` 左边框，保留目标名称与版本胶囊） |
| 桌面 | `src/tools/llm-call-log/LlmCallLog.vue:1078` | `.notice` / `.notice.danger` | 改用 `.aio-callout--warning.aio-callout--compact` 与 `--danger`，清理 `calc(var(--card-opacity) * 0.12)` |
| 桌面 | `src/tools/media-generator/components/message/ExportBranchDialog.vue:189` | `.export-info` | 改用 `.aio-callout--info.aio-callout--nested`，清理不透明 `--el-color-info-light-9` |
| 桌面 | `src/tools/llm-chat/components/conversation-tree-graph/flow/components/GraphNodeContent.vue:555` | `.error-info` | 改用 `.aio-callout--danger.aio-callout--nested.aio-callout--compact` |
| 桌面 | `src/tools/llm-chat/components/message-input/ApprovalRequestDetails.vue:142` | `.details-content` | 改用 `1px` 中性细框 + `border-radius: 6px` + `color-mix(in srgb, var(--text-color) 4%, transparent)`，去 `2px` 左线与不对称圆角 |
| 桌面 | `src/tools/llm-chat/components/message/ToolCallMessage.vue:2745` | `.task-progress-message` | 改用 `.aio-callout--primary.aio-callout--nested.aio-callout--compact` |
| 桌面 | `src/tools/llm-chat/components/message/ToolCallMessage.vue:2769` | `.task-error-message` | 改用 `.aio-callout--danger.aio-callout--nested.aio-callout--compact`（保留等宽字体） |
| 移动 | `mobile/src/tools/llm-api/components/probe/ModelProbeTaskPage.vue:690` | `.stale-banner` | 改用移动端 `.aio-callout.aio-callout--warning`（保留圆角与独立模糊） |
| 移动 | `mobile/src/tools/llm-api/components/probe/ModelProbeDetailPage.vue:293` | `.stale-notice` | 改用移动端 `.aio-callout.aio-callout--warning` |

---

### Phase 3 · 统一选中态短胶囊 & 状态卡片低面积化（23 处）

将原盘点中的 19 处“状态与选中强调”与归入本组的通知卡片（`NotificationItem`）、审计错误行（`AuditLogPanel`）、自动化步骤色条（`FlowEditor`）、移动端预设消息卡（`PresetMessageCard`）合计 23 处（含 3 处导航基准核对）一并收敛：

#### 3.1 列表 / 导航选中态统一为 WinUI 内缩圆头短胶囊（12 处）

| 端 | 组件与位置 | 现状实现 | 目标改法 |
| :--- | :--- | :--- | :--- |
| 桌面 | `src/components/SidebarMenu.vue:457` | `::before` 居中短条，`border-radius: 0 2px 2px 0` | **基准核对**：改为内缩 `left: 4px; border-radius: 99px`（可选，或作为基准保留贴边并统一所有子菜单） |
| 桌面 | `src/views/Settings/shared/ProfileSidebar.vue:222` | `::before` 居中短条，`height: 45%; border-radius: 1.5px` | **基准核对**：与 `SidebarMenu` 统一内缩与圆角参数 |
| 桌面 | `src/views/Settings.vue:697` | `::before` `left: 8px; height: 18px; border-radius: 0 2px 2px 0` | **基准核对**：改为全圆头 `border-radius: 99px` |
| 桌面 | `src/tools/recall/components/RecallCollectionList.vue:751` | `::before` `left: 0; top: 25%; height: 50%` | 微调为 `left: 4px; border-radius: 99px`，与侧栏胶囊对齐 |
| 桌面 | `src/tools/git-committer/components/RepoBar.vue:598` | `::before` `left: 0; top: 8px; bottom: 8px` | 统一为居中短胶囊（`left: 4px; top: 50%; height: 50%; transform: translateY(-50%); border-radius: 99px`）；清理 `calc(var(--card-opacity) * 0.1)` 改为 `color-mix` |
| 桌面 | `src/tools/llm-chat/components/sidebar/AgentListItem.vue:180,191` | 全框圆角卡片叠 `border-left: 2px`（产生括号角） | 移除 `border-left: 2px`；`.selected` 改用 `border-color: color-mix(in srgb, var(--primary-color) 42%, var(--border-color))` + `background: color-mix(in srgb, var(--primary-color) 10%, var(--card-bg))` + 内缩 `::before` 短胶囊 |
| 桌面 | `src/tools/llm-chat/components/conversation-tree-graph/flow/components/HistoryPanel.vue:318` | `::before` 贴边全高 `top: 0; bottom: 0` | 改为居中内缩短胶囊（`left: 4px; height: 22px; top: 50%; transform: translateY(-50%); border-radius: 99px`） |
| 桌面 | `src/tools/web-distillery/components/search/SearchWorkbench.vue:304` | `box-shadow: inset 3px 0` | 改为 `position: relative` + 内缩居中短胶囊 `::before`，底色用 `color-mix(in srgb, var(--primary-color) 10%, transparent)` |
| 桌面 | `src/tools/llm-inspector/components/RecordsList.vue:434` | `box-shadow: inset 3px 0` | 改为 `position: relative` + 内缩居中短胶囊 `::before`，保留 `color-mix(in srgb, var(--primary-color) 12%, var(--card-bg))` |
| 桌面 | `src/tools/color-picker/components/ColorFamilyPointsEditor.vue:582,585` | `border-left: 2px` | 紧凑编辑行使用稳定内边距与整行浅色高亮，移除单侧边框，保留色块和输入控件空间 |
| 桌面 | `src/views/Settings/llm-service/components/ModelProbeDialog.vue:751` | 首列 `box-shadow: inset 3px 0` | 保留行选中背景（去 `calc(var(--card-opacity) * 0.1)` 改为 `color-mix(in srgb, var(--primary-color) 10%, transparent)`），首列改为内缩 `::before` 短胶囊或干净行高亮 |
| 桌面 | `src/tools/llm-chat/components/message/messageRowLayout.css:511` | 多行消息片段选中态使用 `box-shadow: inset 2px 0 var(--primary-color)` | 长文本跨行选区保留轻量边界引导，将色条降饱和为 `color-mix(in srgb, var(--primary-color) 55%, transparent)`（2px），避免多行内容找不到短胶囊 |

#### 3.2 状态卡片与高密度状态行低面积化（11 处）

| 端 | 组件与位置 | 现状问题 | 目标改法 |
| :--- | :--- | :--- | :--- |
| 桌面 | `src/components/notification/NotificationItem.vue:167` | 全高 `4px` 左贴边色条（`::before`） | 移除左色条；标题前图标/状态圆点承接类型语义，外框微染 `color-mix(in srgb, var(--notif-tone) 24%, var(--border-color))`，底色 `color-mix(in srgb, var(--notif-tone) 6%, var(--card-bg))` |
| 桌面 | `src/views/Settings/general/LogSettings.vue:508` | 统计卡片 `border-radius: 8px` 叠 `border-left: 4px` | 移除 `border-left: 4px`；改用 `1px` 完整细框 + 卡片顶部小状态圆点（与 `.stat-label` 同行）+ 数值或标签使用对应语义色，保持毛玻璃 `backdrop-filter: blur(var(--ui-blur))` |
| 桌面 | `src/tools/web-distillery/components/interactive/ActionsTab.vue:562,565,568` | `.status-running/success/error` 用 `border-left: 3px` | 移除左边框；改用整圈微染边框（`color-mix(in srgb, var(--status-tone) 32%, var(--border-color))`）+ 极淡底色（6%）+ 行内状态圆点/图标 |
| 桌面 | `src/tools/symlink-mover/components/FileListItem.vue:149` | `.has-warning` 用 `border-left: 3px` + `calc(var(--card-opacity) * 0.1)` | 移除左边框；改用整圈警告细框 + `color-mix(in srgb, var(--el-color-warning) 8%, transparent)`，复用已有的 `.file-warning` 图标文案 |
| 桌面 | `src/tools/embedding-playground/components/RetrievalSimulator.vue:555` | `.doc-item.is-embedded` 卡片叠 `border-left: 4px` | 移除 `4px` 绿左框；保留卡片现有 `.status-tag` 绿色胶囊，外框微染 `color-mix(in srgb, var(--el-color-success) 32%, var(--border-color))` |
| 桌面 | `src/tools/token-calculator/components/workspace/TokenizerCalibrationTab.vue:833` | `.profile-row.calibrated` 用 `border-left: 3px` 与 `.active` 视觉冲突 | 移除左边框与 `padding-left` 抖动；在 `.profile-row-title` 内用紧凑 `已校准` 警告色胶囊/圆点表达，与 `.active` 选中态解耦 |
| 桌面 | `src/tools/llm-chat/components/context-analyzer/ChangesAndCacheView.vue:2075` | `.status-breakpoint` 圆角块叠 `border-left-width: 2px` | 移除单边加粗，改用完整 `1px` 高辨识警告色框（`color-mix(in srgb, var(--el-color-warning) 55%, var(--border-color))`）+ `color-mix(in srgb, var(--el-color-warning) 12%, transparent)` 底色 + 已有断点徽标 |
| 桌面 | `src/tools/recall/components/SearchSlot.vue:441` | `.result-row.shared` 用 `box-shadow: inset 3px 0` + `padding-left` 抖动 | 移除 `inset` 左条与缩进抖动；改用轻量 `共享` 警告色小徽标或行首 `6px` 圆点 + 极淡底色 `color-mix(in srgb, var(--el-color-warning) 6%, transparent)` |
| 桌面 | `src/tools/aio-file-operator/components/AuditLogPanel.vue:238` | `.log-item.error` 用 `border-left: 3px` | 移除左边框；行底色改用 `color-mix(in srgb, var(--el-color-danger) 7%, transparent)`，配合已有错误状态胶囊与时间/方法区红色圆点 |
| 桌面 | `src/tools/window-automator/components/FlowEditor.vue:1054` | `.step-strip` 全高 `3px` 类型色条 | 移除绝对定位 `.step-strip`；改在步骤序号/图标旁放置 `7px` 类型圆点（或淡底色类型胶囊），保持 `selected` 外框高亮纯净 |
| 移动 | `mobile/src/tools/agent-manager/components/PresetMessageCard.vue:313` | `.message-card` 圆角框叠 `border-left: 3px` 角色色边，且含硬编码 `#4c8bf5`/`#26a269` | 移除 `border-left: 3px`；外框还原为 `1px` 完整细框；角色区分交由现有角色胶囊 Tag 承载，左侧 44px 拖拽柄保留原交互，硬编码色迁移到语义变量 |

---

### Phase 4 · 拔除标题竖杠、清理测试示例与落地防复发规范（19 处）

#### 4.1 正式页面标题与纯装饰（5 处，含 1 处 `HomeDoodle` 豁免）

| 端 | 组件与位置 | 现状实现 | 目标改法 |
| :--- | :--- | :--- | :--- |
| 桌面 | `src/tools/llm-chat/components/common/ConfigSection.vue:97` | `.config-section-header::before` 悬停显现 `3px` 左色条 | 直接删除 `::before` 规则；保留悬停时的整圈边框高亮与微渐变反馈 |
| 桌面 | `src/tools/rich-text-renderer/components/style-editor/MarkdownStyleEditor.vue:536` | `.section-header::before` `3px × 16px` 主色竖杠 | 删除 `::before`；`.section-header` 改为 `padding-bottom: 8px; border-bottom: var(--border-width) solid var(--border-color);` 靠字重和细底线分区 |
| 桌面 | `src/tools/llm-chat/components/conversation-tree-graph/flow/components/GraphUsageGuideDialog.vue:198` | `h3` `border-left: 3px` | 删除 `border-left` 和 `padding-left`；改为 `font-weight: 600; padding-bottom: 6px; border-bottom: 1px solid var(--border-color);` |
| 桌面 | `src/tools/llm-chat/components/conversation-tree-graph/flow/FlowTreeGraph.vue:1518` | `.graph-hud-panel` 仅有 `border-left: 1px solid rgba(...)` | 改为完整四边细框 `border: var(--border-width) solid var(--border-color)`（与全库悬浮面板统一，继续保留毛玻璃） |
| 桌面 | `src/views/Home/HomeDoodle.vue:770` | 赛博朋克艺术字双侧彩边 | **豁免保留** |

#### 4.2 测试界面与富文本示例清理（14 处）

清理测试页与预设示例里的示范性左粗边，避免后续开发或 AI 参照示例时重新复制旧样式。

| 分组 | 文件与位置 | 目标改法 |
| :--- | :--- | :--- |
| 桌面测试 | `src/tools/component-tester/components/NativeElements.vue:313` | 修复 `blockquote` 四周框叠 `4px` 左边框的括号钩，与 `base.css` 同步 |
| 桌面测试 | `src/tools/component-tester/components/MessagingTest.vue:583` | `.note` 替换为 `.aio-callout.aio-callout--primary.aio-callout--nested` |
| 桌面测试 | `src/tools/component-tester/components/DragDropTester.vue:131` | `.section-title` 已有 `.title-icon`，直接删除冗余 `border-left: 3px` 与 `padding-left` |
| 桌面测试 | `src/tools/component-tester/components/DragDropPlayground.vue:886` | `.section-title` 已有 `.title-icon`，直接删除冗余 `border-left: 3px` 与 `padding-left` |
| 桌面测试 | `src/tools/component-tester/components/DetachedWindowContent.vue:297` | `.card-title` 删除 `border-left: 4px`，改为底部分隔线或纯字重层级 |
| 移动测试 | `mobile/src/tools/ui-tester/views/UiTesterView.vue:363` | `.resume-section` 替换为移动端 `.aio-callout.aio-callout--warning` |
| 移动测试 | `mobile/src/tools/ui-tester/views/ComponentValidationView.vue:647` | 移除 `.border-l-4` 工具类演示，改用整圈微染细框展示提示区块 |
| 移动测试 | `mobile/src/tools/rich-text-renderer/views/TesterView.vue:1141` | `.config-title` 删除 `border-left: 3px`，改为字重 + 底部间距或细分隔线 |
| 富文本示例 | `src/tools/rich-text-renderer/presets/xml.ts:67` | 示例内联 `aside` 去掉 `border-left`，改整圈微边框卡片 |
| 富文本示例 | `src/tools/rich-text-renderer/presets/complex-rendering-test.ts:267` | 示例内联提示块改为整圈微边框风格 |
| 富文本示例 | `src/tools/rich-text-renderer/presets/agent-bubble-test.ts:83,157,171` | 3 处示例卡片内联样式去除左侧粗边，改用顶部标签或整圈微框 |
| 富文本示例 | `src/tools/rich-text-renderer/presets/advanced-mixed-test.ts:78` | 若为引用示例则降为 `3px` 纯引用左线（不叠全框）；若为卡片则改整圈细框 |

#### 4.3 规范沉淀（防复发）

1. 更新 `docs/design/semantic-decoration-style-mapping.md`：并入第 2 节双态主题混色公式、第 3 节四套视觉原语（尤其是“禁止圆角外框叠加粗左边框”和“禁止 `card-opacity` 系数连乘”），同步移除过时的“kilo 目录”备注。
2. 在 `src/components/common/README.md` 补充 `.aio-callout` 与 WinUI 短胶囊选中态的使用范例，作为通用 UI 规范入口。

---

## 5. 验证矩阵

每个 Phase 完成后，按以下四项做静态与实机检查：

1. **构建与类型**：桌面运行 `bun run build:tsc` 与 `bun run build:vite`；移动端运行 `bun run --cwd mobile build`（含类型检查）。纯样式批次按端合并执行，定位到新问题时再重跑相关检查。
2. **三态视觉核对**：
   - 默认亮色（关闭特效、`--ui-blur: 0px`、`--border-opacity: 1`）：检查底色是否过淡或发灰；
   - 默认暗色（关闭特效）：检查语义文字对比度与卡片边界清晰度；
   - 壁纸 + 透明模糊（卡片不透明度约 0.35、`--border-opacity` 约 0.1、`--ui-blur: 15px`）：检查独立表面是否通透且文字可读、嵌套子块是否无重复模糊黑边、轮廓是否未隐身。
3. **无回归边界**：确认 Markdown 自定义样式变量（`--md-blockquote-*`、`--md-alert-*`）覆写仍生效。
4. **收尾复扫**：按本清单 74 处逐项核销，并扫描描边、内阴影和色条实现发现遗漏。引用、导航基准、彩蛋及本方案保留的消息片段边界按正文处理。原盘点排除的树形层级线、窗口拖动反馈、图标轴线与类型图例继续保持原范围。


## 6. 实施记录

- 2026-12-07：完成审阅修订，明确嵌套模糊关闭、紧凑行空间、Markdown 变量优先级与复扫边界。四阶段完成；清单共 74 处、67 个文件，其中 66 个文件已调整，首页彩蛋按豁免保留。公共提示样式与两份使用规范同步完成。


### 实现取舍

- 颜色编辑行和模型表格使用整行高亮；普通列表使用内缩短胶囊，保留稳定内边距。
- 窗口自动化步骤复用现有类型胶囊；校准行复用已有“已校准”标签。移动预设消息由角色标签承担分类，44px 拖拽柄保留原交互。
- 提示节点补齐通用 `--md-alert-*` 回退，类型变量优先，通用提示色回退到段落配置与主题色；实际段落文字继承对应配色，引用文字覆写同步作用到段落内容。
- 全库复扫确认剩余单侧线属于引用、正文层级、分隔、拖动反馈等原有边界；示例中后续完整 `border` 已覆盖的旧声明维持原范围。

### 验证结果

| 项目 | 结果 |
| --- | --- |
| 桌面 `bun run build:tsc` | 通过 |
| 桌面 `bun run build:vite` | 通过；存在打包体积提示 |
| 移动 `bun run --cwd mobile build` | 类型检查与构建通过；存在依赖 vConsole eval 与打包体积提示 |
| 桌面视觉 | 独立 Electron 窗口加载实际组件，核对亮色、暗色、壁纸和 15px 模糊表面 |
| 关键交互与样式 | 日记折叠/展开正常；选中胶囊内缩 4px、全圆头；嵌套提示模糊为 `none`；自定义提示文字、背景和边框生效 |
| 移动视觉 | 390px 浏览器纯展示夹具加载移动端实际组件与主题，核对三种表面；角色卡片四边一致，无横向溢出 |
| 范围复核 | 74 处逐项核销，引用、导航基准和彩蛋按正文处理；`git diff --check` 通过 |

展示样式使用构建和运行态走查验证。移动端记录覆盖纯展示组件，设备宿主能力沿现有验证范围维护。本次使用的脚本、日志和截图位于已忽略的 `.tmp/left-accent-audit/`。
