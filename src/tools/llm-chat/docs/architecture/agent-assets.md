# Agent 内置资产扩展 (Agent Assets Extension) 功能说明

本文档描述了 Bun 后台管理的角色私有资产，以及 LLM Chat 中的引用协议和渲染机制。

## 1. 核心概念

Agent 资产是指与特定智能体绑定的媒体文件（如表情包、背景音乐、场景图、视频片段等）。这些资产允许 Agent 在回复中展现出更丰富的表现力和沉浸感。

## 2. 存储与管理

### 2.1 存储结构

资产存储在 Agent 的私有目录下，确保数据的独立性：

- **路径**: `appdata://agent-manager/agents/{agent_id}/assets/`
- **管理**: 窗口的 [AgentAssetsManager](../../../agent-manager/components/assets/AgentAssetsManager.vue) 展示资源与分组；导入、删除与恢复由后台 [AgentPrivateAssets](../../../../backend/agents/private-assets.ts) 执行。角色复制和导入导出也使用后台资产服务，详见[角色架构](../../../agent-manager/ARCHITECTURE.md)。

### 2.2 数据模型 (`AgentAsset`)

资产包含以下核心元数据：

- **Handle (`id`)**：角色内唯一、可编辑的名称，用于协议引用。
- **`entryId`**：条目身份，改名和换组时保持不变。
- **Type**: 媒体类型（`image`, `audio`, `video`, `file`）。
- **Group**: 逻辑分组（如 `stickers`, `bgm`）。
- **Usage**: 渲染用途（`inline` 行内渲染，`background` 背景环境）。

## 3. 引用协议 (`agent-asset://`)

### 3.1 协议格式

推荐格式：`agent-asset://self/{group}/{id}`。例如 `agent-asset://self/setting/雨夜.v2`。`self` 指发言角色，未分组和失效分组统一归入 `default`。也可用角色短码指定已授权的素材库。名称含点时优先完整匹配，再尝试去掉已知媒体后缀。历史单段和两段引用沿用旧规则。

### 3.2 路径解析流程

1.  **正则匹配**: 渲染器识别消息中的 `agent-asset://` 链接。
2.  **资产检索**: 聊天渲染和阅读版导出先用 `metadata.assetBindings` 中的角色 ID 和 `entryId` 查找，改名、换组后仍能找到原条目。缺少绑定或覆盖导入重建了条目时，用正文地址在原角色可读范围内查找：先按原组名称和文件名精确匹配，再跨组精确匹配，最后在原组做模糊匹配。每次读取时解析，旧会话无需迁移。
3.  **物理转换**: 窗口的 `resolveAgentAssetUrlSync` 匹配资产后，通过缓存的数据根目录拼出本地路径。
4.  **安全渲染**: `convertAgentAssetToUrl` 通过平台 `convertFileSrc` 生成当前桌面宿主可显示的 URL。

## 4. LLM 交互机制

### 4.1 资产宏 (`{{assets}}`)

系统通过宏引擎将可用资产信息注入到 Agent 的 System Prompt 中：

- **展开结果**: 向 LLM 描述资产的引用格式、类型及用途。
- **引导**: LLM 会根据上下文，在合适的时候输出 `![ok](agent-asset://self/emojis/ok)` 或 `<audio src="agent-asset://self/bgm/sad" autoplay></audio>`。

### 4.2 换会话继续用收藏的图片

1. 在工具调用中启用「智能体私有资产」。调用 `query_assets({})` 查看分组 ID 和名称。可以直接使用已有分组，也可以调用 `create_asset_group({group: "handmade", name: "自制表情", icon: "🦉", description: "聊天里做的表情"})`。同 ID 会返回原组。
2. 调用 `collect_asset({source: "workspace:蹲一个.webp", group: "handmade", name: "蹲一个", description: "双手捧手机等消息，适合蹲后续、等更新。"})`。`source` 也接受当前聊天可读的图片资产 ID，兼容旧参数 `asset_id`。省略 `group` 时存到未分组（`default`）。相同图片返回已有地址，副本独立于原文件。聊天图片和画廊也保留手动收藏入口。
3. 换会话后用 `query_assets({group: "handmade"})` 查询该组，直接使用结果里的 `ref`。`{{assets}}` 默认列出可用素材的名称。只列指定分组的预设可加 `{{assets::handmade::full}}`，让模型直接看到完整地址和使用场景。

