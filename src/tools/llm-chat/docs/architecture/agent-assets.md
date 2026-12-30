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

## 3. 引用协议

### 3.1 协议格式

当前发言者的素材写作 `aio-asset:/表情/歪头`。跨库用查询返回的八位短码，例如 `aio-asset://m7k3p9xa/冬装/常服`。新地址精确匹配组和名称。兼容 `agent-asset://self/setting/雨夜.v2`、旧短码地址和历史单段、两段引用。

### 3.2 路径解析流程

1.  **地址提取**。共享解析器识别两种协议。相对地址取原发言者的库，用户消息沿用发送时的档案 ID。角色编写的开场白即使以用户身份发言，也从编写它的角色库读取。
2.  **资产检索**。聊天和阅读版导出先按 `metadata.assetBindings` 中的库 ID 与 `entryId` 查找，条目已移除时在原库按正文地址查找。
3.  **物理转换**: 窗口的 `resolveAgentAssetUrlSync` 匹配资产后，通过缓存的数据根目录拼出本地路径。
4.  **安全渲染**: `convertAgentAssetToUrl` 通过平台 `convertFileSrc` 生成当前桌面宿主可显示的 URL。

## 4. LLM 交互机制

### 4.1 资产宏 (`{{assets}}`)

系统通过宏引擎将可用资产信息注入到 Agent 的 System Prompt 中：

- **展开结果**: 向 LLM 描述资产的引用格式、类型及用途。
- **引导**: LLM 会根据上下文，在合适的时候输出 `![ok](agent-asset://self/emojis/ok)` 或 `<audio src="agent-asset://self/bgm/sad" autoplay></audio>`。

### 4.2 换会话继续用收藏的图片

1. 在工具调用中启用「资产库」和所需方法。点击扳手面板中「资产库」一行的齿轮，可切换「允许管理其他素材库」。`query_assets({})` 返回分组及可用库；开启跨库后，`user_library` 为本轮用户，`public_library` 为公共库。将相应的 `shortId` 传入 `library`。
2. 调用 `collect_asset({source: "workspace:蹲一个.webp", group: "handmade", name: "蹲一个", description: "双手捧手机等消息，适合蹲后续、等更新。"})`。`source` 也接受当前聊天可读的图片资产 ID，兼容旧参数 `asset_id`。省略 `group` 时存到未分组（`default`）。相同图片返回已有地址，副本独立于原文件。聊天图片和画廊也保留手动收藏入口。
3. 换会话后用 `query_assets({group: "handmade"})` 查询该组，直接使用结果里的 `ref`。`{{assets}}` 默认列出可用素材的名称。只列指定分组的预设可加 `{{assets::handmade::full}}`，让模型直接看到完整地址和使用场景。

已知多个完整名称时，用 `query_assets({group: "handmade", names: ["蹲一个", "歪头"]})` 在指定组内精确查询。结果沿用原有分页顺序，末页的 `next_offset` 为 `null`。

### 4.3 换图、编辑和删除

原生聊天中，同批可用的收藏与编辑会合成 `save_asset`，动作分别为 `collect` 和 `update`。分组管理用 `manage_asset_group` 的 `create`、`update`、`delete`，批量删除和恢复用 `manage_assets` 的 `delete`、`restore`。删除时统一传 `refs` 数组。只开放部分方法时可直接用原方法。

先用 `query_assets({})` 取得目标素材的完整 `ref`。按库分批提交。每次删除和换图都在 `trash` 中返回批次、到期时间与条目标识。用 `restore_assets({batch_id, item_ids})` 恢复指定项，省略 `item_ids` 可恢复剩余整批。

```ts
// 保留星星袜的地址，用库里另一张图的独立副本替换内容。
const ref = "aio-asset:/portraits/星星袜";
const source = "aio-asset:/draft/修复版";
update_asset({ ref, source });
// 换图成功后再清理草稿。单张用 delete_assets({ refs: [source] })。
delete_assets({ refs: [source, "aio-asset:/draft/临时底片"] });
update_asset_group({ group: "portraits", name: "正式立绘", icon: "🎨" });
delete_asset_group({ group: "draft" });
```

