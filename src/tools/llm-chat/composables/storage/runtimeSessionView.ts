// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { MessagePart } from "@aiohub/llm-core";
import { toRaw } from "vue";
import { isEqual } from "lodash-es";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "@/shared/chat/session";
import {
  expandSessionChanges,
  type SessionChanges,
  type SessionDocument,
} from "@/shared/runtime/sessions";
import { normalizeSessionContent } from "@/shared/chat/content";
import type { ChatMessageNode } from "@/shared/chat/types/message";
// A save receipt alone cannot seed a delta: Bun can normalize content on save.
// Loaded details may be rewrapped by the store, but retain their node map.
const readBases = new WeakMap<
  ChatSessionDetail["nodes"],
  { revision: number; hash: string }
>();
export function sessionReadBase(detail: ChatSessionDetail) {
  const base = readBases.get(toRaw(detail.nodes));
  return base && base.revision === detail.repositoryRevision
    ? base.hash
    : undefined;
}
export function rememberReadBase(detail: ChatSessionDetail, hash?: string) {
  if (hash && detail.repositoryRevision)
    readBases.set(toRaw(detail.nodes), {
      revision: detail.repositoryRevision,
      hash,
    });
  else readBases.delete(toRaw(detail.nodes));
}
interface Overlay {
  content: MessagePart[];
  shown: MessagePart[];
}
const overlays = new WeakMap<ChatSessionDetail, Map<string, Overlay>>();
const metadataOverlays = new WeakMap<
  ChatSessionDetail,
  Map<
    string,
    {
      original: ChatMessageNode["metadata"];
      shown: ChatMessageNode["metadata"];
    }
  >
>();
// Session drafts are JSON data, but a single preview can contain megabytes of
// immutable strings, repeated in undo history. Copy containers without encoding
// those strings into a temporary JSON document on the window thread.
export function copySessionData<T>(input: T): T {
  const value = toRaw(input);
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) return null as T;
    return value;
  }
  if (Array.isArray(value))
    return Array.from(value, (item) => copySessionData(item ?? null)) as T;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    return JSON.parse(JSON.stringify(value));
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue;
    if (key === "__proto__") return JSON.parse(JSON.stringify(value));
    result[key] = copySessionData(item);
  }
  return result as T;
}

/** Streaming output is a read projection. Only explicit edits belong in content commands. */
export function runtimeDraft(
  index: ChatSessionIndex,
  detail: ChatSessionDetail
): SessionDocument {
  const value = copySessionData({
    ...toRaw(index),
    ...toRaw(detail),
    // These are stored independently and omitted from editing baselines.
    contextTrajectory: undefined,
    subAgent: undefined,
  }) as SessionDocument;
  for (const [id, overlay] of overlays.get(toRaw(detail)) ?? []) {
    const node = value.nodes[id];
    if (!node) continue;
    if (JSON.stringify(node.content) === JSON.stringify(overlay.shown))
      node.content = overlay.content.map((part) => ({ ...part }));
  }
  for (const [id, overlay] of metadataOverlays.get(toRaw(detail)) ?? []) {
    const node = value.nodes[id];
    if (!node || !isEqual(toRaw(detail.nodes[id]?.metadata), overlay.shown))
      continue;
    if (overlay.original === undefined) delete node.metadata;
    else node.metadata = copySessionData(overlay.original);
  }
  return normalizeSessionContent(value);
}
/** Live usage is a read projection, just like streaming text. */
export function projectRuntimeMetadata(
  detail: ChatSessionDetail,
  id: string,
  metadata: ChatMessageNode["metadata"]
): boolean {
  const node = detail.nodes[id];
  if (!node) return false;
  const entries = metadataOverlays.get(toRaw(detail)) ?? new Map();
  const previous = entries.get(id);
  if (previous && !isEqual(toRaw(node.metadata), previous.shown)) return false;
  if (isEqual(toRaw(node.metadata), metadata)) return false;
  entries.set(id, {
    original: previous ? previous.original : toRaw(node.metadata),
    shown: metadata && { ...metadata },
  });
  metadataOverlays.set(toRaw(detail), entries);
  node.metadata = metadata;
  return true;
}
export function projectRuntimeStream(
  detail: ChatSessionDetail,
  id: string,
  parts: MessagePart[]
): boolean {
  const node = detail.nodes[id];
  if (!node || !["waiting", "generating", "queued"].includes(node.status))
    return false;
  const entries = overlays.get(toRaw(detail)) ?? new Map<string, Overlay>();
  const previous = entries.get(id);
  if (previous && toRaw(node.content) !== previous.shown) return false;
  if (previous && isEqual(previous.shown, parts)) return false;
  const shown = parts.map((part) => ({ ...part }));
  entries.set(id, { content: previous?.content ?? toRaw(node.content), shown });
  overlays.set(toRaw(detail), entries);
  node.content = shown;
  return true;
}
/** A detached reader has no editor. Reuse untouched nodes and history by reference.
 * Only new undo anchors need a private, projection-free copy of the entire tree. */
