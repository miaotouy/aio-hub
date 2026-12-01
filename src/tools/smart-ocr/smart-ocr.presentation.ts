// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./smart-ocr.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { SmartOcrIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(SmartOcrIcon),
  component: () => import("./SmartOcr.vue"),
};

export default { id: definition.id, toolConfig } satisfies ToolPresentation;
