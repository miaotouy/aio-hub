// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  getMessageText,
  textMessageParts,
} from "../../../../shared/chat/content";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reactive, watch } from "vue";
const state = vi.hoisted(() => ({
  label: "main",
  client: {
    list: vi.fn(),
    get: vi.fn(),
    save: vi.fn(),
    importSession: vi.fn(),
    mutateTree: vi.fn(),
    updateIndex: vi.fn(),
    delete: vi.fn(),
    saveFolders: vi.fn(),
    refreshFile: vi.fn(),
    materialize: vi.fn(),
    reconcile: vi.fn(),
    diagnostics: vi.fn(),
    clearQuarantine: vi.fn(),
  },
}));
vi.mock("@/services/backend-sessions-client", () => ({
  backendSessionsClient: state.client,
}));
vi.mock("@/platform/native/window", () => ({
  getCurrentWindow: () => ({ label: state.label }),
}));
vi.mock("../../services/requestSnapshots", () => ({
  requestSnapshots: { invalidateDeleted: vi.fn(), invalidateRestored: vi.fn() },
}));
import type { SessionSnapshot } from "@/shared/runtime/sessions";
const snapshot = (): SessionSnapshot => ({
  index: {
    id: "session",
    name: "Session",
    messageCount: 2,
    createdAt: "2026-11-07",
    updatedAt: "2026-11-07",
    repositoryRevision: 1,
  },
  detail: {
    id: "session",
    repositoryRevision: 1,
    rootNodeId: "root",
    activeLeafId: "a",
    updatedAt: "2026-11-07",
    history: [],
    historyIndex: -1,
    nodes: {
      root: {
        id: "root",
        parentId: null,
        childrenIds: ["a", "b"],
        content: [],
        role: "system",
        status: "complete",
      },
      a: {
        id: "a",
        parentId: "root",
        childrenIds: [],
        content: textMessageParts("A"),
        role: "assistant",
        status: "complete",
      },
      b: {
        id: "b",
        parentId: "root",
        childrenIds: [],
        content: textMessageParts("B"),
        role: "assistant",
        status: "complete",
      },
    },
  },
  contentHash: "fixture",
});
async function storage(label = "main") {
  vi.resetModules();
  state.label = label;
  return (await import("./useChatStorageSeparated")).useChatStorageSeparated();
}
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  state.client.get.mockImplementation(async () => structuredClone(snapshot()));
  state.client.list.mockImplementation(async () => ({
    sessions: [snapshot().index],
    favoriteFolders: [],
    folderRevision: 0,
    issues: [],
    legacySelection: "session",
  }));
  state.client.save.mockImplementation(async (command) => ({
    id: command.session.id,
    revision: command.expectedRevision + 1,
    contentHash: "accepted",
    deleted: false,
  }));
});
describe("session command adapter", () => {
  it("sends history on explicit restore even with unchanged messages, then leaves it to the repository on ordinary saves", async () => {
    const owner = await storage();
    const { index, detail } = (await owner.loadSession("session"))!;
    detail.history = [
      {
        isSnapshot: true,
        actionTag: "INITIAL_STATE",
        timestamp: 1,
        context: {},
        snapshot: structuredClone(detail.nodes),
      },
    ];
    detail.historyIndex = 0;
    state.client.importSession.mockResolvedValueOnce({ revision: 2 });
    await owner.importSession(index, detail);
    expect(state.client.importSession.mock.calls[0][0].session.history).toEqual(
      detail.history
    );
    detail.nodes.a.content = textMessageParts("New question");
    await owner.persistSession(index, detail);
    const [command] = state.client.save.mock.calls[0];
    expect(command.expectedRevision).toBe(2);
    expect(getMessageText(command.session.nodes.a)).toBe("New question");
    expect(command.session.history).toEqual([]);
    expect(detail.history[0]).toMatchObject({
      snapshot: { a: { content: textMessageParts("A") } },
    });
  });
  it("reloads the saved session without an editable file and adopts its current revision", async () => {
    const owner = await storage();
    await owner.loadSession("session");
    const accepted = snapshot();
    accepted.index.repositoryRevision = accepted.detail.repositoryRevision = 90;
    accepted.detail.nodes.a.status = "error";
    accepted.detail.nodes.a.metadata = { error: "连接被对端重置" };
    state.client.get.mockResolvedValue(structuredClone(accepted));
    state.client.refreshFile.mockRejectedValueOnce(
      Object.assign(new Error("会话编辑文件不存在"), {
        code: "SESSION_FILE_MISSING",
      })
    );
    const loaded = (await owner.loadSession("session", true))!;
    expect(loaded.detail.nodes.a).toMatchObject({
      status: "error",
      metadata: { error: "连接被对端重置" },
    });
    expect(loaded.index.repositoryRevision).toBe(90);
    await owner.persistSession(loaded.index, loaded.detail);
    expect(state.client.save).not.toHaveBeenCalled();
    loaded.detail.nodes.b.content = textMessageParts("next edit");
    await owner.persistSession(loaded.index, loaded.detail);
    expect(state.client.save.mock.calls[0][0].expectedRevision).toBe(90);
  });
  it.each(["INVALID_SESSION_FILE", "SESSION_REVISION_CONFLICT"])(
    "keeps the current draft when importing an external file fails (%s)",
    async (code) => {
      const owner = await storage();
      const current = (await owner.loadSession("session"))!;
      current.detail.nodes.a.content = textMessageParts("local edit");
      state.client.get.mockClear();
      state.client.refreshFile.mockRejectedValueOnce(
        Object.assign(new Error("external edit rejected"), { code })
      );
      await expect(owner.loadSession("session", true)).rejects.toMatchObject({
        code,
      });
      expect(getMessageText(current.detail.nodes.a)).toBe("local edit");
      expect(state.client.get).not.toHaveBeenCalled();
    }
  );
  it("releases saved projections while retaining unsaved drafts and failed writes", async () => {
    const owner = await storage();
    const saved = (await owner.loadSession("session"))!;
    const release = vi.fn();
    await owner.releaseIfSaved(saved.index, saved.detail, release);
    expect(release).toHaveBeenCalledOnce();
    saved.detail.nodes.a.content = textMessageParts("unsaved edit");
    release.mockClear();
    await owner.releaseIfSaved(saved.index, saved.detail, release);
    expect(release).not.toHaveBeenCalled();
    state.client.save.mockRejectedValueOnce(Error("transport lost"));
    await expect(
      owner.persistSession(saved.index, saved.detail)
    ).rejects.toThrow("transport lost");
    await owner.releaseIfSaved(saved.index, saved.detail, release);
    expect(release).not.toHaveBeenCalled();
  });
  it("keeps reading positions independent per window without writing shared content", async () => {
    const main = await storage();
    const first = (await main.loadSession("session"))!;
    first.detail.activeLeafId = "b";
    first.detail.nodes.root.lastSelectedChildId = "b";
    first.detail.updatedAt = "2026-11-08";
    await main.persistSession(first.index, first.detail);
    expect(state.client.save).not.toHaveBeenCalled();
    const side = await storage("side");
    expect((await side.loadSession("session"))!.detail.activeLeafId).toBe("a");
    await side.updateCurrentSessionId(null);
    const reopened = await storage("main");
    expect((await reopened.loadSession("session"))!.detail.activeLeafId).toBe(
      "b"
    );
    expect((await reopened.loadSessionsIndex()).currentSessionId).toBe(
      "session"
    );
  });
  it("restores a following tail onto appended descendants after reopening, while keeping an explicit earlier reading position", async () => {
    const owner = await storage();
    const current = (await owner.loadSession("session"))!;
    await owner.persistSession(current.index, current.detail);
    const next = snapshot();
    next.index.repositoryRevision = next.detail.repositoryRevision = 2;
    next.detail.nodes.a.childrenIds = ["guidance"];
    next.detail.nodes.guidance = {
      ...next.detail.nodes.a,
      id: "guidance",
      parentId: "a",
      childrenIds: [],
      role: "user",
      content: textMessageParts("指导"),
    };
    next.detail.activeLeafId = "guidance";
    state.client.get.mockResolvedValue(structuredClone(next));
    const reopened = await storage();
    const loaded = (await reopened.loadSession("session"))!;
    expect(loaded.detail.activeLeafId).toBe("guidance");
    loaded.detail.activeLeafId = "a";
    await reopened.persistSession(loaded.index, loaded.detail);
    const pinned = await storage();
    expect((await pinned.loadSession("session"))!.detail.activeLeafId).toBe(
      "a"
    );
    expect(state.client.save).not.toHaveBeenCalled();
  });
  it("does not save a pre-projection tree with the newer revision while preparing a send", async () => {
    const owner = await storage();
    const current = (await owner.loadSession("session"))!;
    const incoming = snapshot();
    incoming.index.repositoryRevision = incoming.detail.repositoryRevision = 2;
    incoming.detail.nodes.a.content = textMessageParts("New checkpoint");
    const applying = owner.applyRuntimeSession(current.index, current.detail, incoming);
    await owner.persistSession(current.index, current.detail);
    expect(await applying).toBe(true);
    expect(getMessageText(current.detail.nodes.a)).toBe("New checkpoint");
    expect(state.client.save).not.toHaveBeenCalled();
  });
  it("uses each draft baseline and advances queued writes only after its own receipts", async () => {
    const owner = await storage();
    const first = (await owner.loadSession("session"))!;
    const stale = structuredClone(first);
    first.detail.nodes.a.content = textMessageParts("First edit");
    await owner.persistSession(first.index, first.detail);
    first.detail.nodes.a.content = textMessageParts("Next edit");
    await owner.persistSession(first.index, first.detail);
    expect(
      state.client.save.mock.calls.map(([command]) => command.expectedRevision)
    ).toEqual([1, 2]);
    state.client.get.mockResolvedValue({
      ...snapshot(),
      index: { ...snapshot().index, repositoryRevision: 9 },
      detail: { ...snapshot().detail, repositoryRevision: 9 },
    });
    await owner.loadSession("session");
    stale.detail.nodes.a.content = textMessageParts("Stale edit");
    state.client.save.mockRejectedValueOnce(
      Object.assign(new Error("Conflict"), {
        code: "SESSION_REVISION_CONFLICT",
      })
    );
    await expect(
      owner.persistSession(stale.index, stale.detail)
    ).rejects.toMatchObject({ code: "SESSION_REVISION_CONFLICT" });
    expect(state.client.save.mock.lastCall![0].expectedRevision).toBe(1);
    expect(stale.detail.nodes.a.content).toEqual(
      textMessageParts("Stale edit")
    );
  });
  it("reuses the operation after a lost acknowledgement and waits for acceptance before exposing the new version", async () => {
    const owner = await storage();
    const current = (await owner.loadSession("session"))!;
    current.detail.nodes.a.content = textMessageParts("Accepted eventually");
    state.client.save.mockRejectedValueOnce(new Error("Lost acknowledgement"));
    await expect(
      owner.persistSession(current.index, current.detail)
    ).rejects.toThrow("Lost acknowledgement");
    expect(current.detail.repositoryRevision).toBe(1);
    await owner.persistSession(current.index, current.detail);
    expect(state.client.save.mock.calls[0][0]).toEqual(
      state.client.save.mock.calls[1][0]
    );
    expect(current.detail.repositoryRevision).toBe(2);
  });
});

