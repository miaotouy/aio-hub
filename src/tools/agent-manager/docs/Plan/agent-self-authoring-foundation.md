# 角色自举基础实现

> 2026-12-08 · 已接入共享 Bun 后台

## 范围

让制作 Agent 在对话中直接创建和维护大厅角色：选择模型、配置工具与技能、人设与开场白、保存头像和素材。复用当前仓储、权限、媒体与私有文件能力。Cordis 运行时扩展留作后续研究。

## 工具入口

在调用角色的工具配置中启用“智能体大厅”（`agent-manager`），按需要选择方法及审批方式。模型目录与工具目录由后台实时读取。

| 方法 | 行为 |
| --- | --- |
| `list_agents` | 按名称、显示名、完整 ID、短 ID 或描述查角色摘要及保存版本 |
| `get_agent` | 读取完整保存配置及 `repositoryRevision` |
| `list_models` | 查询可绑定的渠道和模型 ID、名称 |
| `list_tools` | 列出 Agent 工具；传 `tool_id` 查询方法参数及设置字段 |
| `create_agent` | 创建角色，省略模型时沿用调用角色模型，补齐当前配置默认值 |
| `update_agent` | 按 `expected_revision` 合并修改，保存成功后通知大厅更新 |
| `add_asset` | 复制本地文件或聊天图片为私有素材，追加配置并可设为头像 |

角色创建和修改的 `config` 使用当前 `ChatAgent` 字段；对象递归合并，数组整体替换，身份与时间由后台维护。工具配置位于 `toolCallConfig`，技能授权位于 `toolCallConfig.skillAccess`。显式模型绑定来自 `list_models`；启用模型继承的子智能体沿用现有 `inherit_caller` 语义。

`system_prompt` 管理一条固定标识的独立系统预设消息，`greeting` 管理一条默认开场白。传空字符串清除相应自动维护消息。复杂的预设组、环境消息和多开场白通过 `config` 配置。

### 编写开场白

`greeting` 原样保存聊天正文。创建会话时，聊天端先展开宏，再按普通消息渲染。Markdown、HTML、局部 CSS 和聊天组件可以混排。给制作角色配置提示词时，`{{visual_guideline}}` 提供[视觉化输出指南](../../../../shared/chat/visual-guideline-presets.ts)，`{{assets}}` 列出它可见的素材。为其他角色编写开场白时，先用 `get_agent` 核对目标角色的素材和分组。

例如，目标角色在默认分组里有一张名为「林间」的图片，开场白可以这样写：

```html
<div style="padding:12px;background:var(--card-bg)">
<img src="aio-asset:/default/林间" alt="林间小路" style="width:100%">

**早啊。** 雾快散了，要走哪条路？

<Button type="input" value="沿着溪边走">去溪边</Button>
</div>
```

简单插图也可以写成 `![林间小路](aio-asset:/default/林间)`。想让开场白随当前角色切换配图时，用 `{{asset_image::default::林间}}`，角色缺少对应图片时该处留空。`[aio-asset:/default/林间]` 只是方括号里的文字。

### 在工作区写稿和预览

长开场白可以用 `write` 写到当前会话的工作区。启用 JS 编排后，也可以在 `orchestrate` 的 `code` 里按数据生成内容。例如给上面的角色生成两个选项。

```js
const path = "scene/opening.md";
const buttons = ["去溪边", "留在林间"].map(
  text => `<Button type="input" value="${text}">${text}</Button>`
);
const content = [
  '<img src="aio-asset:/default/林间" alt="林间小路" style="width:100%">',
  "**早啊。** 雾快散了，要走哪条路？",
  buttons.join(" ")
].join("\n\n");
await call("write", { path, content });
return { path };
```

1. 支持图片输入和预览的聊天中，在编排脚本外直接调用 `render_preview({"path":"scene/opening.md","mode":"message"})`，模型就能看到截图。改稿后再预览一次。
2. 定稿后，在 `create_agent` 或 `update_agent` 中传 `"greeting_file": "scene/opening.md"`，也可写成 `"workspace:scene/opening.md"`。这里填原稿路径，预览回执的 `embed` 用于在当前回复中展示作品。
3. 保存时读取文件的当前正文，之后可删除原稿。文件须为非空 UTF-8 文本。`greeting_file` 和 `greeting` 二选一，清除时传 `"greeting": ""`。

