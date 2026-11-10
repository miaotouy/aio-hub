// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { TranscriptionResultSaves } from "@/services/transcription-result-editor";
import { backendTranscriptionClient } from "@/services/backend-transcription-client";
import { createConfigManager } from "@/utils/configManager";
import { getCurrentWindow } from "@/platform/native/window";
import type { TranscriptionResultSave } from "@/shared/transcription/results";
let saves: TranscriptionResultSaves | undefined;
export function openTranscriptionResult(assetId: string) {
  if (!saves) {
    const storage = createConfigManager<{
      commands: TranscriptionResultSave[];
    }>({
      moduleName: "transcription",
      atomicSave: true,
      fileName:
        "result-edits-" +
        encodeURIComponent(getCurrentWindow().label) +
        ".json",
      createDefault: () => ({ commands: [] }),
    });
    saves = new TranscriptionResultSaves(backendTranscriptionClient, {
      load: async () => (await storage.load({ throwOnError: true })).commands,
      save: (commands) => storage.save({ commands }),
    });
  }
  return saves.open(assetId);
}
