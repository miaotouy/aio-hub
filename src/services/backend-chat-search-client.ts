// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createChatSearchClient } from "../shared/runtime/chat-search";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
export const backendChatSearchClient = createChatSearchClient({
  call: (method, payload) =>
    backgroundJsRuntimeBridge.call(method, payload, 120000),
});
