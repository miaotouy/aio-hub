// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./wallpaper-detector.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { Wallpaper } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(Wallpaper),
  component: () => import("./WallpaperDetector.vue"),
};

export default {
  id: definition.id,
  toolConfig,
} satisfies ToolPresentation;
