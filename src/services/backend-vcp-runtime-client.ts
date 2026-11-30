// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import type { VcpRuntimeSnapshot } from "@/shared/vcp/runtime";
import type { VcpLocalMediaBinding } from "@/types/local-media";
export const vcpRuntimeClient = {
  read: () =>
    backgroundJsRuntimeBridge.call<VcpRuntimeSnapshot>("vcpRuntime.read", {}),
  command: (
    method:
      "connect" | "disconnect" | "reconnect" | "registerTools" | "refreshBridge"
  ) =>
    backgroundJsRuntimeBridge.call<VcpRuntimeSnapshot>(
      "vcpRuntime." + method,
      {},
      30000
    ),
  clear: (command: { operationId: string; expectedSequence: number }) =>
    backgroundJsRuntimeBridge.call<{ sequence: number }>(
      "vcpRuntime.clearMessages",
      command
    ),
  resolveToolMedia: (path: string, vcpLocal: VcpLocalMediaBinding) =>
    backgroundJsRuntimeBridge.call<string>("vcpRuntime.resolveToolMedia", {
      path,
      vcpLocal,
    }),
};