it("resolves a lost content acknowledgement before accepting a newer checkpoint", async () => {
  const owner = await storage();
  const current = (await owner.loadSession("session"))!;
  current.detail.nodes.a.content = textMessageParts("First");
  state.client.save.mockRejectedValueOnce(new Error("Lost acknowledgement"));
  await expect(
    owner.persistSession(current.index, current.detail)
  ).rejects.toThrow();
  current.detail.nodes.a.content = textMessageParts("Second");
  await owner.persistSession(current.index, current.detail);
  expect(
    state.client.save.mock.calls.map(([command]) => command.expectedRevision)
  ).toEqual([1, 1, 2]);
  expect(state.client.save.mock.calls[1][0]).toEqual(
    state.client.save.mock.calls[0][0]
  );
  expect(state.client.save.mock.calls[2][0].session.nodes.a.content).toEqual(
    textMessageParts("Second")
  );
  expect(current.detail.repositoryRevision).toBe(3);
});
it("replays metadata and folder commands, serializes folder versions and keeps content tied to its own metadata receipts", async () => {
  const owner = await storage();
  const current = (await owner.loadSession("session"))!;
  state.client.updateIndex.mockImplementation(async (command) => ({
    id: command.id,
    revision: command.expectedRevision + 1,
  }));
  state.client.updateIndex.mockRejectedValueOnce(
    new Error("Lost metadata acknowledgement")
  );
  current.index.name = "Renamed";
  await expect(owner.saveSessionIndex(current.index)).rejects.toThrow();
  await owner.saveSessionIndex(current.index);
  expect(state.client.updateIndex.mock.calls[1][0]).toEqual(
    state.client.updateIndex.mock.calls[0][0]
  );
  current.detail.nodes.a.content = textMessageParts("After metadata");
  await owner.persistSession(current.index, current.detail);
  expect(state.client.save.mock.lastCall![0].expectedRevision).toBe(3);
  const first = [
    { id: "one", name: "One", createdAt: "2026", updatedAt: "2026" },
  ];
  state.client.saveFolders.mockImplementation(async (command) => ({
    revision: command.expectedRevision + 1,
  }));
  state.client.saveFolders.mockRejectedValueOnce(
    new Error("Lost folder acknowledgement")
  );
  await expect(owner.saveSessions([], null, first)).rejects.toThrow();
  await Promise.all([
    owner.saveSessions([], null, first),
    owner.saveSessions([], null, [...first, { ...first[0], id: "two" }]),
  ]);
  expect(state.client.saveFolders.mock.calls[1][0]).toEqual(
    state.client.saveFolders.mock.calls[0][0]
  );
  expect(
    state.client.saveFolders.mock.calls.map(
      ([command]) => command.expectedRevision
    )
  ).toEqual([0, 0, 1]);
});
it("retries a delete acknowledgement without a new deletion command", async () => {
  const owner = await storage();
  await owner.loadSession("session");
  state.client.delete.mockRejectedValueOnce(
    new Error("Lost delete acknowledgement")
  );
  state.client.delete.mockResolvedValueOnce({
    id: "session",
    revision: 2,
    deleted: true,
  });
  await expect(owner.deleteSession("session")).rejects.toThrow();
  await owner.deleteSession("session");
  expect(state.client.delete.mock.calls[1][0]).toEqual(
    state.client.delete.mock.calls[0][0]
  );
});