### 4.3 换图、编辑和删除

先用 `query_assets({})` 取得自有素材的完整 `ref`。编辑和删除按地址精确匹配。外部共享库只供读取。

```ts
// 保留星星袜的地址，用库里另一张图的独立副本替换内容。
const ref = "agent-asset://self/portraits/星星袜";
const source = "agent-asset://self/draft/修复版";
update_asset({ ref, source });
// 换图成功后再清理草稿。单张用 delete_assets({ ref: source })。
delete_assets({ refs: [source, "agent-asset://self/draft/临时底片"] });
update_asset_group({ group: "portraits", name: "正式立绘", icon: "🎨" });
delete_asset_group({ group: "draft" });
```

- `update_asset` 的 `source` 也接受当前聊天可用的图片资产 ID 和 `workspace:` 图片地址。只换图时 `entryId` 和 `ref` 都保留。传 `name`、`description`、`group` 可分别改名、改描述、移动分组。改名或换组后请使用返回的 `ref`，历史消息沿用原有绑定和解析规则。
- `delete_assets` 一次最多接收 256 个地址，整批确认后一起保存。改名会同步「跟随当前角色」的预设附件；删除这类附件需用户确认。固定附件保留原绑定。
- `update_asset_group` 可修改显示名称、图标和描述，保留分组 ID。`delete_asset_group` 将组内素材移至 `default`，回执中的 `moved` 是移动数量。

### 4.4 让模型看图或据图生成

看图、转写和生图使用各自配置的模型。后台按当前对话角色解析 `agent-asset://self/组/名称`，检查图片归属和文件类型。`render_preview` 也能在 Markdown、HTML 和 CSS 背景里使用角色图，发给聊天模型的是渲染后的截图。

- 在「文件交互工具」中启用 `inspect_media`。用 `sources` 按顺序混排角色地址、聊天图片 ID 和 `workspace:` 图片；`view` 可选 `auto`、`contrast`、`info`。可直接接收图片的本地工具续轮使用临时视觉输入；其余按配置调用视觉分析，回执保存文字。兼容单项 `ref`、`asset_id`。音视频使用 `asset_id`。
- 需要交给脚本时，用 `transfer` 的 `copy` 模式把可读的角色图片复制到当前会话工作区。
- `generate` 选择 `kind: "image"` 后，`inputs.reference_images` 可混排角色地址和 `{"asset_id":"聊天图片ID"}`。角色图按本次用途读取，生成结果继续遵循原来的回图设置。模型调用可能产生费用。

## 5. 渲染场景

### 5.1 消息流渲染

在消息气泡中，系统会自动处理：

- **图片**: 渲染为可点击预览的图片。
- **音视频**: 渲染为带控制条的行内播放器。

### 5.2 HTML 交互渲染 (`HtmlInteractiveViewer`)

在 LLM 生成的完整网页或交互卡片中，可以使用 `agent-asset://` 协议引用资源。解析器会在 HTML 注入前完成路径替换，确保资源在沙盒环境中正常加载。

## 6. 开发参考

- **协议转换**: `src/tools/agent-manager/utils/agentAssetUtils.ts`
- **宏实现**: [后台资产宏](../../../../backend/chat/macro-engine/macros/assets.ts)
- **UI 组件**: `src/tools/agent-manager/components/assets/AgentAssetsManager.vue` (管理), `MessageContent.vue` (渲染)
