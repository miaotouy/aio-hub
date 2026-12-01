// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "tool-calling",
  name: "工具调用测试",
  path: "/tool-calling-tester",
  description: "内部工具调用系统的调试与验证矩阵",
  category: ["开发工具"],
  version: "1.2.0",
  manual: { documents: ["user-guide/tools/tool-calling.md"] },
} satisfies ToolDefinition;
