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
export const REPOSITORY_INPUT_ROOT = "backend/repository-inputs";
export function isRepositoryInputPath(
  value: string,
  slot: "sessions" | "tools" | "files" | "domain"
) {
  if (typeof value !== "string") return false;
  const prefix =
    /^backend\/repository-inputs\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\//;
  if (!prefix.test(value)) return false;
  const name = value.replace(prefix, "");
  return slot === "files"
    ? name === "files.json"
    : slot === "domain"
      ? Object.keys(REPOSITORY_DOMAIN_PATHS).some(
          (key) => name === key + ".sqlite"
        )
      : name === slot + ".sqlite";
}
export interface RepositoryInputLease {
  operationId: string;
  owner: string;
  directory: string;
}
export interface RepositoryInputStatus {
  operationId: string;
  directory: string;
  phase: "writing" | "sealed" | "released" | "interrupted";
  startedAt: number;
  active: boolean;
  problem?: string;
}
export const REPOSITORY_INPUT_METHODS = [
  "repositories.beginInput",
  "repositories.sealInput",
  "repositories.releaseInput",
] as const;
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
export interface RepositoryRecoveryDirectory {
  path: string;
  bytes: number;
  kind: "input" | "legacy" | "backup";
  active?: boolean;
  problem?: string;
}
export interface RepositoryRecoveryStatus {
  directories: RepositoryRecoveryDirectory[];
  issues: RepositoryRecoveryIssue[];
  retryAllowed: boolean;
  restartRequired: boolean;
  problem?: string;
}
export const REPOSITORY_RECOVERY_METHODS = [
  "repositories.readRecovery",
  "repositories.retryRecovery",
  "repositories.cleanupRecovery",
] as const;
export interface RepositoryArchiveRpc {
  "repositories.readStorage": {
    params: null;
    result: import("./repository-storage").RepositoryStorageEntry[];
  };
  "repositories.compactStorage": {
    params: { key: import("./repository-storage").RepositoryStorageKey };
    result: import("./repository-storage").RepositoryStorageCompaction;
  };
  "repositories.beginInput": {
    params: { operationId: string; pid: number };
    result: RepositoryInputLease;
  };
  "repositories.sealInput": { params: RepositoryInputLease; result: null };
  "repositories.releaseInput": { params: RepositoryInputLease; result: null };
  "repositories.cleanupRecovery": {
    params: null;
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
  "repositories.readStorage",
  "repositories.compactStorage",
  ...REPOSITORY_INPUT_METHODS,
  ...REPOSITORY_RECOVERY_METHODS,
  "repositories.finishImport",
  "repositories.import",
  "repositories.importFiles",
  "repositories.export",
  "repositories.release",
] as const satisfies readonly (keyof RepositoryArchiveRpc)[];
