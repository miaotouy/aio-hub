// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { markRaw } from "vue";
import { Network } from "lucide-vue-next";
import type { ToolPresentation } from "@/presentation/tools";
import { channelManagerPath } from "./navigation";

export default {
  id: "channel-manager",
  toolConfig: {
    name: "渠道与模型",
    path: channelManagerPath,
    icon: markRaw(Network),
    component: () => import("./ChannelManager.vue"),
    description: "管理模型渠道、云端 OCR 渠道和模型元数据规则",
    category: ["AI 工具"],
    version: "1.0.0",
  },
} satisfies ToolPresentation;
