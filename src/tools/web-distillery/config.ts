// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { listen } from "@/platform/native/events";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { createVersionedSettingsState } from "@/services/versioned-settings-state";
import { distillerySettingsClient } from "@/services/backend-distillery-settings-client";
import { createDefaultWebDistilleryConfig } from "@/shared/web-distillery/settings";
import type { WebDistilleryConfig } from "./types";
export { createDefaultWebDistilleryConfig } from "@/shared/web-distillery/settings";
const errors = createModuleErrorHandler("web-distillery/settings");
export const distillerySettings = createVersionedSettingsState(
  createDefaultWebDistilleryConfig,
  distillerySettingsClient,
  (error) => errors.handle(error, { showToUser: false }),
  "网页偏好设置"
);
export const distilleryConfig = distillerySettings.config;
let initialization: Promise<WebDistilleryConfig> | undefined;
let listening: Promise<unknown> | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
function cancelTimer() {
  if (timer) clearTimeout(timer);
  timer = undefined;
}
export function ensureDistilleryConfig(): Promise<WebDistilleryConfig> {
  listening ??= listen("distillery-settings://changed", () => {
    void distillerySettings.refresh();
  }).catch((error) => errors.handle(error, { showToUser: false }));
  if (distillerySettings.ready.value)
    return Promise.resolve(distilleryConfig.value);
  return (initialization ??= (async () => {
    await listening;
    if (!(await distillerySettings.refresh()))
      throw Error(
        distillerySettings.error.value || "网页偏好设置加载失败，请重试"
      );
    return distilleryConfig.value;
  })().finally(() => {
    initialization = undefined;
  }));
}
/** Execution always receives a detached saved snapshot, even while an editor is dirty. */
export async function readSavedDistilleryConfig(): Promise<WebDistilleryConfig> {
  return (await distillerySettingsClient.read()).config;
}
export function saveDistilleryConfigDebounced() {
  cancelTimer();
  if (
    !distillerySettings.ready.value ||
    distillerySettings.loading.value ||
    !distillerySettings.dirty.value ||
    distillerySettings.hasPendingSave.value ||
    distillerySettings.error.value
  )
    return;
  timer = setTimeout(() => {
    timer = undefined;
    void distillerySettings.save();
  }, 400);
}
export async function saveDistilleryConfig() {
  cancelTimer();
  if (!(await distillerySettings.flush()))
    throw Error(distillerySettings.error.value || "请加载网页偏好设置后再保存");
}
export function reloadDistilleryConfig() {
  cancelTimer();
  return distillerySettings.refresh(true);
}
export async function resetDistilleryConfig() {
  cancelTimer();
  if (
    !distillerySettings.ready.value ||
    distillerySettings.loading.value ||
    distillerySettings.hasPendingSave.value
  )
    throw Error("请先完成保存或重新加载，再重置网页偏好设置");
  distilleryConfig.value = createDefaultWebDistilleryConfig();
  await saveDistilleryConfig();
}
