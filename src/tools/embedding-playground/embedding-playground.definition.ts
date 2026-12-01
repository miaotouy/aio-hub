// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "embedding-playground",
  name: "Embedding 测试",
  path: "/embedding-playground",
  description: "Embedding API 调试工具，支持相似度对比和语义检索模拟",
  category: ["开发工具", "AI 工具"],
  version: "1.0.2",
  manual: { documents: ["user-guide/tools/embedding-playground.md"] },
} satisfies ToolDefinition;
