// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolConfig } from "@/presentation/tools";
import { markRaw } from "vue";
import { ServiceMonitorIcon } from "@aiohub/tool-icons";
import type { ToolPresentation } from "@/presentation/tools";

export const toolConfig: ToolConfig = {
  name: "服务注册表浏览器",
  path: "/service-monitor",
  icon: markRaw(ServiceMonitorIcon),
  component: () => import("./ServiceMonitor.vue"),
  description: "可视化查看和浏览所有已注册的工具服务及其元数据",
  category: ["开发工具"],
  version: "1.0.2",
};

export default { id: "service-monitor", toolConfig } satisfies ToolPresentation;
