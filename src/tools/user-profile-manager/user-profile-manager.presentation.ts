// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./user-profile-manager.definition";
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { UserRound } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(UserRound),
  component: () => import("./UserProfileManager.vue"),
};

export default {
  id: definition.id,
  toolConfig,
} satisfies ToolPresentation;
