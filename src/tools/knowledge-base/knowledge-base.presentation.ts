// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./knowledge-base.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { KnowledgeBaseIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(KnowledgeBaseIcon),
  component: () => import("./KnowledgeBase.vue"),
};

export default { id: definition.id, toolConfig } satisfies ToolPresentation;
