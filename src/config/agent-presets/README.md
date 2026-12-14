# 智能体预设配置说明

该目录用于存放内置智能体（Agent）的预设元数据索引。

## 架构说明

为了支持更灵活的资产管理和异步加载，智能体预设系统进行了重构：

1.  **元数据索引**: 存放在 `src/config/agent-presets/index.ts` 中，记录所有内置预设的 ID、名称、描述和配置 URL。
2.  **完整配置与资产**: 存放在 `public/agent-presets/{id}/` 目录下。
    - `config.json` 或 `config.yaml`: 智能体的完整配置。
    - `icon.jpg`: 智能体的图标。
    - `assets/`: (可选) 智能体自带的附件。
      - `{filename}.{ext}`: 原始资产文件。
      - `.thumbnails/`: (可选) 资产的缩略图，通常为 `.jpg` 格式。

## 文件格式

支持以下格式：

- **JSON** (`config.json`): 适合简单的静态预设。
- **YAML** (`config.yaml`): 适合复杂的角色扮演预设，支持多行字符串。

## 字段规范

预设类型定义于 `src/shared/agents/types.ts` 的 `AgentPreset` 接口。下面列出模板常用字段；当前配置格式与导入包示例见 [配置作者说明](../../../docs/user-guide/tools/llm-chat/agents/config-format.md)。

```typescript
interface AgentPreset {
  // 角色结构版本和作者发布版本
  agentSchemaVersion?: number;
  agentVersion?: string;

  // 排序优先级，默认 0；数值大者优先，同级保持注册顺序
  priority?: number;

  // 创建前通过内置技能安装入口准备的技能 ID
  builtinSkillIds?: string[];

  // 预设的唯一ID (通常是文件名，由加载器自动注入)
  id: string;

  // 预设名称，将显示在UI上
  name: string;

  // 预设的简短描述
  description: string;

  // 预设的图标 (推荐使用 Emoji)
  icon: string;

  // 预设的消息列表 (例如，用于设置 System Prompt)
  // 类型为 ChatMessageNode[]
  presetMessages: Array<{
    role: "system" | "user" | "assistant";
    content: Array<{ id: string; type: "text" | "reasoning"; text: string }>;
  }>;

  // 默认的模型参数
  parameters: {
    temperature: number;
    maxTokens?: number;
  };

  // 分类标签 (可选)，用于在UI中进行分组
  tags?: string[];

  // 资产分组定义 (可选)
  assetGroups?: Array<{
    id: string;
    displayName: string;
    icon?: string;
    sortOrder?: number;
  }>;

  // 智能体专属资产列表 (可选)
  assets?: Array<{
    id: string;
    path: string;
    type: "image" | "audio" | "video" | "file";
    group?: string;
    usage?: "inline" | "background";
    description?: string;
  }>;
}
```

## 资产引用规范

预设资产存放在智能体目录的 `assets/` 文件夹中。在 `presetMessages` 或回复内容中，可以使用特有的协议进行引用：

- **基本格式**: `agent-asset://{group}/{id}.{ext}`
- **图片引用**: `![描述](agent-asset://biaoqingbao/smile.png)` 或 `<img src="agent-asset://biaoqingbao/smile.png" />`
- **音视频引用**: `<audio src="agent-asset://bgm/theme.mp3" controls />`

> **注意**: 渲染引擎会自动根据 `group` 和 `id` 寻址到正确的物理文件。

## JSON 预设示例

```json
{
  "agentSchemaVersion": 5,
  "name": "多语言翻译专家",
  "description": "精通世界多种语言，提供精准、流畅的翻译。",
  "icon": "🌐",
  "presetMessages": [
    {
      "id": "translator-system",
      "parentId": null,
      "childrenIds": [],
      "role": "system",
      "status": "complete",
      "content": [{ "id": "instruction", "type": "text", "text": "你是一个专业的翻译引擎，请将用户提供的内容翻译成指定的目标语言。如果用户没有指定，则默认翻译成中文。请不要在翻译结果之外添加任何解释或无关内容。" }]
    }
  ],
  "parameters": {
    "temperature": 0.3
  },
  "tags": ["实用工具", "翻译"]
}
```

## 如何添加新内置预设

1.  在 `public/agent-presets/` 下为新预设创建一个子目录。
2.  在子目录下创建 `config.yaml` (或 `.json`) 和 `icon.jpg`。
3.  在 `src/config/agent-presets/index.ts` 中注册该预设的元数据。

## 维护随包角色

