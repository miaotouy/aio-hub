// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "media-generator",
  name: "媒体生成中心",
  path: "/media-generator",
  description: "一站式媒体生成工作站，支持图片、视频和音频生成。",
  category: ["AI 工具", "媒体工具"],
  version: "2.1.0",
  manual: { documents: ["user-guide/tools/media-generator/index.md"] },
} satisfies ToolDefinition;
