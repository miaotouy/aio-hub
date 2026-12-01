// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "transcription",
  name: "多模态转写",
  path: "/transcription",
  runMode: "main-only",
  description: "从图片、音频、视频和 PDF 中提取文本内容",
  category: ["AI 工具", "媒体工具"],
  version: "2.8.1",
  manual: { documents: ["user-guide/tools/transcription.md"] },
} satisfies ToolDefinition;
