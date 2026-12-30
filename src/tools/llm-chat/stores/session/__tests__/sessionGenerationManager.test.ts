// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../../../../shared/chat/content";
import { beforeEach, it, expect, vi } from "vitest";
import { ref, toRaw } from "vue";
import { backendChatGenerationClient } from "@/services/backend-chat-generation-client";
import { backendSessionsClient } from "@/services/backend-sessions-client";
import { mentionMarker } from "@/shared/chat/session-mentions";
import * as chatStorage from "../../../composables/storage/useChatStorageSeparated";
import { sessionViews } from "../../../composables/storage/sessionViews";
import { applyRuntimeDetail } from "../../../composables/storage/runtimeSessionView";
import { createBackendGenerationManager } from "../backendGenerationManager";
import {
  completeChatInput,
  cancelChatInputCompletion,
} from "../../../services/inputCompletion";
import { createSessionAccessManager } from "../sessionAccessManager";
import { createSessionGenerationManager } from "../sessionGenerationManager";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../../../../shared/chat/session";
import type {
  ChatGenerationCommand,
  ChatGenerationReceipt,
  ChatGenerationSnapshot,
} from "@/shared/runtime/chat-generation";
const draft = vi.hoisted(() => ({
  ready: Promise.resolve(),
  getDraftSnapshot: vi.fn(),
  clearSubmittedDraft: vi.fn(),
  flushDrafts: vi.fn(async () => {}),
  addContent: vi.fn(),
}));
vi.mock("../../../composables/input/useChatInputManager", () => ({
  useChatInputManager: () => draft,
}));
vi.mock("../../../services/inputCompletion", () => ({
  completeChatInput: vi.fn(),
  cancelChatInputCompletion: vi.fn(async () => true),
}));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const completed = { status: "completed" } as ChatGenerationSnapshot;
function fixture() {
  const node = (
    id: string,
    parentId: string | null,
    role: "system" | "user" | "assistant" | "tool"
  ) => ({
    id,
    parentId,
    childrenIds: [] as string[],
    role,
    content: textMessageParts(id),
    status: "complete" as const,
  });
  const index = {
    id: "session",
    name: "Session",
    createdAt: "2026-11-08",
    updatedAt: "2026-11-08",
    messageCount: 1,
    repositoryRevision: 2,
  } satisfies ChatSessionIndex;
  const detail = {
    id: "session",
    updatedAt: "2026-11-08",
    rootNodeId: "root",
    activeLeafId: "user",
    nodes: {
      root: node("root", null, "system"),
      user: node("user", "root", "user"),
    },
    history: [],
    historyIndex: -1,
    repositoryRevision: 2,
  } satisfies ChatSessionDetail;
  const state = {
    sessionIndexMap: ref(new Map([[index.id, index]])),
    sessionDetailMap: ref<Map<string, ChatSessionDetail>>(
      new Map([[detail.id, detail]])
    ),
    currentSessionId: ref<string | null>(detail.id),
  };
  let entries: any[] = [];
  const submissions = {
    load: async () => entries,
    save: vi.fn(async (next: any[]) => {
      entries = structuredClone(next);
    }),
  };
  const receipt: ChatGenerationReceipt = {
    id: "run",
    operationId: "op",
    sessionId: detail.id,
    assistantNodeId: "answer",
    userNodeId: "new-user",
    acceptedSessionRevision: 3,
    acceptedAt: 1,
  };
  const client = {
    submit: vi.fn(async (_command: ChatGenerationCommand) => receipt),
    read: vi.fn(async () => ({ snapshot: completed }) as any),
    list: vi.fn(async () => [] as ChatGenerationSnapshot[]),
    start: vi.fn(async () => completed),
    cancel: vi.fn(async () => completed),
  };
  const storage = {
    persistSession: vi.fn(async () => {}),
    applyRuntimeSession: vi.fn(async () => true),
  };
  const observer = {
    attach: vi.fn(async () => new Set<string>()),
    watch: vi.fn(async () => completed),
    followFrom: vi.fn(),
    syncSession: () => storage.applyRuntimeSession(),
  };
  const createManager = (
    projection: Parameters<typeof createSessionGenerationManager>[1]["observer"]
  ) =>
    createSessionGenerationManager(state, {
      access: createSessionAccessManager(state),
      client,
      storage: storage as any,
      observer: projection,
      submissions,
      getAgentId: () => "selected-agent",
      executeOrProxy: async (_action, _params, local) => local(),
    });
  return {
    manager: createManager(observer),
    createManager,
    state,
    detail: state.sessionDetailMap.value.get(detail.id)!,
    client,
    observer,
    storage,
    receipt,
    submissions,
    node,
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  draft.getDraftSnapshot.mockReturnValue({
    text: "question",
    attachments: [],
    virtualAttachments: [],
    knowledgeReference: null,
    timestamp: 1,
  });
});

