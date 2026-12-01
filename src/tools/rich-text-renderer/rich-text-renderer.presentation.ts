// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./rich-text-renderer.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { RichTextRendererIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(RichTextRendererIcon),
  component: () => import("./components/RichTextRendererTester.vue"),
};

export default {
  id: definition.id,
  toolConfig,
} satisfies ToolPresentation;
