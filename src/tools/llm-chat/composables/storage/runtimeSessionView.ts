// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { MessagePart } from "@aiohub/llm-core";
import { toRaw } from "vue";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "@/shared/chat/session";
import type { SessionDocument } from "@/shared/runtime/sessions";
import { sessionContent } from "@/shared/chat/content";
interface Overlay {
  content: MessagePart[];
  shown: MessagePart[];
}
const overlays = new WeakMap<ChatSessionDetail, Map<string, Overlay>>();
/** Streaming output is a read projection. Only explicit edits belong in content commands. */
export function runtimeDraft(
  index: ChatSessionIndex,
  detail: ChatSessionDetail
): SessionDocument {
  const value = JSON.parse(
    JSON.stringify({ ...index, ...detail })
  ) as SessionDocument;
  for (const [id, overlay] of overlays.get(toRaw(detail)) ?? []) {
    const node = value.nodes[id];
    if (!node) continue;
    if (JSON.stringify(node.content) === JSON.stringify(overlay.shown))
      node.content = overlay.content;
  }
  return sessionContent(value);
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
  const shown = parts.map((part) => ({ ...part }));
  entries.set(id, { content: previous?.content ?? toRaw(node.content), shown });
  overlays.set(toRaw(detail), entries);
  node.content = shown;
  return true;
}
/** Preserve draft/node identity and this window's branch; canonical content comes from Bun. */
export function applyRuntimeDetail(
  detail: ChatSessionDetail,
  incoming: ChatSessionDetail,
  preserveReading = true,
  followTail = false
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
  for (const id of Object.keys(nodes))
    if (!incoming.nodes[id]) delete nodes[id];
  for (const [id, next] of Object.entries(incoming.nodes)) {
    const previous = nodes[id];
    if (!previous) {
      nodes[id] = next;
      continue;
    }
    const selected = previous.lastSelectedChildId;
    // Sync subscribers can read required fields during each reactive assignment.
    for (const key of Object.keys(previous))
      if (!Object.prototype.hasOwnProperty.call(next, key))
        delete (previous as unknown as Record<string, unknown>)[key];
    Object.assign(previous, next);
    if (preserveReading && selected && previous.childrenIds.includes(selected))
      previous.lastSelectedChildId = selected;
  }
  for (const key of Object.keys(detail))
    if (!Object.prototype.hasOwnProperty.call(incoming, key))
      delete (detail as unknown as Record<string, unknown>)[key];
  Object.assign(detail, incoming, {
    nodes,
    activeLeafId: nodes[leaf] ? leaf : incoming.rootNodeId,
  });
  overlays.delete(toRaw(detail));
}
