// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createChatGenerationClient } from "../shared/runtime/chat-generation";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
export const backendChatGenerationClient = createChatGenerationClient({
  call: (method, payload) =>
    backgroundJsRuntimeBridge.call(
      method,
      JSON.parse(JSON.stringify(payload)),
      120_000
    ),
});