it("submits the workspace reading leaf and clears the matching unpinned draft", async () => {
  const f = fixture();
  const detail = structuredClone(toRaw(f.detail));
  detail.id = "mention-source";
  detail.nodes.alternate = f.node("alternate", "root", "user");
  sessionViews.remember({ ...detail, activeLeafId: "alternate" });
  const lookup = vi.spyOn(backendSessionsClient, "get").mockResolvedValue({
    index: { ...f.state.sessionIndexMap.value.get("session")!, id: detail.id },
    detail,
    contentHash: "source",
  });
  try {
    const text = mentionMarker("source", "引用来源");
    const sessionMentions = { source: { sessionId: detail.id, label: "引用来源" } };
    const snapshot = { text, attachments: [], sessionMentions, timestamp: 1 };
    draft.getDraftSnapshot.mockReturnValue(snapshot);
    await f.manager.sendMessage(text, { sessionMentions });

    expect(f.client.submit.mock.calls[0][0].input?.sessionMentions).toEqual({
      source: { ...sessionMentions.source, pinnedLeafId: "alternate" },
    });
    expect(draft.clearSubmittedDraft).toHaveBeenCalledWith("session", snapshot);
    expect(lookup).toHaveBeenCalledWith(detail.id);
  } finally {
    lookup.mockRestore();
    sessionViews.remove(detail.id);
  }
});

