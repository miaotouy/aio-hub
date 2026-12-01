// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./embedding-playground.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { EmbeddingIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(EmbeddingIcon),
  component: () => import("./EmbeddingPlayground.vue"),
};

export default {
  id: definition.id,
  toolConfig,
} satisfies ToolPresentation;
