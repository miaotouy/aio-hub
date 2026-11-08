// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatSettings } from "../../tools/llm-chat/types/settings";
import type { InputToolbarLayout } from "../../tools/llm-chat/types/input-toolbar";
export interface ChatSettingsSnapshot {
  settings: ChatSettings;
  revision: string;
  /** Window-local toolbar preferences predate the shared saved layout. */
  legacy?: { inputToolbar?: InputToolbarLayout };
}
export interface ChatSettingsSave {
  operationId: string;
  expectedRevision: string;
  settings: ChatSettings;
}
export interface ChatSettingsRpc {
  "chat.readSettings": { params: null; result: ChatSettingsSnapshot };
  "chat.saveSettings": {
    params: ChatSettingsSave;
    result: { revision: string };
  };
}
export const CHAT_SETTINGS_METHODS = [
  "chat.readSettings",
  "chat.saveSettings",
] as const satisfies readonly (keyof ChatSettingsRpc)[];
export function createChatSettingsClient(transport: {
  call<M extends keyof ChatSettingsRpc>(
    method: M,
    payload: ChatSettingsRpc[M]["params"]
  ): Promise<ChatSettingsRpc[M]["result"]>;
}) {
  return {
    read: () => transport.call("chat.readSettings", null),
    save: (command: ChatSettingsSave) =>
      transport.call("chat.saveSettings", command),
  };
}
