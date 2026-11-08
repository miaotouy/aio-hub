// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createBackendToolsClient } from "../shared/runtime/tool-client";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
export { createBackendToolsClient } from "../shared/runtime/tool-client";
export type { BackendToolTransport } from "../shared/runtime/tool-client";
export const backendToolsClient = createBackendToolsClient({
  call: (method, payload) =>
    backgroundJsRuntimeBridge.call(
      method,
      payload,
      method === "tools.cancelAndDrain" ? 120000 : 30000
    ),
});
