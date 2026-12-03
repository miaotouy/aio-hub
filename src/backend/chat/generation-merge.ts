// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { isDeepStrictEqual as equal } from "node:util";
import type { ChatMessageNode } from "../../shared/chat/types/message";
import type { SessionDocument } from "../../shared/runtime/sessions";
import { fail, normalizeDocument } from "./document";
import { compressionSourceVersion } from "./execution/summary-material";
export function replayState(node: ChatMessageNode) {
  return {
    artifacts: node.metadata?.reasoningArtifacts ?? null,
    status: node.metadata?.reasoningStateStatus ?? null,
  };
}
export function ownedGenerationOutput(node: ChatMessageNode) {
  return structuredClone({ content: node.content, replay: replayState(node) });
}
export type GenerationOwnedOutput = ReturnType<typeof ownedGenerationOutput>;
export function matchesGenerationOutput(
  node: ChatMessageNode | undefined,
  output: GenerationOwnedOutput
): boolean {
  return (
    !!node &&
    equal(node.content, output.content) &&
    equal(replayState(node), output.replay)
  );
}
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const field = (value: Record<string, unknown>, key: string) =>
  Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined;
const conflict = () =>
  fail(
    "CHAT_GENERATION_EDIT_CONFLICT",
    "生成涉及的内容已被编辑，请保留当前内容并重新发起生成"
  );
/** Merge only the lane's changes. Sibling branches and unrelated user edits stay authoritative. */
export function mergeGenerationSession(
  base: SessionDocument,
  draft: SessionDocument,
  current: SessionDocument,
  owned: Record<string, GenerationOwnedOutput>
): SessionDocument {
  base = normalizeDocument(base);
  draft = normalizeDocument(draft);
  if (base.id !== current.id || draft.id !== current.id) conflict();
  for (const node of Object.values(draft.nodes)) {
    if (base.nodes[node.id] || !node.metadata?.compressionBranch) continue;
    for (const id of node.metadata.compressedNodeIds ?? []) {
      if (
        base.nodes[id] &&
        compressionSourceVersion(base.nodes[id]) !==
          compressionSourceVersion(current.nodes[id])
      )
        fail(
          "COMPRESSION_SOURCE_CHANGED",
          "摘要覆盖的历史已变化，本次候选已跳过"
        );
    }
  }
  for (const [id, output] of Object.entries(owned)) {
    const node = current.nodes[id];
    if (!matchesGenerationOutput(node, output)) conflict();
  }
  const merge = (
    before: unknown,
    incoming: unknown,
    accepted: unknown,
    path: string[]
  ): unknown => {
    if (equal(before, incoming)) return structuredClone(accepted);
    if (equal(before, accepted) || equal(incoming, accepted))
      return structuredClone(incoming);
    if (
      path.length === 1 &&
      path[0] === "updatedAt" &&
      typeof incoming === "string" &&
      typeof accepted === "string"
    )
      return Date.parse(incoming) > Date.parse(accepted) ? incoming : accepted;
    const nodeId = path[0] === "nodes" ? path[1] : undefined;
    if (
      nodeId &&
      Object.prototype.hasOwnProperty.call(owned, nodeId) &&
      ((path.length === 3 && path[2] === "content") ||
        (path.length === 4 &&
          path[2] === "metadata" &&
          ["reasoningArtifacts", "reasoningStateStatus"].includes(path[3])))
    )
      return structuredClone(incoming);
    if (
      path.length === 3 &&
      path[2] === "childrenIds" &&
      [before, incoming, accepted].every(Array.isArray)
    ) {
      const original = before as string[],
        next = incoming as string[],
        latest = accepted as string[];
      // Append/removal can commute; simultaneous ordering edits require explicit reconciliation.
      const ordered = (value: string[]) =>
        equal(
          value.filter((id) => original.includes(id)),
          original.filter((id) => value.includes(id))
        );
      if (!ordered(next) || !ordered(latest)) conflict();
      const removed = new Set(original.filter((id) => !next.includes(id)));
      return [
        ...latest.filter((id) => !removed.has(id)),
        ...next.filter((id) => !original.includes(id) && !latest.includes(id)),
      ];
    }
    if (
      object(incoming) &&
      object(accepted) &&
      (object(before) ||
        (before === undefined && !(path.length === 2 && path[0] === "nodes")))
    ) {
      const original = object(before) ? before : {};
      const result: Record<string, unknown> = Object.create(null);
      for (const key of new Set([
        ...Object.keys(original),
        ...Object.keys(incoming),
        ...Object.keys(accepted),
      ])) {
        if (
          path.length === 0 &&
          ["history", "historyIndex", "displayAgentId"].includes(key)
        ) {
          if (field(accepted, key) !== undefined)
            result[key] = structuredClone(field(accepted, key));
          continue;
        }
        const value = merge(
          field(original, key),
          field(incoming, key),
          field(accepted, key),
          [...path, key]
        );
        if (value !== undefined) result[key] = value;
      }
      return result;
    }
    return conflict();
  };
  const merged = merge(base, draft, current, []) as SessionDocument;
  // Children admitted after the draft was read must pass through its new checkpoint too.
  for (const node of Object.values(draft.nodes)) {
    if (
      !node.metadata?.isCompressionNode ||
      base.nodes[node.id] ||
      !node.parentId
    )
      continue;
    if (node.metadata.compressionBranch) continue;
    const parent = merged.nodes[node.parentId];
    const checkpoint = merged.nodes[node.id];
    for (const childId of parent.childrenIds) {
      if (childId === checkpoint.id) continue;
      merged.nodes[childId].parentId = checkpoint.id;
      if (!checkpoint.childrenIds.includes(childId))
        checkpoint.childrenIds.push(childId);
    }
    parent.childrenIds = [checkpoint.id];
  }
  return normalizeDocument(merged);
}
