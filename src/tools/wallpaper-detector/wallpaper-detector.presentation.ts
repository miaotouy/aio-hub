// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { Wallpaper } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "壁纸探测器",
  path: "/wallpaper-detector",
  icon: markRaw(Wallpaper),
  component: () => import("./WallpaperDetector.vue"),
  description: "获取系统当前多屏壁纸，支持一键定位壁纸所在目录并高亮选中",
  category: ["系统工具", "效率工具"],
  version: "1.0.0",
};

export default {
  id: "wallpaper-detector",
  toolConfig,
} satisfies ToolPresentation;
