// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { TranscriptionResultSaves } from "./transcription-result-editor";
import type {
  TranscriptionResultSave,
  TranscriptionResultSnapshot,
} from "../shared/transcription/results";
function fixture() {
  let commands: TranscriptionResultSave[] = [],
    current: TranscriptionResultSnapshot = {
      assetId: "asset",
      revision: "a".repeat(64),
      text: "original",
    },
    version = 10;
  const receipts = new Map<string, TranscriptionResultSnapshot>();
  const storage = {
    load: vi.fn(async () => structuredClone(commands)),
    save: vi.fn(async (next: TranscriptionResultSave[]) => {
      commands = structuredClone(next);
    }),
  };
  const client = {
    readResult: vi.fn(async () => structuredClone(current)),
    saveResult: vi.fn(async (command: TranscriptionResultSave) => {
      const replay = receipts.get(command.operationId);
      if (replay) return structuredClone(replay);
      expect(
        (await storage.load()).find(
          (c) => c.operationId === command.operationId
        )
      ).toEqual(command);
      if (command.expectedRevision !== current.revision)
        throw Object.assign(Error("conflict"), {
          code: "TRANSCRIPTION_RESULT_CONFLICT",
        });
      current = {
        assetId: command.assetId,
        revision: String(++version).repeat(32),
        text: command.text,
      };
      receipts.set(command.operationId, structuredClone(current));
      return structuredClone(current);
    }),
  };
  return {
    storage,
    client,
    queue: new TranscriptionResultSaves(client, storage),
    current: () => current,
    remote: (text: string) => {
      current = { ...current, text, revision: String(++version).repeat(32) };
    },
  };
}
it("writes before dispatch and recovers the original uncertain body after reload", async () => {
  const f = fixture(),
    save = f.client.saveResult.getMockImplementation()!;
  f.client.saveResult.mockImplementationOnce(async (command) => {
    await save(command);
    throw Error("reply lost");
  });
  const draft = await f.queue.open("asset");
  await expect(draft.save("pending 中文")).rejects.toThrow("reply lost");
  const fresh = new TranscriptionResultSaves(f.client, f.storage),
    reopened = await fresh.open("asset");
  expect(reopened.snapshot.text).toBe("pending 中文");
  await reopened.save(reopened.snapshot.text!);
  expect(f.client.saveResult.mock.calls[1][0]).toEqual(
    f.client.saveResult.mock.calls[0][0]
  );
  expect(await f.storage.load()).toEqual([]);
  expect(f.current().text).toBe("pending 中文");
});
it("keeps the accepted identity if durable cleanup fails and saves later edits after confirming it", async () => {
  const f = fixture(),
    draft = await f.queue.open("asset"),
    save = f.storage.save.getMockImplementation()!;
  f.storage.save
    .mockImplementationOnce(save)
    .mockRejectedValueOnce(Error("disk full"));
  await expect(draft.save("first")).rejects.toThrow("disk full");
  await draft.save("second");
  expect(f.client.saveResult.mock.calls[1][0]).toEqual(
    f.client.saveResult.mock.calls[0][0]
  );
  expect(f.client.saveResult.mock.calls[2][0].expectedRevision).not.toBe(
    "a".repeat(64)
  );
  expect(f.current().text).toBe("second");
});
it("keeps independent drafts revision-bound and clears only definitive rejection commands", async () => {
  const f = fixture(),
    first = await f.queue.open("asset"),
    second = await f.queue.open("asset");
  await first.save("remote");
  await expect(second.save("local")).rejects.toMatchObject({
    code: "TRANSCRIPTION_RESULT_CONFLICT",
  });
  expect(second.snapshot.text).toBe("original");
  expect(f.current().text).toBe("remote");
  expect(await f.storage.load()).toEqual([]);
});
it("does not dispatch when the command cannot be persisted", async () => {
  const f = fixture(),
    draft = await f.queue.open("asset");
  f.storage.save.mockRejectedValueOnce(Error("disk full"));
  await expect(draft.save("local")).rejects.toThrow("disk full");
  expect(f.client.saveResult).not.toHaveBeenCalled();
  expect(f.current().text).toBe("original");
});
it("keeps newer remote content intact when an older accepted operation is recovered", async () => {
  const f = fixture(),
    draft = await f.queue.open("asset"),
    save = f.client.saveResult.getMockImplementation()!;
  f.client.saveResult.mockImplementationOnce(async (c) => {
    await save(c);
    throw Error("reply lost");
  });
  await expect(draft.save("first")).rejects.toThrow();
  f.remote("newer");
  await expect(draft.save("local edit")).rejects.toMatchObject({
    code: "TRANSCRIPTION_RESULT_CONFLICT",
  });
  expect(f.current().text).toBe("newer");
});
it("preserves a corrupt outbox and never sends its commands", async () => {
  const f = fixture();
  f.storage.load.mockResolvedValueOnce([
    {
      operationId: "bad",
      assetId: "asset",
      text: "draft",
      expectedRevision: "bad",
    },
  ]);
  await expect(f.queue.open("asset")).rejects.toThrow("记录损坏");
  expect(f.storage.save).not.toHaveBeenCalled();
  expect(f.client.saveResult).not.toHaveBeenCalled();
});

it.each(["ASSET_REMOVAL_PENDING", "TRANSCRIPTION_ASSET_MISSING"])(
  "clears a rejected %s edit without losing the open draft",
  async (code) => {
    const f = fixture(),
      draft = await f.queue.open("asset");
    f.client.saveResult.mockRejectedValueOnce(
      Object.assign(Error("asset removed"), { code })
    );
    await expect(draft.save("local draft")).rejects.toMatchObject({ code });
    expect(await f.storage.load()).toEqual([]);
    expect(draft.snapshot.text).toBe("original");
    expect(f.current().text).toBe("original");
  }
);
