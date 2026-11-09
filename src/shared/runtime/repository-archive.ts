// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
/** The caller supplies one id for retries. Paths remain valid until release or backend shutdown. */
export interface RepositorySnapshot {
  id: string;
  sessions: string;
  tools: string;
}
export interface RepositoryArchiveRpc {
  "repositories.export": { params: { id: string }; result: RepositorySnapshot };
  "repositories.release": { params: { id: string }; result: null };
}
export const REPOSITORY_ARCHIVE_METHODS = [
  "repositories.export",
  "repositories.release",
] as const satisfies readonly (keyof RepositoryArchiveRpc)[];
