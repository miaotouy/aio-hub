// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "recall",
  name: "思绪",
  path: "/recall",
  description:
    "管理和检索结构化知识和记忆，支持 RAG 向量化、TAG 检索和 Agent 调用",
  category: ["AI 工具"],
  version: "1.2.0",
} satisfies ToolDefinition;