it("keeps the draft when its explicit source branch disappears", async () => {
  const f = fixture();
  const detail = { ...f.detail, id: "missing-leaf-source" };
  const lookup = vi.spyOn(backendSessionsClient, "get").mockResolvedValue({
    index: { ...f.state.sessionIndexMap.value.get("session")!, id: detail.id },
    detail,
    contentHash: "source",
  });
  try {
    const text = mentionMarker("source", "引用来源");
    await expect(f.manager.sendMessage(text, {
      sessionMentions: {
        source: { sessionId: detail.id, label: "引用来源", pinnedLeafId: "deleted" },
      },
    })).rejects.toMatchObject({ code: "SESSION_MENTION_UNAVAILABLE" });
    expect(f.client.submit).not.toHaveBeenCalled();
    expect(draft.clearSubmittedDraft).not.toHaveBeenCalled();
  } finally {
    lookup.mockRestore();
  }
});
it("clears the captured draft on acceptance even while session sync is pending and waits for backend observation", async () => {
  const f = fixture(),
    accepted = deferred<ChatGenerationReceipt>(),
    synced = deferred<void>(),
    finished = deferred<ChatGenerationSnapshot>();
  f.client.submit.mockReturnValueOnce(accepted.promise);
  f.observer.watch.mockReturnValue(finished.promise);
  f.storage.applyRuntimeSession.mockImplementationOnce(async () => {
    await synced.promise;
    f.detail.nodes.answer = f.node("answer", "user", "assistant");
    return true;
  });
  const sending = f.manager.sendMessage("question");
  await vi.waitFor(() => expect(f.client.submit).toHaveBeenCalledOnce());
  expect(draft.clearSubmittedDraft).not.toHaveBeenCalled();
  expect(f.detail.nodes).not.toHaveProperty("answer");
  const original = draft.getDraftSnapshot.mock.results[0].value;
  draft.getDraftSnapshot.mockReturnValue({
    ...original,
    text: "new input",
    timestamp: 2,
  });
  accepted.resolve(f.receipt);
  await vi.waitFor(() =>
    expect(draft.clearSubmittedDraft).toHaveBeenCalledWith("session", original)
  );
  synced.resolve();
  await vi.waitFor(() => expect(draft.flushDrafts).toHaveBeenCalledOnce());
  expect(f.storage.persistSession).toHaveBeenCalledTimes(1);
  finished.resolve(completed);
  await sending;
  expect(f.detail.activeLeafId).toBe("answer");
});
it("acknowledges a detached send while the owner keeps watching the reply", async () => {
  const f = fixture();
  const finished = deferred<ChatGenerationSnapshot>();
  f.observer.watch.mockReturnValue(finished.promise);
  try {
    await f.manager.sendMessage("question", { returnOnAcceptance: true });
    expect(f.client.submit).toHaveBeenCalledOnce();
    expect(draft.clearSubmittedDraft).toHaveBeenCalledOnce();
    expect(f.observer.watch).toHaveBeenCalledWith(f.receipt.id);
  } finally {
    finished.resolve(completed);
  }
});
it("follows accepted input while request preparation has no assistant node", async () => {
  const f = fixture();
  f.storage.applyRuntimeSession.mockImplementationOnce(async () => {
    f.detail.nodes["new-user"] = f.node("new-user", "user", "user");
    return true;
  });
  await f.manager.sendMessage("question");
  expect(f.detail.activeLeafId).toBe("new-user");
  expect(draft.clearSubmittedDraft).toHaveBeenCalledOnce();
});
it.each([false, true])(
  "follows a send from an earlier message onto its new sibling branch unless the reader navigates during acceptance (navigated=%s)",
  async (navigated) => {
    const f = fixture(),
      gate = deferred<ChatGenerationReceipt>();
    f.detail.nodes.greeting = f.node("greeting", "root", "assistant");
    f.detail.nodes.root.childrenIds = ["greeting"];
    f.detail.nodes.greeting.childrenIds = ["user"];
    f.detail.nodes.greeting.lastSelectedChildId = "user";
    f.detail.nodes.user.parentId = "greeting";
    f.detail.nodes.user.childrenIds = ["old-reply"];
    f.detail.nodes["old-reply"] = f.node("old-reply", "user", "assistant");
    f.detail.activeLeafId = "old-reply";
    f.client.submit.mockReturnValueOnce(gate.promise);
    f.storage.applyRuntimeSession.mockImplementationOnce(async () => {
      f.detail.nodes["new-user"] = f.node("new-user", "greeting", "user");
      f.detail.nodes["new-user"].childrenIds = ["answer"];
      f.detail.nodes.answer = f.node("answer", "new-user", "assistant");
      f.detail.nodes.greeting.childrenIds.push("new-user");
      return true;
    });
    const sending = f.manager.sendMessage("choice", { parentId: "greeting" });
    await vi.waitFor(() => expect(f.client.submit).toHaveBeenCalledOnce());
    if (navigated) f.detail.activeLeafId = "root";
    gate.resolve(f.receipt);
    await sending;
    expect(f.client.submit.mock.calls[0][0].targetNodeId).toBe("greeting");
    expect(f.detail.activeLeafId).toBe(navigated ? "root" : "answer");
    expect(f.detail.nodes.greeting.lastSelectedChildId).toBe(
      navigated ? "user" : "new-user"
    );
  }
);
it.each([
  ["continue", false],
  ["continue", true],
  ["send", false],
  ["send", true],
] as const)(
  "follows a delayed %s only while its original reply is still selected (navigated=%s)",
  async (mode, navigated) => {
    const f = fixture();
    if (mode === "continue") delete f.receipt.userNodeId;
    f.detail.nodes.original = f.node("original", "user", "assistant");
    f.detail.nodes.other = f.node("other", "user", "assistant");
    f.detail.nodes.user.childrenIds.push("original", "other");
    f.detail.nodes.user.lastSelectedChildId = "original";
    f.detail.activeLeafId = "original";
    const saved = structuredClone(toRaw(f.detail));
    const parentId = mode === "send" ? "new-user" : "user";
    if (mode === "send") {
      saved.nodes["new-user"] = f.node("new-user", "user", "user");
      saved.nodes["new-user"].childrenIds.push("answer");
    }
    saved.nodes.answer = f.node("answer", parentId, "assistant");
    saved.nodes.user.childrenIds.push(
      parentId === "user" ? "answer" : parentId
    );
    saved.repositoryRevision = 4;
    const run: ChatGenerationSnapshot = {
      ...f.receipt,
      revision: 3,
      sequence: 2,
      sessionRevision: 4,
      nodeIds: ["answer"],
      branchAnchorId: "answer",
      updatedAt: 2,
      status: "completed",
      ownerId: "backend",
      streamBytes: 0,
      binding: {
        agentId: "agent",
        agentRevision: 1,
        modelId: "model",
        profileId: "profile",
      },
    };
    vi.spyOn(backendChatGenerationClient, "list").mockResolvedValue([
      {
        ...run,
        id: "previous",
        assistantNodeId: "original",
        nodeIds: ["original"],
        branchAnchorId: "user",
      },
    ]);
    const published =
      deferred<Awaited<ReturnType<typeof backendChatGenerationClient.read>>>();
    vi.spyOn(backendChatGenerationClient, "read").mockReturnValue(
      published.promise
    );
    vi.spyOn(backendSessionsClient, "get")
      .mockResolvedValueOnce({
        index: {
          ...f.state.sessionIndexMap.value.get("session")!,
          repositoryRevision: 3,
        },
        detail: { ...structuredClone(toRaw(f.detail)), repositoryRevision: 3 },
        contentHash: "accepted",
      })
      .mockResolvedValue({
        index: {
          ...f.state.sessionIndexMap.value.get("session")!,
          repositoryRevision: 4,
        },
        detail: saved,
        contentHash: "saved",
      });
    vi.spyOn(chatStorage, "useChatStorageSeparated").mockReturnValue({
      ...chatStorage.useChatStorageSeparated(),
      async applyRuntimeSession(_index, detail, snapshot) {
        if ("baseHash" in snapshot) throw Error("Expected initial snapshot");
        applyRuntimeDetail(detail, snapshot.detail);
        return true;
      },
    });
    const observer = createBackendGenerationManager({
      ...f.state,
      generatingNodes: ref(new Set<string>()),
      waitingGenerationSessions: ref(new Map<string, string>()),
    });
    try {
      const manager = f.createManager(observer);
      const continuing =
        mode === "send"
          ? manager.sendMessage("choice", { parentId: "user" })
          : manager.continueGeneration("original");
      await vi.waitFor(() =>
        expect(backendChatGenerationClient.read).toHaveBeenCalled()
      );
      expect(f.detail.activeLeafId).toBe("original");
      if (navigated) f.detail.activeLeafId = "other";
      published.resolve({
        snapshot: run,
        events: [],
        reconcile: true,
        hasMore: false,
        cursor: { ownerId: "backend", sequence: 2 },
      });
      await continuing;
      expect(f.detail.nodes.answer.parentId).toBe(parentId);
      expect(f.detail.activeLeafId).toBe(navigated ? "other" : "answer");
      expect(f.detail.nodes.user.lastSelectedChildId).toBe(
        navigated ? "original" : mode === "send" ? "new-user" : "answer"
      );
    } finally {
      observer.stop();
      vi.restoreAllMocks();
    }
  }
);
it.each([false, true])(
  "updates observed session activity and preserves newer edits during snapshot adoption (newerEdit=%s)",
  async (newerEdit) => {
    const f = fixture();
    const index = f.state.sessionIndexMap.value.get("session")!;
    const activity = Date.parse("2026-12-03T06:00:00Z");
    const saved = structuredClone(toRaw(f.detail));
    saved.repositoryRevision = 3;
    const run: ChatGenerationSnapshot = {
      ...f.receipt,
      revision: 2,
      sequence: 1,
      sessionRevision: 3,
      nodeIds: [],
      updatedAt: activity,
      status: "running",
      ownerId: "backend",
      streamBytes: 0,
      binding: {
        agentId: "agent",
        agentRevision: 1,
        modelId: "model",
        profileId: "profile",
      },
    };
    vi.spyOn(backendChatGenerationClient, "list").mockResolvedValue([run]);
    const published =
      deferred<Awaited<ReturnType<typeof backendChatGenerationClient.read>>>();
    vi.spyOn(backendChatGenerationClient, "read").mockReturnValue(
      published.promise
    );
    vi.spyOn(backendSessionsClient, "get").mockResolvedValue({
      index: { ...index, repositoryRevision: 3 },
      detail: saved,
      contentHash: "saved",
    });
    vi.spyOn(chatStorage, "useChatStorageSeparated").mockReturnValue({
      ...chatStorage.useChatStorageSeparated(),
      async applyRuntimeSession(targetIndex, detail, snapshot) {
        if ("baseHash" in snapshot) throw Error("Expected initial snapshot");
        Object.assign(targetIndex, snapshot.index);
        applyRuntimeDetail(detail, snapshot.detail);
        return true;
      },
    });
    const observer = createBackendGenerationManager({
      ...f.state,
      generatingNodes: ref(new Set<string>()),
      waitingGenerationSessions: ref(new Map<string, string>()),
    });
    try {
      await observer.attach("session");
      expect(index.updatedAt).toBe(new Date(activity).toISOString());
      expect(f.detail.updatedAt).toBe(index.updatedAt);
      const expected = new Date(
        activity + (newerEdit ? 60_000 : 1_000)
      ).toISOString();
      if (newerEdit) index.updatedAt = f.detail.updatedAt = expected;
      published.resolve({
        snapshot: {
          ...run,
          revision: 3,
          status: "completed",
          updatedAt: activity + 1_000,
        },
        events: [],
        reconcile: true,
        hasMore: false,
        cursor: { ownerId: "backend", sequence: 1 },
      });
      await observer.watch(run.id);
      expect(index.updatedAt).toBe(expected);
      expect(f.detail.updatedAt).toBe(expected);
    } finally {
      observer.stop();
      vi.restoreAllMocks();
    }
  }
);
it("shares the accepted session read with stream observation and catches up to a newer revision", async () => {
  const f = fixture();
  const index = f.state.sessionIndexMap.value.get("session")!;
  const snapshot = (revision: number) => ({
    index: { ...index, repositoryRevision: revision },
    detail: {
      ...structuredClone(toRaw(f.detail)),
      repositoryRevision: revision,
    },
    contentHash: "revision-" + revision,
  });
  const get = vi
    .spyOn(backendSessionsClient, "get")
    .mockResolvedValueOnce(snapshot(2));
  const loaded = (await chatStorage
    .useChatStorageSeparated()
    .loadSession(index.id))!;
  const changes = vi
    .spyOn(backendSessionsClient, "readChanges")
    .mockImplementation(async (_, baseHash) => {
      const next = snapshot(baseHash === "revision-2" ? 3 : 4);
      const { nodes, history, ...detail } = next.detail;
      return {
        baseHash,
        contentHash: next.contentHash,
        index: next.index,
        detail,
        changed: {
          user: { ...nodes.user, content: textMessageParts(next.contentHash) },
        },
        history: [],
        removed: [],
      };
    });
  const observer = createBackendGenerationManager({
    ...f.state,
    generatingNodes: ref(new Set<string>()),
    waitingGenerationSessions: ref(new Map<string, string>()),
  });
  try {
    await Promise.all(
      [3, 3, 4].map((revision) =>
        observer.syncSession(index, loaded.detail, revision)
      )
    );
    expect(get).toHaveBeenCalledTimes(1);
    expect(changes.mock.calls.map(([, hash]) => hash)).toEqual([
      "revision-2",
      "revision-3",
    ]);
    expect(loaded.detail.repositoryRevision).toBe(4);
    expect(loaded.detail.nodes.user.content).toEqual(
      textMessageParts("revision-4")
    );
  } finally {
    observer.stop();
    vi.restoreAllMocks();
  }
});
it("sends an explicit non-current target with asset identities, reference and model without using another session's path", async () => {
  const f = fixture();
  f.state.currentSessionId.value = "another";
  const reference = {
    schemaVersion: 1 as const,
    type: "knowledge" as const,
    mode: "search" as const,
    libraryIds: ["library"],
    libraries: [
      { id: "library", name: "Guide", availability: "available" as const },
    ],
  };
  await f.manager.sendMessage("question", {
    sessionId: "session",
    parentId: "root",
    agentId: "explicit-agent",
    attachments: [{ id: "asset" } as any],
    knowledgeReference: reference,
    temporaryModel: { profileId: "profile", modelId: "model" },
    disableMacroParsing: true,
    delegationDepth: 2,
  });
  expect(f.client.submit.mock.calls[0][0]).toMatchObject({
    mode: "send",
    sessionId: "session",
    expectedSessionRevision: 2,
    targetNodeId: "root",
    agent: { id: "explicit-agent" },
    input: {
      text: "question",
      attachmentIds: ["asset"],
      knowledgeReference: reference,
      enableMacroParsing: false,
    },
    modelOverride: { profileId: "profile", modelId: "model" },
    delegationDepth: 2,
  });
  expect(f.state.currentSessionId.value).toBe("another");
  expect(draft.clearSubmittedDraft).not.toHaveBeenCalled();
});
it("retries the original uncertain send after the local leaf and revision change and retains the draft on transport failure", async () => {
  const f = fixture();
  f.client.submit.mockRejectedValueOnce(new Error("transport lost"));
  await expect(f.manager.sendMessage("question")).rejects.toThrow(
    "transport lost"
  );
  expect(draft.clearSubmittedDraft).not.toHaveBeenCalled();
  const original = structuredClone(f.client.submit.mock.calls[0][0]);
  f.detail.activeLeafId = "new-reading-leaf";
  f.state.sessionIndexMap.value.get("session")!.repositoryRevision = 9;
  await f.manager.sendMessage("question");
  expect(f.client.submit.mock.calls[1][0]).toEqual(original);
  expect(f.storage.persistSession).toHaveBeenCalledOnce();
  expect(f.detail.activeLeafId).toBe("new-reading-leaf");
});
it("retries a preparation conflict with the original branch, draft and operation identity", async () => {
  const f = fixture();
  f.client.submit.mockImplementationOnce(async () => {
    f.detail.activeLeafId = "root";
    throw Object.assign(new Error("Concurrent checkpoint"), {
      code: "SESSION_REVISION_CONFLICT",
    });
  });
  await f.manager.sendMessage("question", {
    temporaryModel: { profileId: "profile", modelId: "temporary" },
  });
  expect(f.client.submit).toHaveBeenCalledTimes(2);
  const [[first], [second]] = f.client.submit.mock.calls;
  expect(second).toEqual(first);
  expect(second.targetNodeId).toBe("user");
  expect(f.detail.activeLeafId).toBe("root");
  expect(draft.clearSubmittedDraft).toHaveBeenCalledOnce();
});
it("preserves a concurrent reading selection and declines to overwrite an unconfirmed edit", async () => {
  const f = fixture(),
    gate = deferred<ChatGenerationReceipt>();
  f.client.submit.mockReturnValueOnce(gate.promise);
  const sending = f.manager.sendMessage("question");
  await vi.waitFor(() => expect(f.client.submit).toHaveBeenCalledOnce());
  f.detail.activeLeafId = "root";
  f.detail.nodes.user.content = textMessageParts("new edit");
  f.storage.applyRuntimeSession.mockResolvedValue(false);
  gate.resolve(f.receipt);
  await sending;
  expect(f.detail.activeLeafId).toBe("root");
  expect(f.detail.nodes.user.content).toMatchObject([
    { type: "text", text: "new edit" },
  ]);
  expect(f.observer.attach).toHaveBeenCalledWith("session");
  expect(f.observer.watch).toHaveBeenCalledWith("run");
});
it("sends the saved tool-reply target when regenerating an unsplit VCP response", async () => {
  const f = fixture();
  f.detail.nodes.failed = f.node("failed", "user", "assistant");
  f.detail.nodes.failed.metadata = {
    toolReplyRecovery: {
      source: { nodeId: "failed", textEnd: 128 },
      state: "failed",
      retries: 2,
      limit: 2,
      message: "回复落空",
    },
  };
  await f.manager.regenerateFromNode("failed", {
    profileId: "other",
    modelId: "model",
  });
  expect(f.client.submit.mock.calls[0][0]).toMatchObject({
    mode: "reply",
    targetNodeId: "failed",
    retryToolReply: true,
    modelOverride: { profileId: "other", modelId: "model" },
  });
  f.detail.nodes.answer = f.node("answer", "failed", "assistant");
  f.detail.nodes.answer.metadata = {
    toolReplySource: { nodeId: "failed", textEnd: 128 },
  };
  await f.manager.regenerateFromNode("answer");
  expect(f.client.submit.mock.calls[1][0]).toMatchObject({
    mode: "reply",
    targetNodeId: "answer",
    retryToolReply: true,
  });
});
it("regenerates after the actual tool result and maps user continuation and reparse to explicit backend operations", async () => {
  const f = fixture();
  f.detail.nodes.tool = f.node("tool", "user", "tool");
  f.detail.nodes.failed = f.node("failed", "tool", "assistant");
  f.detail.activeLeafId = "failed";
  await f.manager.regenerateLastMessage();
  expect(f.client.submit.mock.calls[0][0]).toMatchObject({
    mode: "reply",
    targetNodeId: "tool",
  });
  await f.manager.continueGeneration("user");
  expect(f.client.submit.mock.calls[1][0]).toMatchObject({
    mode: "reply",
    targetNodeId: "user",
  });
  await f.manager.reparseNodeTools("failed", {
    profileId: "other",
    modelId: "model",
  });
  expect(f.client.submit.mock.calls[2][0]).toMatchObject({
    mode: "reparse",
    targetNodeId: "failed",
    modelOverride: { profileId: "other", modelId: "model" },
  });
});
it("starts a queued reply by its original task and returns promptly for a manually parked send", async () => {
  const f = fixture();
  const parked = {
    ...completed,
    id: "queued",
    status: "queued" as const,
    nodeIds: ["answer"],
    awaitingStart: true,
  };
  f.client.read.mockResolvedValue({ snapshot: parked });
  await f.manager.sendMessage("question");
  f.detail.nodes.answer = f.node("answer", "user", "assistant");
  f.client.list.mockResolvedValue([parked]);
  await f.manager.regenerateFromNode("answer", { sessionId: "session" });
  expect(f.client.start).toHaveBeenCalledWith("queued");
  expect(f.client.submit).toHaveBeenCalledOnce();
});

