// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { TranscriptionJob } from "../chat/transcription-journal";
import type { TranscriptionJobSnapshot } from "../../shared/transcription/runtime";
export const transcriptionJobTerminal = (
  job: Pick<TranscriptionJobSnapshot, "status">
) => ["completed", "error", "cancelled", "interrupted"].includes(job.status);
/** Preserve public receipt fields and replay identity while retiring private execution state. */
export function retainTranscriptionReceipt(
  job: TranscriptionJob
): TranscriptionJob {
  if (!job.hiddenAt || !transcriptionJobTerminal(job)) return job;
  const {
    config: _config,
    fallbackModelIdentifier: _fallback,
    resultReference: _reference,
    ...receipt
  } = job;
  return receipt;
}
