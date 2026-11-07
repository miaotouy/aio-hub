// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { KnowledgeSearchRequest } from "../../tools/knowledge-base/types";
export type ContextKnowledgeRequest =
  | {
      command: "knowledge_list_chunks";
      args: { libraryId: string; documentId?: string | null };
    }
  | { command: "knowledge_search"; args: { request: KnowledgeSearchRequest } };
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max = 4096): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max;
const keys = (o: Record<string, unknown>, allowed: string[]) =>
  Object.keys(o).every((k) => allowed.includes(k));
export function contextKnowledgeRequest(
  value: unknown
): ContextKnowledgeRequest {
  const invalid = (): never => {
    throw new Error("知识库读取请求无效");
  };
  if (
    !object(value) ||
    !keys(value, ["command", "args"]) ||
    !object(value.args)
  )
    return invalid();
  const { command, args } = value;
  if (command === "knowledge_list_chunks") {
    if (
      !keys(args, ["libraryId", "documentId"]) ||
      !text(args.libraryId, 256) ||
      (args.documentId != null && !text(args.documentId, 256))
    )
      return invalid();
  } else if (command === "knowledge_search") {
    const r = args.request;
    if (
      !keys(args, ["request"]) ||
      !object(r) ||
      !keys(r, [
        "query",
        "libraryIds",
        "strategy",
        "limit",
        "minScore",
        "queryVector",
        "spaceId",
      ]) ||
      !text(r.query, 1000000) ||
      !Array.isArray(r.libraryIds) ||
      !r.libraryIds.length ||
      r.libraryIds.length > 256 ||
      !r.libraryIds.every((id) => text(id, 256)) ||
      !["auto", "keyword", "semantic", "hybrid"].includes(String(r.strategy)) ||
      !Number.isSafeInteger(r.limit) ||
      Number(r.limit) < 1 ||
      Number(r.limit) > 100 ||
      typeof r.minScore !== "number" ||
      !Number.isFinite(r.minScore) ||
      (r.spaceId != null && !text(r.spaceId)) ||
      (r.queryVector != null &&
        (!Array.isArray(r.queryVector) ||
          !r.queryVector.length ||
          r.queryVector.length > 65536 ||
          !r.queryVector.every(
            (n) => typeof n === "number" && Number.isFinite(n)
          )))
    )
      return invalid();
  } else return invalid();
  return value as unknown as ContextKnowledgeRequest;
}
export type ContextKnowledgePort = <T>(
  request: ContextKnowledgeRequest,
  signal?: AbortSignal
) => Promise<T>;
