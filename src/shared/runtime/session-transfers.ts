// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SessionDocument } from "./sessions";
import type { SessionImportConflictStrategy } from "../chat/session-backup";
export const SESSION_IMPORTS_CHANGED_EVENT = "session-imports://changed";
export const SESSION_TRANSFER_TOOL = "session-transfers";
export interface SessionReference {
  id: string;
  expectedRevision: number;
}
export interface SessionExportCommand {
  sessions: SessionReference[];
  destination: string;
}
export interface SessionImportCommand {
  path: string;
  strategy: SessionImportConflictStrategy;
  /** Overwrite uses the catalog observed by the user before file parsing begins. */
  existing: SessionReference[];
}
export interface SessionImportBatch {
  operationId: string;
  strategy: SessionImportConflictStrategy;
  existing: SessionReference[];
  sessions: SessionDocument[];
}
export type SessionImportResult = {
  ids: string[];
  importedCount: number;
  skippedCount: number;
  renamedCount: number;
  overwrittenCount: number;
};
export interface SessionExportResult {
  count: number;
  path: string;
}
