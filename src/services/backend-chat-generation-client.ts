// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createChatGenerationClient } from "../shared/runtime/chat-generation";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import { syncChatThemeVariables } from "./chat-theme-variables";
export const backendChatGenerationClient = createChatGenerationClient({
  call: async (method, payload) => {
    if (method === "chat.submitGeneration") await syncChatThemeVariables();
    return backgroundJsRuntimeBridge.call(
      method,
      JSON.parse(JSON.stringify(payload)),
      120_000
    );
  },
});
