// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./window-automator.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { MousePointerClick } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(MousePointerClick),
  component: () => import("./WindowAutomator.vue"),
};

export default {
  id: definition.id,
  toolConfig,
} satisfies ToolPresentation;
