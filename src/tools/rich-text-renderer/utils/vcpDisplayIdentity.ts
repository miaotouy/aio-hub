// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { ToolDisplayPreferences } from "@/shared/chat/tool-display";
import type { ToolDescriptor } from "@/shared/runtime/tools";
import { isToolId } from "@/shared/runtime/tool-id";

export function vcpDisplayIdentity(
  name: string,
  command: string | undefined,
  catalog: readonly ToolDescriptor[],
  overrides: ToolDisplayPreferences["tools"]
): { toolId?: string; methodName?: string } {
  if (!isToolId(name)) return {};
  const bridgeId = name.includes(":") ? name : `vcp:${name}`;
  const tool =
    catalog.find((item) => item.id === name) ??
    catalog.find((item) => item.id === bridgeId);
  const toolId =
    tool?.id ?? (overrides?.[name] || !overrides?.[bridgeId] ? name : bridgeId);
  if (!command || !isToolId(command)) return { toolId };
  if (tool) {
    const matches = tool.methods.filter(
      (method) =>
        method.name === command ||
        method.protocolConfig?.vcpCommand?.trim() === command
    );
    return {
      toolId,
      methodName: matches.length === 1 ? matches[0].name : undefined,
    };
  }
  // Offline history has only the wire fields and the Agent's saved method IDs.
  return {
    toolId,
    methodName: overrides?.[toolId]?.methods?.[command] ? command : undefined,
  };
}
