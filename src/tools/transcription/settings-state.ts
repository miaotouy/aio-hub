// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { computed } from "vue";
import { listen } from "@/platform/native/events";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { createVersionedSettingsState } from "@/services/versioned-settings-state";
import { transcriptionSettingsClient } from "@/services/backend-transcription-settings-client";
import { createDefaultTranscriptionConfig } from "@/shared/transcription/settings";
import type { TranscriptionConfig } from "../../shared/transcription/types";
export { createDefaultTranscriptionConfig } from "@/shared/transcription/settings";
const errors = createModuleErrorHandler("transcription/settings");
export const transcriptionSettings = createVersionedSettingsState(
  createDefaultTranscriptionConfig,
  transcriptionSettingsClient,
  (error) => errors.handle(error, { showToUser: false }),
  "转写设置"
);
export const transcriptionConfig = transcriptionSettings.config;
export const transcriptionSettingsEditable = computed(
  () =>
    transcriptionSettings.ready.value && !transcriptionSettings.loading.value
);
let initialization: Promise<TranscriptionConfig> | undefined;
let listening: Promise<unknown> | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
function cancelTimer() {
  if (timer) clearTimeout(timer);
  timer = undefined;
}
export function ensureTranscriptionConfig(): Promise<TranscriptionConfig> {
  listening ??= listen("transcription-settings://changed", () => {
    void transcriptionSettings.refresh();
  }).catch((error) => errors.handle(error, { showToUser: false }));
  if (transcriptionSettings.ready.value)
    return Promise.resolve(transcriptionConfig.value);
  return (initialization ??= (async () => {
    await listening;
    if (!(await transcriptionSettings.refresh()))
      throw Error(
        transcriptionSettings.error.value || "转写设置加载失败，请重试"
      );
    return transcriptionConfig.value;
  })().finally(() => {
    initialization = undefined;
  }));
}
/** Execution always receives a detached saved snapshot, even while an editor is dirty. */
export async function readSavedTranscriptionConfig(): Promise<TranscriptionConfig> {
  return (await transcriptionSettingsClient.read()).config;
}
export function saveTranscriptionConfigDebounced() {
  cancelTimer();
  if (
    !transcriptionSettings.ready.value ||
    transcriptionSettings.loading.value ||
    !transcriptionSettings.dirty.value ||
    transcriptionSettings.hasPendingSave.value ||
    transcriptionSettings.error.value
  )
    return;
  timer = setTimeout(() => {
    timer = undefined;
    void transcriptionSettings.save();
  }, 400);
}
export async function saveTranscriptionConfig() {
  cancelTimer();
  if (!(await transcriptionSettings.flush()))
    throw Error(transcriptionSettings.error.value || "请加载转写设置后再保存");
}
export function reloadTranscriptionConfig() {
  cancelTimer();
  return transcriptionSettings.refresh(true);
}
export async function resetTranscriptionConfig() {
  cancelTimer();
  if (
    !transcriptionSettings.ready.value ||
    transcriptionSettings.loading.value ||
    transcriptionSettings.hasPendingSave.value
  )
    throw Error("请先完成保存或重新加载，再重置转写设置");
  transcriptionConfig.value = createDefaultTranscriptionConfig();
  await saveTranscriptionConfig();
}
