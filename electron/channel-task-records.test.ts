// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ChannelTaskRuntime } from "../src/background-runtime/channel-tasks";
import {
  ChannelTaskRecords,
  type ChannelTaskRecordFile,
  type ChannelTaskRecordStorage,
} from "../src/background-runtime/channel-task-records";
import { NodeTaskRecordStorage } from "../src/background-runtime/host/task-record-storage";
import type {
  ChannelTaskMetadata,
  ChannelTaskSubmit,
} from "../src/background-runtime/channel-task-protocol";
import type { ChannelModelServices } from "../src/llm-apis/execution/modelServices";
import type { LlmRequestOptions, LlmResponse } from "../src/llm-apis/types";

const runtimes: ChannelTaskRuntime[] = [],
  roots: string[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
  for (const root of roots.splice(0)) {
    if (
      path.dirname(path.resolve(root)) !== path.resolve(os.tmpdir()) ||
      !path.basename(root).startsWith("aio-task-records-")
    )
      throw Error("Unexpected cleanup path");
    await fs.rm(root, { recursive: true, force: true });
  }
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function memory(initial?: ChannelTaskRecordFile) {
  let file = structuredClone(initial);
  const storage: ChannelTaskRecordStorage = {
    read: vi.fn(async () => structuredClone(file)),
    write: vi.fn(async (value) => {
      file = structuredClone(value);
    }),
  };
  return { storage, snapshot: () => structuredClone(file) };
}
function fixture(
  storage: ChannelTaskRecordStorage,
  now = Date.now,
  dispose = async () => {}
) {
  const response = deferred<LlmResponse>();
  const sendRequest = vi.fn(
    (options: LlmRequestOptions) =>
      new Promise<LlmResponse>((resolve, reject) => {
        const abort = () => reject(new DOMException("cancelled", "AbortError"));
        if (options.signal?.aborted) abort();
        else options.signal?.addEventListener("abort", abort, { once: true });
        void response.promise.then((value) => {
          options.signal?.removeEventListener("abort", abort);
          resolve(value);
        });
      })
  );
  const scope: Awaited<ReturnType<ChannelModelServices["createScope"]>> = {
    revision: "config-1",
    getProfiles: () => [
      {
        id: "p",
        name: "fixture",
        type: "openai-compatible",
        enabled: true,
        baseUrl: "https://fixture.invalid/v1",
        apiKeys: [],
        models: [{ id: "m", name: "fixture" }],
      },
    ],
    sendRequest,
    sendEmbedding: vi.fn(),
    dispose: vi.fn(dispose),
  };
  const createScope = vi.fn(async () => scope);
  const runtime = new ChannelTaskRuntime(
    {
      createScope,
      records: new ChannelTaskRecords(storage, now),
    },
    {},
    now
  );
  runtimes.push(runtime);
  const input: ChannelTaskSubmit = {
    ownerId: runtime.ownerId,
    requestId: now() + ":" + randomUUID(),
    scope: {
      headers: {
        appName: "fixture",
        appVersion: "1",
        userAgent: "fixture",
        secChUa: "",
        secChUaPlatform: "Windows",
        acceptLanguage: "zh-CN",
      },
    },
    request: {
      kind: "chat",
      options: {
        profileId: "p",
        modelId: "m",
        messages: [{ role: "user", content: "private prompt" }],
        stream: true,
      },
    },
  };
  return {
    runtime,
    input,
    sendRequest,
    createScope,
    respond: response.resolve,
  };
}
const complete = async (f: ReturnType<typeof fixture>) => {
  f.respond({ content: "private result" });
  await vi.waitFor(() =>
    expect(f.runtime.read(f.input).task.status).toBe("succeeded")
  );
};

// Admission is a durable acknowledgement: a disk failure must not spend an upstream request.
it("waits for durable admission before opening a model scope", async () => {
  const m = memory(),
    written = deferred<void>();
  vi.mocked(m.storage.write).mockImplementationOnce(async (value) => {
    await written.promise;
    await m.storage.write(value);
  });
  const f = fixture(m.storage),
    admission = f.runtime.admit(f.input);
  await vi.waitFor(() => expect(m.storage.write).toHaveBeenCalledOnce());
  expect(f.createScope).not.toHaveBeenCalled();
  expect(f.sendRequest).not.toHaveBeenCalled();
  written.resolve();
  await admission;
  await vi.waitFor(() => expect(f.sendRequest).toHaveBeenCalledOnce());
  await complete(f);
});
it("reports failed admission and leaves the upstream untouched", async () => {
  const m = memory();
  vi.mocked(m.storage.write).mockRejectedValueOnce(Error("disk denied"));
  const f = fixture(m.storage);
  await expect(f.runtime.admit(f.input)).rejects.toMatchObject({
    code: "TASK_RECORD_STORAGE_FAILED",
  });
  await vi.waitFor(() =>
    expect(f.runtime.read(f.input).task.status).toBe("failed")
  );
  expect(f.runtime.read(f.input).error?.code).toBe(
    "TASK_RECORD_STORAGE_FAILED"
  );
  expect(f.createScope).not.toHaveBeenCalled();
  expect(f.sendRequest).not.toHaveBeenCalled();
});

// Recovery keeps the original identity and displayed cursor, with no implicit replay or cached result claims.
it("recovers in-flight metadata as interrupted without replaying the original request", async () => {
  const m = memory(),
    f = fixture(m.storage);
  await f.runtime.admit(f.input);
  await vi.waitFor(() => expect(f.sendRequest).toHaveBeenCalledOnce());
  const next = fixture(memory(m.snapshot()).storage);
  await next.runtime.ready();
  const read = next.runtime.read({ ...f.input, cursor: 7 });
  expect(read).toMatchObject({
    task: {
      status: "interrupted",
      resultAvailable: false,
      configurationRevision: "config-1",
    },
    cursor: 7,
    resetRequired: false,
    events: [],
    error: { code: "TASK_INTERRUPTED", retryable: false },
  });
  expect(next.runtime.list()).toEqual([read.task]);
  expect(next.runtime.cancel(f.input)).toEqual(read.task);
  await expect(next.runtime.admit(f.input)).rejects.toMatchObject({
    code: "TASK_OWNER_CHANGED",
  });
  expect(next.createScope).not.toHaveBeenCalled();
  expect(f.sendRequest).toHaveBeenCalledOnce();
});
it("keeps an unconsumed completion across restart and durably forgets it on release", async () => {
  const m = memory(),
    f = fixture(m.storage);
  await f.runtime.admit(f.input);
  await complete(f);
  const saved = memory(m.snapshot()),
    next = fixture(saved.storage);
  await next.runtime.ready();
  expect(next.runtime.read(f.input)).toMatchObject({
    task: { status: "succeeded", resultAvailable: false },
    error: { code: "TASK_RESULT_UNAVAILABLE" },
  });
  expect(() =>
    next.runtime.readOutput({ ...f.input, assetId: "old", offset: 0 })
  ).toThrow(expect.objectContaining({ code: "TASK_RESULT_UNAVAILABLE" }));
  vi.mocked(saved.storage.write).mockRejectedValueOnce(Error("disk denied"));
  await expect(next.runtime.releasePersisted(f.input)).rejects.toMatchObject({
    code: "TASK_RECORD_STORAGE_FAILED",
  });
  expect(next.runtime.list()).toHaveLength(1);
  await expect(next.runtime.releasePersisted(f.input)).resolves.toMatchObject({
    status: "released",
  });
  const third = fixture(memory(saved.snapshot()).storage);
  await third.runtime.ready();
  expect(third.runtime.list()).toEqual([]);
  expect(third.sendRequest).not.toHaveBeenCalled();
});
it("delivers a successful upstream result even if its terminal journal write fails", async () => {
  let clock = Date.now();
  const m = memory(),
    f = fixture(m.storage, () => clock);
  await f.runtime.admit(f.input);
  await vi.waitFor(() => expect(f.sendRequest).toHaveBeenCalledOnce());
  vi.mocked(m.storage.write).mockRejectedValueOnce(Error("disk full"));
  await complete(f);
  expect(f.runtime.read(f.input)).toMatchObject({
    result: { content: "private result" },
    task: { status: "succeeded" },
    recordWarning: { code: "TASK_RECORD_STORAGE_FAILED", retryable: false },
  });
  const next = fixture(memory(m.snapshot()).storage);
  await next.runtime.ready();
  expect(next.runtime.read(f.input).task.status).toBe("interrupted");
  clock += 10 * 60_000 + 1;
  expect(f.runtime.read(f.input)).toMatchObject({
    task: { status: "interrupted", resultAvailable: false },
    error: { code: "TASK_INTERRUPTED" },
  });
  expect(f.runtime.list()).toMatchObject([{ status: "interrupted" }]);
  await expect(f.runtime.shutdown()).resolves.toBeUndefined();
  expect(f.runtime.list()).toMatchObject([{ status: "interrupted" }]);
});

// Bounded retention and explicit projection protect the metadata store as traffic accumulates.
it("bounds retention, prioritizes active records and expires terminal lookups consistently", async () => {
  let now = Date.now();
  const m = memory(),
    records = new ChannelTaskRecords(m.storage, () => now);
  const metadata = (
    index: number,
    status: ChannelTaskMetadata["status"] = "succeeded"
  ): ChannelTaskMetadata => ({
    ownerId: randomUUID(),
    requestId: now + ":" + String(index).padStart(16, "0"),
    kind: "chat",
    profileId: "p",
    modelId: "m",
    status,
    createdAt: now - 1000,
    finishedAt: status === "running" ? undefined : now + index,
  });
  const active = metadata(0, "running");
  await records.put(active);
  const values = Array.from({ length: 260 }, (_, i) => metadata(i + 1));
  await Promise.all(values.map((value) => records.put(value)));
  expect(records.list()).toHaveLength(256);
  expect(records.get(active)?.status).toBe("running");
  expect(records.get(values[0])).toBeUndefined();
  expect(records.get(values.at(-1)!)).toBeDefined();
  now += 8 * 24 * 60 * 60_000;
  expect(records.get(values.at(-1)!)).toBeUndefined();
  expect(records.list()).toMatchObject([{ status: "running" }]);
});
it("writes only metadata and recovers after a malformed file is repaired", async () => {
  const m = memory(),
    f = fixture(m.storage);
  await f.runtime.admit(f.input);
  await complete(f);
  expect(JSON.stringify(m.snapshot())).not.toContain("private");
  const storage: ChannelTaskRecordStorage = {
    read: vi
      .fn()
      .mockResolvedValueOnce({ version: 1, records: [{ broken: true }] })
      .mockResolvedValue(m.snapshot()),
    write: vi.fn(async () => {}),
  };
  const records = new ChannelTaskRecords(storage);
  await expect(records.ready()).rejects.toThrow("请求记录格式无效");
  expect(storage.write).not.toHaveBeenCalled();
  await records.ready();
  expect(records.list()).toHaveLength(1);
});
it("persists atomic records, preserves malformed bytes and reads through mounted private storage", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-task-records-"));
  roots.push(root);
  const storage = new NodeTaskRecordStorage(root),
    f = fixture(storage);
  await f.runtime.admit(f.input);
  await complete(f);
  const records = new ChannelTaskRecords(new NodeTaskRecordStorage(root));
  await records.ready();
  expect(records.get(f.input)?.status).toBe("succeeded");
  const target = path.join(root, "llm-runtime", "task-records.json");
  await fs.writeFile(target, "{broken", "utf8");
  await expect(new ChannelTaskRecords(storage).ready()).rejects.toThrow();
  expect(await fs.readFile(target, "utf8")).toBe("{broken");
  await fs.rename(
    path.join(root, "llm-runtime"),
    path.join(root, "redirected")
  );
  await fs.symlink(
    path.join(root, "redirected"),
    path.join(root, "llm-runtime"),
    process.platform === "win32" ? "junction" : "dir"
  );
  await expect(storage.read()).rejects.toThrow();
  await storage.write({ version: 1, records: [] });
  await expect(storage.read()).resolves.toEqual({ version: 1, records: [] });
  expect(
    await fs.readFile(
      path.join(root, "redirected", "task-records.json"),
      "utf8"
    )
  ).toBe(JSON.stringify({ version: 1, records: [] }));
});

