// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ModelServicePorts } from "../../llm-apis/execution/modelServices";
import type { RustProxyCapability } from "../../llm-apis/transports/rustProxyRequest";
/** Host-selected network implementation. Channel RPCs cannot supply or replace it. */
export interface BackgroundModelHostCapabilities {
  createTransport: ModelServicePorts["createTransport"];
  diagnostics?: ModelServicePorts["diagnostics"];
}
/** Private Bun stdin initialization, distinct from Renderer-authored RPC payloads. */
export interface BunHostInitialization {
  type: "host-initialize";
  protocolVersion: number;
  network: RustProxyCapability;
}
