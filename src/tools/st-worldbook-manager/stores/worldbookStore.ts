// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { defineStore } from "pinia";
import { onScopeDispose } from "vue";
import { listen } from "@/platform/native/events";
import { backendWorldbooksClient } from "@/services/backend-worldbooks-client";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { createWorldbooksState } from "./worldbook-state";
export const useWorldbookStore = defineStore("stWorldbookManager", () => {
  const errors = createModuleErrorHandler("st-worldbook-manager");
  const report = (error: unknown) => errors.handle(error);
  const state = createWorldbooksState(backendWorldbooksClient, report);
  let listening: Promise<void> | undefined,
    unlisten: (() => void) | undefined,
    disposed = false;
  function initializeSync() {
    return (listening ??= listen("worldbooks://changed", () => {
      void state.loadWorldbooks().catch(report);
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((error) => {
        listening = undefined;
        report(error);
      }));
  }
  onScopeDispose(() => {
    disposed = true;
    unlisten?.();
  });
  return {
    ...state,
    initializeSync,
    async loadWorldbooks() {
      await initializeSync();
      await state.loadWorldbooks().catch(report);
    },
  };
});
