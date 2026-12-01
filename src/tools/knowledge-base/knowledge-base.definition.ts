// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "knowledge-base",
  name: "知识资料库",
  path: "/knowledge-base",
  description: "导入、索引并检索带来源回溯的本地文档资料。",
  category: ["AI 工具"],
  version: "2.0.0",
  manual: { documents: ["user-guide/tools/knowledge-base/index.md"] },
} satisfies ToolDefinition;
