// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ContextProcessorDescriptor } from "../../tools/llm-chat/types/pipeline";
export interface ChatPipelineSettings {
  enabledProcessorIds: string[];
  orderedProcessorIds: string[];
}
export interface ChatPipelineSettingsSnapshot {
  processors: ContextProcessorDescriptor[];
  settings: ChatPipelineSettings;
  defaults: ChatPipelineSettings;
  revision: string;
}
export interface ChatPipelineSettingsSave {
  operationId: string;
  expectedRevision: string;
  settings: ChatPipelineSettings;
}
export interface ChatPipelineSettingsRpc {
  "chat.readPipelineSettings": {
    params: null;
    result: ChatPipelineSettingsSnapshot;
  };
  "chat.savePipelineSettings": {
    params: ChatPipelineSettingsSave;
    result: { revision: string };
  };
}
export const CHAT_PIPELINE_SETTINGS_METHODS = [
  "chat.readPipelineSettings",
  "chat.savePipelineSettings",
] as const satisfies readonly (keyof ChatPipelineSettingsRpc)[];
export function createChatPipelineSettingsClient(transport: {
  call<M extends keyof ChatPipelineSettingsRpc>(
    method: M,
    payload: ChatPipelineSettingsRpc[M]["params"]
  ): Promise<ChatPipelineSettingsRpc[M]["result"]>;
}) {
  return {
    read: () => transport.call("chat.readPipelineSettings", null),
    save: (command: ChatPipelineSettingsSave) =>
      transport.call("chat.savePipelineSettings", command),
  };
}
