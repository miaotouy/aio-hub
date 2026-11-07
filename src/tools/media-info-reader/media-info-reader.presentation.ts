// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { MediaInfoReaderIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "AI 信息解析",
  path: "/media-info-reader",
  runMode: "any",
  icon: markRaw(MediaInfoReaderIcon),
  component: () => import("./MediaInfoReader.vue"),
  description:
    "深度解析 AI 图片元数据、SillyTavern 角色卡及 AioBundle (AIO 角色包) 信息",
  category: ["媒体工具", "AI 工具"],
  version: "3.1.0",
};

export default {
  id: "media-info-reader",
  toolConfig,
} satisfies ToolPresentation;
