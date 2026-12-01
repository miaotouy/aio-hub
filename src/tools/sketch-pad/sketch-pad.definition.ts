// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "sketch-pad",
  name: "画板",
  path: "/sketch-pad",
  runMode: "main-only",
  description: "混合架构画板，支持像素画笔与矢量形状，可编辑文本与图层管理",
  category: ["媒体工具"],
  version: "1.3.0",
  manual: { documents: ["user-guide/tools/sketch-pad.md"] },
} satisfies ToolDefinition;
