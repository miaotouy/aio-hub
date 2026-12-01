// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "smart-ocr",
  name: "智能 OCR",
  path: "/smart-ocr",
  runMode: "main-only",
  description: "智能OCR文字识别工具，支持多引擎和智能切图",
  category: ["AI 工具"],
  version: "1.6.0",
  manual: { documents: ["user-guide/tools/smart-ocr/index.md"] },
} satisfies ToolDefinition;
