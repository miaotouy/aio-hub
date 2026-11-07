// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { KnowledgeBaseIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "知识资料库",
  path: "/knowledge-base",
  icon: markRaw(KnowledgeBaseIcon),
  component: () => import("./KnowledgeBase.vue"),
  description: "导入、索引并检索带来源回溯的本地文档资料。",
  category: ["AI 工具"],
  version: "2.0.0",
};

export default { id: "knowledge-base", toolConfig } satisfies ToolPresentation;
