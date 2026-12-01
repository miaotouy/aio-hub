// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "skill-manager",
  name: "技能管理",
  path: "/skill-manager",
  runMode: "main-only",
  description: "Skill 技能管理 - 浏览、启用/禁用、安装 Agent Skill",
  category: ["系统工具", "AI 工具"],
  version: "1.5.0",
  manual: {
    documents: ["user-guide/advanced/agent-tool-calling.md#使用-skill"],
  },
} satisfies ToolDefinition;
