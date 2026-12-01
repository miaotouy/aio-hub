// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "realtime-subtitle-ocr",
  name: "实时字幕OCR",
  path: "/realtime-subtitle-ocr",
  description: "Windows 屏幕 / 本地视频字幕 OCR 识别工具",
  category: ["媒体工具"],
  version: "2.1.1",
  runMode: "any",
  manual: { documents: ["user-guide/tools/realtime-subtitle-ocr/index.md"] },
} satisfies ToolDefinition;
