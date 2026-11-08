// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createChatCompressionClient } from "../shared/runtime/chat-compression";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
export const backendChatCompressionClient = createChatCompressionClient({
  call: (method, payload) =>
    backgroundJsRuntimeBridge.call(
      method,
      JSON.parse(JSON.stringify(payload)),
      120_000
    ),
});
