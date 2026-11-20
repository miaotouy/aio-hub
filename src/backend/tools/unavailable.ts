// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ToolRuntimeError } from "./types";
import { retiredAgentToolName } from "../../shared/runtime/retired-agent-tools";
export function unavailableTool(id: string): ToolRuntimeError {
  const name = retiredAgentToolName(id);
  return new ToolRuntimeError(
    name ? "TOOL_RETIRED" : "TOOL_NOT_FOUND",
    name
      ? name +
          "已退出 Agent 工具目录，请在智能体设置中移除此绑定；需要手动处理时可打开对应工作台"
      : "工具尚未接入后台：" + id
  );
}
