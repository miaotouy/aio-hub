// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "api-tester",
  name: "API 测试工具",
  path: "/api-tester",
  description: "测试各类 API 接口，内置 REST、GraphQL、主流 LLM 与本地模型预设",
  category: ["开发工具"],
  version: "1.6.0",
  manual: { documents: ["user-guide/tools/api-tester.md"] },
} satisfies ToolDefinition;
