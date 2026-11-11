// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { Asset } from "@/types/asset-management";
import type { TranscriptionConfig } from "../../../shared/transcription/types";
import { backendTranscriptionClient } from "@/services/backend-transcription-client";
import type { TranscriptionResultDraft } from "@/services/transcription-result-editor";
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
  const deleteTranscription = async (
    assetId: string,
    draft?: TranscriptionResultDraft
  ) => {
    await (draft ?? (await openTranscriptionResult(assetId))).remove();
    await store.refreshTasks().catch(() => {});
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
