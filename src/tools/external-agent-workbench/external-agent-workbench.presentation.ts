// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { Workflow } from "lucide-vue-next";
import { markRaw } from "vue";
import type { ToolPresentation } from "@/presentation/tools";
import definition from "./external-agent-workbench.definition";

export default {
  id: definition.id,
  toolConfig: {
    ...definition,
    icon: markRaw(Workflow),
    component: () => import("./ExternalAgentWorkbench.vue"),
  },
} satisfies ToolPresentation;
