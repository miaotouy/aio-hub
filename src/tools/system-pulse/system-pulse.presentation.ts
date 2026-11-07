// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { Activity } from "lucide-vue-next";
import { markRaw } from "vue";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "系统脉搏",
  path: "/system-pulse",
  icon: markRaw(Activity),
  description: "实时硬件监控仪表盘：CPU、内存、磁盘、网络、GPU",
  component: () => import("./SystemPulse.vue"),
  version: "1.0.1",
};

export default { id: "system-pulse", toolConfig } satisfies ToolPresentation;
