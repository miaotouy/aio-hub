// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { SkillManagerIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "技能管理",
  path: "/skill-manager",
  runMode: "main-only",
  icon: markRaw(SkillManagerIcon),
  component: () => import("./SkillManager.vue"),
  description: "Skill 技能管理 - 浏览、启用/禁用、安装 Agent Skill",
  category: ["系统工具", "AI 工具"],
  version: "1.5.0",
};

export default { id: "skill-manager", toolConfig } satisfies ToolPresentation;
