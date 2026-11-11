// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export const CHAT_OUTPUT_TOOL = "chat-outputs";
export const CHAT_OUTPUT_INPUT_DIRECTORY = "tmp/chat-output-inputs";
export const CHAT_OUTPUT_MAX_BYTES = 64 * 1024 ** 2;
export interface ChatOutputSaveCommand {
  source: string;
  destination: string;
}
export interface ChatOutputResult {
  path: string;
  bytes: number;
}
