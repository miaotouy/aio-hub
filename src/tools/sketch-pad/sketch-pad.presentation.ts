// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { Brush } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "画板",
  path: "/sketch-pad",
  runMode: "main-only",
  icon: markRaw(Brush),
  component: () => import("./SketchPad.vue"),
  description: "混合架构画板，支持像素画笔与矢量形状，可编辑文本与图层管理",
  category: ["媒体工具"],
  version: "1.3.0",
};

export default { id: "sketch-pad", toolConfig } satisfies ToolPresentation;
