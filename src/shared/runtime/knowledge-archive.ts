// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export type KnowledgeArchiveRequest =
  | { action: "begin"; id: string; mode: "capture" | "restore" }
  | { action: "validate" | "end" | "recover"; id: string };
export type KnowledgeArchiveStatus = "ready" | "busy" | "changed" | "invalid";
export function knowledgeArchiveRequest(
  value: unknown
): KnowledgeArchiveRequest {
  const v = value as KnowledgeArchiveRequest;
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    typeof v.id !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      v.id
    ) ||
    !["begin", "validate", "end", "recover"].includes(v.action) ||
    Object.keys(v).some(
      (k) =>
        !["action", "id", ...(v.action === "begin" ? ["mode"] : [])].includes(k)
    ) ||
    (v.action === "begin" && !["capture", "restore"].includes(v.mode))
  )
    throw Error("知识库归档请求无效");
  return structuredClone(v);
}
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

/** Completion controls retain bounded slots when ordinary native calls fill the host queue. */
export function isKnowledgeArchiveControl(method: string, params: unknown) {
  return (
    method === "context.knowledge.archive" &&
    !!params &&
    typeof params === "object" &&
    ["end", "recover"].includes((params as { action?: string }).action ?? "")
  );
}
