// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatMessageNode } from "./types/message";
import { customAlphabet } from "nanoid";

export interface SessionMention {
  sessionId: string;
  label: string;
  /** An explicit draft choice. On submission the workspace resolves follow mode too. */
  pinnedLeafId?: string;
  /** Saved endpoint on a user message. */
  leafId?: string;
}
export type SessionMentions = Record<string, SessionMention>;

const randomKey = customAlphabet("abcdefghijkmnpqrstuvwxyz23456789", 6);

export function newMentionKey(used: SessionMentions) {
  let key: string;
  do key = randomKey();
  while (Object.hasOwn(used, key));
  return key;
}

export function mentionLabel(label: string) {
  return (
    label
      .replace(/[\r\n]+/gu, " ")
      .replaceAll("【", "［")
      .replaceAll("】", "］")
      .replaceAll("·", "•")
      .replaceAll("{", "｛")
      .replaceAll("}", "｝")
      .trim() || "新对话"
  );
}

export function mentionMarker(key: string, label: string) {
  return "【@" + mentionLabel(label) + "·" + key + "】";
}

export function mentionRanges(text: string, bindings?: SessionMentions) {
  const ranges: Array<{
    from: number;
    to: number;
    key: string;
    label: string;
    sessionId: string;
  }> = [];
  if (!bindings || !text.includes("【@")) return ranges;
  for (const match of text.matchAll(
    /【@([^【】·\r\n]+)·([a-z0-9_-]{1,32})】/gu
  )) {
    const [, label, key] = match;
    if (key === "current" || !Object.hasOwn(bindings, key)) continue;
    const entry = bindings[key];
    if (
      !entry ||
      typeof entry.sessionId !== "string" ||
      !entry.sessionId ||
      typeof entry.label !== "string" ||
      mentionLabel(entry.label) !== label
    )
      continue;
    ranges.push({
      from: match.index,
      to: match.index + match[0].length,
      key,
      label,
      sessionId: entry.sessionId,
    });
  }
  return ranges;
}

export function activeSessionMentions(
  text: string,
  bindings?: SessionMentions
): SessionMentions {
  return Object.fromEntries(
    mentionRanges(text, bindings).map(({ key }) => [key, bindings![key]])
  );
}

export function displayMentionText(text: string, bindings?: SessionMentions) {
  let result = "",
    start = 0;
  for (const { from, to, label } of mentionRanges(text, bindings)) {
    result += text.slice(start, from) + "@" + label;
    start = to;
  }
  return result + text.slice(start);
}

/** A reply can echo its input markers. Resolve them for presentation only. */
export function messageMentionBindings(
  message: ChatMessageNode,
  nodes?: Record<string, ChatMessageNode>
): SessionMentions | undefined {
  if (message.role !== "assistant" || !nodes)
    return message.metadata?.sessionMentions;
  let node: ChatMessageNode | undefined = message;
  while (node?.parentId && node.role !== "user") node = nodes[node.parentId];
  if (node?.role !== "user") return;
  const batch = node.metadata?.inputNodeIds;
  if (!batch?.length) return node.metadata?.sessionMentions;
  const result: SessionMentions = {};
  for (const id of batch)
    Object.assign(result, nodes[id]?.metadata?.sessionMentions);
  return result;
}

/** A historical key always denotes the same source and endpoint, even after a branch edit. */
export function assignMentionKeys(
  bindings: SessionMentions,
  nodes: ChatMessageNode[]
) {
  const saved: SessionMentions = {};
  const used: SessionMentions = {};
  for (const node of nodes)
    if (node.role === "user" && node.metadata?.sessionMentions)
      Object.assign(used, node.metadata.sessionMentions);
  const keys = new Map<string, string>();
  for (const [key, entry] of Object.entries(bindings)) {
    const { label, leafId } = entry;
    const prior = used[key];
    const id =
      prior && (prior.sessionId !== entry.sessionId || prior.leafId !== leafId)
        ? (Object.keys(used).find(
            (candidate) =>
              !Object.hasOwn(bindings, candidate) &&
              used[candidate].sessionId === entry.sessionId &&
              used[candidate].leafId === leafId
          ) ?? newMentionKey({ ...bindings, ...used }))
        : key;
    saved[id] = used[id] = { sessionId: entry.sessionId, label, leafId };
    keys.set(key, id);
  }
  function rewrite(text: string) {
    for (const { from, to, key, label } of mentionRanges(
      text,
      bindings
    ).reverse())
      if (keys.get(key) !== key)
        text =
          text.slice(0, from) +
          mentionMarker(keys.get(key)!, label) +
          text.slice(to);
    return text;
  }
  return { bindings: saved, rewrite };
}

/** Keep portable backups intact while formatting user and echoed assistant references. */
export function withMentionTitles(
  node: ChatMessageNode,
  nodes: Record<string, ChatMessageNode>
): ChatMessageNode {
  if (
    !node.content.some(
      (part) => part.type === "text" && part.text.includes("【@")
    )
  )
    return node;
  const bindings = messageMentionBindings(node, nodes);
  if (!bindings) return node;
  return {
    ...node,
    content: node.content.map((part) =>
      part.type === "text"
        ? { ...part, text: displayMentionText(part.text, bindings) }
        : part
    ),
  };
}
