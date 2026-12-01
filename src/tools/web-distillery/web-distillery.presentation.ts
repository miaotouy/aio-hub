// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./web-distillery.definition";
import type { ToolConfig } from "@/presentation/tools";
import { WebDistilleryIcon } from "@aiohub/tool-icons";
import { markRaw } from "vue";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(WebDistilleryIcon),
  component: () => import("./WebDistillery.vue"),
};

export default { id: definition.id, toolConfig } satisfies ToolPresentation;
