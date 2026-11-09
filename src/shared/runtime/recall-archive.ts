// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export function isRecallArchivePath(path: string) {
  return /^recall\/recall(?:-vectors)?\.db$/i.test(path);
}
export function isRecallPrivatePath(path: string) {
  const normalized = path.toLowerCase();
  return (
    normalized === "recall/backup-staging" ||
    normalized.startsWith("recall/backup-staging/") ||
    /^recall\/recall(?:-vectors)?\.db-(?:wal|shm|journal)(?:\/|$)/i.test(path)
  );
}