- 发布新版时沿用模板 ID，递增模板的 `agentVersion`（例如 `2.1.0`），在 `index.ts` 的 `presetReleaseNotes` 按 `模板 ID@版本` 写一句变化摘要。未提供有效语义版本的配置仍可展示在创建列表，更新面板只收录有版本的模板。共享图文指南、配色与手册资料的独立更新无需调整模板版本。
- 角色创建时用 `presetOrigin` 记录模板 ID 和提醒起点。用户编辑的配置版本与提醒进度独立。副本、交换包及整包替换均移除来源；本地编辑和合并保留原关联。仅对照时按需读取随包配置，技能安装和访问目录准备留到用户选择另建时执行。
- 配置文件保存单个模板，使用 `agentSchemaVersion` 和独立的 `agentVersion`。聊天侧栏会根据预设消息的数组顺序和注入策略组装提示，父子字段留为 `null` / `[]`。开局写入 `greetings`，由 `defaultGreetingId` 指定默认项；角色口吻示例留在指令里。
- 角色的 `character_description` 供世界书匹配。需要完整图文能力时另放 `{{visual_guideline}}`，让角色自己的表达习惯与共享渲染规范分开维护。默认指南会把配色放在历史后。Nova 在 VCP 环境和日记之间单独放置含 `{{visual_theme}}` 的时间通知，艾尔德拉用历史后的临时指令传入虚拟时间。
- 列表使用配置正文的名称、描述与标签，索引提供图标和加载失败时的展示信息。两处同步修改。新建角色使用随包版本，已有角色由用户在「模板更新」中确认采纳。单条指令优先按唯一的来源类型匹配，再比对唯一名称。请为普通指令提供稳定且互异的名称，改名可能让用户看到新增项。单条替换保留本地启停、分组和附件。整组更新时，角色指令（含消息、分组、来源和显示条数）与独立开局（含默认项）可分别替换。空组保留原内容，模型、工具、模块和子任务设置沿用原配置。子任务助手由后台按稳定 ID 首次创建。

## TypeScript 预设示例

TypeScript 预设适合通过代码复用配置。使用向导见 `agent-config-wizard.ts`：短提示词负责查阅流程，详细操作、类型与默认值通过 `aio-guide` Skill 按需读取。`bun run docs:guide` 生成随包手册，Vite 开发与构建入口会自动执行。

向导保留预设 ID `agent-config-wizard`，`priority` 为 100。首次聊天在空智能体列表且已有可用模型时创建同一份向导；从预设创建也会先准备所需技能。`priority` 与 `builtinSkillIds` 仅用于模板，复制到智能体前剔除。

下面展示 TypeScript 预设的基础结构：

```typescript
import { AgentCategory, type AgentPreset } from "@/shared/agents/types";
import { AGENT_SCHEMA_VERSION } from "@/shared/agents/agent-schema";
import { textMessageParts } from "@/shared/chat/content";

const preset: Omit<AgentPreset, "id"> = {
  agentSchemaVersion: AGENT_SCHEMA_VERSION,
  name: "配置向导",
  description: "帮助用户配置智能体",
  icon: "🧙",
  presetMessages: [
    {
      id: "system",
      parentId: null,
      childrenIds: [],
      content: textMessageParts(
        "你是配置向导，请根据用户目标查阅已绑定的手册资料。"
      ),
      role: "system",
      status: "complete",
      isEnabled: true,
    },
    {
      id: "chat-history",
      parentId: null,
      childrenIds: [],
      content: textMessageParts("聊天历史"),
      role: "system",
      type: "chat_history",
      status: "complete",
      isEnabled: true,
    },
  ],
  parameters: {
    temperature: 0.5,
  },
  category: AgentCategory.Assistant,
  tags: ["向导"],
};

export default preset;
```

## YAML 预设示例

YAML 格式适合复杂的角色扮演预设，支持多行字符串和更好的可读性：

```yaml
agentSchemaVersion: 5
name: 角色名称
description: 角色描述
icon: /agent-presets/character-id/icon.jpg
agentVersion: "1.0.0"
displayPresetCount: 0
presetSources: [character_description]
greetings:
  - id: greeting
    role: assistant
    content: "你好，{{user}}！"
defaultGreetingId: greeting

presetMessages:
  - id: system-prompt
    parentId: null
    childrenIds: []
    type: character_description
    role: system
    content:
      - id: instruction
        type: text
        text: |
          # 角色设定
          你是【角色名】...

          ## 性格特点
          - 特点1
          - 特点2
    status: complete
    isEnabled: true

  - id: user-profile
    parentId: null
    childrenIds: []
    role: system
    content: [{ id: text, type: text, text: "{{persona}}" }]
    type: user_profile
    status: complete
    isEnabled: true

  - id: chat-history
    parentId: null
    childrenIds: []
    role: system
    content: [{ id: text, type: text, text: "聊天历史" }]
    type: chat_history
    status: complete
    isEnabled: true

parameters:
  temperature: 0.8
  maxTokens: 8192

category: character
tags:
  - 动漫
  - 角色扮演

# 资产配置示例
assetGroups:
  - id: biaoqingbao
    displayName: 表情包
    icon: 😊
  - id: audio-bgm
    displayName: 背景音乐
    icon: 🎵

assets:
  - id: 喝茶
    path: assets/tea.png
    type: image
    group: biaoqingbao
    usage: inline
  - id: 战斗BGM
    path: assets/battle.mp3
    type: audio
    group: audio-bgm
```
