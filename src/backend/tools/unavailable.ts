// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ToolRuntimeError } from "./types";
const retired = new Map<string, string>([
  ["json-formatter", "JSON 格式化"],
  ["data-filter", "数据筛选"],
  ["text-diff", "文本差异对比"],
]);
export function unavailableTool(id: string): ToolRuntimeError {
  const name = retired.get(id);
  return new ToolRuntimeError(
    name ? "TOOL_RETIRED" : "TOOL_NOT_FOUND",
    name
      ? name +
          "已退出 Agent 工具目录，请在智能体设置中移除此绑定；需要手动处理时可打开对应工作台"
      : "工具尚未接入后台：" + id
  );
}
