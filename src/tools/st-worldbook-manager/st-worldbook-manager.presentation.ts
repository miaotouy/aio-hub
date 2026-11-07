// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { WorldbookIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "ST 世界书管理器",
  path: "/st-worldbook-manager",
  icon: markRaw(WorldbookIcon),
  component: () => import("./StWorldbookManager.vue"),
  description: "SillyTavern 格式世界书管理器",
  category: ["AI 工具"],
  version: "1.0.0",
};

export default {
  id: "st-worldbook-manager",
  toolConfig,
} satisfies ToolPresentation;
