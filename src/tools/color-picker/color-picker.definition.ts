// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "color-picker",
  name: "图片色彩分析",
  path: "/color-picker",
  runMode: "any",
  description: "从图片中提取颜色，支持多种算法分析主色调、调色板和平均色",
  category: ["媒体工具"],
  version: "1.0.2",
  manual: { documents: ["user-guide/tools/color-picker.md"] },
} satisfies ToolDefinition;