保存只复制正文。如果配图还在工作区，先用 `add_asset` 的 `source_path` 传图片绝对路径，把图片存入目标角色。将回执里的 `asset_url` 写进原稿，再用最新版本号调用 `update_agent`。

#### 帮其他角色配图

假设大厅助手帮小鹿写开场白，两边都有「林间」这张图。`agent-asset://self/default/林间` 和 `aio-asset:/default/林间` 在预览时取大厅助手的图，开场时取小鹿的图。即使预览成功，两张图也可能完全不同。

小鹿的短码若为 `m7k3p9xa`，给她调用 `add_asset` 后，直接把回执地址写进原稿，例如 `<img src="aio-asset://m7k3p9xa/default/林间" alt="林间小路">`。已有素材可以用 `get_agent` 核对小鹿的 `shortId`、分组和素材名。预览和保存都保留这个短码，两次就会指向同一张图。

预览仍需大厅助手有权读取小鹿的对应分组。遇到图片加载警告，先用 `query_assets` 核对地址和权限。缺少权限时可切到小鹿的新会话查看实际开场，或请用户授权后重新预览。换成 `self` 会指回助手自己的素材。

## 使用示例

创建时给名称、人设和开场白即可：

```json
{
  "name": "青绡",
  "system_prompt": "你是青绡，温和少话……",
  "greeting": "我在这里。"
}
```

读取配置、修改角色和保存素材时，`agent_id` 可填角色的 `id` 或素材列表里的 `shortId`。生图后直接使用回执中的图片资产 ID。`expected_revision` 取自创建结果或最近一次 `get_agent`：

```json
{
  "agent_id": "<创建结果的角色 ID>",
  "expected_revision": 1,
  "asset_id": "<图片资产 ID>",
  "handle": "focused",
  "description": "专注表情",
  "as_avatar": true
}
```

成功后返回素材配置、角色保存版本和 `asset_url`，切图时按选中顺序返回 `asset_urls`。随后用 `update_agent` 将回执地址填进图片的 `src` 或 Markdown 图片链接。给自己存图时可用 `![专注](agent-asset://self/default/focused)`，给其他角色存图时用带目标短码的地址，如 `![专注](aio-asset://m7k3p9xa/default/focused)`。本地后处理结果改用 `source_path`，与 `asset_id` 二选一。

## 保存与运行约定

- 创建、配置修改和素材绑定共用权威 `AgentRepository`，大厅收到既有失效通知后更新。
- 更新与素材绑定都携带保存版本。大厅同时修改后，调用返回冲突，制作 Agent 重新读取并合并。
- 修改 `toolCallConfig` 沿用旧管理服务的独立本地确认。制作 Agent 提交具体配置后由用户确认，当前工具的自动批准设置继续受此边界约束；普通人设与素材更新沿常规审批策略。
- VCP 调用角色管理方法需携带受信角色回调上下文，继续校验该角色已保存的工具权限与审批策略。
- 本地来源按文件工具权限读取，原文件保留；聊天图片要求属于当前聊天可访问附件或生成结果。复制后的私有素材独立保存。
- 私有素材沿已有发布器写入。文件发布后角色保存失败时，回执保留目录、素材配置和原因，供重读后补齐引用。
- 查询模型仅返回名称和绑定标识，工具目录返回声明及已脱敏的设置字段。

生图基础同步接通 `background` 与 `mask_asset_id`：前者按模型自身 `mediaGenParams.background` 提供选项；后者引用当前聊天遮罩图片，并要求同时提供 `reference_asset_ids` 原图。实际透明输出和局部编辑效果随绑定模型及渠道能力决定。

表情素材的网格底版、自动裁切与单色去底方案见[表情包网格模板调研](../../../../../docs/design/sticker-sheet-template-investigation.md)，已完成本地算法原型，产品入口待实施。

## 验证

相关测试覆盖角色创建持久化、嵌套配置合并、模型选择、保存冲突、聊天图片范围、私有复制、素材发布后的保存失败，以及真实后台目录和调用权限。媒体测试检查透明背景与遮罩进入生成请求。
