// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { NodeToolRuntimeStorage } from "../node-storage";
import { BackendToolRuntime } from "../runtime";
import { BackendToolRegistry } from "../registry";
import { LEGACY_ASYNC_FILE, LEGACY_ASYNC_BACKUP } from "../legacy-async";
import { projectAsyncTask } from "../../../shared/runtime/async-task-projection";
import { createAsyncTaskProcessor } from "../../chat/pipeline/processors/async-task-processor";
import type { PipelineContext } from "../../../shared/chat/pipeline/types";
const logger = { debug() {}, info() {}, warn() {}, error() {} };
let root: string;
const runtimes: BackendToolRuntime[] = [];
const stores: NodeToolRuntimeStorage[] = [];
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-legacy-tasks-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.allSettled(runtimes.splice(0).map((r) => r.shutdown()));
  await Promise.all(stores.splice(0).map((s) => s.close()));
  await fs.rm(root, { recursive: true, force: true });
});
function task(id = "task_123_old", status = "completed") {
  return {
    taskId: id,
    requestId: "request-1",
    toolId: "retired-tool",
    methodName: "run",
    toolName: "旧工具执行",
    args: { text: "saved private input" },
    createdAt: 1,
    startedAt: 2,
    completedAt: status === "running" ? undefined : 3,
    status,
    result: status === "running" ? undefined : "旧结果你好",
    cancellable: true,
    resultAssetIds: ["asset-1"],
    progressLogs: [{ timestamp: 2, message: "处理中", percent: 50 }],
    progress: 50,
    progressMessage: "处理中",
    unknownLegacyField: "preserved in backup",
  };
}
async function source(tasks = [task()]) {
  const bytes = Buffer.from(
    "\ufeff" +
      JSON.stringify({
        version: "1.0.0",
        tasks: Object.fromEntries(tasks.map((t) => [t.taskId, t])),
      })
  );
  await fs.mkdir(path.join(root, "tool-calling"), { recursive: true });
  await fs.writeFile(path.join(root, LEGACY_ASYNC_FILE), bytes);
  return bytes;
}
function storage() {
  const s = new NodeToolRuntimeStorage(root);
  stores.push(s);
  return s;
}
function runtime(s = storage()) {
  const registry = new BackendToolRegistry(logger);
  const r = new BackendToolRuntime(registry, s);
  runtimes.push(r);
  return r;
}
const backup = (bytes: Buffer) =>
  path.join(
    root,
    LEGACY_ASYNC_BACKUP +
      createHash("sha256").update(bytes).digest("hex") +
      ".json"
  );
