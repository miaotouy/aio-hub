// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createChatGenerationClient } from "../shared/runtime/chat-generation";
import { chatWindowTransport } from "./chat-theme-variables";
export const backendChatGenerationClient = createChatGenerationClient(
  chatWindowTransport("chat.submitGeneration")
);
