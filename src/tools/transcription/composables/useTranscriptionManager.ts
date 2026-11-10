// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { invokeAsset } from "@/services/backend-assets-client";
import type { Asset } from "@/types/asset-management";
import type { TranscriptionConfig } from "../types";
import { backendTranscriptionClient } from "@/services/backend-transcription-client";
import { openTranscriptionResult } from "../result-state";
import { useTranscriptionStore } from "../stores/transcriptionStore";
/** Command facade and result reading. All scheduling, cancellation and publication belong to Bun. */
export function useTranscriptionManager() {
  const store = useTranscriptionStore();
  const addTask = (
    asset: Asset,
    overrideConfig?: Partial<TranscriptionConfig>
  ) => store.submitTask(asset, overrideConfig);
  const getTranscriptionText = async (asset: Asset): Promise<string | null> => {
    const result = await backendTranscriptionClient.readResult(asset.id);
    if (result.text !== null) return result.text;
    const task = store.getTaskByAssetId(asset.id);
    return task ? ((await store.readTask(task.id)).resultText ?? null) : null;
  };
  const deleteTranscription = async (assetId: string) => {
    await store.cancelTask(assetId);
    await invokeAsset("remove_asset_derived_data", {
      assetId,
      key: "transcription",
    });
    const ids = store.tasks
      .filter((task) => task.assetId === assetId)
      .map((task) => task.id);
    for (const id of ids) await store.removeTask(id);
  };
  return {
    addTask,
    openTranscriptionResult,
    retryTask: addTask,
    cancelTask: store.cancelTask,
    getTranscriptionText,
    deleteTranscription,
  };
}
