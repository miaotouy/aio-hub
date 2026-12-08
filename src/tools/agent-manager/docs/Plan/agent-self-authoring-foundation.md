# 角色自举基础实现

> 2026-12-08 · 已接入共享 Bun 后台

## 范围

让制作 Agent 在对话中直接创建和维护大厅角色：选择模型、配置工具与技能、人设与开场白、保存头像和素材。复用当前仓储、权限、媒体与私有文件能力。Cordis 运行时扩展留作后续研究。

## 工具入口

在调用角色的工具配置中启用“智能体大厅”（`agent-manager`），按需要选择方法及审批方式。模型目录与工具目录由后台实时读取。

| 方法 | 行为 |
| --- | --- |
| `list_agents` | 按名称、显示名或描述查角色摘要及保存版本 |
| `get_agent` | 读取完整保存配置及 `repositoryRevision` |
| `list_models` | 查询可绑定的渠道和模型 ID、名称 |
| `list_tools` | 列出 Agent 工具；传 `tool_id` 查询方法参数及设置字段 |
| `create_agent` | 创建角色，省略模型时沿用调用角色模型，补齐当前配置默认值 |
| `update_agent` | 按 `expected_revision` 合并修改，保存成功后通知大厅更新 |
| `add_asset` | 复制本地文件或聊天图片为私有素材，追加配置并可设为头像 |

角色创建和修改的 `config` 使用当前 `ChatAgent` 字段；对象递归合并，数组整体替换，身份与时间由后台维护。工具配置位于 `toolCallConfig`，技能授权位于 `toolCallConfig.skillAccess`。显式模型绑定来自 `list_models`；启用模型继承的子智能体沿用现有 `inherit_caller` 语义。

`system_prompt` 管理一条固定标识的独立系统预设消息，`greeting` 管理一条默认开场白。传空字符串清除相应自动维护消息。复杂的预设组、环境消息和多开场白通过 `config` 配置。

## 使用示例

创建时给名称、人设和开场白即可：

```json
{
  "name": "青绡",
  "system_prompt": "你是青绡，温和少话……",
  "greeting": "我在这里。"
}
```

生图后直接使用回执中的图片资产 ID。`expected_revision` 取自创建结果或最近一次 `get_agent`：

```json
{
  "agent_id": "<创建结果的角色 ID>",
  "expected_revision": 1,
  "asset_id": "<图片资产 ID>",
  "handle": "focused",
  "group": "expressions",
  "description": "专注表情",
  "as_avatar": true
}
```

成功后返回素材配置、角色保存版本和 `asset_url`，例如 `agent-asset://expressions/focused`。随后用 `update_agent` 将该引用写入开场白或预设消息。本地后处理结果改用 `source_path`，与 `asset_id` 二选一。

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
