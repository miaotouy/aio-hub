// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { projectMessageText, type MessagePart } from "@aiohub/llm-core";
import type { ChatMessageNode } from "./types/message";
import type { SessionDocument } from "../runtime/sessions";
export type { MessagePart } from "@aiohub/llm-core";

export function textMessageParts(text: string, id = "text"): MessagePart[] {
  return text ? [{ id, type: "text", text }] : [];
}

/** The legacy order matches the previous reasoning-above-body display. */
export function legacyMessageParts(
  content: string,
  reasoning = ""
): MessagePart[] {
  return [
    ...(reasoning
      ? [
          {
            id: "legacy-reasoning",
            type: "reasoning" as const,
            text: reasoning,
          },
        ]
      : []),
    ...textMessageParts(content, "legacy-text"),
  ];
}

export function isMessageParts(value: unknown): value is MessagePart[] {
  if (!Array.isArray(value)) return false;
  const ids = new Set<string>();
  for (const part of value) {
    if (
      !part ||
      typeof part !== "object" ||
      Array.isArray(part) ||
      (part.type !== "text" && part.type !== "reasoning") ||
      typeof part.id !== "string" ||
      !part.id.trim() ||
      ids.has(part.id) ||
      typeof part.text !== "string"
    )
      return false;
    ids.add(part.id);
  }
  return true;
}

/** Accept legacy strings and validate array identity before an import is saved. */
export function normalizeMessageParts(
  content: unknown,
  legacyReasoning?: unknown
): MessagePart[] {
  if (
    typeof content === "string" &&
    (legacyReasoning === undefined || typeof legacyReasoning === "string")
  ) {
    return legacyMessageParts(content, legacyReasoning);
  }
  if (isMessageParts(content)) return content;
  throw new TypeError("消息内容无效，请检查文本和内容块标识");
}

type MessageTextSource = {
  content: string | readonly MessagePart[];
  metadata?: unknown;
};

export function getMessageText(message: MessageTextSource): string {
  return typeof message.content === "string"
    ? message.content
    : projectMessageText(message.content, "text");
}

export function getMessageReasoning(message: MessageTextSource): string {
  if (typeof message.content !== "string")
    return projectMessageText(message.content, "reasoning");
  const legacy = legacyReasoningValue(message.metadata);
  return typeof legacy === "string" ? legacy : "";
}

/** A readable export labels thinking in place; adjacent body pieces concatenate verbatim. */
export function getReadableMessageContent(
  message: MessageTextSource,
  includeReasoning = true
): string {
  if (!includeReasoning) return getMessageText(message);
  const parts =
    typeof message.content === "string"
      ? legacyMessageParts(message.content, getMessageReasoning(message))
      : message.content;
  return parts
    .map((part) =>
      part.type === "reasoning" && part.text
        ? `\n\n**思考**\n\n${part.text}\n\n**正文**\n\n`
        : part.text
    )
    .join("");
}

function legacyReasoningValue(metadata: unknown): unknown {
  return metadata && typeof metadata === "object"
    ? (metadata as Record<string, unknown>).reasoningContent
    : undefined;
}

/** Raw JSON enters here before it becomes a typed node. */
export function normalizeMessageNodeContent(node: ChatMessageNode): void {
  node.content = normalizeMessageParts(
    node.content,
    legacyReasoningValue(node.metadata)
  );
  if (node.metadata)
    delete (node.metadata as Record<string, unknown>).reasoningContent;
}

/** Append text to a continuing block, or start a new block after a type change. */
export function appendMessageText(
  parts: readonly MessagePart[],
  type: MessagePart["type"],
  delta: string
): MessagePart[] {
  if (!delta) return parts.slice();
  const last = parts[parts.length - 1];
  if (last?.type === type)
    return [...parts.slice(0, -1), { ...last, text: last.text + delta }];
  return [...parts, { id: crypto.randomUUID(), type, text: delta }];
}

export interface MessageTextEdit {
  start: number;
  end: number;
  text: string;
}

/** Apply edits expressed in a single projection. Offsets use JS string units. */
export function applyMessageTextEdits(
  parts: readonly MessagePart[],
  type: MessagePart["type"],
  edits: readonly MessageTextEdit[]
): MessagePart[] {
  const result = parts.slice();
  const spans: Array<{ index: number; start: number; end: number }> = [];
  let length = 0;
  for (const [index, part] of parts.entries()) {
    if (part.type !== type) continue;
    spans.push({ index, start: length, end: length + part.text.length });
    length += part.text.length;
  }
  if (!spans.length) {
    const inserted = edits.map((edit) => edit.text).join("");
    if (inserted)
      result.push({ id: crypto.randomUUID(), type, text: inserted });
    return result;
  }
  const projected = projectMessageText(parts, type);
  // Edits are non-overlapping and refer to the original text. Applying them
  // from right to left keeps earlier offsets valid, including within one block.
  for (let i = edits.length - 1; i >= 0; i--) {
    const { start, end, text } = edits[i];
    if (text === projected.slice(start, end)) continue;
    const owner =
      spans.find((span) => span.end > start) ?? spans[spans.length - 1];
    for (const span of spans) {
      if (span !== owner && (span.end <= start || span.start >= end)) continue;
      const part = result[span.index];
      const from = Math.min(span.end, Math.max(start, span.start)) - span.start;
      const to = Math.max(span.start, Math.min(end, span.end)) - span.start;
      const next =
        part.text.slice(0, from) +
        (span === owner ? text : "") +
        part.text.slice(to);
      if (next !== part.text) result[span.index] = { ...part, text: next };
    }
  }
  return result;
}

