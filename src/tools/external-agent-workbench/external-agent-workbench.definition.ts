// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "@/presentation/tool-definition";

export default {
  id: "external-agent-workbench",
  name: "智能体工作台",
  path: "/external-agent-workbench",
  description: "跟踪外部智能体会话、查看任务进展和发送消息",
  category: ["AI 工具"],
  version: "1.0.0",
} satisfies ToolDefinition;
