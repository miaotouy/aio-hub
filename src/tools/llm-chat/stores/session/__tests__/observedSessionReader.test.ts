// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../../../../shared/chat/content";
import { expect, it, vi } from "vitest";
import { ref, effectScope } from "vue";
import { createDetachedSessionReader } from "../detachedSessionReader";
import { createBackendGenerationManager } from "../backendGenerationManager";
import { backendChatGenerationClient } from "@/services/backend-chat-generation-client";
import type { ChatGenerationSnapshot } from "@/shared/runtime/chat-generation";
import type { ChatSessionDraft } from "@/shared/chat/session";
import { createObservedSessionReader } from "../observedSessionReader";
import { applyRuntimeDetail } from "../../../composables/storage/runtimeSessionView";
import type { SessionSnapshot } from "@/shared/runtime/sessions";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../../../../shared/chat/session";
import type { ChatMessageNode } from "../../../../../shared/chat/types/message";
function snapshot(revision = 1): SessionSnapshot {
  const node = (
    id: string,
    parentId: string | null,
    childrenIds: string[],
    content = id
  ) =>
    ({
      id,
      parentId,
      childrenIds,
      role: "assistant",
      content: textMessageParts(content),
      status: "generating",
      isEnabled: true,
    }) as ChatMessageNode;
  return {
    contentHash: "fixture",
    index: { id: "child", repositoryRevision: revision } as ChatSessionIndex,
    detail: {
      id: "child",
      repositoryRevision: revision,
      rootNodeId: "root",
      activeLeafId: "a",
      nodes: {
        root: node("root", null, ["a"]),
        a: node("a", "root", []),
      },
    } as unknown as ChatSessionDetail,
  };
}
function fixture() {
  const state = {
    sessionIndexMap: ref(new Map<string, ChatSessionIndex>()),
    sessionDetailMap: ref(new Map<string, ChatSessionDetail>()),
  };
  const ports = {
    attach: vi.fn(async (_id: string) => {}),
    load: vi.fn(async (_id: string) => snapshot()),
    get: vi.fn(async (_id: string) => snapshot()),
    apply: vi.fn(
      async (
        index: ChatSessionIndex,
        detail: ChatSessionDetail,
        incoming: Pick<SessionSnapshot, "index" | "detail">
      ) => {
        Object.assign(index, incoming.index);
        applyRuntimeDetail(detail, incoming.detail, true, true);
        return true;
      }
    ),
  };
  return { state, ports, read: createObservedSessionReader(state, ports) };
}
it("loads a running child by ID with backend ownership and coalesces concurrent readers", async () => {
  const { state, ports, read } = fixture();
  const first = read("child");
  expect(read("child")).toBe(first);
  const detail = await first;
  expect(detail?.nodes.a.status).toBe("generating");
  expect(ports.attach.mock.invocationCallOrder[0]).toBeLessThan(
    ports.load.mock.invocationCallOrder[0]
  );
  expect(state.sessionIndexMap.value.has("child")).toBe(true);
  expect(ports.apply).not.toHaveBeenCalled();
});
it("refreshes settled messages and follows new descendants while preserving a chosen branch", async () => {
  const { state, ports, read } = fixture();
  await read("child");
  const next = snapshot(2);
  next.detail.nodes.a.childrenIds = ["b"];
  next.detail.nodes.b = {
    ...next.detail.nodes.a,
    id: "b",
    parentId: "a",
    childrenIds: [],
    content: textMessageParts("追加指导"),
  };
  next.detail.activeLeafId = "b";
  ports.get.mockResolvedValueOnce(next);
  const detail = await read("child");
  expect(detail?.nodes.b.content).toMatchObject([
    { type: "text", text: "追加指导" },
  ]);
  expect(detail?.activeLeafId).toBe("b");
  // A reader pinned above the tail keeps that selection on later observations.
  state.sessionDetailMap.value.get("child")!.activeLeafId = "a";
  const latest = structuredClone(next);
  latest.index.repositoryRevision = latest.detail.repositoryRevision = 3;
  latest.detail.nodes.b.content = textMessageParts("后台最终回复");
  ports.get.mockResolvedValueOnce(latest);
  expect((await read("child"))?.activeLeafId).toBe("a");
  expect(
    state.sessionDetailMap.value.get("child")!.nodes.b.content
  ).toMatchObject([{ type: "text", text: "后台最终回复" }]);
  expect(ports.load).toHaveBeenCalledTimes(1);
});
it("keeps unsaved content and surfaces a recovery action when adoption is refused", async () => {
  const { state, ports, read } = fixture();
  await read("child");
  const detail = state.sessionDetailMap.value.get("child")!;
  detail.nodes.a.content = textMessageParts("本地编辑");
  ports.get.mockResolvedValueOnce(snapshot(2));
  ports.apply.mockResolvedValueOnce(false);
  await expect(read("child")).rejects.toThrow("保存或导出");
  expect(detail.nodes.a.content).toMatchObject([
    { type: "text", text: "本地编辑" },
  ]);
  expect(detail.repositoryRevision).toBe(1);
});

