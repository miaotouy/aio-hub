// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./danmaku-player.definition";
import { markRaw } from "vue";
import { DanmakuPlayerIcon } from "@aiohub/tool-icons";
import type { ToolConfig } from "@/presentation/tools";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  ...definition,
  icon: markRaw(DanmakuPlayerIcon),
  component: () => import("./DanmakuPlayer.vue"),
};

export default { id: definition.id, toolConfig } satisfies ToolPresentation;
