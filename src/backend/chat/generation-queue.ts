// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { SessionDocument } from "../../shared/runtime/sessions";
import type { ChatGenerationSnapshot } from "../../shared/runtime/chat-generation";
import { reparentTreeNode } from "../../shared/chat/treeMutations";
function pendingInputPath(
  run: ChatGenerationSnapshot,
  session: SessionDocument
) {
  const source = run.inputNodeIds?.[run.inputNodeIds.length - 1];
  if (!source || !session.nodes[source]) return false;
  const lastTool = run.preparationNodeIds?.[run.preparationNodeIds.length - 1];
  let id: string | null | undefined =
    session.nodes[run.assistantNodeId]?.parentId;
  if (!id && run.deferredAssistant)
    id =
      lastTool &&
      session.nodes[lastTool]?.metadata?.knowledgeReferenceUserMessageId ===
        source
        ? lastTool
        : source;
  while (id && id !== source) {
    const node: SessionDocument["nodes"][string] = session.nodes[id];
    if (
      !node ||
      node.role !== "tool" ||
      node.status !== "queued" ||
      !run.preparationNodeIds?.includes(id) ||
      node.metadata?.knowledgeReferenceUserMessageId !== source
    )
      return false;
    id = node.parentId;
  }
  return id === source;
}
/** Only a pending reply with identical accepted execution may absorb another input. */
export function findCombinedGeneration(
  targetNodeId: string,
  queueKey: string | undefined,
  runs: ChatGenerationSnapshot[],
  session: SessionDocument
) {
  return queueKey
    ? runs.find(
        (run) =>
          run.status === "queued" &&
          run.queueMode === "combined" &&
          run.queueKey === queueKey &&
          !!run.inputNodeIds?.length &&
          run.inputNodeIds.length < 256 &&
          (run.deferredAssistant ||
            (session.nodes[run.assistantNodeId]?.role === "assistant" &&
              session.nodes[run.assistantNodeId].status === "queued" &&
              session.nodes[run.assistantNodeId].isEnabled !== false &&
              !session.nodes[run.assistantNodeId].content.some(
                (part) => part.text
              ))) &&
          pendingInputPath(run, session) &&
          (run.assistantNodeId === targetNodeId ||
            run.inputNodeIds[run.inputNodeIds.length - 1] === targetNodeId)
      )
    : undefined;
}
/** A queued branch follows the whole accepted ancestor turn, including later tool/assistant segments. */
export function followGenerationQueue(
  session: SessionDocument,
  acceptedBase: SessionDocument,
  assistantNodeId: string,
  dependencies: ChatGenerationSnapshot[]
) {
  for (const dependency of dependencies) {
    const tail = dependency.nodeIds[dependency.nodeIds.length - 1];
    if (!tail || !session.nodes[tail]) continue;
    const owned = new Set([
      ...dependency.nodeIds,
      ...(dependency.inputNodeIds?.includes(dependency.branchAnchorId ?? "")
        ? dependency.inputNodeIds
        : []),
    ]);
    const path: string[] = [];
    for (let id: string | null = assistantNodeId; id;) {
      path.unshift(id);
      id = session.nodes[id]?.parentId ?? null;
    }
    if (path.includes(tail)) continue;
    for (let index = path.length - 2; index >= 0; index--) {
      if (!owned.has(path[index])) continue;
      const child = session.nodes[path[index + 1]];
      // A separately accepted tree move is authoritative, even while this run waits.
      if (child && acceptedBase.nodes[child.id]?.parentId === child.parentId)
        reparentTreeNode(session, child.id, tail, true);
      break;
    }
  }
}
