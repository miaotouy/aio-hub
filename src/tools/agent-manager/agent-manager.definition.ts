// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "agent-manager",
  name: "智能体大厅",
  path: "/agent-manager",
  runMode: "any",
  description:
    "管理和配置你的 AI 智能体，支持导入导出、私有资产和世界书管理，提供智能体大厅一键开聊体验",
  category: ["效率工具"],
  version: "1.0.0",
  manual: {
    documents: [
      "user-guide/tools/llm-chat/agents/index.md",
      "user-guide/tools/llm-chat/agents/editor-guide.md",
    ],
    keywords: ["Agent", "角色", "智能体配置"],
    destinations: [
      {
        id: "editor",
        label: "智能体编辑器",
        entry: "在智能体大厅新建智能体，或通过现有智能体的编辑入口打开。",
        documents: ["user-guide/tools/llm-chat/agents/editor-guide.md"],
      },
      {
        id: "skills",
        label: "技能绑定",
        entry: "打开智能体编辑器，选择「能力与执行 → 技能」。",
        condition: "需要先在技能管理中安装并启用要绑定的技能。",
        documents: ["user-guide/advanced/agent-tool-calling.md#使用-skill"],
      },
      {
        id: "tool-calling",
        label: "工具调用权限",
        entry: "打开智能体编辑器，选择「能力与执行 → 工具与方法」。",
        documents: ["user-guide/advanced/agent-tool-calling.md"],
      },
    ],
  },
} satisfies ToolDefinition;
