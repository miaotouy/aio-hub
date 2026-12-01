// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./code-formatter.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { CodeFormatterIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(CodeFormatterIcon),
  component: () => import("./CodeFormatter.vue"),
};

export default { id: definition.id, toolConfig } satisfies ToolPresentation;