it("preserves exact legacy bytes, stable IDs, assets and cold results across restart and context reads", async () => {
  const bytes = await source([task(), task("task_running", "running")]);
  const r = runtime();
  await r.initialize();
  const saved = (await r.read("task_123_old")).snapshot;
  expect(saved.result).toBe("旧结果你好");
  expect(projectAsyncTask(saved)).toMatchObject({
    taskId: "task_123_old",
    requestId: "request-1",
    startedAt: 2,
    completedAt: 3,
    resultAssetIds: ["asset-1"],
    result: "旧结果你好",
    args: {},
  });
  expect((await r.read("task_running")).snapshot).toMatchObject({
    status: "interrupted",
    error: { code: "RUNTIME_INTERRUPTED" },
  });
  expect(await fs.readFile(backup(bytes))).toEqual(bytes);
  expect(await fs.readFile(path.join(root, LEGACY_ASYNC_FILE))).toEqual(bytes);
  expect((await r.history({})).tasks.map((t) => t.id).sort()).toEqual([
    "task_123_old",
    "task_running",
  ]);
  await r.shutdown();
  const next = runtime();
  await next.initialize();
  expect((await next.history({})).tasks).toHaveLength(2);
  const context = {
    sharedData: new Map(),
    logs: [],
    messages: [
      {
        role: "user",
        _historyRole: "tool",
        content: JSON.stringify({ taskId: "task_123_old" }),
      },
    ],
  } as unknown as PipelineContext;
  const processor = createAsyncTaskProcessor({
    logger,
    resolveAsset: async (id) => ({
      id,
      type: "image",
      name: "Saved image",
      mimeType: "image/png",
      source: { kind: "asset-library", path: "saved.png" },
    }),
    getTasks: () => ({
      getTask: async (id) => projectAsyncTask((await next.read(id)).snapshot),
    }),
  });
  await processor.execute(context);
  expect(context.messages[0].content).toContain("旧结果你好");
  expect(context.messages[0]._attachments).toEqual([
    expect.objectContaining({ id: "asset-1" }),
  ]);
  await next.clearTaskResult("task_123_old");
  const cleared = projectAsyncTask((await next.read("task_123_old")).snapshot);
  expect(cleared.result).toBe("任务结果已清理");
  expect(cleared.resultAssetIds).toBeUndefined();
  await next.shutdown();
  const final = runtime();
  await final.initialize();
  expect((await final.read("task_123_old")).snapshot.result).toBeUndefined();
});
it("retains modern accepted receipts when historical tasks are added and resumed imports are repeated", async () => {
  const s = storage();
  const r = runtime(s);
  await r.registry.register({
    id: "modern",
    name: "现代工具",
    methods: [
      {
        metadata: { name: "run", parameters: [], returnType: "string" },
        invoke: async () => "modern-result",
      },
    ],
  });
  const command = {
    operationId: "modern-op",
    toolId: "modern",
    method: "run",
    args: {},
  };
  const accepted = await r.submit(command);
  for (
    let i = 0;
    i < 100 && (await r.read(accepted.id)).snapshot.status !== "completed";
    i++
  )
    await new Promise((done) => setTimeout(done, 5));
  await r.shutdown();
  await source();
  const next = runtime();
  await next.initialize();
  expect((await next.findTask("modern-op"))?.id).toBe(accepted.id);
  expect((await next.read(accepted.id)).snapshot.result).toBe("modern-result");
  expect((await next.read("task_123_old")).snapshot.result).toBe("旧结果你好");
});
it("skips a corrupt source without partial records or source rewrites, then accepts a repaired source", async () => {
  await source();
  const filename = path.join(root, LEGACY_ASYNC_FILE);
  const bad = Buffer.from(
    '{"version":"1.0.0","tasks":{"mismatch":' + JSON.stringify(task()) + "}}"
  );
  await fs.writeFile(filename, bad);
  const s = storage();
  const first = runtime(s);
  expect(await first.history({})).toMatchObject({
    tasks: [],
    importWarning: expect.any(String),
  });
  expect(await fs.readFile(filename)).toEqual(bad);
  expect(await s.findTask({ id: "task_123_old" })).toBeUndefined();
  await first.shutdown();
  const bytes = await source();
  const repaired = runtime();
  await repaired.initialize();
  expect((await repaired.read("task_123_old")).snapshot.status).toBe(
    "completed"
  );
  expect(await fs.readFile(backup(bytes))).toEqual(bytes);
});
it("backs up before publishing and retries a failed backup without dropping either journal", async () => {
  const bytes = await source();
  const original = fs.rename.bind(fs);
  const spy = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(to) === backup(bytes))
      throw Object.assign(new Error("busy"), { code: "EBUSY" });
    return original(from, to);
  });
  const s = storage();
  const first = runtime(s);
  expect(await first.history({})).toMatchObject({
    tasks: [],
    importWarning: expect.any(String),
  });
  expect(await s.findTask({ id: "task_123_old" })).toBeUndefined();
  expect(await fs.readFile(path.join(root, LEGACY_ASYNC_FILE))).toEqual(bytes);
  await first.shutdown();
  spy.mockRestore();
  const next = runtime();
  await next.initialize();
  expect((await next.read("task_123_old")).snapshot.result).toBe("旧结果你好");
});
it("imports an older archive source additively and refuses a conflicting identity", async () => {
  const bytes = await source();
  const r = runtime();
  await r.initialize();
  await r.shutdown();
  const later = await source([task(), task("task_archive")]);
  const next = runtime();
  await next.initialize();
  expect((await next.history({})).tasks).toHaveLength(2);
  expect(await fs.readFile(backup(bytes))).toEqual(bytes);
  expect(await fs.readFile(backup(later))).toEqual(later);
  await next.shutdown();
  const changed = task();
  changed.result = "different source";
  await source([task("new_before_conflict"), changed]);
  const s = storage();
  const history = await runtime(s).history({});
  expect(history.importWarning).toBeTruthy();
  expect(history.tasks).toHaveLength(2);
  expect((await s.findTask({ id: "task_123_old" }))?.snapshot.result).toBe(
    "旧结果你好"
  );
});
