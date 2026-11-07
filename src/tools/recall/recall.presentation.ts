// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { RecallIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "思绪",
  path: "/recall",
  icon: markRaw(RecallIcon),
  component: () => import("./Recall.vue"),
  description:
    "管理和检索结构化知识和记忆，支持 RAG 向量化、TAG 检索和 Agent 调用",
  category: ["AI 工具"],
  version: "1.2.0",
};

export default { id: "recall", toolConfig } satisfies ToolPresentation;