- `update_asset` 的 `source` 也接受当前聊天可用的图片资产 ID 和 `workspace:` 图片地址。只换图时 `entryId` 和 `ref` 都保留。传 `name`、`description`、`group` 可分别改名、改描述、移动分组。改名或换组后请使用返回的 `ref`，历史消息沿用原有绑定和解析规则。
- `delete_assets` 一次最多接收 256 个地址，整批确认后一起保存。改名会同步「跟随当前角色」的预设附件；删除这类附件需用户确认。固定附件保留原绑定。
- `update_asset_group` 可修改显示名称、图标和描述，保留分组 ID。`delete_asset_group` 将组内素材移至 `default`，回执中的 `moved` 是移动数量。

#### 同一素材库批量保存

每批 1–256 项，统一校验、一次保存。收藏和编辑沿用各自的权限。回执的 `count` 是处理条数，`items` 按输入顺序给出 `ref`。同一库的多批操作按顺序提交。保存时遇到版本冲突，重新查询并核对目标后再提交。

- 编辑时每项传完整 `ref` 和要修改的字段。可同时改描述、改名、移动分组。清空描述传 `description: ""`。一条素材的修改写在同一项里。地址变化时回执附上 `previous_ref`。换图时在同一项中传 `source`，例如 `{"ref":"aio-asset:/default/月","source":"workspace:moon.webp"}`。只换图时保留条目标识、引用、分组、名称和描述。单库 `items` 或 `sourceFile` 先检查全部目标、重复项、图片和总量（256 MiB），再一次发布。预检失败标明出错项，其余跳过。成功项共用一个恢复批次，可整体或按项恢复。
- 角色私库的工作区收藏、换图和大厅 `add_asset` 支持静态 SVG，按 XML 根元素和内容判定，文件在读取中变化时单独提示。公共和用户图库沿用各自的图片格式限制。收藏名称 `name` 可含中点 `·`。大厅标识 `handle` 可用文字、数字、下划线、连字符和非首位的半角点 `.`。
- 收藏时每项传 `source`、`name`，可选 `group`、`description`。目标库短码 `library` 放在清单外。图片合计最多 256 MiB。逐项返回 `created` 或 `existing`，同图复用已有地址。
- 工作区脚本可以把查询页里的 `items` 映射成修改清单，只保留地址和要改的字段。将数组或 `{"items":[...]}` 写成当前会话工作区内的 UTF-8 JSON 文件（最多 4 MiB），用 `sourceFile` 代替 `items`。例如 `save_asset({action: "update", sourceFile: "workspace:资产描述优化.json"})`。

开启 JS 工具编排后，可以直接在 `orchestrate` 内生成清单，每批只占一次保存调用。下面的脚本先查完所有页，再把指定的两张素材移到已有分组，避免移动后分页位置变化。只开放编辑方法时，将保存那行换成 `await call("update_asset", { items })`。

```js
const items = [];
let offset = 0;
do {
  const page = await call("query_assets", {
    group: "draft",
    limit: 100,
    offset,
  });
  for (const { ref, name } of page.items) {
    if (["盯", "扶额"].includes(name)) items.push({ ref, group: "handmade" });
  }
  offset = page.next_offset;
} while (offset !== null);
if (!items.length) return { count: 0 };
const saved = await call("save_asset", { action: "update", items });
return { count: saved.count, refs: saved.items.map((item) => item.ref) };
```

### 4.4 让模型看图或据图生成

看图、转写和生图使用各自配置的模型。后台按当前对话角色解析 `agent-asset://self/组/名称`，检查图片归属和文件类型。`render_preview` 也能在 Markdown、HTML 和 CSS 背景里使用角色图，发给聊天模型的是渲染后的截图。

- 在「文件交互工具」中启用 `inspect_media`。用 `sources` 按顺序混排角色地址、聊天图片 ID 和 `workspace:` 图片；`view` 可选 `auto`、`contrast`、`info`。可直接接收图片的本地工具续轮使用临时视觉输入；其余按配置调用视觉分析，回执保存文字。兼容单项 `ref`、`asset_id`。音视频使用 `asset_id`。
- 需要交给脚本时，用 `transfer` 的 `copy` 模式把可读的角色图片复制到当前会话工作区。
- `generate` 选择 `kind: "image"` 后，`inputs.reference_images` 可混排 `"workspace:草稿.png"`、角色地址和 `{"asset_id":"聊天图片ID"}`。局部重绘可直接用 `inputs.mask_asset_id: "workspace:遮罩.png"`。角色图按本次用途读取，生成结果继续遵循原来的回图设置。模型调用可能产生费用。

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
