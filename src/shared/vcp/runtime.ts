// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { VcpMessage, ConnectionState } from "./messages";
import type { VcpBridgeManifest, VcpToolManifest } from "./distributed";
export type VcpEndpoint = "observer" | "log" | "distributed";
export interface VcpRuntimeSnapshot {
  generation: string;
  revision: number;
  desired: boolean;
  connection: ConnectionState;
  endpoints: Record<VcpEndpoint, ConnectionState["status"]>;
  error: string;
  historyError: string;
  sequence: number;
  messages: VcpMessage[];
  distributed: {
    nodeId: string | null;
    status: ConnectionState["status"];
    lastHeartbeat: number | null;
    exposedTools: VcpToolManifest[];
    pendingExposedTools: VcpToolManifest[];
    bridgeManifests: VcpBridgeManifest[];
    bridgeStatus: "idle" | "fetching" | "ready" | "error";
  };
}
export const VCP_RUNTIME_METHODS = [
  "vcpRuntime.read",
  "vcpRuntime.connect",
  "vcpRuntime.disconnect",
  "vcpRuntime.reconnect",
  "vcpRuntime.registerTools",
  "vcpRuntime.refreshBridge",
  "vcpRuntime.clearMessages",
  "vcpRuntime.resolveToolMedia",
] as const;
