// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
export type NativeDatabaseArchiveRequest =
  | { action: "begin"; id: string; mode: "capture" | "restore" }
  | { action: "validate" | "end" | "recover"; id: string };
export type NativeDatabaseArchiveStatus =
  "ready" | "busy" | "changed" | "invalid";
export function nativeDatabaseArchiveRequest(
  value: unknown
): NativeDatabaseArchiveRequest {
  const v = value as NativeDatabaseArchiveRequest;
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
    throw Error("原生数据库归档请求无效");
  return structuredClone(v);
}

/** Reserved bounded completion capacity is shared by native archive owners. */
export function isNativeArchiveControl(method: string, params: unknown) {
  return (
    ["context.knowledge.archive", "context.recall.archive"].includes(method) &&
    !!params &&
    typeof params === "object" &&
    ["end", "recover"].includes((params as { action?: string }).action ?? "")
  );
}
