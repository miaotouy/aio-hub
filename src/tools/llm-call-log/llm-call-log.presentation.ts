// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { markRaw } from "vue";
import { Logs } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export default {
  id: "llm-call-log",
  toolConfig: {
    name: "AI 调用日志",
    path: "/llm-call-log",
    icon: markRaw(Logs),
    component: () => import("./LlmCallLog.vue"),
    description: "查询内部模型调用、渠道尝试和用量，查看趋势并导出记录",
    category: ["AI 工具", "开发工具"],
    version: "1.0.0",
  },
} satisfies ToolPresentation;
