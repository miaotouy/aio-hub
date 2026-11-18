// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createChatTokenClient } from "../shared/runtime/chat-tokens";
import { chatWindowTransport } from "./chat-theme-variables";
export const backendChatTokenClient = createChatTokenClient(
  chatWindowTransport("chat.measureInputTokens")
);
