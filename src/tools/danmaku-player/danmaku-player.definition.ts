// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "danmaku-player",
  name: "弹幕播放器",
  path: "/danmaku-player",
  description: "支持 ASS、B 站 JSON/XML 弹幕，丰富的显示调整选项",
  category: ["媒体工具"],
  version: "2.1.0",
  manual: { documents: ["user-guide/tools/danmaku-player.md"] },
} satisfies ToolDefinition;
