// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { markRaw } from "vue";
import { FfmpegToolsIcon } from "@aiohub/tool-icons";
import type { ToolConfig } from "@/presentation/tools";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "FFmpeg 工具",
  path: "/ffmpeg-tools",
  icon: markRaw(FfmpegToolsIcon),
  component: () => import("./FFmpegTool.vue"),
  description: "音视频压缩、提取音频、格式转换、序列帧合成",
  category: ["媒体工具"],
  version: "1.0.6",
};

export default { id: "ffmpeg-tools", toolConfig } satisfies ToolPresentation;