/** Whole-text operations retain the unchanged prefix/suffix in their original parts. */
export function replaceMessageText(
  parts: readonly MessagePart[],
  type: MessagePart["type"],
  text: string
): MessagePart[] {
  return applyMessageTextEdits(
    parts,
    type,
    describeTextReplacement(projectMessageText(parts, type), text)
  );
}

/** An opaque replacement preserves the unchanged prefix and suffix. */
export function describeTextReplacement(
  current: string,
  text: string
): MessageTextEdit[] {
  if (current === text) return [];
  let start = 0;
  while (
    start < current.length &&
    start < text.length &&
    current[start] === text[start]
  )
    start++;
  let end = current.length;
  let nextEnd = text.length;
  while (
    end > start &&
    nextEnd > start &&
    current[end - 1] === text[nextEnd - 1]
  ) {
    end--;
    nextEnd--;
  }
  return [{ start, end, text: text.slice(start, nextEnd) }];
}

export const NODE_TOKEN_CACHE_FIELDS = [
  "contentTokens",
  "tokenCount",
  "tokenCountEstimated",
  "lastCalcHash",
] as const;
export function clearNodeTokenCache(node: ChatMessageNode): void {
  for (const field of NODE_TOKEN_CACHE_FIELDS)
    if (node.metadata) delete node.metadata[field];
}
export function canonicalizeMessageRole(node: ChatMessageNode): void {
  if (node.metadata?.vcpResponse?.kind === "tool") node.role = "tool";
}
/** Visit the live tree and every node copy that undo/redo can restore. */
export function visitSessionMessageNodes(
  session: Pick<SessionDocument, "nodes"> &
    Partial<Pick<SessionDocument, "history">>,
  visit: (node: ChatMessageNode) => void
): void {
  for (const entry of session.history ?? []) {
    if (entry.isSnapshot) {
      for (const node of Object.values(entry.snapshot ?? {})) visit(node);
      continue;
    }
    for (const delta of entry.deltas) {
      if (delta.type === "create") visit(delta.payload.node);
      if (delta.type === "delete") visit(delta.payload.deletedNode);
      if (delta.type === "update") {
        visit(delta.payload.previousNodeState);
        visit(delta.payload.finalNodeState);
      }
    }
  }
  for (const node of Object.values(session.nodes ?? {})) visit(node);
}

/** Strip client reading position and transport metadata from authoritative content. */
export function sessionContent(value: SessionDocument): SessionDocument {
  return normalizeSessionContent(structuredClone(value));
}

/** Normalize a caller-owned snapshot; live editor objects must be copied first. */
export function normalizeSessionContent(
  session: SessionDocument
): SessionDocument {
  // Capture history has its own writer and never participates in editing baselines.
  delete session.contextTrajectory;
  delete session.subAgent;
  delete session.lastUserMessageAt;
  delete session.repositoryRevision;
  delete (session as unknown as Record<string, unknown>)._persistence;
  delete (session as unknown as Record<string, unknown>)._repositoryRevision;
  delete (session as unknown as Record<string, unknown>).messageCount;
  session.activeLeafId = session.rootNodeId;
  session.history ??= [];
  session.historyIndex ??= -1;
  let historyIndex = -1;
  session.history = session.history.filter((entry, index) => {
    if (entry.actionTag === "ACTIVE_NODE_SWITCH") return false;
    if (index <= session.historyIndex) historyIndex++;
    if (!entry.isSnapshot)
      entry.deltas = entry.deltas.filter(
        (delta) => delta.type !== "active_leaf_change"
      );
    return true;
  });
  session.historyIndex = historyIndex;
  visitSessionMessageNodes(session, (node) => {
    delete node.lastSelectedChildId;
    canonicalizeMessageRole(node);
  });
  const latest = Object.values(session.nodes ?? {})
    .filter((node) => node.role === "assistant" && node.metadata?.agentId)
    .sort(
      (a, b) =>
        (Date.parse(b.timestamp ?? "") || 0) -
          (Date.parse(a.timestamp ?? "") || 0) || b.id.localeCompare(a.id)
    )[0];
  if (latest?.metadata?.agentId)
    session.displayAgentId = latest.metadata.agentId;
  return session;
}

/** Portable backups carry content and reading state; repository baselines stay local. */
export function portableSessionPart<T extends object>(value: T): T {
  const copy = { ...value } as T & {
    repositoryRevision?: unknown;
    _repositoryRevision?: unknown;
    _persistence?: unknown;
  };
  delete copy.repositoryRevision;
  delete copy._repositoryRevision;
  delete copy._persistence;
  return copy;
}
