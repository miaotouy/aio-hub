// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { shallowRef, readonly, onMounted, watch } from "vue";
import { listen } from "@/platform/native/events";
import { createVersionedSettingsState } from "@/services/versioned-settings-state";
import { approvalSettingsClient } from "@/services/backend-approval-settings-client";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import {
  DEFAULT_DECISION_CHANNEL_SETTINGS,
  type DecisionChannelSettings,
} from "./types";
const errors = createModuleErrorHandler("decision-arbiter/channel");
const defaults = () => ({ ...DEFAULT_DECISION_CHANNEL_SETTINGS });
const saved = shallowRef<DecisionChannelSettings>(defaults());
let listening: Promise<unknown> | undefined;
let revision = 0;
export function getDecisionChannelSettings(): DecisionChannelSettings {
  return { ...saved.value };
}
/** Agent policy views observe the accepted global configuration. */
export function useDecisionChannelSettings() {
  onMounted(() => {
    void loadDecisionChannelSettings().catch((error) =>
      errors.handle(error, { showToUser: false })
    );
  });
  return readonly(saved);
}
/** Read the accepted backend snapshot; detached drafts never alter the shared view. */
export async function loadDecisionChannelSettings(): Promise<DecisionChannelSettings> {
  listening ??= listen("tool-settings://changed", () => {
    void loadDecisionChannelSettings().catch((error) =>
      errors.handle(error, { showToUser: false })
    );
  }).catch((error) => {
    listening = undefined;
    errors.handle(error, { showToUser: false });
  });
  await listening;
  const request = ++revision;
  const snapshot = await approvalSettingsClient.read();
  if (request === revision) saved.value = { ...snapshot.config };
  return { ...snapshot.config };
}
/** Each mounted editor owns its base revision and pending operation identity. */
export function createApprovalSettingsEditor() {
  const state = createVersionedSettingsState(
    defaults,
    approvalSettingsClient,
    (error) => errors.handle(error, { showToUser: false }),
    "审批模型设置"
  );
  const stopSharing = watch(state.savedConfig, (config) => {
    if (config) saved.value = { ...config };
  });
  let stopped = false;
  let dispose: (() => void) | undefined;
  const listening = listen("tool-settings://changed", () => {
    void state.refresh();
  });
  void listening.then(
    (unlisten) => {
      if (stopped) unlisten();
      else dispose = unlisten;
    },
    (error) => errors.handle(error, { showToUser: false })
  );
  return {
    ...state,
    stop() {
      if (stopped) return;
      stopped = true;
      state.stop();
      stopSharing();
      dispose?.();
    },
  };
}
