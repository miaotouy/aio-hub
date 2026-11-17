// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createChatTokenClient } from "../shared/runtime/chat-tokens";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import { syncChatThemeVariables } from "./chat-theme-variables";
export const backendChatTokenClient = createChatTokenClient({
  call: async (method, payload) => {
    if (method === "chat.measureInputTokens") await syncChatThemeVariables();
    return backgroundJsRuntimeBridge.call(
      method,
      JSON.parse(JSON.stringify(payload)),
      120_000
    );
  },
});
