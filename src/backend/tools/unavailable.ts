// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ToolRuntimeError } from "./types";
import { retiredAgentToolName } from "../../shared/runtime/retired-agent-tools";
export function unavailableTool(id: string): ToolRuntimeError {
  const name = retiredAgentToolName(id);
  return new ToolRuntimeError(
    name ? "TOOL_RETIRED" : "TOOL_NOT_FOUND",
    name
      ? `${name}已退出智能体工具目录；如需手动操作，请打开对应工作台`
      : "工具尚未接入后台：" + id
  );
}
