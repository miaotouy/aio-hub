// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { onScopeDispose } from "vue";
import { listen } from "@/platform/native/events";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { createVcpSettingsClient } from "@/services/backend-vcp-settings-client";
import { createVersionedSettingsState } from "@/services/versioned-settings-state";
import type {
  VcpSettingsScope,
  VcpSettingsConfig,
} from "@/shared/vcp/settings";
const errors = createModuleErrorHandler("vcp-connector/settings");
export function useVcpSettings<S extends VcpSettingsScope>(
  scope: S,
  defaults: () => VcpSettingsConfig[S]
) {
  const state = createVersionedSettingsState(
    defaults,
    createVcpSettingsClient(scope),
    (error) => errors.handle(error, { showToUser: false }),
    "VCP 配置"
  );
  let timer: ReturnType<typeof setTimeout> | undefined,
    stopped = false,
    unlisten: (() => void) | undefined;
  const listening = listen("vcp-settings://changed", () => {
    void state.refresh();
  })
    .then((stop) => {
      if (stopped) stop();
      else unlisten = stop;
    })
    .catch((error) => errors.handle(error, { showToUser: false }));
  function cancelTimer() {
    if (timer) clearTimeout(timer);
    timer = undefined;
  }
  onScopeDispose(() => {
    stopped = true;
    cancelTimer();
    unlisten?.();
    state.stop();
  });
  return {
    ...state,
    async initialize() {
      await listening;
      return state.refresh();
    },
    update(patch: Partial<VcpSettingsConfig[S]>) {
      if (!state.ready.value || state.loading.value || stopped) return;
      state.config.value = { ...state.config.value, ...patch };
      cancelTimer();
      // An uncertain save retains its immutable operation identity until explicit retry/reload.
      if (!state.hasPendingSave.value && !state.error.value)
        timer = setTimeout(() => {
          timer = undefined;
          void state.save();
        }, 400);
    },
    reload() {
      cancelTimer();
      return state.refresh(true);
    },
    flush() {
      cancelTimer();
      return state.flush();
    },
  };
}
