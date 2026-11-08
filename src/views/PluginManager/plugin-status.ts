// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { PluginProxy } from "@/services/plugin-types";
export function pluginStatus(plugin: PluginProxy): {
  text: string;
  type: "success" | "warning" | "info" | "danger";
} {
  if (plugin.enabled) return { text: "运行中", type: "success" };
  if (plugin.isBroken || plugin.runtimeStatus === "failed")
    return { text: "需要处理", type: "danger" };
  switch (plugin.runtimeStatus) {
    case "pending":
      return { text: "等待运行支持", type: "warning" };
    case "starting":
      return { text: "启动中", type: "info" };
    case "stopped":
      return { text: "已停止", type: "warning" };
    case "running":
      return { text: "等待更新", type: "warning" };
    default:
      return { text: "已停用", type: "info" };
  }
}
