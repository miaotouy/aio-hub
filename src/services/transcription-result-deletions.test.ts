// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { TranscriptionResultSaves } from "./transcription-result-editor";
import { TranscriptionResultDeletes } from "./transcription-result-deletions";
import type {
  TranscriptionResultDelete,
  TranscriptionResultSnapshot,
} from "../shared/transcription/results";
function fixture() {
  let commands: TranscriptionResultDelete[] = [],
    current: TranscriptionResultSnapshot = {
      assetId: "asset",
      revision: "a".repeat(64),
      text: "original",
    };
  const receipts = new Map<string, TranscriptionResultSnapshot>();
  const storage = {
    load: vi.fn(async () => structuredClone(commands)),
    save: vi.fn(async (next: TranscriptionResultDelete[]) => {
      commands = structuredClone(next);
    }),
  };
  const client = {
    deleteResult: vi.fn(async (command: TranscriptionResultDelete) => {
      expect(
        (await storage.load()).find(
          (c) => c.operationId === command.operationId
        )
      ).toEqual(command);
      const prior = receipts.get(command.operationId);
      if (prior) return structuredClone(prior);
      if (command.expectedRevision !== current.revision)
        throw Object.assign(Error("conflict"), {
          code: "TRANSCRIPTION_RESULT_CONFLICT",
        });
      current = {
        assetId: command.assetId,
        revision: "b".repeat(64),
        text: null,
      };
      receipts.set(command.operationId, structuredClone(current));
      return structuredClone(current);
    }),
  };
  return {
    storage,
    client,
    queue: new TranscriptionResultDeletes(client, storage),
    snapshot: () => structuredClone(current),
    remote: () => {
      current = { assetId: "asset", revision: "c".repeat(64), text: "newer" };
    },
  };
}
it("persists before deleting and recovers a lost receipt without deleting newer content", async () => {
  const f = fixture(),
    baseline = f.snapshot(),
    remove = f.client.deleteResult.getMockImplementation()!;
  f.client.deleteResult.mockImplementationOnce(async (c) => {
    await remove(c);
    throw Error("reply lost");
  });
  await expect(f.queue.remove(baseline)).rejects.toThrow("reply lost");
  f.remote();
  const reopened = new TranscriptionResultDeletes(f.client, f.storage);
  const editor = new TranscriptionResultSaves(
    {
      readResult: async () => f.snapshot(),
      saveResult: async () => f.snapshot(),
    },
    { load: async () => [], save: async () => {} },
    reopened
  );
  const draft = await editor.open("asset");
  expect(draft.snapshot.text).toBe("newer");
  expect(f.client.deleteResult.mock.calls[1][0]).toEqual(
    f.client.deleteResult.mock.calls[0][0]
  );
  expect(f.snapshot().text).toBe("newer");
  expect(await f.storage.load()).toEqual([]);
  await draft.remove();
  expect(f.client.deleteResult.mock.calls[2][0].expectedRevision).toBe(
    "c".repeat(64)
  );
  expect(draft.snapshot.text).toBeNull();
});
it("reuses the accepted operation if durable cleanup fails", async () => {
  const f = fixture(),
    baseline = f.snapshot(),
    save = f.storage.save.getMockImplementation()!;
  f.storage.save
    .mockImplementationOnce(save)
    .mockRejectedValueOnce(Error("disk full"));
  await expect(f.queue.remove(baseline)).rejects.toThrow("disk full");
  f.remote();
  await f.queue.remove(baseline);
  expect(f.client.deleteResult.mock.calls[1][0]).toEqual(
    f.client.deleteResult.mock.calls[0][0]
  );
  expect(f.snapshot().text).toBe("newer");
});
it("retains uncertain deletion commands and clears a stale confirmation without changing remote content", async () => {
  const f = fixture(),
    baseline = f.snapshot();
  f.client.deleteResult.mockRejectedValueOnce(Error("unavailable"));
  await expect(f.queue.remove(baseline)).rejects.toThrow("unavailable");
  expect(await f.storage.load()).toHaveLength(1);
  f.remote();
  await expect(f.queue.remove(baseline)).rejects.toMatchObject({
    code: "TRANSCRIPTION_RESULT_CONFLICT",
  });
  expect(await f.storage.load()).toEqual([]);
  expect(f.snapshot().text).toBe("newer");
});
it("never deletes if its command cannot be persisted and preserves a corrupt outbox", async () => {
  const f = fixture();
  f.storage.save.mockRejectedValueOnce(Error("disk full"));
  await expect(f.queue.remove(f.snapshot())).rejects.toThrow("disk full");
  expect(f.client.deleteResult).not.toHaveBeenCalled();
  f.storage.load.mockResolvedValueOnce([
    { operationId: "bad", assetId: "asset", expectedRevision: "bad" },
  ]);
  const fresh = new TranscriptionResultDeletes(f.client, f.storage);
  await expect(fresh.recover("asset")).rejects.toThrow("记录损坏");
  expect(f.client.deleteResult).not.toHaveBeenCalled();
});

it.each(["ASSET_REMOVAL_PENDING", "TRANSCRIPTION_ASSET_MISSING"])(
  "clears an unaccepted %s deletion without retrying it on reopen",
  async (code) => {
    const f = fixture();
    f.client.deleteResult.mockRejectedValueOnce(
      Object.assign(Error("asset removed"), { code })
    );
    await expect(f.queue.remove(f.snapshot())).rejects.toMatchObject({ code });
    expect(await f.storage.load()).toEqual([]);
    await new TranscriptionResultDeletes(f.client, f.storage).recover("asset");
    expect(f.client.deleteResult).toHaveBeenCalledTimes(1);
    expect(f.snapshot().text).toBe("original");
  }
);
