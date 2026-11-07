// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { EmbeddingIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "Embedding 测试",
  path: "/embedding-playground",
  icon: markRaw(EmbeddingIcon),
  component: () => import("./EmbeddingPlayground.vue"),
  description: "Embedding API 调试工具，支持相似度对比和语义检索模拟",
  category: ["开发工具", "AI 工具"],
  version: "1.0.2",
};

export default {
  id: "embedding-playground",
  toolConfig,
} satisfies ToolPresentation;
