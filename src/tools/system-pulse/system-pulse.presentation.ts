// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./system-pulse.definition";
import type { ToolConfig } from "@/presentation/tools";
import { Activity } from "lucide-vue-next";
import { markRaw } from "vue";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(Activity),
  component: () => import("./SystemPulse.vue"),
};

export default { id: definition.id, toolConfig } satisfies ToolPresentation;
