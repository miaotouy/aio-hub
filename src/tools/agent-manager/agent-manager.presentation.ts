// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./agent-manager.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { Bot } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(Bot),
  component: () => import("./AgentManager.vue"),
};

export default { id: definition.id, toolConfig } satisfies ToolPresentation;
