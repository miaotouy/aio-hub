// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { CombinedRecord } from "../../tools/llm-inspector/types/records";

export interface InternalInspectorRecord {
  record: CombinedRecord;
  stream?: { body: string; active: boolean };
}
export interface InternalInspectorSnapshot {
  revision: number;
  enabled: boolean;
  maxRecords: number;
  ids: string[];
  records: InternalInspectorRecord[];
}
export const INTERNAL_INSPECTOR_METHODS = [
  "inspector.internal.read",
  "inspector.internal.configure",
  "inspector.internal.clear",
  "inspector.internal.delete",
] as const;
