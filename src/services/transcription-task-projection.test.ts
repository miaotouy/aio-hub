// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { TranscriptionTaskProjection } from "./transcription-task-projection";
import type {
  TranscriptionSubmit,
  TranscriptionTaskRecord,
} from "../shared/transcription/runtime";
const record = (
  command: TranscriptionSubmit,
  revision = 1
): TranscriptionTaskRecord => ({
  ...command,
  id: command.operationId,
  revision,
  createdAt: 1,
  status: "queued",
  attempts: 0,
  assetType: "image",
  path: "images/test.png",
  filename: "test.png",
});
const gate = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
function fixture() {
  let saved: TranscriptionSubmit[] = [];
  const storage = {
    load: vi.fn(async () => structuredClone(saved)),
    save: vi.fn(async (entries: TranscriptionSubmit[]) => {
      saved = structuredClone(entries);
    }),
  };
  const client = {
    submit: vi.fn(async (command: TranscriptionSubmit) => record(command)),
    list: vi.fn(async (_version?: string) => ({
      version: "one",
      tasks: [] as TranscriptionTaskRecord[],
    })),
    get: vi.fn(async (id: string) =>
      record({ operationId: id, assetId: "asset" })
    ),
    cancel: vi.fn(async (id: string) => ({
      ...record({ operationId: id, assetId: "asset" }, 2),
      status: "cancelled" as const,
    })),
    hide: vi.fn(async (_ids: string[]) => null),
  };
  return {
    client,
    storage,
    projection: new TranscriptionTaskProjection(client, storage),
  };
}
it("persists before dispatch and replays the identical uncertain command after reload", async () => {
  const f = fixture();
  f.client.submit.mockImplementationOnce(async (command) => {
    expect((await f.storage.load())[0]).toEqual(command);
    throw Error("reply lost");
  });
  const config = { customPrompt: "original" };
  await expect(f.projection.submit("asset", config)).rejects.toThrow(
    "reply lost"
  );
  config.customPrompt = "edited";
  expect(f.projection.pendingCount).toBe(1);
  await f.projection.refresh();
  expect(f.projection.error).toBe("reply lost");
  const fresh = new TranscriptionTaskProjection(f.client, f.storage);
  await fresh.recover();
  expect(f.client.submit.mock.calls[1][0]).toEqual(
    f.client.submit.mock.calls[0][0]
  );
  expect(f.client.submit.mock.calls[1][0].overrideConfig?.customPrompt).toBe(
    "original"
  );
  expect(fresh.pendingCount).toBe(0);
  expect(fresh.listTasks()).toHaveLength(1);
});
it("keeps accepted identity when durable outbox cleanup fails", async () => {
  const f = fixture();
  f.storage.save
    .mockImplementationOnce(async (entries) => {
      f.storage.load.mockResolvedValue(structuredClone(entries));
    })
    .mockRejectedValueOnce(Error("disk full"));
  await expect(f.projection.submit("asset")).rejects.toThrow("disk full");
  expect(f.projection.listTasks()).toHaveLength(1);
  expect(f.projection.pendingCount).toBe(1);
  await f.projection.recover();
  expect(f.client.submit.mock.calls[1][0].operationId).toBe(
    f.client.submit.mock.calls[0][0].operationId
  );
  expect(f.projection.pendingCount).toBe(0);
});
it("shares simultaneous submissions and never dispatches a command that could not be persisted", async () => {
  const f = fixture(),
    reply = gate<TranscriptionTaskRecord>();
  f.client.submit.mockImplementationOnce(() => reply.promise);
  const first = f.projection.submit("asset"),
    second = f.projection.submit("asset");
  expect(first).toBe(second);
  await vi.waitFor(() => expect(f.client.submit).toHaveBeenCalledTimes(1));
  reply.resolve(record(f.client.submit.mock.calls[0][0]));
  await first;
  f.storage.save.mockRejectedValueOnce(Error("disk full"));
  await expect(f.projection.submit("other")).rejects.toThrow("disk full");
  expect(f.client.submit).toHaveBeenCalledTimes(1);
});
it("discards stale lists that race acceptance or history cleanup", async () => {
  const f = fixture(),
    old = gate<{ version: string; tasks: TranscriptionTaskRecord[] }>();
  f.client.list.mockImplementationOnce(() => old.promise);
  const reading = f.projection.refresh();
  const task = await f.projection.submit("asset");
  f.client.list.mockResolvedValue({ version: "two", tasks: [task] });
  old.resolve({ version: "old", tasks: [] });
  await reading;
  expect(f.projection.listTasks()).toEqual([task]);
  const stale = gate<{ version: string; tasks: TranscriptionTaskRecord[] }>();
  f.client.list.mockImplementationOnce(() => stale.promise);
  const pending = f.projection.refresh();
  await f.projection.hide([task.id]);
  f.client.list.mockResolvedValue({ version: "three", tasks: [] });
  stale.resolve({ version: "two", tasks: [task] });
  await pending;
  expect(f.projection.listTasks()).toEqual([]);
});
it.each(["TRANSCRIPTION_ASSET_MISSING", "ASSET_REMOVAL_PENDING"])(
  "clears definitive %s rejection and preserves corrupt source",
  async (code) => {
    const f = fixture();
    f.client.submit.mockRejectedValueOnce(
      Object.assign(Error("missing"), { code })
    );
    await expect(f.projection.submit("asset")).rejects.toThrow("missing");
    expect(f.projection.pendingCount).toBe(0);
    expect(await f.storage.load()).toEqual([]);
    const fresh = new TranscriptionTaskProjection(f.client, {
      load: async () => [{ operationId: "bad", assetId: "" }],
      save: f.storage.save,
    });
    await expect(fresh.recover()).rejects.toThrow("记录损坏");
    expect(f.client.submit).toHaveBeenCalledTimes(1);
    expect(f.storage.save).toHaveBeenCalledTimes(2);
  }
);
it("updates cancellation only after the backend acknowledgement", async () => {
  const f = fixture(),
    task = await f.projection.submit("asset"),
    reply = gate<TranscriptionTaskRecord>();
  f.client.cancel.mockImplementationOnce(
    () => reply.promise as ReturnType<typeof f.client.cancel>
  );
  const pending = f.projection.cancel(task.id);
  expect(f.projection.listTasks()[0].status).toBe("queued");
  reply.resolve({ ...task, revision: 2, status: "cancelled" });
  await pending;
  expect(f.projection.listTasks()[0].status).toBe("cancelled");
});

it("keeps hidden history hidden when a delayed cancellation acknowledgement arrives", async () => {
  const f = fixture(),
    task = await f.projection.submit("asset"),
    reply = gate<TranscriptionTaskRecord>();
  f.client.cancel.mockImplementationOnce(
    () => reply.promise as ReturnType<typeof f.client.cancel>
  );
  const pending = f.projection.cancel(task.id);
  await f.projection.hide([task.id]);
  reply.resolve({ ...task, revision: 2, status: "cancelled" });
  await pending;
  expect(f.projection.listTasks()).toEqual([]);
});
