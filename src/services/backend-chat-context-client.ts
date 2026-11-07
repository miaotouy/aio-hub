// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createChatContextClient } from "../shared/runtime/chat-context";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
export const backendChatContextClient = createChatContextClient({
  call: (method, payload) =>
    backgroundJsRuntimeBridge.call(
      method,
      JSON.parse(JSON.stringify(payload)),
      120_000
    ),
});