it("applies input completion only to the captured unchanged session draft", async () => {
  const f = fixture(),
    pending = deferred<string>();
  vi.mocked(completeChatInput).mockReturnValueOnce(pending.promise);
  const completion = f.manager.completeInput("question", {
    sessionId: "session",
    profileId: "other",
    modelId: "temporary",
  });
  await vi.waitFor(() => expect(completeChatInput).toHaveBeenCalled());
  f.state.currentSessionId.value = "another-session";
  pending.resolve(" completed");
  await completion;
  expect(completeChatInput).toHaveBeenCalledWith(
    "question",
    expect.objectContaining({ profileId: "other", modelId: "temporary" }),
    expect.any(String)
  );
  expect(draft.addContent).toHaveBeenCalledWith(
    " completed",
    "append",
    "session"
  );
});
it("preserves text edited while input completion is pending", async () => {
  const f = fixture(),
    pending = deferred<string>();
  vi.mocked(completeChatInput).mockReturnValueOnce(pending.promise);
  const completion = f.manager.completeInput("question");
  await vi.waitFor(() => expect(completeChatInput).toHaveBeenCalled());
  draft.getDraftSnapshot.mockReturnValue({
    text: "new draft",
    attachments: [],
    timestamp: 2,
  });
  pending.resolve(" late");
  await completion;
  expect(draft.addContent).not.toHaveBeenCalled();
});
it("replaces a pending completion and ignores its late result", async () => {
  const f = fixture(),
    first = deferred<string>(),
    second = deferred<string>();
  vi.mocked(completeChatInput)
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const before = f.manager.completeInput("question");
  await vi.waitFor(() => expect(completeChatInput).toHaveBeenCalledTimes(1));
  const after = f.manager.completeInput("question");
  await vi.waitFor(() => expect(completeChatInput).toHaveBeenCalledTimes(2));
  expect(cancelChatInputCompletion).toHaveBeenCalledWith(
    vi.mocked(completeChatInput).mock.calls[0][2]
  );
  second.resolve(" latest");
  await after;
  first.resolve(" stale");
  await before;
  expect(draft.addContent).toHaveBeenCalledTimes(1);
  expect(draft.addContent).toHaveBeenCalledWith(" latest", "append", "session");
});

it("passes request thinking with a temporary send and a one-off model retry", async () => {
  const f = fixture();
  const thinkingOverride = { reasoningEffort: "low" };
  await f.manager.sendMessage("question", {
    temporaryModel: { profileId: "profile", modelId: "alias" },
    thinkingOverride,
  });
  expect(f.client.submit.mock.calls[0][0]).toMatchObject({
    modelOverride: { profileId: "profile", modelId: "alias" },
    thinkingOverride,
  });
  await f.manager.regenerateFromNode("user", {
    profileId: "profile",
    modelId: "alias",
    thinkingOverride: { reasoningEffort: "" },
  });
  expect(f.client.submit.mock.calls[1][0]).toMatchObject({
    modelOverride: { profileId: "profile", modelId: "alias" },
    thinkingOverride: { reasoningEffort: "" },
  });
});
