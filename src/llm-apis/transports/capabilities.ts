// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmTransport } from "@aiohub/llm-core";
export interface LlmProxySettings {
  mode: "system" | "none" | "custom";
  customUrl?: string;
}
export interface OwnedLlmTransport extends LlmTransport {
  dispose(): void;
}
