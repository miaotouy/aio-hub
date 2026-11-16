// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { computed, markRaw, onScopeDispose, ref, shallowRef } from "vue";
import type { DownloadEvent, Update } from "@/platform/native/updater";
import {
  checkForAppUpdate,
  downloadAndInstallAppUpdate,
  relaunchApp,
  setStoredUpdateChannel,
  getActiveUpdateChannel,
  type AppUpdateCheckOptions,
  type AppUpdateInfo,
  type UpdateChannel,
} from "@/services/app-updater";

export type AppUpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "installing"
  | "relaunching"
  | "failed";

export function useAppUpdater() {
  const status = ref<AppUpdateStatus>("idle");
  const updateInfo = ref<AppUpdateInfo | null>(null);
  const updateResource = shallowRef<Update | null>(null);
  const downloadedBytes = ref(0);
  const contentLength = ref<number | null>(null);
  const lastError = ref<string | null>(null);
  const updateChannel = ref<UpdateChannel>("stable");
  let disposed = false;
  onScopeDispose(() => {
    disposed = true;
    void updateResource.value?.close().catch(() => {});
  });

  function initChannel(currentVersion: string) {
    updateChannel.value = getActiveUpdateChannel(currentVersion);
  }

  function setChannel(channel: UpdateChannel) {
    updateChannel.value = channel;
    setStoredUpdateChannel(channel);
  }

  const isCheckingUpdate = computed(() => status.value === "checking");
  const isUpdating = computed(
    () =>
      status.value === "downloading" ||
      status.value === "installing" ||
      status.value === "relaunching"
  );
  const canInstallUpdate = computed(
    () =>
      Boolean(updateInfo.value?.installable) && Boolean(updateResource.value)
  );
  const downloadPercent = computed(() => {
    if (!contentLength.value) return 0;
    return Math.min(
      100,
      Math.round((downloadedBytes.value / contentLength.value) * 100)
    );
  });

  function resetDownloadProgress() {
    downloadedBytes.value = 0;
    contentLength.value = null;
  }

  function handleDownloadEvent(event: DownloadEvent) {
    switch (event.event) {
      case "Started":
        downloadedBytes.value = 0;
        contentLength.value = event.data.contentLength ?? null;
        status.value = "downloading";
        break;
      case "Progress":
        downloadedBytes.value += event.data.chunkLength;
        break;
      case "Finished":
        status.value = "installing";
        break;
    }
  }

  async function checkForUpdates(options: AppUpdateCheckOptions = {}) {
    status.value = "checking";
    lastError.value = null;
    resetDownloadProgress();

    try {
      await updateResource.value?.close();
      updateResource.value = null;
      updateInfo.value = null;
      const result = await checkForAppUpdate(options);
      if (disposed) {
        await result.update?.close();
        return result;
      }
      if (!result.available || !result.info) {
        status.value = "not-available";
        return result;
      }
      updateInfo.value = result.info;
      updateResource.value = result.update ? markRaw(result.update) : null;
      status.value = "available";
      return result;
    } catch (error) {
      status.value = "failed";
      lastError.value = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  async function installUpdate() {
    if (!updateResource.value) {
      throw new Error("当前更新不支持应用内安装");
    }

    try {
      lastError.value = null;
      resetDownloadProgress();
      status.value = "downloading";
      await downloadAndInstallAppUpdate(
        updateResource.value,
        handleDownloadEvent
      );
      status.value = "relaunching";
      await relaunchApp();
    } catch (error) {
      status.value = "failed";
      lastError.value = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  return {
    status,
    updateInfo,
    downloadedBytes,
    contentLength,
    downloadPercent,
    lastError,
    isCheckingUpdate,
    isUpdating,
    canInstallUpdate,
    checkForUpdates,
    installUpdate,
    updateChannel,
    initChannel,
    setChannel,
  };
}
