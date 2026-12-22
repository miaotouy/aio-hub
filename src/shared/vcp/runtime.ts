// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { VcpMessage, ConnectionState } from "./messages";
import type { VcpBridgeManifest, VcpToolManifest } from "./distributed";
export type VcpEndpoint = "observer" | "log" | "distributed";
export interface VcpRegistration {
  status: ConnectionState["status"];
  /** HTTP peer derived from the live distributed socket, without its key. */
  apiBase?: string;
  registration?: "pending" | "sent" | "acknowledged" | "failed";
  exposedTools: VcpToolManifest[];
}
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
  distributed: VcpRegistration & {
    nodeId: string | null;
    lastHeartbeat: number | null;
    pendingExposedTools: VcpToolManifest[];
    bridgeManifests: VcpBridgeManifest[];
    /** Changes only when the registered tool catalog changes within this generation. */
    bridgeRevision: number;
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
