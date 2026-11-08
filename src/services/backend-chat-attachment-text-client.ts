// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createChatAttachmentTextClient } from "@/shared/runtime/chat-attachment-text";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
export const backendChatAttachmentTextClient = createChatAttachmentTextClient({
  call: (method, payload) =>
    backgroundJsRuntimeBridge.call(
      method,
      JSON.parse(JSON.stringify(payload)),
      120000
    ),
});
