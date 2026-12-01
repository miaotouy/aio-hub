// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./llm-call-log.definition";
import { markRaw } from "vue";
import { Logs } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export default {
  id: definition.id,
  toolConfig: {
    ...definition,
    icon: markRaw(Logs),
    component: () => import("./LlmCallLog.vue"),
  },
} satisfies ToolPresentation;
