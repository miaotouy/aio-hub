// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, expect, it, vi } from "vitest";
import { reactive } from "vue";
import type { QuickActionSet } from "../../../../../shared/quick-actions/types";
const client = vi.hoisted(() => ({ read: vi.fn(), mutate: vi.fn() }));
vi.mock("@/services/backend-quick-actions-client", () => ({
  backendQuickActionsClient: client,
}));
import { useQuickActionStorage } from "../useQuickActionStorage";
const draft = (): QuickActionSet => ({
  id: crypto.randomUUID(),
  name: "draft",
  actions: [],
  updatedAt: "2026-11-10",
  isEnabled: true,
  repositoryRevision: "original",
});
const receipt = (id: string, revision: string) => ({
  revision: "library-" + revision,
  sets: [{ id, revision }],
});
beforeEach(() => vi.resetAllMocks());
it("queues edits from the same reactive draft using acknowledged versions without replacing unsaved text", async () => {
  const storage = useQuickActionStorage(),
    set = reactive(draft());
  let finish!: (value: ReturnType<typeof receipt>) => void;
  client.mutate
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    )
    .mockResolvedValueOnce(receipt(set.id, "third"));
  const first = storage.saveSetContent(set.id, set);
  await vi.waitFor(() => expect(client.mutate).toHaveBeenCalledTimes(1));
  set.name = "later";
  const second = storage.saveSetContent(set.id, set);
  expect(client.mutate.mock.calls[0][0].upserts[0].set.name).toBe("draft");
  finish(receipt(set.id, "second"));
  await first;
  await second;
  expect(client.mutate.mock.calls[1][0].upserts[0]).toMatchObject({
    expectedRevision: "second",
    set: { name: "later" },
  });
  expect(set.repositoryRevision).toBe("third");
  expect(set.name).toBe("later");
});
it("replays an uncertain command before a later edit and keeps the original target", async () => {
  const storage = useQuickActionStorage(),
    set = draft();
  client.mutate
    .mockRejectedValueOnce(new Error("reply lost"))
    .mockResolvedValueOnce(receipt(set.id, "accepted"))
    .mockResolvedValueOnce(receipt(set.id, "later"));
  await expect(storage.saveSetContent(set.id, set)).rejects.toThrow(
    "reply lost"
  );
  const original = structuredClone(client.mutate.mock.calls[0][0]);
  set.name = "new local edit";
  await storage.saveSetContent(set.id, set);
  expect(client.mutate.mock.calls[1][0]).toEqual(original);
  expect(client.mutate.mock.calls[2][0].upserts[0]).toMatchObject({
    expectedRevision: "accepted",
    set: { id: set.id, name: "new local edit" },
  });
});
it("keeps stale editor versions through definitive conflicts and allows an explicit retry after transient failure", async () => {
  const storage = useQuickActionStorage(),
    set = draft();
  client.mutate
    .mockRejectedValueOnce(
      Object.assign(new Error("changed"), { code: "QUICK_ACTION_CONFLICT" })
    )
    .mockResolvedValueOnce(receipt(set.id, "accepted"));
  await expect(storage.saveSetContent(set.id, set)).rejects.toMatchObject({
    code: "QUICK_ACTION_CONFLICT",
  });
  set.name = "retained";
  await storage.saveSetContent(set.id, set);
  expect(client.mutate.mock.calls[1][0].upserts[0].expectedRevision).toBe(
    "original"
  );
  expect(client.mutate.mock.calls[1][0].operationId).not.toBe(
    client.mutate.mock.calls[0][0].operationId
  );
  expect(set.name).toBe("retained");
});
it("does not enqueue a write for a mismatched editor target", async () => {
  const set = draft();
  await expect(
    useQuickActionStorage().saveSetContent("other", set)
  ).rejects.toThrow("目标");
  expect(client.mutate).not.toHaveBeenCalled();
});
it("retries uncertain atomic deletions with their original versions and operation id", async () => {
  const storage = useQuickActionStorage(),
    set = draft();
  client.mutate
    .mockRejectedValueOnce(new Error("timeout"))
    .mockResolvedValueOnce({
      revision: "done",
      sets: [{ id: set.id, revision: null }],
    });
  await expect(storage.deleteSets([set])).rejects.toThrow("timeout");
  const original = structuredClone(client.mutate.mock.calls[0][0]);
  await storage.deleteSets([set]);
  expect(client.mutate.mock.calls[1][0]).toEqual(original);
  expect(original.deletes).toEqual([
    { id: set.id, expectedRevision: "original" },
  ]);
});
