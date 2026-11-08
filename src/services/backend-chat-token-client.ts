// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createChatTokenClient } from "../shared/runtime/chat-tokens";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
export const backendChatTokenClient = createChatTokenClient({
  call: (method, payload) =>
    backgroundJsRuntimeBridge.call(
      method,
      JSON.parse(JSON.stringify(payload)),
      120_000
    ),
});
