// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";
export default {
  id: "comfyui",
  name: "ComfyUI",
  path: "/comfyui",
  description:
    "在独立窗口打开本机或远程 ComfyUI 编辑器，管理连接或前往媒体中心运行工作流应用",
  category: ["AI 工具", "媒体工具"],
  version: "1.0.0",
  manual: { documents: ["user-guide/tools/media-generator/index.md"] },
} satisfies ToolDefinition;
