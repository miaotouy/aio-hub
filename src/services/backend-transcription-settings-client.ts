// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import type {
  TranscriptionSettingsSnapshot,
  TranscriptionSettingsSave,
} from "@/shared/transcription/settings";
export const transcriptionSettingsClient = {
  read: () =>
    backgroundJsRuntimeBridge.call<TranscriptionSettingsSnapshot>(
      "transcriptionSettings.read",
      null
    ),
  save: (command: TranscriptionSettingsSave) =>
    backgroundJsRuntimeBridge.call<{ revision: string }>(
      "transcriptionSettings.save",
      JSON.parse(JSON.stringify(command))
    ),
};
