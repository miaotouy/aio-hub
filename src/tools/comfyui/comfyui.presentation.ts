// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { markRaw } from "vue";
import { Workflow } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";
import definition from "./comfyui.definition";
export default {
  id: definition.id,
  toolConfig: {
    ...definition,
    icon: markRaw(Workflow),
    component: () => import("./ComfyEditorLauncher.vue"),
  },
} satisfies ToolPresentation;
