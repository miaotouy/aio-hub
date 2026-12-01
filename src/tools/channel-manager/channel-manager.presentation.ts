// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import definition from "./channel-manager.definition";
import { markRaw } from "vue";
import { Network } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";

export default {
  id: definition.id,
  toolConfig: {
    ...definition,
    icon: markRaw(Network),
    component: () => import("./ChannelManager.vue"),
  },
} satisfies ToolPresentation;
