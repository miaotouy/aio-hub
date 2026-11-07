// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createChatInputClient } from "../shared/runtime/chat-input";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
export const backendChatInputClient = createChatInputClient({
  call: (method, payload) =>
    backgroundJsRuntimeBridge.call(
      method,
      JSON.parse(JSON.stringify(payload)),
      120000
    ),
});
