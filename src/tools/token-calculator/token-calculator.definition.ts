// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "token-calculator",
  name: "Token 计算器",
  path: "/token-calculator",
  runMode: "any",
  description: "计算文本的 Token 数量，支持多种 LLM 分词器",
  category: ["开发工具", "AI 工具"],
  version: "3.2.0",
  manual: { documents: ["user-guide/tools/token-calculator.md"] },
} satisfies ToolDefinition;
