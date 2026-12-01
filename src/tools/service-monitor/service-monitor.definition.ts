// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolDefinition } from "../../presentation/tool-definition";

export default {
  id: "service-monitor",
  name: "服务注册表浏览器",
  path: "/service-monitor",
  description: "可视化查看和浏览所有已注册的工具服务及其元数据",
  category: ["开发工具"],
  version: "1.0.2",
  manual: { documents: ["user-guide/tools/service-monitor.md"] },
} satisfies ToolDefinition;
