// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";
export default {
  id: "comfyui",
  name: "ComfyUI",
  path: "/comfyui",
  description:
    "从 JSON、PNG 或本机运行历史添加 ComfyUI 工作流，调整 APP 参数并生成图片",
  category: ["AI 工具", "媒体工具"],
  version: "1.0.0",
} satisfies ToolDefinition;
