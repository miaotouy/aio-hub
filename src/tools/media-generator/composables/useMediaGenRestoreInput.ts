// Copyright 2026 miaotouy(Github@miaotouy) SPDX-License-Identifier: Apache-2.0
import { isSheetPlan } from "@/shared/sticker-sheet-plan";
import { draftOf } from "../utils/sheetPlan";
import type { Asset } from "@/types/asset-management";
import { useMediaGenStore } from "../stores/mediaGenStore";
import type { MediaTask } from "../types";
import { normalizeMediaTaskType } from "../types";

/** Restore an existing request to the composer for editing before submission. */
export function useMediaGenRestoreInput() {
  const store = useMediaGenStore();

  return (input: MediaTask["input"], type: string) => {
    const mediaType = normalizeMediaTaskType(type, "image");
    store.sheetDraft =
      mediaType === "image" && isSheetPlan(input.sheetPlan)
        ? draftOf(input.sheetPlan)
        : undefined;
    store.inputPrompt = store.sheetDraft
      ? (input.editablePrompt ?? "")
      : input.prompt;
    store.currentConfig.activeType = mediaType;
    const config = store.currentConfig.types[mediaType];
    const params = { ...input.params };
    delete params.prompt;
    Object.assign(config.params, params, {
      negativePrompt: input.negativePrompt ?? params.negativePrompt ?? "",
    });
    const profileId = input.profileId || params.profileId;
    if (input.modelId) {
      config.modelCombo = profileId
        ? `${profileId}:${input.modelId}`
        : input.modelId;
    }
    store.clearAttachments();
    const attachments = params.inputAttachments;
    if (Array.isArray(attachments)) {
      for (const asset of attachments as Asset[]) {
        if (asset && (asset.id || asset.path)) store.addAsset(asset);
      }
    }
  };
}
