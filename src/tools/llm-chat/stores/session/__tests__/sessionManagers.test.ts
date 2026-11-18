// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../../../../shared/chat/content";
import { it, expect, vi } from "vitest";
import { ref } from "vue";
import { createSessionRuntimeManager } from "../sessionRuntimeManager";
import type { ChatSessionDetail } from "../../../../../shared/chat/session";
import type { ChatMessageNode } from "../../../../../shared/chat/types/message";
function node(
  id: string,
  parentId: string | null,
  role: ChatMessageNode["role"],
  content = id
): ChatMessageNode {
  return {
    id,
    parentId,
    childrenIds: [],
    role,
    content: textMessageParts(content),
    status: "complete",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function session(
  id: string,
  leafId: string,
  nodes: Record<string, ChatMessageNode>
): ChatSessionDetail {
  return {
    id,
    updatedAt: "2026-01-01T00:00:00.000Z",
    nodes,
    rootNodeId: `${id}-root`,
    activeLeafId: leafId,
    history: [],
    historyIndex: -1,
  };
}

it("isolates generating state and abort queues by session", () => {
  const aRoot = node("a-root", null, "system");
  const aNode = node("a-node", "a-root", "assistant");
  const bRoot = node("b-root", null, "system");
  const bNode = node("b-node", "b-root", "assistant");
  const sessionDetailMap = ref(
    new Map([
      ["a", session("a", "a-node", { "a-root": aRoot, "a-node": aNode })],
      ["b", session("b", "b-node", { "b-root": bRoot, "b-node": bNode })],
    ])
  );
  const abortA = new AbortController();
  const abortB = new AbortController();
  const runtime = createSessionRuntimeManager({
    sessionDetailMap,
    currentSessionId: ref<string | null>("a"),
    abortControllers: ref(
      new Map([
        ["a-node", abortA],
        ["b-node", abortB],
      ])
    ),
    generatingNodes: ref(new Set(["a-node", "b-node"])),
    queuedSessionIds: ref(new Set(["a", "b"])),
    queuedSessionAgentIds: ref(
      new Map([
        ["a", "agent-a"],
        ["b", "agent-b"],
      ])
    ),
    findSessionIdByNodeId: (nodeId) => (nodeId.startsWith("a-") ? "a" : "b"),
  });

  runtime.abortSessionGeneration("a");

  expect(abortA.signal.aborted).toBe(true);
  expect(abortB.signal.aborted).toBe(false);
  expect(runtime.isSessionGenerating("a")).toBe(false);
  expect(runtime.isSessionGenerating("b")).toBe(true);
});
it("routes stop actions for observed backend nodes without rewriting their status or cancelling on local memory cleanup", async () => {
  const running = node("backend-answer", "root", "assistant", "partial");
  running.status = "generating";
  const queued = node("backend-queued", running.id, "assistant");
  queued.status = "queued";
  queued.metadata = { isQueued: true };
  const detail = session("chat", running.id, {
    [running.id]: running,
    [queued.id]: queued,
  });
  const backend = {
    ownsNode: () => true,
    cancelNode: vi.fn(async () => {}),
    cancelSession: vi.fn(async () => {}),
  };
  const runtime = createSessionRuntimeManager({
    sessionDetailMap: ref(new Map([["chat", detail]])),
    currentSessionId: ref("chat"),
    abortControllers: ref(new Map()),
    generatingNodes: ref(new Set([running.id, queued.id])),
    queuedSessionIds: ref(new Set()),
    queuedSessionAgentIds: ref(new Map()),
    findSessionIdByNodeId: () => "chat",
    backend,
  });
  runtime.abortNodeGeneration(running.id);
  expect(backend.cancelNode).toHaveBeenCalledWith(running.id);
  expect(running.status).toBe("generating");
  runtime.abortSessionGeneration("chat");
  expect(backend.cancelSession).toHaveBeenCalledWith("chat");
  expect(queued.status).toBe("queued");
  expect(queued.metadata.isQueued).toBe(true);
  runtime.clearSessionRuntime("chat");
  expect(backend.cancelNode).toHaveBeenCalledOnce();
  expect(backend.cancelSession).toHaveBeenCalledOnce();
});
