// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { JsonSettingsRepository } from "../storage/json-document";
import {
  normalizeTranscriptionSettings,
  mergeTranscriptionSettings,
} from "../../shared/transcription/settings";
export class TranscriptionSettingsRepository extends JsonSettingsRepository<
  ReturnType<typeof normalizeTranscriptionSettings>
> {
  constructor(root: string, changed?: () => void) {
    super({
      root,
      file: "transcription/config.json",
      code: "TRANSCRIPTION_SETTINGS",
      label: "转写设置",
      limit: 32 * 1024 ** 2,
      normalize: normalizeTranscriptionSettings,
      merge: (value, config) => ({
        ...mergeTranscriptionSettings(value, config),
        version: value.version ?? "1.0.0",
      }),
      changed,
    });
  }
}
