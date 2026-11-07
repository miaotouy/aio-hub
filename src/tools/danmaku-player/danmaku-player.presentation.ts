// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { markRaw } from "vue";
import { DanmakuPlayerIcon } from "@aiohub/tool-icons";
import type { ToolConfig } from "@/presentation/tools";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "弹幕播放器",
  path: "/danmaku-player",
  icon: markRaw(DanmakuPlayerIcon),
  component: () => import("./DanmakuPlayer.vue"),
  description: "支持 ASS、B 站 JSON/XML 弹幕，丰富的显示调整选项",
  category: ["媒体工具"],
  version: "2.1.0",
};

export default { id: "danmaku-player", toolConfig } satisfies ToolPresentation;
