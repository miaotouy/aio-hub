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
export interface TranscriptionResultsPort {
  read(assetId: string): Promise<TranscriptionResultSnapshot>;
  replay(
    command: TranscriptionResultSave
  ): Promise<TranscriptionResultSnapshot | undefined>;
  save(command: TranscriptionResultSave): Promise<TranscriptionResultSnapshot>;
}
