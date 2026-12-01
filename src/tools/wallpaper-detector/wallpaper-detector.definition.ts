// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "wallpaper-detector",
  name: "壁纸探测器",
  path: "/wallpaper-detector",
  description: "获取系统当前多屏壁纸，支持一键定位壁纸所在目录并高亮选中",
  category: ["系统工具", "效率工具"],
  version: "1.0.0",
} satisfies ToolDefinition;
