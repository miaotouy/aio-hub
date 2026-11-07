// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ModelServicePorts } from "../../llm-apis/execution/modelServices";
import type { RustProxyCapability } from "../../llm-apis/transports/rustProxyRequest";
/** Host-selected network implementation. Channel RPCs cannot supply or replace it. */
export interface BackgroundModelHostCapabilities {
  createTransport: ModelServicePorts["createTransport"];
  diagnostics?: ModelServicePorts["diagnostics"];
}
/** File and resource capabilities provided by the owning desktop host. */
export interface BackgroundContextHostCapabilities {
  runtimeRoot: string;
  getAssetRoot(signal?: AbortSignal): Promise<string>;
  getLocalSecurity(
    signal?: AbortSignal
  ): Promise<import("./context-file-policy").ContextFilePolicy>;
}
/** Private Bun stdin initialization, distinct from Renderer-authored RPC payloads. */
export interface BunHostInitialization {
  type: "host-initialize";
  protocolVersion: number;
  network: RustProxyCapability;
}
