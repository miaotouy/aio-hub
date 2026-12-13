// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { BookOpen } from "lucide-vue-next";
import { markRaw } from "vue";
import type { ToolPresentation } from "@/presentation/tools";
import definition from "./interactive-guide.definition";

export default {
  id: definition.id,
  toolConfig: {
    ...definition,
    icon: markRaw(BookOpen),
    component: () => import("./GuideWorkspace.vue"),
  },
} satisfies ToolPresentation;
