// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatMessageNode } from "../../shared/chat/types/message";
import type { SessionDocument } from "../../shared/runtime/sessions";
import {
  normalizeMessageNodeContent,
  sessionContent,
  visitSessionMessageNodes,
} from "../../shared/chat/content";
import { getSessionMessageSummary } from "../../shared/chat/session-message-count";
import { isAgentId } from "../../shared/agents/identity";
import { stableJson } from "../../shared/runtime/json";
import { createHash } from "node:crypto";
import type { JsonValue } from "../../shared/runtime/tools";
import { assertJson } from "../tools/types";
export class SessionRepositoryError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "SessionRepositoryError";
  }
}
export function fail(code: string, message: string): never {
  throw new SessionRepositoryError(code, message);
}
export function identity(value: unknown): asserts value is string {
  if (!isAgentId(value)) fail("INVALID_SESSION_ID", "会话标识无效");
}
export const fingerprint = (value: unknown) =>
  createHash("sha256")
    .update(stableJson(value as JsonValue))
    .digest("hex");

export const SESSION_METADATA_FIELDS = [
  "name",
  "updatedAt",
  "displayAgentId",
  "isFavorite",
  "favoriteFolderId",
] as const;
export function sessionMetadata(document: Partial<SessionDocument>) {
  return Object.fromEntries(
    SESSION_METADATA_FIELDS.filter((key) => document[key] !== undefined).map(
      (key) => [key, document[key]]
    )
  );
}
export function sessionBodyHash(document: SessionDocument) {
  const body = { ...document };
  delete body.contextTrajectory;
  for (const key of SESSION_METADATA_FIELDS)
    delete (body as unknown as Record<string, unknown>)[key];
  return fingerprint(body);
}
export function sessionFingerprint(
  document: SessionDocument,
  bodyHash = sessionBodyHash(document)
) {
  return fingerprint({ bodyHash, metadata: sessionMetadata(document) });
}
/** index_json owns editable metadata; old payload copies stay readable across lazy migration. */
export function documentFromRow(
  row: Record<string, string | number | null>
): SessionDocument {
  const document = JSON.parse(String(row.document_json)) as SessionDocument;
  if (row.index_json) {
    const index = JSON.parse(String(row.index_json));
    for (const key of SESSION_METADATA_FIELDS) {
      if (index[key] === undefined)
        delete (document as unknown as Record<string, unknown>)[key];
      else (document as unknown as Record<string, unknown>)[key] = index[key];
    }
  }
  return document;
}
/** Reading position is a client projection. Accepted content contains the whole tree. */
export function normalizeDocument(
  input: SessionDocument,
  repairLegacy = false
): SessionDocument {
  assertJson(input);
  if (
    !input ||
    typeof input !== "object" ||
    !input.nodes ||
    Array.isArray(input.nodes) ||
    typeof input.nodes !== "object"
  )
    fail("INVALID_SESSION", "会话详情不完整，请检查会话文件");
  if (
    input.history !== undefined &&
    (!Array.isArray(input.history) ||
      input.history.some(
        (entry) =>
          !entry ||
          typeof entry !== "object" ||
          (entry.isSnapshot
            ? !entry.snapshot || typeof entry.snapshot !== "object"
            : !Array.isArray(entry.deltas))
      ))
  )
    fail("INVALID_SESSION_HISTORY", "会话撤销记录无效，请检查会话文件");
  for (const node of Object.values(input.nodes))
    if (
      !node ||
      typeof node !== "object" ||
      typeof node.id !== "string" ||
      (typeof node.timestamp !== "undefined" &&
        typeof node.timestamp !== "string")
    )
      fail("INVALID_SESSION_TREE", "消息树节点无效，请检查会话文件");
  // Canonicalization operates on a structurally valid tree/history envelope.
  let session: SessionDocument;
  try {
    session = sessionContent(input);
  } catch {
    fail("INVALID_SESSION_HISTORY", "会话撤销记录无效，请检查会话文件");
  }
  try {
    visitSessionMessageNodes(session, normalizeMessageNodeContent);
  } catch {
    fail(
      "INVALID_SESSION_CONTENT",
      "会话中有无法读取的消息内容，请检查正文和内容块标识"
    );
  }
  identity(session.id);
  if (
    typeof session.name !== "string" ||
    typeof session.createdAt !== "string" ||
    typeof session.updatedAt !== "string" ||
    !session.nodes ||
    typeof session.nodes !== "object" ||
    Array.isArray(session.nodes) ||
    typeof session.rootNodeId !== "string" ||
    !Object.prototype.hasOwnProperty.call(session.nodes, session.rootNodeId) ||
    (session.isFavorite !== undefined &&
      typeof session.isFavorite !== "boolean") ||
    (session.favoriteFolderId != null &&
      typeof session.favoriteFolderId !== "string") ||
    (session.displayAgentId != null &&
      typeof session.displayAgentId !== "string")
  )
    fail("INVALID_SESSION", "会话详情不完整，请保留当前内容并重新加载");
  delete session.repositoryRevision;
  delete (session as unknown as Record<string, unknown>)._persistence;
  delete (session as unknown as Record<string, unknown>)._repositoryRevision;
  delete (session as unknown as Record<string, unknown>).messageCount;
  session.history ??= [];
  session.historyIndex ??= -1;
  const nodes = session.nodes;
  for (const [id, node] of Object.entries(nodes)) {
    if (
      !node ||
      node.id !== id ||
      typeof node.role !== "string" ||
      !Array.isArray(node.childrenIds)
    )
      fail("INVALID_SESSION_TREE", "消息树节点无效，请检查会话文件");
    delete node.lastSelectedChildId;
    if (node.metadata?.vcpResponse?.kind === "tool") node.role = "tool";
  }
  if (repairLegacy) {
    // Rebuild redundant child links without dropping orphaned legacy messages.
    for (const node of Object.values(nodes)) node.childrenIds = [];
    nodes[session.rootNodeId].parentId = null;
    for (const node of Object.values(nodes)) {
      if (node.id === session.rootNodeId) continue;
      const seen = new Set([node.id]);
      let parent = node.parentId;
      while (
        parent &&
        Object.prototype.hasOwnProperty.call(nodes, parent) &&
        !seen.has(parent)
      ) {
        seen.add(parent);
        parent = nodes[parent].parentId;
      }
      if (
        !node.parentId ||
        !Object.prototype.hasOwnProperty.call(nodes, node.parentId) ||
        (parent && seen.has(parent))
      )
        node.parentId = session.rootNodeId;
      nodes[node.parentId!].childrenIds.push(node.id);
    }
  }
  const visited = new Set<string>(),
    pending = [session.rootNodeId];
  if (nodes[session.rootNodeId].parentId !== null)
    fail("INVALID_SESSION_TREE", "会话根节点无效");
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id))
      fail("INVALID_SESSION_TREE", "消息树包含循环或重复关系");
    visited.add(id);
    const node = nodes[id];
    for (const child of node.childrenIds) {
      if (
        typeof child !== "string" ||
        !Object.prototype.hasOwnProperty.call(nodes, child) ||
        nodes[child].parentId !== id
      )
        fail("INVALID_SESSION_TREE", "消息树的父子关系不一致");
      pending.push(child);
    }
  }
  if (visited.size !== Object.keys(nodes).length)
    fail("INVALID_SESSION_TREE", "消息树包含未连接的节点");
  return session;
}
export function sessionIndex(session: SessionDocument, revision: number) {
  return {
    id: session.id,
    name: session.name,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    ...getSessionMessageSummary(session.nodes, session.rootNodeId),
    ...(session.displayAgentId === undefined
      ? {}
      : { displayAgentId: session.displayAgentId }),
    ...(session.isFavorite === undefined
      ? {}
      : { isFavorite: session.isFavorite }),
    ...(session.favoriteFolderId === undefined
      ? {}
      : { favoriteFolderId: session.favoriteFolderId }),
    repositoryRevision: revision,
  };
}

