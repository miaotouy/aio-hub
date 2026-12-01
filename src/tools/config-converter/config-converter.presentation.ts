// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./config-converter.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { ConfigConverterIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(ConfigConverterIcon),
  component: () => import("./ConfigConverter.vue"),
};

export default {
  id: definition.id,
  toolConfig,
} satisfies ToolPresentation;
