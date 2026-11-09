// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export {
  nativeDatabaseArchiveRequest as knowledgeArchiveRequest,
  type NativeDatabaseArchiveRequest as KnowledgeArchiveRequest,
  type NativeDatabaseArchiveStatus as KnowledgeArchiveStatus,
} from "./native-database-archive";
export function isKnowledgeArchivePath(path: string) {
  path = path.toLowerCase();
  return (
    path === "knowledge/knowledge_meta.db" ||
    /^knowledge\/libraries\/[^/]+\.kdb$/.test(path)
  );
}
export function isKnowledgeJournalPath(path: string) {
  const parts = path.toLowerCase().split("/");
  return parts.some((_, i) => {
    const candidate = parts.slice(0, i + 1).join("/");
    return (
      /-(wal|shm|journal)$/.test(candidate) &&
      isKnowledgeArchivePath(candidate.replace(/-(wal|shm|journal)$/, ""))
    );
  });
}
