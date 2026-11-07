// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createLlmTransport } from "../../../llm-apis/transports/transport";
import {
  buildRustProxyRequest,
  type RustProxyCapability,
} from "../../../llm-apis/transports/rustProxyRequest";
import { ensureResponseOk } from "../../../llm-apis/errors";
import type {
  LlmProxySettings,
  OwnedLlmTransport,
} from "../../../llm-apis/transports/capabilities";
import { ownLlmTransport } from "./lifetime";
/** The host passes this capability over the private Worker pipe. It never enters channel RPCs. */
export function createRustProxyLlmTransport(
  capability: RustProxyCapability,
  proxy: LlmProxySettings
): OwnedLlmTransport {
  return ownLlmTransport(
    createLlmTransport({
      fetch: async (url, options, _timeout, signal) => {
        const request = buildRustProxyRequest(
          url,
          options,
          capability,
          proxy,
          signal
        );
        const headers = new Headers(request.init.headers);
        headers.set("Origin", "tauri://localhost");
        return fetch(request.url, { ...request.init, headers });
      },
      ensureResponseOk,
      serializeJson: async (value) => JSON.stringify(value),
    })
  );
}
