// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { listen } from "@/platform/native/events";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { createVersionedSettingsState } from "@/services/versioned-settings-state";
import { requestSnapshotSettingsClient } from "@/services/backend-request-snapshot-settings-client";
import {
  defaultRequestSnapshotSettings,
  REQUEST_SNAPSHOT_SETTINGS_EVENT,
} from "@/shared/runtime/request-snapshot-settings";
const errors = createModuleErrorHandler("llm-chat/request-snapshot-settings");
const report = (error: unknown) => errors.handle(error, { showToUser: false });
export const snapshotSettingsState = createVersionedSettingsState(
  defaultRequestSnapshotSettings,
  requestSnapshotSettingsClient,
  report,
  "请求记录设置"
);
export const snapshotSettings = snapshotSettingsState.config;
let listening: Promise<unknown> | undefined;
let loading: Promise<void> | undefined;
export function loadSnapshotSettings(): Promise<void> {
  listening ??= listen(REQUEST_SNAPSHOT_SETTINGS_EVENT, () => {
    void snapshotSettingsState.refresh();
  }).catch((error) => {
    listening = undefined;
    report(error);
  });
  return (loading ??= (async () => {
    await listening;
    // Opening the analyzer reconciles missed invalidations while preserving an active draft.
    const refreshed = await snapshotSettingsState.refresh();
    if (!refreshed && !snapshotSettingsState.ready.value)
      throw Error(
        snapshotSettingsState.error.value || "读取请求记录设置失败，请重试"
      );
  })().finally(() => {
    loading = undefined;
  }));
}
export async function saveSnapshotSettings() {
  if (!(await snapshotSettingsState.flush()))
    throw Error(
      snapshotSettingsState.error.value || "请加载请求记录设置后再保存"
    );
}
export function reloadSnapshotSettings() {
  return snapshotSettingsState.refresh(true);
}