it("keeps reading the selected sibling when an external result arrives on the dispatch branch", async () => {
  const { ports, read } = fixture();
  const before = snapshot();
  const { nodes } = before.detail;
  nodes.root.childrenIds.push("b");
  nodes.b = { ...nodes.a, id: "b", content: textMessageParts("分支 B") };
  before.detail.activeLeafId = "b";
  ports.load.mockResolvedValueOnce(structuredClone(before));
  await read("child");

  const accepted = structuredClone(before);
  accepted.index.repositoryRevision = accepted.detail.repositoryRevision = 2;
  accepted.detail.nodes.a.childrenIds = ["external-result"];
  accepted.detail.nodes["external-result"] = {
    ...nodes.a,
    id: "external-result",
    parentId: "a",
    content: textMessageParts("外部任务结果"),
    status: "complete",
  };
  accepted.detail.activeLeafId = "external-result";
  ports.get.mockResolvedValueOnce(accepted);
  const detail = await read("child");
  expect(detail?.activeLeafId).toBe("b");
  expect(detail?.nodes["external-result"].parentId).toBe("a");
});

vi.mock("@/platform/native/events", () => ({ listen: async () => () => {} }));
vi.mock("../../../composables/storage/useChatStorageSeparated", () => ({
  useChatStorageSeparated: () => ({}),
}));

it("ignores a late first opening and restores the live sibling when a short reply settles between scans", async () => {
  const state = {
    ...fixture().state,
    newSessionDraft: ref<ChatSessionDraft | null>(null),
    currentSessionId: ref<string | null>(null),
    generatingNodes: ref(new Set<string>()),
    waitingGenerationSessions: ref(new Map<string, string>()),
  };
  const scope = effectScope();
  const manager = scope.run(() => createBackendGenerationManager(state))!;
  const run = {
    id: "live",
    sessionId: "child",
    nodeIds: ["a"],
    assistantNodeId: "a",
    status: "running",
    revision: 1,
    sessionRevision: 1,
    updatedAt: 1,
    acceptedAt: 1,
  } as ChatGenerationSnapshot;
  const list = vi
    .spyOn(backendChatGenerationClient, "list")
    .mockResolvedValue([run]);
  const read = vi.spyOn(backendChatGenerationClient, "read").mockResolvedValue({
    snapshot: run,
    events: [],
    cursor: { ownerId: "owner", sequence: 1 },
    hasMore: false,
    reconcile: true,
    projection: [
      { nodeId: "a", parts: textMessageParts("仍在生成"), activePartIds: [] },
    ],
  });
  const before = snapshot();
  const { nodes } = before.detail;
  nodes.root.childrenIds.push("b");
  nodes.b = {
    ...nodes.a,
    id: "b",
    status: "complete",
    content: textMessageParts("旧分支"),
  };
  const readChanges = vi.fn(async () => ({
    baseHash: before.contentHash,
    contentHash: "short",
    index: { ...before.index, repositoryRevision: 2 },
    detail: {
      id: "child",
      updatedAt: "2026-12-29",
      rootNodeId: "root",
      activeLeafId: "b",
      repositoryRevision: 2,
      historyIndex: 0,
    },
    changed: { b: { ...nodes.b, content: textMessageParts("已落库的短回复") } },
    removed: [],
    history: [
      {
        tree: "after" as const,
        entry: {
          isSnapshot: true,
          actionTag: "INITIAL_STATE" as const,
          timestamp: 2,
          context: {},
        },
      },
    ],
  }));
  let release!: (value: SessionSnapshot) => void;
  const get = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<SessionSnapshot>((resolve) => {
          release = resolve;
        })
    )
    .mockResolvedValueOnce(before);
  let revision = 1;
  const observeHead = vi.fn(async () => ({
    revision,
    deleted: false,
    runCount: revision,
    activeRunIds: ["live"],
  }));
  const reader = createDetachedSessionReader(
    state,
    { get, readChanges, observeHead },
    manager.openDetachedView,
    vi.fn(),
    (error) => {
      throw error;
    }
  );
  const selected = {
    kind: "saved",
    sessionId: "child",
    activeLeafId: "b",
    repositoryRevision: 1,
  } as const;
  try {
    reader.select(selected);
    reader.select({ kind: "empty" });
    reader.select(selected);
    const detail = (await reader.refresh("child", 1))!;
    await vi.waitFor(() =>
      expect(detail.nodes.a.content).toMatchObject([{ text: "仍在生成" }])
    );
    release(snapshot());
    revision = 2;
    list.mockResolvedValue([
      run,
      {
        ...run,
        id: "short",
        assistantNodeId: "b",
        nodeIds: ["b"],
        status: "completed",
        sessionRevision: revision,
      },
    ]);
    reader.check();
    await vi.waitFor(() =>
      expect(detail.nodes.b.content).toMatchObject([{ text: "已落库的短回复" }])
    );
    expect(manager.snapshots.get("short")?.nodeIds).toEqual(["b"]);
    expect(state.sessionDetailMap.value.get("child")).toBe(detail);
    expect(detail.activeLeafId).toBe("b");
    expect(detail.nodes.a.content).toMatchObject([{ text: "仍在生成" }]);
    // The new undo anchor belongs to the committed tree, even while A is streaming.
    expect(detail.history[0]).toMatchObject({
      snapshot: {
        a: { content: textMessageParts("a") },
        b: { content: textMessageParts("已落库的短回复") },
      },
    });
    reader.select({ ...selected, activeLeafId: "a", repositoryRevision: 2 });
    expect(detail.activeLeafId).toBe("a");
    expect(get).toHaveBeenCalledTimes(2);
    expect(readChanges).toHaveBeenCalledWith("child", "fixture");
  } finally {
    reader.clear();
    manager.stop();
    scope.stop();
    list.mockRestore();
    read.mockRestore();
  }
});
