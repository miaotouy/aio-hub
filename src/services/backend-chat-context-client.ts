// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createChatContextClient } from "../shared/runtime/chat-context";
import { chatWindowTransport } from "./chat-theme-variables";
export const backendChatContextClient = createChatContextClient(
  chatWindowTransport("chat.previewContext")
);
