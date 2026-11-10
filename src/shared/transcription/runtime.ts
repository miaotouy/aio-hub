// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type {
  TranscriptionResultSave,
  TranscriptionResultDelete,
  TranscriptionResultSnapshot,
} from "./results";
import type {
  TranscriptionConfig,
  TranscriptionTask,
} from "../../tools/transcription/types";
export type TranscriptionJobStatus =
  | "queued"
  | "processing"
  | "retrying"
  | "publishingFailure"
  | "publishingSuccess"
  | "completed"
  | "error"
  | "cancelled"
  | "interrupted";
export interface TranscriptionJobSnapshot {
  id: string;
  operationId: string;
  assetId: string;
  status: TranscriptionJobStatus;
  revision: number;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  attempts: number;
  retryAt?: number;
  cancelRequested?: boolean;
  error?: string;
  publicationError?: string;
  failureUpdatedAt?: string;
  resultPath?: string;
  warning?: string;
  hiddenAt?: number;
}
export interface TranscriptionAssetInfo {
  assetType: TranscriptionTask["assetType"];
  path: string;
  filename: string;
  mimeType?: string;
}
export interface TranscriptionTaskRecord
  extends TranscriptionJobSnapshot, TranscriptionAssetInfo {
  overrideConfig?: Partial<TranscriptionConfig>;
  resultText?: string;
}
export interface TranscriptionSubmit {
  operationId: string;
  assetId: string;
  overrideConfig?: Partial<TranscriptionConfig>;
}
export const TRANSCRIPTION_METHODS = [
  "transcription.result.read",
  "transcription.result.save",
  "transcription.result.delete",
  "transcription.submit",
  "transcription.list",
  "transcription.get",
  "transcription.cancel",
  "transcription.hide",
] as const;
export interface TranscriptionRpc {
  "transcription.result.delete": {
    params: TranscriptionResultDelete;
    result: TranscriptionResultSnapshot;
  };
  "transcription.result.read": {
    params: { assetId: string };
    result: TranscriptionResultSnapshot;
  };
  "transcription.result.save": {
    params: TranscriptionResultSave;
    result: TranscriptionResultSnapshot;
  };
  "transcription.submit": {
    params: TranscriptionSubmit;
    result: TranscriptionTaskRecord;
  };
  "transcription.list": {
    params: { version?: string };
    result: { version: string; tasks?: TranscriptionTaskRecord[] };
  };
  "transcription.get": {
    params: { id: string };
    result: TranscriptionTaskRecord;
  };
  "transcription.cancel": {
    params: { id: string };
    result: TranscriptionTaskRecord;
  };
  "transcription.hide": { params: { ids: string[] }; result: null };
}
export function toTranscriptionTask(
  record: TranscriptionTaskRecord
): TranscriptionTask {
  const status =
    record.status === "queued" || record.status === "retrying"
      ? "pending"
      : record.status === "publishingFailure" ||
          record.status === "publishingSuccess"
        ? "processing"
        : record.status;
  return {
    id: record.id,
    assetId: record.assetId,
    assetType: record.assetType,
    path: record.path,
    filename: record.filename,
    mimeType: record.mimeType,
    status,
    retryCount: Math.max(0, record.attempts - 1),
    createdAt: record.createdAt,
    startedAt: record.startedAt,
    completedAt: record.completedAt,
    error: record.publicationError || record.error,
    warning: record.warning,
    resultPath: record.resultPath,
    resultText: record.resultText,
    overrideConfig: record.overrideConfig,
    cancelRequested: record.cancelRequested,
  };
}
