// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { ColorPickerIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "图片色彩分析",
  path: "/color-picker",
  runMode: "any",
  icon: markRaw(ColorPickerIcon),
  component: () => import("./ColorPicker.vue"),
  description: "从图片中提取颜色，支持多种算法分析主色调、调色板和平均色",
  category: ["媒体工具"],
  version: "1.0.2",
};

export default { id: "color-picker", toolConfig } satisfies ToolPresentation;
