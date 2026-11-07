// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  label: "main",
  client: {
    list: vi.fn(),
    get: vi.fn(),
    save: vi.fn(),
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
  requestSnapshots: { invalidateDeleted: vi.fn() },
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
        content: "",
        role: "system",
        status: "complete",
      },
      a: {
        id: "a",
        parentId: "root",
        childrenIds: [],
        content: "A",
        role: "assistant",
        status: "complete",
      },
      b: {
        id: "b",
        parentId: "root",
        childrenIds: [],
        content: "B",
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
  it("uses each draft baseline and advances queued writes only after its own receipts", async () => {
    const owner = await storage();
    const first = (await owner.loadSession("session"))!;
    const stale = structuredClone(first);
    first.detail.nodes.a.content = "First edit";
    await owner.persistSession(first.index, first.detail);
    first.detail.nodes.a.content = "Next edit";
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
    stale.detail.nodes.a.content = "Stale edit";
    state.client.save.mockRejectedValueOnce(
      Object.assign(new Error("Conflict"), {
        code: "SESSION_REVISION_CONFLICT",
      })
    );
    await expect(
      owner.persistSession(stale.index, stale.detail)
    ).rejects.toMatchObject({ code: "SESSION_REVISION_CONFLICT" });
    expect(state.client.save.mock.lastCall![0].expectedRevision).toBe(1);
    expect(stale.detail.nodes.a.content).toBe("Stale edit");
  });
  it("reuses the operation after a lost acknowledgement and waits for acceptance before exposing the new version", async () => {
    const owner = await storage();
    const current = (await owner.loadSession("session"))!;
    current.detail.nodes.a.content = "Accepted eventually";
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
  current.detail.nodes.a.content = "First";
  state.client.save.mockRejectedValueOnce(new Error("Lost acknowledgement"));
  await expect(
    owner.persistSession(current.index, current.detail)
  ).rejects.toThrow();
  current.detail.nodes.a.content = "Second";
  await owner.persistSession(current.index, current.detail);
  expect(
    state.client.save.mock.calls.map(([command]) => command.expectedRevision)
  ).toEqual([1, 1, 2]);
  expect(state.client.save.mock.calls[1][0]).toEqual(
    state.client.save.mock.calls[0][0]
  );
  expect(state.client.save.mock.calls[2][0].session.nodes.a.content).toBe(
    "Second"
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
  current.detail.nodes.a.content = "After metadata";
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
