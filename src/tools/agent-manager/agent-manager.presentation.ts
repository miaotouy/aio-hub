// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { Bot } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "智能体大厅",
  path: "/agent-manager",
  runMode: "any",
  icon: markRaw(Bot),
  component: () => import("./AgentManager.vue"),
  description:
    "管理和配置你的 AI 智能体，支持导入导出、私有资产和世界书管理，提供智能体大厅一键开聊体验",
  category: ["效率工具"],
  version: "1.0.0",
};

export default { id: "agent-manager", toolConfig } satisfies ToolPresentation;
