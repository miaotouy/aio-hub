// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition, { settingsSchema } from "./web-canvas.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { WebCanvasIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export { settingsSchema } from "./web-canvas.definition";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(WebCanvasIcon),
  component: () => import("./CanvasWorkbench.vue"),
};

export default {
  id: definition.id,
  toolConfig,
  settingsSchema,
} satisfies ToolPresentation;