export function applyDetachedChanges(
  detail: ChatSessionDetail,
  update: SessionChanges
) {
  const raw = toRaw(detail);
  const before = update.history.some((item) => "tree" in item)
    ? runtimeDraft(update.index, detail)
    : raw;
  const next = expandSessionChanges(before, update);
  applyRuntimeDetail(detail, next.detail, true, false, update);
}

/** Preserve draft/node identity and this window's branch; canonical content comes from Bun. */
export function applyRuntimeDetail(
  detail: ChatSessionDetail,
  incoming: ChatSessionDetail,
  preserveReading = true,
  followTail = false,
  changes?: SessionChanges
): void {
  let leaf = preserveReading ? detail.activeLeafId : incoming.activeLeafId;
  if (
    preserveReading &&
    followTail &&
    detail.nodes[leaf]?.childrenIds.length === 0
  ) {
    let ancestor: string | null = incoming.activeLeafId;
    while (ancestor && ancestor !== leaf)
      ancestor = incoming.nodes[ancestor]?.parentId ?? null;
    if (ancestor === leaf) leaf = incoming.activeLeafId;
  }
  const nodes = detail.nodes;
  for (const id of changes?.removed ?? Object.keys(nodes))
    if (!incoming.nodes[id]) delete nodes[id];
  for (const [id, next] of Object.entries(changes?.changed ?? incoming.nodes)) {
    const previous = nodes[id];
    if (!previous) {
      nodes[id] = next;
      continue;
    }
    const selected = previous.lastSelectedChildId;
    const keepSelection =
      preserveReading && !!selected && next.childrenIds.includes(selected);
    // Sync subscribers can read required fields during each reactive assignment.
    for (const key of Object.keys(previous))
      if (
        !Object.prototype.hasOwnProperty.call(next, key) &&
        !(key === "lastSelectedChildId" && keepSelection)
      )
        delete (previous as unknown as Record<string, unknown>)[key];
    const fields = previous as unknown as Record<string, unknown>;
    const raw = toRaw(fields);
    for (const [key, value] of Object.entries(next)) {
      if (key === "lastSelectedChildId" && keepSelection) continue;
      // Backend snapshots deserialize the whole tree. Keep equal nested values
      // so historical bodies and height watchers remain asleep at checkpoints.
      if (!isEqual(toRaw(raw[key]), value)) fields[key] = value;
    }
  }
  for (const key of Object.keys(detail))
    if (!Object.prototype.hasOwnProperty.call(incoming, key))
      delete (detail as unknown as Record<string, unknown>)[key];
  const nextDetail = {
    ...incoming,
    nodes,
    activeLeafId: nodes[leaf] ? leaf : incoming.rootNodeId,
  };
  const fields = detail as unknown as Record<string, unknown>;
  const raw = toRaw(fields);
  for (const [key, value] of Object.entries(nextDetail))
    if (!isEqual(toRaw(raw[key]), toRaw(value))) fields[key] = value;
  if (changes) {
    // Untouched streaming siblings retain their original committed values.
    for (const id of [...changes.removed, ...Object.keys(changes.changed)]) {
      overlays.get(toRaw(detail))?.delete(id);
      metadataOverlays.get(toRaw(detail))?.delete(id);
    }
  } else {
    overlays.delete(toRaw(detail));
    metadataOverlays.delete(toRaw(detail));
  }
}
