// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "media-info-reader",
  name: "AI 信息解析",
  path: "/media-info-reader",
  runMode: "any",
  description:
    "深度解析 AI 图片元数据、SillyTavern 角色卡及 AioBundle (AIO 角色包) 信息",
  category: ["媒体工具", "AI 工具"],
  version: "3.1.0",
  manual: { documents: ["user-guide/tools/media-info-reader.md"] },
} satisfies ToolDefinition;
