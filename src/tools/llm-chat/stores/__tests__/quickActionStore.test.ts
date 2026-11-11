// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { QuickActionSet } from "../../../../shared/quick-actions/types";
const client = vi.hoisted(() => ({ read: vi.fn(), mutate: vi.fn() }));
vi.mock("@/services/backend-quick-actions-client", () => ({
  backendQuickActionsClient: client,
}));
vi.mock("@/platform/core/env", () => ({ hasNativeRuntimeMarker: () => false }));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
import { useQuickActionStore } from "../quickActionStore";
const set = (): QuickActionSet => ({
  id: "saved",
  name: "saved",
  actions: [],
  isEnabled: true,
  updatedAt: "2026-11-10",
  repositoryRevision: "baseline",
});
beforeEach(() => {
  vi.resetAllMocks();
  setActivePinia(createPinia());
});
it("keeps a detached editor version when another window refreshes the projection", async () => {
  const store = useQuickActionStore();
  client.read
    .mockResolvedValueOnce({ revision: "one", sets: [set()] })
    .mockResolvedValueOnce({
      revision: "two",
      sets: [{ ...set(), name: "external", repositoryRevision: "newer" }],
    });
  await store.loadQuickActions();
  const draft = (await store.getQuickActionSet("saved"))!;
  draft.name = "local unsaved";
  await store.loadQuickActions();
  client.mutate.mockRejectedValueOnce(
    Object.assign(new Error("conflict"), { code: "QUICK_ACTION_CONFLICT" })
  );
  await expect(
    store.updateQuickActionSet(draft.id, draft)
  ).rejects.toMatchObject({ code: "QUICK_ACTION_CONFLICT" });
  expect(draft.name).toBe("local unsaved");
  expect(client.mutate.mock.calls[0][0].upserts[0].expectedRevision).toBe(
    "baseline"
  );
  expect(store.loadedSets.get("saved")?.name).toBe("external");
});
it("refreshes again when a change arrives during a pending read", async () => {
  const store = useQuickActionStore();
  let release!: (value: unknown) => void;
  client.read
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    )
    .mockResolvedValueOnce({
      revision: "latest",
      sets: [{ ...set(), name: "latest" }],
    });
  const first = store.loadQuickActions();
  const second = store.loadQuickActions();
  release({ revision: "stale", sets: [set()] });
  await Promise.all([first, second]);
  expect(client.read).toHaveBeenCalledTimes(2);
  expect(store.loadedSets.get("saved")?.name).toBe("latest");
});
it("preserves the current list after rejected atomic batch deletion", async () => {
  const store = useQuickActionStore();
  client.read.mockResolvedValue({ revision: "saved", sets: [set()] });
  await store.loadQuickActions();
  client.mutate.mockRejectedValueOnce(
    Object.assign(new Error("conflict"), { code: "QUICK_ACTION_CONFLICT" })
  );
  await expect(store.deleteQuickActionSets(["saved"])).rejects.toThrow(
    "conflict"
  );
  expect(store.quickActionSets.map((s) => s.id)).toEqual(["saved"]);
  expect(store.loadedSets.has("saved")).toBe(true);
});
it("retries an uncertain create with the same identity and original operation instead of creating a duplicate", async () => {
  const store = useQuickActionStore();
  client.mutate
    .mockRejectedValueOnce(new Error("reply lost"))
    .mockImplementationOnce(async (command) => ({
      revision: "accepted",
      sets: [{ id: command.upserts[0].set.id, revision: "record-version" }],
    }));
  await expect(store.createQuickActionSet("new")).rejects.toThrow("reply lost");
  const original = structuredClone(client.mutate.mock.calls[0][0]);
  client.read.mockResolvedValue({
    revision: "accepted",
    sets: [
      { ...original.upserts[0].set, repositoryRevision: "record-version" },
    ],
  });
  const id = await store.createQuickActionSet("new");
  expect(id).toBe(original.upserts[0].set.id);
  expect(client.mutate.mock.calls[1][0]).toEqual(original);
  expect(store.quickActionSets).toHaveLength(1);
});