/** Public edits may retain an existing receipt on the same node, never mint or move one. */
export function retainImageAuthors(
  node: Pick<ChatMessageNode, "localMedia">,
  accepted?: ChatMessageNode
) {
  if (!Array.isArray(node.localMedia)) return;
  for (const media of node.localMedia) {
    if (!media || typeof media !== "object") continue;
    const original = accepted?.localMedia?.find(
      (item) =>
        item.id === media.id &&
        item.assetPath === media.assetPath &&
        item.type === media.type &&
        item.agentImageResult === media.agentImageResult
    );
    if (original?.generatedByAgentId)
      media.generatedByAgentId = original.generatedByAgentId;
    else delete media.generatedByAgentId;
  }
}

/** Accept only the portable summary fields; the ordinary editor never owns these records. */
export function normalizePortableDocument(
  input: SessionDocument,
  repairLegacy = false
): SessionDocument {
  const document = normalizeDocument(input, repairLegacy);
  visitSessionMessageNodes(document, retainImageAuthors);
  if (input.contextTrajectory === undefined) return document;
  const rows = input.contextTrajectory;
  if (!Array.isArray(rows)) fail("INVALID_SESSION", "会话轨迹格式无效");
  document.contextTrajectory = rows.map((r) => {
    if (
      !r ||
      ![r.attemptId, r.requestId, r.model, r.summary].every(
        (v) => typeof v === "string"
      ) ||
      !Array.isArray(r.assistantNodeIds) ||
      !r.assistantNodeIds.every((v) => typeof v === "string") ||
      !Number.isFinite(r.startedAt) ||
      !Number.isSafeInteger(r.attemptIndex) ||
      r.attemptIndex < 1 ||
      !["completed", "aborted", "error"].includes(r.status) ||
      [r.triggerNodeId, r.baselineId].some(
        (v) => v !== undefined && typeof v !== "string"
      )
    )
      fail("INVALID_SESSION", "会话轨迹记录无效");
    const {
      attemptId,
      requestId,
      model,
      summary,
      assistantNodeIds,
      startedAt,
      attemptIndex,
      status,
      triggerNodeId,
      baselineId,
    } = r;
    return {
      attemptId,
      requestId,
      model,
      summary,
      assistantNodeIds,
      startedAt,
      attemptIndex,
      status,
      ...(triggerNodeId ? { triggerNodeId } : {}),
      ...(baselineId ? { baselineId } : {}),
    };
  });
  return document;
}
