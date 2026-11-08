// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createChatSettingsClient } from "@/shared/runtime/chat-settings";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
export const backendChatSettingsClient = createChatSettingsClient({
  call: (method, payload) =>
    backgroundJsRuntimeBridge.call(
      method,
      JSON.parse(JSON.stringify(payload)),
      120000
    ),
});
