// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition, { settingsSchema } from "./dir-search.definition";
import type { ToolConfig } from "@/presentation/tools";
import { FolderSearch } from "lucide-vue-next";
import { markRaw } from "vue";
import type { ToolPresentation } from "@/presentation/tools";

export { settingsSchema } from "./dir-search.definition";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(FolderSearch),
  component: () => import("./DirSearch.vue"),
};

export default {
  id: definition.id,
  toolConfig,
  settingsSchema,
} satisfies ToolPresentation;
