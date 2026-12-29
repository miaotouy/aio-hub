// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../../../../shared/chat/content";
import { afterEach, expect, it, vi } from "vitest";
import { computed, ref, toRaw, watchSyncEffect } from "vue";
import { createBackendCompressionManager } from "../backendCompressionManager";
import type { SessionProjection } from "../../../composables/storage/useChatStorageSeparated";
import type {
  ChatCompressionCommand,
  ChatCompressionSnapshot,
} from "@/shared/runtime/chat-compression";
import type {
  ChatSessionDetail,
  ChatSessionIndex,
} from "../../../../../shared/chat/session";
vi.mock("@/services/backend-chat-compression-client", () => ({
  backendChatCompressionClient: {},
}));
vi.mock("../../../composables/ui/useLlmChatUiState", () => ({
  useLlmChatUiState: () => ({ currentAgentId: ref("agent") }),
}));
vi.mock("../../../composables/storage/useChatStorageSeparated", () => ({
  useChatStorageSeparated: () => {
    throw Error("Unexpected default storage");
  },
}));
vi.mock("../../../composables/session/useSessionManager", () => ({
  isSessionVolatile: () => false,
}));
const managers: ReturnType<typeof createBackendCompressionManager>[] = [];
it.each([false, true])(
  "passes failure details through immediate and observed results (running=%s)",
  async (running) => {
    const f = fixture();
    const fail = () =>
      Object.assign(f.task, {
        status: "failed",
        error: "鉴权失败，请检查摘要模型的密钥",
        updatedAt: 2,
        result: { success: false, failureReason: "request-failed" },
      });
    if (!running) fail();
    const pending = f.manager.manualCompress(f.index, f.detail, "question");
    if (running) {
      await vi.waitFor(() => expect(f.client.submit).toHaveBeenCalledOnce());
      fail();
      await f.manager.refresh();
    }
    expect(await pending).toMatchObject({
      success: false,
      error: f.task.error,
    });
    expect(f.manager.getTask("session")?.error).toBe(f.task.error);
    expect(f.storage.applyRuntimeSession).not.toHaveBeenCalled();
  }
);
afterEach(() => {
  for (const manager of managers.splice(0)) manager.stop();
});
it.each([undefined, "summarizing"] as const)(
  "replaces an automatic task with the requested manual scope, phase=%s",
  async (phase) => {
    const f = fixture();
    f.task.automatic = true;
    f.task.phase = phase;
    await f.manager.refresh();
    f.client.submit.mockImplementationOnce(async (command) => ({
      ...f.task,
      id: "manual-task",
      operationId: command.operationId,
      automatic: undefined,
      phase: undefined,
      status: "completed",
      result: { success: false, failureReason: "not-needed" },
    }));
    expect(
      await f.manager.manualCompress(f.index, f.detail, "question")
    ).toMatchObject({ failureReason: "not-needed" });
    expect(f.client.cancel).toHaveBeenCalledWith("task");
    expect(f.client.submit).toHaveBeenCalledOnce();
  }
);
function fixture() {
  const detail: ChatSessionDetail = {
    id: "session",
    repositoryRevision: 3,
    rootNodeId: "root",
    activeLeafId: "question",
    updatedAt: "",
    history: [],
    historyIndex: -1,
    nodes: {
      root: {
        id: "root",
        parentId: null,
        childrenIds: ["question"],
        content: [],
        role: "system",
        status: "complete",
      },
      question: {
        id: "question",
        parentId: "root",
        childrenIds: [],
        content: textMessageParts("Private draft"),
        role: "user",
        status: "complete",
      },
    },
  };
  const index: ChatSessionIndex = {
    id: "session",
    repositoryRevision: 3,
    name: "Session",
    createdAt: "",
    updatedAt: "",
    messageCount: 1,
    displayAgentId: "agent",
  };
  const state = {
    sessionIndexMap: ref(new Map([["session", index]])),
    sessionDetailMap: ref(new Map([["session", detail]])),
  };
  const task: ChatCompressionSnapshot = {
    id: "task",
    operationId: "operation",
    sessionId: "session",
    acceptedAt: 1,
    updatedAt: 1,
    acceptedSessionRevision: 3,
    status: "running",
    messageCount: 1,
    visible: true,
  };
  let tasks = [task],
    incoming = {
      index: { ...index, repositoryRevision: 9 },
      detail: {
        ...detail,
        repositoryRevision: 9,
        nodes: {
          ...detail.nodes,
          summary: {
            id: "summary",
            parentId: "question",
            childrenIds: [],
            content: textMessageParts("Backend summary"),
            role: "system" as const,
            status: "complete" as const,
          },
        },
      },
      contentHash: "saved",
    };
  const client = {
    submit: vi.fn(async (command: ChatCompressionCommand) => {
      task.operationId = command.operationId;
      return structuredClone(task);
    }),
    list: vi.fn(async () => structuredClone(tasks)),
    cancel: vi.fn(async () => {
      Object.assign(task, {
        status: "cancelled",
        updatedAt: 3,
        result: { success: false, failureReason: "cancelled" },
      });
      return structuredClone(task);
    }),
  };
  const storage = {
    flushSession: vi.fn(async () => {}),
    applyRuntimeSession: vi.fn(
      async (
        i: ChatSessionIndex,
        d: ChatSessionDetail,
        snapshot: SessionProjection
      ) => {
        if ("baseHash" in snapshot) throw Error("Expected initial snapshot");
        Object.assign(i, snapshot.index);
        Object.assign(d, snapshot.detail);
        return true;
      }
    ),
  };
  const sessions = { get: vi.fn(async () => incoming), readChanges: vi.fn() },
    conflict = vi.fn(),
    refreshStats = vi.fn();
  const manager = createBackendCompressionManager(state, {
    client,
    storage,
    sessions,
    getAgentId: () => "selected-agent",
    isVolatile: () => false,
    conflict,
    refreshStats,
  });
  managers.push(manager);
  const complete = () =>
    Object.assign(task, {
      status: "completed",
      updatedAt: 2,
      sessionRevision: 9,
      result: { success: true, messageCount: 1 },
    });
  return {
    manager,
    state,
    detail: state.sessionDetailMap.value.get("session")!,
    index: state.sessionIndexMap.value.get("session")!,
    task,
    client,
    storage,
    sessions,
    conflict,
    refreshStats,
    complete,
    replaceTasks: (next: ChatCompressionSnapshot[]) => {
      tasks = next;
    },
    incoming,
  };
}
it("flushes before identity-only submission, coalesces clicks and applies the accepted tree before completing the UI action", async () => {
  const f = fixture();
  const first = f.manager.manualCompress(f.index, f.detail, "question"),
    second = f.manager.manualCompress(f.index, f.detail, "question");
  await vi.waitFor(() => expect(f.client.submit).toHaveBeenCalledOnce());
  expect(f.storage.flushSession.mock.invocationCallOrder[0]).toBeLessThan(
    f.client.submit.mock.invocationCallOrder[0]
  );
  expect(f.client.submit).toHaveBeenCalledWith({
    operationId: expect.any(String),
    sessionId: "session",
    expectedSessionRevision: 3,
    agent: { id: "selected-agent" },
    activeLeafId: "question",
    targetNodeId: "question",
  });
  const running = computed(() => f.manager.isRunning("session"));
  let displayedRunning = false;
  const stop = watchSyncEffect(() => {
    displayedRunning = running.value;
  });
  expect(displayedRunning).toBe(true);
  expect(f.manager.getTask("session")).toMatchObject({
    status: "running",
    messageCount: 1,
  });
  f.complete();
  await f.manager.refresh();
  expect(await first).toMatchObject({ success: true });
  expect(await second).toMatchObject({ success: true });
  expect(f.detail.nodes.summary.content).toMatchObject([
    { type: "text", text: "Backend summary" },
  ]);
  expect(f.manager.getTask("session")).toBeNull();
  expect(f.refreshStats).toHaveBeenCalledOnce();
  stop();
  expect(displayedRunning).toBe(false);
});
it("reconnects after observer disposal and reload without cancelling the backend task", async () => {
  const f = fixture();
  await f.manager.attach("session");
  expect(f.manager.isRunning("session")).toBe(true);
  f.manager.stop();
  expect(f.client.cancel).not.toHaveBeenCalled();
  const g = fixture();
  g.task.id = f.task.id;
  await g.manager.attach("session");
  g.complete();
  await g.manager.refresh();
  expect(g.detail.nodes.summary.content).toMatchObject([
    { type: "text", text: "Backend summary" },
  ]);
  expect(g.client.submit).not.toHaveBeenCalled();
});
it("routes explicit cancellation to the accepted task and keeps the original message tree", async () => {
  const f = fixture();
  await f.manager.attach("session");
  await f.manager.cancel("session");
  expect(f.client.cancel).toHaveBeenCalledWith("task");
  expect(f.manager.getTask("session")).toMatchObject({ status: "cancelled" });
  expect(f.detail.nodes.question.content).toMatchObject([
    { type: "text", text: "Private draft" },
  ]);
  expect(f.storage.applyRuntimeSession).not.toHaveBeenCalled();
});
it("preserves a new local edit when the completed backend summary cannot be safely projected", async () => {
  const f = fixture();
  const outcome = f.manager
    .manualCompress(f.index, f.detail)
    .catch((error) => error);
  await vi.waitFor(() => expect(f.client.submit).toHaveBeenCalledOnce());
  f.detail.nodes.question.content = textMessageParts("New local edit");
  f.storage.applyRuntimeSession.mockResolvedValue(false);
  f.complete();
  await f.manager.refresh();
  expect(await outcome).toMatchObject({
    message: expect.stringContaining("新编辑"),
  });
  expect(f.detail.nodes.question.content).toMatchObject([
    { type: "text", text: "New local edit" },
  ]);
  expect(f.conflict).toHaveBeenCalledOnce();
  await f.manager.refresh();
  expect(f.conflict).toHaveBeenCalledOnce();
});
it("recovers a lost submission acknowledgement from the operation identity without resubmitting", async () => {
  const f = fixture();
  f.client.submit.mockImplementationOnce(
    async (command: ChatCompressionCommand) => {
      f.task.operationId = command.operationId;
      f.complete();
      throw Error("Lost acknowledgement");
    }
  );
  expect(await f.manager.manualCompress(f.index, f.detail)).toMatchObject({
    success: true,
  });
  expect(f.client.submit).toHaveBeenCalledOnce();
  expect(f.detail.nodes.summary.content).toMatchObject([
    { type: "text", text: "Backend summary" },
  ]);
});
it("finishes the original waiter even if a newer task becomes the session's latest discovery result", async () => {
  const f = fixture();
  const pending = f.manager.manualCompress(f.index, f.detail);
  await vi.waitFor(() => expect(f.client.submit).toHaveBeenCalledOnce());
  f.complete();
  const newer = {
    ...f.task,
    id: "newer",
    operationId: "newer-operation",
    acceptedAt: 5,
    updatedAt: 5,
    status: "running" as const,
    result: undefined,
  };
  f.client.list.mockImplementation(async (sessionId?: string) =>
    structuredClone(sessionId ? [f.task, newer] : [newer])
  );
  await f.manager.refresh();
  expect(await pending).toMatchObject({ success: true });
  expect(f.manager.isRunning("session")).toBe(true);
});
it("rejects unsaved sessions before sending a command and skips late projection into a replaced detail", async () => {
  const f = fixture();
  f.detail.repositoryRevision = undefined;
  await expect(f.manager.manualCompress(f.index, f.detail)).rejects.toThrow(
    "先保存"
  );
  expect(f.client.submit).not.toHaveBeenCalled();
  f.detail.repositoryRevision = 3;
  f.complete();
  let release!: (value: typeof f.incoming) => void;
  f.sessions.get.mockReturnValueOnce(
    new Promise((resolve) => {
      release = resolve;
    })
  );
  const refreshing = f.manager.refresh();
  await vi.waitFor(() => expect(f.sessions.get).toHaveBeenCalledOnce());
  const replacement = structuredClone(toRaw(f.detail));
  replacement.nodes.question.content = textMessageParts("Replacement detail");
  f.state.sessionDetailMap.value.set("session", replacement);
  release(f.incoming);
  await refreshing;
  expect(f.storage.applyRuntimeSession).not.toHaveBeenCalled();
  expect(
    f.state.sessionDetailMap.value.get("session")!.nodes.question.content
  ).toMatchObject([{ type: "text", text: "Replacement detail" }]);
});
it("shares the completion projection when discovery and attachment overlap", async () => {
  const f = fixture();
  f.complete();
  f.storage.applyRuntimeSession.mockResolvedValue(false);
  let release!: (value: typeof f.incoming) => void;
  f.sessions.get.mockReturnValueOnce(
    new Promise((resolve) => {
      release = resolve;
    })
  );
  const attaching = f.manager.attach("session");
  const refreshing = f.manager.refresh();
  await vi.waitFor(() => expect(f.sessions.get).toHaveBeenCalledOnce());
  release(f.incoming);
  await Promise.all([attaching, refreshing]);
  expect(f.storage.applyRuntimeSession).toHaveBeenCalledOnce();
  expect(f.conflict).toHaveBeenCalledOnce();
});
