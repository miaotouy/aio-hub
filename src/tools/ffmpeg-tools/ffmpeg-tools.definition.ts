// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "ffmpeg-tools",
  name: "FFmpeg 工具",
  path: "/ffmpeg-tools",
  description: "音视频压缩、提取音频、格式转换、序列帧合成",
  category: ["媒体工具"],
  version: "1.0.6",
  manual: { documents: ["user-guide/tools/ffmpeg-tools.md"] },
} satisfies ToolDefinition;
