// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** The caller supplies one id for retries. Paths remain valid until release or backend shutdown. */
export interface RepositorySnapshot {
  id: string;
  sessions: string;
  tools: string;
}
export interface RepositoryRestoreCommand {
  operationId: string;
  sessions: string;
  tools?: string;
  merge: boolean;
}
export interface RepositoryRestoreReceipt {
  sessionCount: number;
  taskCount: number;
}
export interface RepositoryArchiveRpc {
  "repositories.import": {
    params: RepositoryRestoreCommand;
    result: RepositoryRestoreReceipt;
  };
  "repositories.export": { params: { id: string }; result: RepositorySnapshot };
  "repositories.release": { params: { id: string }; result: null };
}
export const REPOSITORY_ARCHIVE_METHODS = [
  "repositories.import",
  "repositories.export",
  "repositories.release",
] as const satisfies readonly (keyof RepositoryArchiveRpc)[];
