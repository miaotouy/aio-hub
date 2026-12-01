// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./tool-calling.definition";
import { markRaw } from "vue";
import type { ToolConfig } from "@/presentation/tools";
import { Wrench } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(Wrench),
  component: () => import("./ToolCallingTester.vue"),
};

export default { id: definition.id, toolConfig } satisfies ToolPresentation;
