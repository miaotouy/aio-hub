// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolArguments, ToolTaskSnapshot } from "../runtime/tools";
export const VCP_AGENT_CALLBACK_HEADER = "x-aio-vcp-callback";

export interface VcpToolCommand {
  toolId: string;
  method: string;
  args: ToolArguments;
  source: { serverId: string; requestId: string };
}
export interface VcpToolRpc {
  "vcpTools.submit": { params: VcpToolCommand; result: ToolTaskSnapshot };
}
export const VCP_TOOL_METHODS = ["vcpTools.submit"] as const;
