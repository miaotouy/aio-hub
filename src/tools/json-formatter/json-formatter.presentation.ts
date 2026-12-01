// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition, { settingsSchema } from "./json-formatter.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { Braces } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export { settingsSchema } from "./json-formatter.definition";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(Braces),
  component: () => import("./JsonFormatter.vue"),
};

export default {
  id: definition.id,
  toolConfig,
  settingsSchema,
} satisfies ToolPresentation;
