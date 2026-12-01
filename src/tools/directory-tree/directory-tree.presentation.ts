// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition, { settingsSchema } from "./directory-tree.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { DirectoryTreeIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export { settingsSchema } from "./directory-tree.definition";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(DirectoryTreeIcon),
  component: () => import("./DirectoryTree.vue"),
};

export default {
  id: definition.id,
  toolConfig,
  settingsSchema,
} satisfies ToolPresentation;