it("does not advance an older folder editor through an unrelated newer catalog read", async () => {
  const owner = await storage();
  const first = await owner.loadSessionsIndex();
  state.client.list.mockResolvedValueOnce({
    sessions: [],
    favoriteFolders: [
      { id: "other", name: "Other", createdAt: "2026", updatedAt: "2026" },
    ],
    folderRevision: 8,
    issues: [],
    legacySelection: null,
  });
  await owner.loadSessionsIndex();
  first.favoriteFolders.push({
    id: "mine",
    name: "Mine",
    createdAt: "2026",
    updatedAt: "2026",
  });
  state.client.saveFolders.mockRejectedValueOnce(
    Object.assign(new Error("Conflict"), { code: "SESSION_REVISION_CONFLICT" })
  );
  await expect(
    owner.saveSessions([], null, first.favoriteFolders)
  ).rejects.toMatchObject({ code: "SESSION_REVISION_CONFLICT" });
  expect(state.client.saveFolders.mock.lastCall![0].expectedRevision).toBe(0);
  expect(first.favoriteFolders.map((folder) => folder.id)).toEqual(["mine"]);
});

describe("accepted tree projection adapter", () => {
  const accepted = () => {
    const next = snapshot();
    next.index.repositoryRevision = next.detail.repositoryRevision = 2;
    next.detail.nodes.a.content = textMessageParts("Accepted edit");
    return {
      receipt: {
        id: "session",
        revision: 2,
        contentHash: "accepted",
        deleted: false,
        targetNodeId: "a",
      },
      snapshot: next,
    };
  };
  it("keeps the accepted tree readable by synchronous subscribers during undo", async () => {
    const owner = await storage();
    const current = reactive((await owner.loadSession("session"))!);
    const observed: string[] = [];
    const stop = watch(
      () => getMessageText(current.detail.nodes.a),
      (text) => observed.push(text),
      { flush: "sync" }
    );
    state.client.mutateTree.mockResolvedValueOnce(accepted());
    try {
      await owner.mutateTree(current.index, current.detail, { kind: "undo" });
      expect(observed).toEqual(["Accepted edit"]);
      expect(current.detail.repositoryRevision).toBe(2);
    } finally {
      stop();
    }
  });
  it("publishes only after acceptance and retains a reading switch made while waiting", async () => {
    const owner = await storage(),
      current = (await owner.loadSession("session"))!;
    let finish!: (value: ReturnType<typeof accepted>) => void;
    state.client.mutateTree.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const job = owner.mutateTree(current.index, current.detail, {
      kind: "edit",
      nodeId: "a",
      content: "Accepted edit",
    });
    await vi.waitFor(() =>
      expect(state.client.mutateTree).toHaveBeenCalledOnce()
    );
    expect(current.detail.nodes.a.content).toEqual(textMessageParts("A"));
    expect(current.detail.repositoryRevision).toBe(1);
    current.detail.activeLeafId = "b";
    current.detail.nodes.root.lastSelectedChildId = "b";
    finish(accepted());
    await job;
    expect(current.detail.nodes.a.content).toEqual(
      textMessageParts("Accepted edit")
    );
    expect(current.detail.activeLeafId).toBe("b");
    expect(current.detail.nodes.root.lastSelectedChildId).toBe("b");
    expect(current.detail.repositoryRevision).toBe(2);
    expect(state.client.save).not.toHaveBeenCalled();
    expect(state.client.mutateTree.mock.calls[0][0]).toMatchObject({
      id: "session",
      expectedRevision: 1,
      mutation: { kind: "edit", nodeId: "a" },
    });
  });
  it("resolves the same uncertain tree operation before an autosave without writing the pre-command tree back", async () => {
    const owner = await storage(),
      current = (await owner.loadSession("session"))!;
    state.client.mutateTree
      .mockRejectedValueOnce(new Error("Connection lost"))
      .mockResolvedValueOnce(accepted());
    await expect(
      owner.mutateTree(current.index, current.detail, {
        kind: "toggle",
        nodeId: "a",
      })
    ).rejects.toThrow("Connection lost");
    expect(current.detail.nodes.a.content).toEqual(textMessageParts("A"));
    await owner.persistSession(current.index, current.detail);
    expect(state.client.mutateTree).toHaveBeenCalledTimes(2);
    expect(state.client.mutateTree.mock.calls[1][0]).toEqual(
      state.client.mutateTree.mock.calls[0][0]
    );
    expect(state.client.save).not.toHaveBeenCalled();
    expect(current.detail.nodes.a.content).toEqual(
      textMessageParts("Accepted edit")
    );
    expect(current.detail.repositoryRevision).toBe(2);
  });
  it.each(["editor retry", "autosave", "new editor"] as const)(
    "recovers a branch via %s and accepts an independent identical branch",
    async (recovery) => {
      const owner = await storage();
      const current = (await owner.loadSession("session"))!;
      const first = accepted();
      const second = accepted();
      second.receipt.revision = 3;
      second.snapshot.index.repositoryRevision =
        second.snapshot.detail.repositoryRevision = 3;
      const mutation = {
        kind: "branchFromEdit",
        nodeId: "a",
        content: "Same branch content",
      } as const;
      function addBranch(reply: typeof first, id: string) {
        const nodes = reply.snapshot.detail.nodes;
        nodes[id] = {
          ...nodes.a,
          id,
          content: textMessageParts(mutation.content),
        };
        nodes.root.childrenIds.push(id);
        reply.receipt.targetNodeId = id;
      }
      addBranch(first, "first-branch");
      addBranch(second, "first-branch");
      addBranch(second, "second-branch");
      state.client.mutateTree
        .mockRejectedValueOnce(new Error("Connection lost"))
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(second);

      const original = {};
      await expect(
        owner.mutateTree(current.index, current.detail, mutation, original)
      ).rejects.toThrow("Connection lost");
      if (recovery === "autosave")
        await owner.persistSession(current.index, current.detail);
      if (recovery !== "new editor") {
        await owner.mutateTree(current.index, current.detail, mutation, original);
        expect(current.detail.nodes.root.childrenIds).toEqual([
          "a",
          "b",
          "first-branch",
        ]);
      }

      await owner.mutateTree(current.index, current.detail, mutation, {});
      expect(current.detail.nodes.root.childrenIds).toEqual([
        "a",
        "b",
        "first-branch",
        "second-branch",
      ]);
      expect(state.client.mutateTree).toHaveBeenCalledTimes(3);
      const [lost, replay, fresh] = state.client.mutateTree.mock.calls.map(
        ([command]) => command
      );
      expect(replay.operationId).toBe(lost.operationId);
      expect(fresh.operationId).not.toBe(lost.operationId);
      expect(fresh.expectedRevision).toBe(2);
    }
  );
  it("preserves content changed during an accepted command without rebasing the local draft", async () => {
    const owner = await storage(),
      current = (await owner.loadSession("session"))!;
    let finish!: (value: ReturnType<typeof accepted>) => void;
    state.client.mutateTree.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const job = owner.mutateTree(current.index, current.detail, {
      kind: "delete",
      nodeId: "b",
    });
    const rejection = expect(job).rejects.toMatchObject({
      code: "SESSION_DRAFT_CHANGED",
    });
    await vi.waitFor(() =>
      expect(state.client.mutateTree).toHaveBeenCalledOnce()
    );
    current.detail.nodes.a.content = textMessageParts(
      "Unsaved streaming content"
    );
    finish(accepted());
    await rejection;
    expect(current.detail.nodes.a.content).toEqual(
      textMessageParts("Unsaved streaming content")
    );
    expect(current.detail.nodes.b).toBeDefined();
    expect(current.detail.repositoryRevision).toBe(1);
  });
  it("adopts the latest tree when a checkpoint overtakes the edit receipt", async () => {
    const owner = await storage(),
      current = (await owner.loadSession("session"))!;
    state.client.mutateTree.mockResolvedValueOnce({
      ...accepted(),
      snapshot: null,
    });
    const latest = accepted().snapshot;
    latest.index.repositoryRevision = latest.detail.repositoryRevision = 3;
    latest.index.name = "Updated";
    state.client.get.mockResolvedValueOnce(latest);
    await owner.mutateTree(current.index, current.detail, {
      kind: "edit",
      nodeId: "a",
      content: "Accepted edit",
    });
    expect(current.detail.repositoryRevision).toBe(3);
    expect(current.index.name).toBe("Updated");
    expect(getMessageText(current.detail.nodes.a)).toBe("Accepted edit");
    await owner.persistSession(current.index, current.detail);
    expect(state.client.save).not.toHaveBeenCalled();
    expect(state.client.mutateTree).toHaveBeenCalledOnce();
  });
});