// Accepted channel work retains its owner through upstream completion, physical disposal and the terminal journal write.
it("excludes restore through channel execution and physical cleanup, then reloads restored history", async () => {
  const m = memory(),
    entered = deferred<void>(),
    release = deferred<void>();
  const f = fixture(m.storage, Date.now, async () => {
    entered.resolve();
    await release.promise;
  });
  await f.runtime.admit(f.input);
  try {
    await expect(
      f.runtime.withRepositoryRestore(async () => {})
    ).rejects.toMatchObject({ code: "REPOSITORY_CHANNELS_ACTIVE" });
    f.respond({ content: "finished" });
    await entered.promise;
    await expect(
      f.runtime.withRepositoryRestore(async () => {})
    ).rejects.toMatchObject({ code: "REPOSITORY_CHANNELS_ACTIVE" });
  } finally {
    release.resolve();
  }
  await vi.waitFor(() =>
    expect(f.runtime.read(f.input).task.status).toBe("succeeded")
  );
  await vi.waitFor(async () => {
    await f.runtime.withRepositoryRestore(() =>
      f.runtime.archiveScope(async () => {
        await expect(f.runtime.admit(f.input)).rejects.toMatchObject({
          code: "REPOSITORY_RESTORING",
        });
        await m.storage.write({ version: 1, records: [] });
      }, true)
    );
  });
  await f.runtime.ready();
  expect(f.runtime.list()).toEqual([]);
});
