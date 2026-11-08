// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { defineStore } from "pinia";
import { onScopeDispose } from "vue";
import { listen } from "@/platform/native/events";
import { backendChatPipelineSettingsClient } from "@/services/backend-chat-pipeline-settings-client";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { createContextPipelineState } from "./contextPipelineState";
const errors = createModuleErrorHandler("llm-chat/pipeline-settings");
export const useContextPipelineStore = defineStore("contextPipeline", () => {
  const state = createContextPipelineState(
    backendChatPipelineSettingsClient,
    (error) => errors.handle(error, { showToUser: false })
  );
  let stopped = false,
    unlisten: (() => void) | undefined;
  void listen("chat-pipeline://changed", () => {
    void state.refresh();
  })
    .then((stop) => {
      if (stopped) stop();
      else unlisten = stop;
    })
    .catch((error) => errors.handle(error, { showToUser: false }))
    .finally(() => {
      if (!stopped) void state.refresh();
    });
  onScopeDispose(() => {
    stopped = true;
    unlisten?.();
    state.stop();
  });
  return { ...state, reload: () => state.refresh(true) };
});
