// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition, { settingsSchema } from "./aio-file-operator.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { FileCog } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export { settingsSchema } from "./aio-file-operator.definition";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(FileCog),
  component: () => import("./AioFileOperator.vue"),
};

export default {
  id: definition.id,
  toolConfig,
  settingsSchema,
} satisfies ToolPresentation;
