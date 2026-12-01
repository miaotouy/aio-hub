// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "llm-inspector",
  name: "LLM 检查器",
  path: "/llm-inspector",
  description: "监听和分析 LLM API 请求，捕获客户端与服务器之间的通信",
  category: ["开发工具", "AI 工具"],
  version: "2.0.1",
  manual: { documents: ["user-guide/tools/llm-inspector.md"] },
} satisfies ToolDefinition;
