// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { SmartOcrIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "智能 OCR",
  path: "/smart-ocr",
  runMode: "main-only",
  icon: markRaw(SmartOcrIcon),
  component: () => import("./SmartOcr.vue"),
  description: "智能OCR文字识别工具，支持多引擎和智能切图",
  category: ["AI 工具"],
  version: "1.6.0",
};

export default { id: "smart-ocr", toolConfig } satisfies ToolPresentation;
