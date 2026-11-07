// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { Languages } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "翻译工作台",
  path: "/translator",
  runMode: "any",
  icon: markRaw(Languages),
  component: () => import("./Translator.vue"),
  description: "多预设，多渠道 LLM 并行翻译与结果对比",
  category: ["AI 工具", "文本处理"],
  version: "1.2.0",
};

export default { id: "translator", toolConfig } satisfies ToolPresentation;
