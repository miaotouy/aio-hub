// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export const REPOSITORY_DOMAIN_PATHS = {
  worldbooks: "backend/worldbooks.sqlite",
  canvasFiles: "backend/canvas-files.sqlite",
  canvasProjects: "backend/canvas-projects.sqlite",
  canvasRuntime: "backend/canvas-runtime.sqlite",
  transcription: "transcription/tasks.sqlite",
} as const;
export type RepositoryDomainKey = keyof typeof REPOSITORY_DOMAIN_PATHS;
export type RepositoryDomainFiles = Partial<
  Record<RepositoryDomainKey, string>
>;
export interface RepositorySnapshotLease {
  owner: string;
  expiresAt: number;
}
/** The caller supplies one id for retries. Paths remain valid until release, lease expiry or backend shutdown. */
export interface RepositorySnapshot {
  id: string;
  sessions: string;
  tools: string;
  domains?: RepositoryDomainFiles;
  lease?: RepositorySnapshotLease;
}
export interface RepositoryRestoreCommand {
  operationId: string;
  sessions: string;
  tools?: string;
  domains?: RepositoryDomainFiles;
  /** Private manifest of ordinary files published before the database receipt commits. */
  files?: string;
  /** Hold owners until the host finishes extracting ordinary files. */
  hold?: boolean;
  merge: boolean;
}
/** Restore a legacy ZIP containing ordinary files, preserving current domain databases. */
export interface RepositoryFileRestoreCommand {
  operationId: string;
  files: string;
  merge: boolean;
}
export interface RepositoryFileRestoreReceipt extends RepositoryRestoreReceipt {
  fileCount: number;
  mergedCount: number;
}
export interface RepositoryRestoreReceipt {
  sessionCount: number;
  taskCount: number;
  fileCount?: number;
  mergedCount?: number;
}
export interface RepositoryRecoveryIssue {
  targetPath: string;
  stagePath: string;
  backupPath: string;
  message: string;
  reason?: string;
  retryable: boolean;
}
export interface RetainedRecoveryExport {
  operationId: string;
  directory: string;
  destinationPath: string;
  acceptedAt: number;
  /** Last successful byte-for-byte verification; later external edits remain possible. */
  verifiedAt?: number;
}
export interface RetainedRecoveryCleanup {
  operationId: string;
  phase: "sources" | "cache" | "complete";
  startedAt: number;
  completedAt?: number;
  rescuePath?: string;
}
export interface RetainedRecoveryStorage {
  phase: "working" | "complete";
  startedAt: number;
  completedAt?: number;
  completedWorkspaces: number;
  totalWorkspaces: number;
  directory: string;
}
export interface RepositoryOrphanWorkspace {
  name: string;
  directory: string;
  fileCount: number;
  totalBytes: number;
  reviewToken?: string;
  problem?: string;
}
export interface RetainedRepositoryRecovery {
  kind?: "orphan-workspace";
  storage?: RetainedRecoveryStorage;
  cleanup?: RetainedRecoveryCleanup;
  siteId: string;
  export?: RetainedRecoveryExport;
  targetPath: string;
  stagePath: string;
  backupPath: string;
  retainedAt: number;
}
export interface RepositoryRecoveryStatus {
  orphanCount?: number;
  orphans?: RepositoryOrphanWorkspace[];
  orphanProblem?: string;
  /** Opaque review of the current complete file group; refreshed when files or records change. */
  reviewToken?: string;
  reviewProblem?: string;
  preserveAllowed: boolean;
  completedCount: number;
  completed: RetainedRepositoryRecovery[];
  retainedCount: number;
  retained: RetainedRepositoryRecovery[];
  pendingCount: number;
  issues: RepositoryRecoveryIssue[];
  retryAllowed: boolean;
  restartRequired: boolean;
}
export const REPOSITORY_RECOVERY_METHODS = [
  "repositories.readRecovery",
  "repositories.retryRecovery",
  "repositories.preserveRecovery",
  "repositories.exportRecovery",
  "repositories.finishRecovery",
  "repositories.tidyRecovery",
  "repositories.retainWorkspace",
] as const;
export interface RepositoryArchiveRpc {
  "repositories.retainWorkspace": {
    params: { name: string; reviewToken: string };
    result: RepositoryRecoveryStatus;
  };
  "repositories.tidyRecovery": {
    params: { siteId: string };
    result: RepositoryRecoveryStatus;
  };
  "repositories.finishRecovery": {
    params: { siteId: string; operationId: string };
    result: RepositoryRecoveryStatus;
  };
  "repositories.exportRecovery": {
    params: { siteId: string; operationId: string; directory: string };
    result: RepositoryRecoveryStatus;
  };
  "repositories.preserveRecovery": {
    params: { reviewToken: string };
    result: RepositoryRecoveryStatus;
  };
  "repositories.readRecovery": {
    params: null;
    result: RepositoryRecoveryStatus;
  };
  "repositories.retryRecovery": {
    params: null;
    result: RepositoryRecoveryStatus;
  };
  "repositories.finishImport": {
    params: { operationId: string };
    result: null;
  };
  "repositories.importFiles": {
    params: RepositoryFileRestoreCommand;
    result: RepositoryFileRestoreReceipt;
  };
  "repositories.import": {
    params: RepositoryRestoreCommand;
    result: RepositoryRestoreReceipt;
  };
  "repositories.export": { params: { id: string }; result: RepositorySnapshot };
  "repositories.release": {
    params: { id: string; lease?: RepositorySnapshotLease };
    result: null;
  };
}
export const REPOSITORY_ARCHIVE_METHODS = [
  ...REPOSITORY_RECOVERY_METHODS,
  "repositories.finishImport",
  "repositories.import",
  "repositories.importFiles",
  "repositories.export",
  "repositories.release",
] as const satisfies readonly (keyof RepositoryArchiveRpc)[];
