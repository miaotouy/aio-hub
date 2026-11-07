// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { markRaw } from "vue";
import type { ToolConfig } from "@/presentation/tools";
import { Wrench } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "工具调用测试",
  icon: markRaw(Wrench),
  path: "/tool-calling-tester",
  component: () => import("./ToolCallingTester.vue"),
  description: "内部工具调用系统的调试与验证矩阵",
  category: ["开发工具"],
  version: "1.2.0",
};

export default { id: "tool-calling", toolConfig } satisfies ToolPresentation;
