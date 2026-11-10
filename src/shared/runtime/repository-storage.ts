// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { RepositoryDomainKey } from "./repository-archive";
export type RepositoryStorageKey = "sessions" | "tools" | RepositoryDomainKey;
export interface DatabaseStorageUsage {
  fileBytes: number;
  walBytes: number;
  allocatedBytes: number;
  reusableBytes: number;
}
export interface RepositoryStorageEntry extends DatabaseStorageUsage {
  key: RepositoryStorageKey;
}
export interface RepositoryStorageCompaction {
  key: RepositoryStorageKey;
  before: DatabaseStorageUsage;
  after: DatabaseStorageUsage;
  completedAt: number;
}