it.each(["normal receipt", "lost receipt"] as const)(
  "serializes consecutive tree intents through this draft's own accepted projections (%s)",
  async (delivery) => {
    const owner = await storage(),
      current = (await owner.loadSession("session"))!;
    const first = snapshot(),
      second = snapshot();
    first.index.repositoryRevision = first.detail.repositoryRevision = 2;
    first.detail.nodes.a.content = textMessageParts("First command");
    second.index.repositoryRevision = second.detail.repositoryRevision = 3;
    second.detail.nodes.a.content = textMessageParts("First command");
    second.detail.nodes.b.content = textMessageParts("Second command");
    if (delivery === "lost receipt")
      state.client.mutateTree.mockRejectedValueOnce(new Error("Connection lost"));
    state.client.mutateTree
      .mockResolvedValueOnce({
        receipt: {
          id: "session",
          revision: 2,
          contentHash: "first",
          deleted: false,
        },
        snapshot: first,
      })
      .mockResolvedValueOnce({
        receipt: {
          id: "session",
          revision: 3,
          contentHash: "second",
          deleted: false,
        },
        snapshot: second,
      });
    const a = owner.mutateTree(current.index, current.detail, {
      kind: "edit",
      nodeId: "a",
      content: "First command",
    });
    if (delivery === "lost receipt")
      await expect(a).rejects.toThrow("Connection lost");
    await Promise.all([
      ...(delivery === "normal receipt" ? [a] : []),
      owner.mutateTree(current.index, current.detail, {
        kind: "edit",
        nodeId: "b",
        content: "Second command",
      }),
    ]);
    expect(
      state.client.mutateTree.mock.calls.map(
        ([command]) => command.expectedRevision
      )
    ).toEqual(delivery === "lost receipt" ? [1, 1, 2] : [1, 2]);
    expect(current.detail.nodes.a.content).toEqual(
      textMessageParts("First command")
    );
    expect(current.detail.nodes.b.content).toEqual(
      textMessageParts("Second command")
    );
    expect(current.detail.repositoryRevision).toBe(3);
    expect(state.client.save).not.toHaveBeenCalled();
  }
);

