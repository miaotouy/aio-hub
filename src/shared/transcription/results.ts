// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { DerivedDataInfo } from "../../types/asset-management";
export interface TranscriptionResultReceipt {
  assetId: string;
  revision: string;
  info?: DerivedDataInfo;
}
export interface TranscriptionResultSnapshot extends TranscriptionResultReceipt {
  text: string | null;
}
export interface TranscriptionResultSave {
  operationId: string;
  assetId: string;
  expectedRevision: string;
  text: string;
}
export interface TranscriptionResultDelete {
  operationId: string;
  assetId: string;
  expectedRevision: string;
}
export interface TranscriptionResultDeleteTarget {
  root: string;
  directory: string;
}
export interface TranscriptionResultDeletion {
  command: TranscriptionResultDelete;
  fingerprint: string;
  target: TranscriptionResultDeleteTarget;
  createdAt: number;
  status: "pending" | "completed" | "interrupted";
  receipt?: TranscriptionResultSnapshot;
}
export interface TranscriptionResultsPort {
  prepareDelete(
    command: TranscriptionResultDelete
  ): Promise<TranscriptionResultDeleteTarget>;
  remove(
    command: TranscriptionResultDelete,
    target: TranscriptionResultDeleteTarget
  ): Promise<TranscriptionResultSnapshot>;
  cleanup(
    command: TranscriptionResultDelete,
    target: TranscriptionResultDeleteTarget
  ): Promise<void>;
  read(assetId: string): Promise<TranscriptionResultSnapshot>;
  replay(
    command: TranscriptionResultSave
  ): Promise<TranscriptionResultSnapshot | undefined>;
  save(command: TranscriptionResultSave): Promise<TranscriptionResultSnapshot>;
}
