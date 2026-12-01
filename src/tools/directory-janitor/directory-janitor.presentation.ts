// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./directory-janitor.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { DirectoryJanitorIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(DirectoryJanitorIcon),
  component: () => import("./DirectoryJanitor.vue"),
};

export default {
  id: definition.id,
  toolConfig,
} satisfies ToolPresentation;