describe("backend generation projections", () => {
  async function live() {
    const owner = await storage();
    const saved = snapshot();
    saved.detail.nodes.a.status = "waiting";
    state.client.get.mockResolvedValueOnce(structuredClone(saved));
    const current = (await owner.loadSession("session"))!;
    const projection = await import("./runtimeSessionView");
    return { owner, current, saved, projection };
  }
  it("accepts the final reply after repeated live usage reports without treating them as local edits", async () => {
    const { owner, current: loaded, saved, projection } = await live();
    const current = reactive(loaded);
    for (const count of [2, 5]) {
      const usage = {
        promptTokens: 100,
        completionTokens: count,
        totalTokens: 100 + count,
      };
      projection.projectRuntimeMetadata(current.detail, "a", {
        ...current.detail.nodes.a.metadata,
        usage,
        providerUsage: usage,
        estimatedUsage: undefined,
        usageIncomplete: true,
        contentTokens: count,
      });
      expect(current.detail.nodes.a.metadata?.usage?.completionTokens).toBe(
        count
      );
      await owner.persistSession(current.index, current.detail);
      expect(state.client.save).not.toHaveBeenCalled();
    }
    const accepted = structuredClone(saved);
    accepted.index.repositoryRevision = accepted.detail.repositoryRevision = 2;
    accepted.detail.nodes.a.content = textMessageParts("Final reply");
    accepted.detail.nodes.a.status = "complete";
    accepted.detail.nodes.a.metadata = {
      usageIncomplete: false,
      contentTokens: 10,
    };
    expect(
      await owner.applyRuntimeSession(current.index, current.detail, accepted)
    ).toBe(true);
    expect(getMessageText(current.detail.nodes.a)).toBe("Final reply");
    expect(current.detail.nodes.a.status).toBe("complete");
    expect(current.detail.nodes.a.metadata?.usageIncomplete).toBe(false);
    await owner.persistSession(current.index, current.detail);
    expect(state.client.save).not.toHaveBeenCalled();
  });
  it("preserves explicit metadata edits made after live usage was shown", async () => {
    const { owner, current, saved, projection } = await live();
    projection.projectRuntimeMetadata(current.detail, "a", {
      contentTokens: 2,
    });
    current.detail.nodes.a.metadata = {
      ...current.detail.nodes.a.metadata,
      modelId: "edited",
    };
    expect(
      projection.projectRuntimeMetadata(current.detail, "a", {
        contentTokens: 5,
      })
    ).toBe(false);
    const accepted = structuredClone(saved);
    accepted.index.repositoryRevision = accepted.detail.repositoryRevision = 2;
    expect(
      await owner.applyRuntimeSession(current.index, current.detail, accepted)
    ).toBe(false);
    expect(current.detail.nodes.a.metadata?.modelId).toBe("edited");
  });
  it("keeps message text and the session tree readable by synchronous subscribers while accepting a checkpoint", async () => {
    const { owner, current: loaded, saved } = await live();
    const current = reactive(loaded);
    const observed: string[] = [];
    const stop = watch(
      () => getMessageText(current.detail.nodes.a),
      (text) => observed.push(text),
      { flush: "sync" }
    );
    const accepted = structuredClone(saved);
    accepted.index.repositoryRevision = accepted.detail.repositoryRevision = 2;
    accepted.detail.nodes.a.content = textMessageParts("Accepted reply");
    accepted.detail.nodes.a.status = "complete";
    try {
      expect(
        await owner.applyRuntimeSession(current.index, current.detail, accepted)
      ).toBe(true);
      expect(observed[observed.length - 1]).toBe("Accepted reply");
      expect(current.detail.nodes.a.status).toBe("complete");
    } finally {
      stop();
    }
  });
  it("updates changed checkpoint fields without waking unchanged historical message consumers", async () => {
    const { owner, current: loaded, saved } = await live();
    const current = reactive(loaded);
    current.detail.nodes.root.lastSelectedChildId = "b";
    const historyChanged = vi.fn();
    const textChanged = vi.fn();
    const stopHistory = watch(
      () => [
        current.detail.nodes.root.content,
        current.detail.nodes.root.childrenIds,
        current.detail.nodes.root.lastSelectedChildId,
        current.detail.nodes.b.content,
      ],
      historyChanged,
      { flush: "sync" }
    );
    const stopText = watch(() => current.detail.nodes.a.content, textChanged, {
      flush: "sync",
    });
    try {
      const accepted = structuredClone(saved);
      accepted.index.repositoryRevision =
        accepted.detail.repositoryRevision = 2;
      accepted.detail.nodes.a.status = "complete";
      expect(
        await owner.applyRuntimeSession(current.index, current.detail, accepted)
      ).toBe(true);
      expect(current.detail.nodes.a.status).toBe("complete");
      expect(historyChanged).not.toHaveBeenCalled();
      expect(textChanged).not.toHaveBeenCalled();

      const changed = structuredClone(accepted);
      changed.index.repositoryRevision = changed.detail.repositoryRevision = 3;
      changed.detail.nodes.a.content = textMessageParts("Updated reply");
      expect(
        await owner.applyRuntimeSession(current.index, current.detail, changed)
      ).toBe(true);
      expect(getMessageText(current.detail.nodes.a)).toBe("Updated reply");
      expect(textChanged).toHaveBeenCalledTimes(1);
      expect(historyChanged).not.toHaveBeenCalled();
    } finally {
      stopHistory();
      stopText();
    }
  });
  it("shows streaming text and reasoning without sending them back as editor changes, then adopts the accepted checkpoint in place", async () => {
    const { owner, current, saved, projection } = await live(),
      node = current.detail.nodes.a,
      nodes = current.detail.nodes;
    current.detail.activeLeafId = "b";
    current.detail.nodes.root.lastSelectedChildId = "b";
    expect(
      projection.projectRuntimeStream(current.detail, "a", [
        { id: "body", type: "text", text: "A streamed" },
        { id: "thought", type: "reasoning", text: "thinking" },
      ])
    ).toBe(true);
    await owner.persistSession(current.index, current.detail);
    expect(state.client.save).not.toHaveBeenCalled();
    const accepted = structuredClone(saved);
    accepted.index.repositoryRevision = accepted.detail.repositoryRevision = 2;
    accepted.detail.nodes.a.content = textMessageParts("A streamed final");
    accepted.detail.nodes.a.status = "complete";
    expect(
      await owner.applyRuntimeSession(current.index, current.detail, accepted)
    ).toBe(true);
    expect(current.detail.nodes).toBe(nodes);
    expect(current.detail.nodes.a).toBe(node);
    expect(node.content).toEqual(textMessageParts("A streamed final"));
    expect(current.detail.activeLeafId).toBe("b");
    expect(current.detail.nodes.root.lastSelectedChildId).toBe("b");
    await owner.persistSession(current.index, current.detail);
    expect(state.client.save).not.toHaveBeenCalled();
  });
  it("follows appended guidance in an accepted checkpoint while retaining a separately chosen branch", async () => {
    const { owner, current, saved } = await live();
    const accepted = structuredClone(saved);
    accepted.index.repositoryRevision = accepted.detail.repositoryRevision = 2;
    accepted.detail.nodes.a.status = "complete";
    accepted.detail.nodes.a.childrenIds = ["guidance"];
    accepted.detail.nodes.guidance = {
      ...accepted.detail.nodes.a,
      id: "guidance",
      parentId: "a",
      childrenIds: [],
      role: "user",
      content: textMessageParts("追加指导"),
    };
    accepted.detail.activeLeafId = "guidance";
    expect(
      await owner.applyRuntimeSession(current.index, current.detail, accepted)
    ).toBe(true);
    expect(current.detail.activeLeafId).toBe("guidance");
    current.detail.activeLeafId = "b";
    const next = structuredClone(accepted);
    next.index.repositoryRevision = next.detail.repositoryRevision = 3;
    next.detail.nodes.guidance.childrenIds = ["reply"];
    next.detail.nodes.reply = {
      ...next.detail.nodes.a,
      id: "reply",
      parentId: "guidance",
      childrenIds: [],
      content: textMessageParts("后续回复"),
    };
    next.detail.activeLeafId = "reply";
    expect(
      await owner.applyRuntimeSession(current.index, current.detail, next)
    ).toBe(true);
    expect(current.detail.activeLeafId).toBe("b");
    await owner.persistSession(current.index, current.detail);
    expect(state.client.save).not.toHaveBeenCalled();
  });
  it("keeps an explicit edit to an owned message while backend snapshots and further stream updates arrive", async () => {
    const { owner, current, saved, projection } = await live();
    projection.projectRuntimeStream(current.detail, "a", [
      { id: "body", type: "text", text: "A streamed" },
      { id: "thought", type: "reasoning", text: "thinking" },
    ]);
    current.detail.nodes.a.content = textMessageParts("Local edit");
    const accepted = structuredClone(saved);
    accepted.index.repositoryRevision = accepted.detail.repositoryRevision = 2;
    accepted.detail.nodes.a.content = textMessageParts("Backend final");
    expect(
      await owner.applyRuntimeSession(current.index, current.detail, accepted)
    ).toBe(false);
    expect(
      projection.projectRuntimeStream(current.detail, "a", [
        { id: "body", type: "text", text: "Later frame" },
        { id: "thought", type: "reasoning", text: "later" },
      ])
    ).toBe(false);
    expect(current.detail.nodes.a.content).toEqual(
      textMessageParts("Local edit")
    );
    expect(current.detail.repositoryRevision).toBe(1);
    expect(state.client.save).not.toHaveBeenCalled();
  });
  it("preserves unrelated unsaved edits and rejects stale runtime snapshots", async () => {
    const { owner, current, saved } = await live();
    current.detail.nodes.b.content = textMessageParts("Edited branch");
    const incoming = structuredClone(saved);
    incoming.index.repositoryRevision = incoming.detail.repositoryRevision = 2;
    expect(
      await owner.applyRuntimeSession(current.index, current.detail, incoming)
    ).toBe(false);
    expect(current.detail.nodes.b.content).toEqual(
      textMessageParts("Edited branch")
    );
    current.detail.nodes.b.content = textMessageParts("B");
    expect(
      await owner.applyRuntimeSession(current.index, current.detail, incoming)
    ).toBe(true);
    expect(
      await owner.applyRuntimeSession(current.index, current.detail, saved)
    ).toBe(false);
    expect(current.detail.repositoryRevision).toBe(2);
  });
  it("preserves an edit made while a runtime checkpoint's baseline hash is pending", async () => {
    const { owner, current, saved } = await live();
    const incoming = structuredClone(saved);
    incoming.index.repositoryRevision = incoming.detail.repositoryRevision = 2;
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const hash = vi
      .spyOn(crypto.subtle, "digest")
      .mockImplementationOnce(async (...args) => {
        await gate;
        return digest(...args);
      });
    try {
      const applying = owner.applyRuntimeSession(
        current.index,
        current.detail,
        incoming
      );
      await vi.waitFor(() => expect(hash).toHaveBeenCalled());
      current.detail.nodes.b.content = textMessageParts("Edit during hashing");
      release();
      expect(await applying).toBe(false);
      expect(getMessageText(current.detail.nodes.b)).toBe(
        "Edit during hashing"
      );
      expect(current.detail.repositoryRevision).toBe(1);
    } finally {
      release();
      hash.mockRestore();
    }
  });
  it("keeps stream reconciliation drafts independent and skips identical stream content", async () => {
    const { owner, current: loaded, projection } = await live();
    const current = reactive(loaded);
    const shown = textMessageParts("Streamed text");
    expect(projection.projectRuntimeStream(current.detail, "a", shown)).toBe(
      true
    );
    const contentChanged = vi.fn();
    const stop = watch(() => current.detail.nodes.a.content, contentChanged, {
      flush: "sync",
    });
    try {
      expect(
        projection.projectRuntimeStream(
          current.detail,
          "a",
          structuredClone(shown)
        )
      ).toBe(false);
      expect(contentChanged).not.toHaveBeenCalled();
      const draft = projection.runtimeDraft(current.index, current.detail);
      draft.nodes.a.content[0].text = "Changed clone";
      expect(
        projection.runtimeDraft(current.index, current.detail).nodes.a.content
      ).toEqual(textMessageParts("A"));
      expect(getMessageText(current.detail.nodes.a)).toBe("Streamed text");
      await owner.persistSession(current.index, current.detail);
      expect(state.client.save).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });
  it("submits an explicit tree command without checkpointing projected stream text as authored content", async () => {
    const { owner, current, saved, projection } = await live();
    projection.projectRuntimeStream(current.detail, "a", [
      { id: "body", type: "text", text: "A streamed" },
      { id: "thought", type: "reasoning", text: "thinking" },
    ]);
    const accepted = structuredClone(saved);
    accepted.index.repositoryRevision = accepted.detail.repositoryRevision = 2;
    accepted.detail.nodes.b.isEnabled = false;
    state.client.mutateTree.mockResolvedValueOnce({
      receipt: { id: "session", revision: 2 },
      snapshot: accepted,
    });
    await owner.mutateTree(current.index, current.detail, {
      kind: "toggle",
      nodeId: "b",
    });
    expect(state.client.save).not.toHaveBeenCalled();
    expect(state.client.mutateTree.mock.calls[0][0].expectedRevision).toBe(1);
    expect(current.detail.nodes.b.isEnabled).toBe(false);
    await owner.persistSession(current.index, current.detail);
    expect(state.client.save).not.toHaveBeenCalled();
  });
});
