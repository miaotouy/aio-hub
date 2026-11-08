// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  createBackendToolsClient,
  type ToolTaskObserver,
} from "@/shared/runtime/tool-client";
import {
  ASSET_MANAGEMENT_TOOL_ID,
  ASSET_QUERY_COMMANDS,
  type AssetCommand,
} from "@/shared/runtime/assets";
import type { ToolArguments } from "@/shared/runtime/tools";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
const client = createBackendToolsClient({
  call: (method, payload) =>
    backgroundJsRuntimeBridge.call(method, payload, 120000),
});
/** Detaching an observer leaves accepted writes owned by the backend. */
export function invokeAsset<T = unknown>(
  command: AssetCommand,
  args: Record<string, unknown> = {},
  observer?: ToolTaskObserver & { operationId?: string }
): Promise<T> {
  // Native Uint8Array is an object in JSON; the management protocol uses explicit byte arrays.
  const payload = JSON.parse(
    JSON.stringify(args, (_key, value) =>
      value instanceof Uint8Array ? Array.from(value) : value
    )
  ) as ToolArguments;
  return (ASSET_QUERY_COMMANDS as readonly string[]).includes(command)
    ? client.query<T>(ASSET_MANAGEMENT_TOOL_ID, command, payload)
    : client.execute<T>(ASSET_MANAGEMENT_TOOL_ID, command, payload, observer);
}
