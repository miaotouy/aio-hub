// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { NodeToolRuntimeStorage } from "../node-storage";
import { BackendToolRegistry } from "../registry";
import { BackendToolRuntime } from "../runtime";
import type { StoredToolTask, ToolRuntimeState } from "../storage";
import { ToolRuntimeError, ToolRecoveryError, type ToolMethod } from "../types";
import { until, deferred } from "./fixture";
import {
  TOOL_HOT_TASK_LIMIT,
  TOOL_HOT_BYTES,
  TOOL_HOT_AGE_MS,
} from "../task-history";

const MiB = 1024 * 1024;
let root: string;
const storages: NodeToolRuntimeStorage[] = [];
const runtimes: BackendToolRuntime[] = [];
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-tool-journal-"));
});
afterEach(async () => {
  await Promise.allSettled(
    runtimes.splice(0).map((runtime) => runtime.shutdown())
  );
  await Promise.all(storages.splice(0).map((storage) => storage.close()));
  vi.restoreAllMocks();
  if (!root.startsWith(path.join(os.tmpdir(), "aiohub-tool-journal-")))
    throw new Error("Unexpected test directory");
  await fs.rm(root, { recursive: true, force: true });
});
function storage() {
  const value = new NodeToolRuntimeStorage(root);
  storages.push(value);
  return value;
}
async function runtime(invoke: ToolMethod["invoke"], repository = storage()) {
  const registry = new BackendToolRegistry({
    debug() {},
    info() {},
    warn() {},
    error() {},
  });
  await registry.register({
    id: "tool",
    name: "Tool",
    methods: [
      {
        metadata: { name: "run", parameters: [], returnType: "object" },
        invoke,
      },
    ],
  });
  const value = new BackendToolRuntime(registry, repository);
  runtimes.push(value);
  await value.initialize();
  return value;
}
function record(id: string, result: string): StoredToolTask {
  return {
    fingerprint: "a".repeat(64),
    snapshot: {
      id,
      operationId: id,
      toolId: "tool",
      method: "run",
      status: "completed",
      createdAt: 1,
      updatedAt: 2,
      result,
    },
  };
}
function state(tasks: StoredToolTask[] = []): ToolRuntimeState {
  return { version: 1, settings: { revision: 0, tools: {} }, tasks };
}
const command = {
  operationId: "next",
  toolId: "tool",
  method: "run",
  args: {},
};
async function settled(value: BackendToolRuntime, id: string) {
  return until(
    () => value.read(id),
    (result) =>
      ["completed", "failed", "interrupted", "cancelled"].includes(
        result.snapshot.status
      )
  );
}

// Protect actual accepted effects and exact results when accumulated output exceeds the old cap.
it("migrates the full legacy journal and retains the next result beyond 32 MiB across restart", async () => {
  const previous = "x".repeat(31 * MiB);
  const text = JSON.stringify(state([record("previous", previous)]));
  const source = Buffer.from("\ufeff" + text);
  await fs.mkdir(path.join(root, "backend"));
  const legacy = path.join(root, "backend/tool-runtime.json");
  await fs.writeFile(legacy, source);
  const result = "字".repeat(Math.ceil((2 * MiB) / 3));
  const invoke = vi.fn(() => result);
  const first = await runtime(invoke);
  const receipt = await first.submit(command);
  expect((await settled(first, receipt.id)).snapshot).toMatchObject({
    status: "completed",
    result,
  });
  await first.shutdown();
  expect(
    (
      await fs.readFile(
        path.join(root, "backend/tool-runtime.legacy-backup.json")
      )
    ).equals(source)
  ).toBe(true);
  expect((await fs.readFile(legacy)).equals(source)).toBe(true);
  // The SQLite document is authoritative after migration, even if an old source remains.
  await fs.writeFile(legacy, "old source is no longer read");
  const restored = await runtime(invoke);
  expect((await restored.read("previous")).snapshot.result).toBe(previous);
  expect(await restored.submit(command)).toMatchObject({
    id: receipt.id,
    status: "completed",
    result,
  });
  expect(invoke).toHaveBeenCalledTimes(1);
}, 20000);

it("stores a single result larger than the legacy journal ceiling", async () => {
  const result = "z".repeat(33 * MiB);
  const first = await runtime(() => result);
  const receipt = await first.submit(command);
  expect((await settled(first, receipt.id)).snapshot.result).toBe(result);
  await first.shutdown();
  const invoke = vi.fn(() => null);
  const restored = await runtime(invoke);
  expect(await restored.submit(command)).toMatchObject({
    id: receipt.id,
    status: "completed",
    result,
  });
  expect(invoke).not.toHaveBeenCalled();
}, 20000);

// Failed storage must retain the outcome, preserve genuine execution errors, and never replay effects.
it.each(["success", "execution failure"])(
  "recovers %s after a completion write failure without repeating effects",
  async (outcome) => {
    const repository = storage();
    let unavailable = false;
    const write = repository.write.bind(repository);
    vi.spyOn(repository, "write").mockImplementation((next, ids) => {
      if (unavailable) return Promise.reject(new Error("disk full"));
      return write(next, ids);
    });
    const result = { path: "workspace/file.txt", value: "saved output" };
    const invoke = vi.fn(() => {
      unavailable = true;
      if (outcome === "execution failure")
        throw new ToolRuntimeError("FILE_CHANGED", "文件已经更新", result);
      return result;
    });
    const first = await runtime(invoke, repository);
    const receipt = await first.submit(command);
    expect((await settled(first, receipt.id)).snapshot).toMatchObject({
      status: "interrupted",
      result,
      error: { code: "RESULT_NOT_SAVED" },
    });
    expect(await first.submit(command)).toMatchObject({
      id: receipt.id,
      result,
      error: { code: "RESULT_NOT_SAVED" },
    });
    await expect(
      first.submit({ ...command, operationId: "another" })
    ).rejects.toMatchObject({ code: "RESULTS_PENDING_SAVE" });
    expect(invoke).toHaveBeenCalledTimes(1);
    unavailable = false;
    // Graceful shutdown also retries when the observing window has already gone away.
    await first.shutdown();
    const restored = await runtime(invoke);
    const saved = await restored.submit(command);
    expect(saved).toMatchObject({
      id: receipt.id,
      result,
      status: outcome === "success" ? "completed" : "failed",
    });
    expect(saved.error).toEqual(
      outcome === "success"
        ? undefined
        : { code: "FILE_CHANGED", message: "文件已经更新" }
    );
    expect(invoke).toHaveBeenCalledTimes(1);
  }
);

it("retries the pending result on observation and advances the event cursor to the saved outcome", async () => {
  const repository = storage();
  let unavailable = false;
  const write = repository.write.bind(repository);
  vi.spyOn(repository, "write").mockImplementation((next, ids) =>
    unavailable ? Promise.reject(new Error("disk full")) : write(next, ids)
  );
  const invoke = vi.fn(() => {
    unavailable = true;
    return { ok: true };
  });
  const value = await runtime(invoke, repository);
  const receipt = await value.submit(command);
  const pending = await settled(value, receipt.id);
  expect(pending.snapshot.error?.code).toBe("RESULT_NOT_SAVED");
  await expect(value.clearTaskResult(receipt.id)).rejects.toMatchObject({
    code: "TASK_RESULT_IN_USE",
  });
  unavailable = false;
  const saved = await value.read(receipt.id, pending.cursor);
  expect(saved.snapshot).toMatchObject({
    status: "completed",
    result: { ok: true },
  });
  expect(saved.snapshot.error).toBeUndefined();
  expect(saved.events.map((event) => event.kind)).toContain("completed");
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("retries an accepted outcome in the background after observers detach", async () => {
  const repository = storage();
  let unavailable = false,
    saved = false;
  const write = repository.write.bind(repository);
  vi.spyOn(repository, "write").mockImplementation(async (next, ids) => {
    if (unavailable) throw new Error("disk full");
    await write(next, ids);
    if (next.tasks.some((record) => record.snapshot.status === "completed"))
      saved = true;
  });
  const invoke = vi.fn(() => {
    unavailable = true;
    return "retained";
  });
  const value = await runtime(invoke, repository);
  const receipt = await value.submit(command);
  expect((await settled(value, receipt.id)).snapshot.error?.code).toBe(
    "RESULT_NOT_SAVED"
  );
  unavailable = false;
  const now = Date.now.bind(Date);
  vi.spyOn(Date, "now").mockImplementation(
    () => now() + TOOL_HOT_AGE_MS + 1000
  );
  // Watch only the persistence port; no client read triggers retry or archival.
  await until(
    () => saved,
    (value) => value
  );
  await until(
    async () => ((await repository.read()) as ToolRuntimeState).tasks.length,
    (count) => count === 0
  );
  expect(invoke).toHaveBeenCalledTimes(1);
  await value.shutdown();
  const restored = await runtime(invoke);
  expect(await restored.submit(command)).toMatchObject({
    id: receipt.id,
    status: "completed",
    result: "retained",
  });
});

it("stops before effects when saving the running state fails and retains the storage-specific terminal error", async () => {
  const repository = storage();
  const write = repository.write.bind(repository);
  vi.spyOn(repository, "write").mockImplementation((next, ids) => {
    if (next.tasks.some((record) => record.snapshot.status === "running"))
      return Promise.reject(new Error("disk full"));
    return write(next, ids);
  });
  const invoke = vi.fn(() => true);
  const value = await runtime(invoke, repository);
  const receipt = await value.submit(command);
  expect((await settled(value, receipt.id)).snapshot).toMatchObject({
    status: "interrupted",
    error: { code: "TASK_STATE_NOT_SAVED" },
  });
  expect(invoke).not.toHaveBeenCalled();
  await value.shutdown();
  const restored = await runtime(invoke);
  expect(await restored.submit(command)).toMatchObject({
    id: receipt.id,
    status: "interrupted",
    error: { code: "TASK_STATE_NOT_SAVED" },
  });
  expect(invoke).not.toHaveBeenCalled();
});

it("reports a persistent outcome write failure on shutdown and preserves the available result", async () => {
  const repository = storage();
  let unavailable = false;
  const write = repository.write.bind(repository);
  vi.spyOn(repository, "write").mockImplementation((next, ids) =>
    unavailable ? Promise.reject(new Error("disk full")) : write(next, ids)
  );
  const value = await runtime(() => {
    unavailable = true;
    return "already executed";
  }, repository);
  const receipt = await value.submit(command);
  await settled(value, receipt.id);
  await expect(value.shutdown()).rejects.toThrow("disk full");
  expect((await value.read(receipt.id)).snapshot).toMatchObject({
    status: "interrupted",
    result: "already executed",
    error: { code: "RESULT_NOT_SAVED" },
  });
});

it("rolls back receipts, settings and results together when an incremental transaction fails", async () => {
  const repository = storage();
  const initial = state([record("first", "original")]);
  await repository.write(initial);
  const next = structuredClone(initial);
  next.settings.revision = 1;
  next.tasks[0].snapshot.result = "changed";
  next.tasks.push(record("second", "new"));
  next.tasks[1].snapshot.operationId = "first";
  await expect(repository.write(next, ["first", "second"])).rejects.toThrow();
  expect(await repository.read()).toEqual(initial);
});

it("leaves an invalid legacy document untouched and refuses execution", async () => {
  await fs.mkdir(path.join(root, "backend"));
  const legacy = path.join(root, "backend/tool-runtime.json");
  const text = JSON.stringify({ ...state(), tasks: [{ invalid: true }] });
  await fs.writeFile(legacy, text);
  const invoke = vi.fn(() => null);
  await expect(runtime(invoke)).rejects.toMatchObject({
    code: "INVALID_STORAGE",
  });
  expect(await fs.readFile(legacy, "utf8")).toBe(text);
  expect(invoke).not.toHaveBeenCalled();
});

// Exercise the production Bun driver in addition to the Node SQLite test path.
it("commits the independent result store with the production Bun SQLite driver", async () => {
  const moduleUrl = new URL("../node-storage.ts", import.meta.url).href;
  const script = `
    import { NodeToolRuntimeStorage } from ${JSON.stringify(moduleUrl)};
    const store = new NodeToolRuntimeStorage(${JSON.stringify(root)});
    const result = "b".repeat(33 * 1024 * 1024);
    await store.write({ version: 1, settings: { revision: 0, tools: {} }, tasks: [{
      fingerprint: "a".repeat(64), snapshot: { id: "bun", operationId: "bun", toolId: "tool", method: "run", status: "completed", createdAt: 1, updatedAt: 2, result }
    }] });
    await store.close();
    const restored = new NodeToolRuntimeStorage(${JSON.stringify(root)});
    const value = await restored.read();
    if (value.tasks[0].snapshot.result !== result) throw new Error("Result did not survive restart");
    await restored.close();
    console.log("restored");
  `;
  const { stdout } = await promisify(execFile)("bun", ["--eval", script], {
    windowsHide: true,
  });
  expect(stdout.trim()).toBe("restored");
}, 20000);

// Cold receipts preserve accepted effects and full results even after mutable configuration changes.
it("archives old results without losing operation identity or restart reads", async () => {
  const repository = storage();
  const invoke = vi.fn(() => ({ saved: "body" }));
  const value = await runtime(invoke, repository);
  const receipt = await value.submit(command);
  await settled(value, receipt.id);
  await value.cancelAndDrain(receipt.id);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + TOOL_HOT_AGE_MS + 1000);
  expect(await value.list()).toEqual([]);
  expect(((await repository.read()) as ToolRuntimeState).tasks).toEqual([]);
  expect((await value.history({})).tasks).toMatchObject([
    { id: receipt.id, status: "completed" },
  ]);
  expect((await value.history({})).tasks[0]).not.toHaveProperty("result");
  expect((await value.findTask(command.operationId))?.result).toEqual({
    saved: "body",
  });
  expect(await value.cancel(receipt.id)).toMatchObject({
    status: "completed",
    result: { saved: "body" },
  });
  await value.shutdown();
  const restored = await runtime(invoke);
  expect(await restored.list()).toEqual([]);
  const config = await restored.getSettings();
  await restored.saveSettings({
    ...config,
    tools: { tool: { enabled: false, settings: {} } },
  });
  const replays = await Promise.all(
    Array.from({ length: 4 }, () => restored.submit(command))
  );
  expect(
    replays.every(
      (task) => task.id === receipt.id && task.status === "completed"
    )
  ).toBe(true);
  await expect(
    restored.submit({ ...command, args: { changed: true } })
  ).rejects.toMatchObject({ code: "OPERATION_CONFLICT" });
  expect((await restored.read(receipt.id)).snapshot.result).toEqual({
    saved: "body",
  });
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("keeps hot task counts bounded and paginates tied creation times across cold and new records", async () => {
  const repository = storage();
  const now = Date.now();
  const tasks = Array.from({ length: TOOL_HOT_TASK_LIMIT + 3 }, (_, i) => {
    const value = record("history-" + String(i).padStart(4, "0"), "retained");
    value.snapshot.createdAt = now;
    value.snapshot.updatedAt = now;
    return value;
  });
  await repository.write(state(tasks));
  const value = await runtime(() => null, repository);
  expect((await value.list()).length).toBe(TOOL_HOT_TASK_LIMIT);
  const first = await value.history({ limit: 100 });
  vi.spyOn(Date, "now").mockReturnValue(now + 1);
  const recent = await value.submit({
    ...command,
    operationId: "new-history-task",
  });
  await settled(value, recent.id);
  const seen = first.tasks.map((task) => task.id);
  let before = first.next;
  while (before) {
    const page = await value.history({ limit: 100, before });
    seen.push(...page.tasks.map((task) => task.id));
    before = page.next;
  }
  expect(new Set(seen).size).toBe(tasks.length);
  expect(seen).not.toContain(recent.id);
  expect(seen.length).toBe(tasks.length);
  expect((await value.read("history-0000")).snapshot.result).toBe("retained");
  expect((await value.history({ limit: 1 })).tasks[0].id).toBe(recent.id);
  await expect(value.history({ limit: 101 })).rejects.toMatchObject({
    code: "INVALID_TASK_HISTORY",
  });
  await expect(
    value.history({ before: { createdAt: 1, id: "" } })
  ).rejects.toMatchObject({ code: "INVALID_TASK_HISTORY" });
});

it("moves a result above the hot byte budget to cold storage while retaining its complete body", async () => {
  const repository = storage();
  const body = "x".repeat(TOOL_HOT_BYTES + 1);
  const large = record("large", body);
  large.snapshot.createdAt = large.snapshot.updatedAt = Date.now();
  await repository.write(state([large]));
  const value = await runtime(() => null, repository);
  expect(await value.list()).toEqual([]);
  expect((await value.read("large")).snapshot.result).toBe(body);
  expect((await value.history({})).tasks).toHaveLength(1);
  expect(((await repository.read()) as ToolRuntimeState).tasks).toEqual([]);
}, 20000);

it("keeps a cancelled task hot until physical cleanup, then preserves its cold receipt", async () => {
  const cleanup = deferred(),
    entered = deferred();
  const value = await runtime(async (_args, context) => {
    entered.resolve();
    await new Promise<void>((resolve) =>
      context.signal.addEventListener("abort", () => resolve(), { once: true })
    );
    await cleanup.promise;
    return "late output";
  });
  const receipt = await value.submit(command);
  await entered.promise;
  await expect(value.clearTaskResult(receipt.id)).rejects.toMatchObject({
    code: "TASK_RESULT_IN_USE",
  });
  await value.cancel(receipt.id);
  await expect(value.clearTaskResult(receipt.id)).rejects.toMatchObject({
    code: "TASK_RESULT_IN_USE",
  });
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + TOOL_HOT_AGE_MS + 1000);
  try {
    expect((await value.list()).map((task) => task.id)).toContain(receipt.id);
  } finally {
    cleanup.resolve();
  }
  await value.cancelAndDrain(receipt.id);
  expect(await value.list()).toEqual([]);
  expect((await value.read(receipt.id)).snapshot.status).toBe("cancelled");
});

it("retries failed archival without losing saved results and rejects partial active-task archival atomically", async () => {
  const repository = storage();
  const complete = record("done", "retained");
  const active = record("running", "pending");
  active.snapshot.status = "running";
  await repository.write(state([complete, active]));
  await expect(
    repository.archive(["done", "running"], Date.now())
  ).rejects.toThrow();
  expect(((await repository.read()) as ToolRuntimeState).tasks).toHaveLength(2);
  const archive = vi
    .spyOn(repository, "archive")
    .mockRejectedValueOnce(new Error("archive write unavailable"));
  const value = await runtime(() => null, repository);
  // Startup recovers the active record; a failed cold transition keeps both durable hot rows.
  expect(archive).toHaveBeenCalledOnce();
  expect(((await repository.read()) as ToolRuntimeState).tasks).toHaveLength(2);
  expect((await value.read("done")).snapshot.result).toBe("retained");
  await value.list();
  expect(((await repository.read()) as ToolRuntimeState).tasks).toHaveLength(1);
  expect((await value.read("done")).snapshot.result).toBe("retained");
});

it("includes archived approval and legacy file audit metadata in scoped projections after hot rewrites", async () => {
  const repository = storage();
  const file = record("file", "body");
  file.snapshot.toolId = "aio-file-operator";
  file.snapshot.owner = {
    kind: "chatGeneration",
    sessionId: "session",
    generationId: "generation",
  };
  file.snapshot.approval = {
    id: "approval",
    status: "approved",
    title: "Allow",
    details: { path: "sample.txt" },
    requestedAt: 1,
    resolvedAt: 2,
  };
  await repository.write(state([file]));
  const value = await runtime(() => null, repository);
  expect(await value.list()).toEqual([]);
  expect(await value.approvalsForGeneration("generation")).toMatchObject([
    { taskId: "file", approval: { id: "approval", status: "approved" } },
  ]);
  expect(
    await value.projectTasks((tasks) => tasks, "aio-file-operator")
  ).toMatchObject([{ id: "file", result: "body" }]);
  // A complete hot journal replacement must keep archived receipts and their independent results.
  await repository.write(state([]));
  expect((await value.read("file")).snapshot.result).toBe("body");
  expect((await value.history({ toolId: "tool" })).tasks).toEqual([]);
});

// Explicit clearing must preserve replay identity, audit metadata, cold retention and durable terminal status.
it.each(["hot", "cold"])(
  "clears a %s result once and keeps its receipt through settings changes and restart",
  async (tier) => {
    const invoke = vi.fn(() => ({ saved: "body" }));
    const value = await runtime(invoke);
    const task = await value.submit(command);
    const before = await settled(value, task.id);
    await value.cancelAndDrain(task.id);
    if (tier === "cold") {
      const now = vi
        .spyOn(Date, "now")
        .mockReturnValue(Date.now() + TOOL_HOT_AGE_MS + 1000);
      try {
        expect(await value.list()).toEqual([]);
      } finally {
        now.mockRestore();
      }
    }
    const cursor = (await value.read(task.id)).cursor;
    const [cleared, retry] = await Promise.all([
      value.clearTaskResult(task.id),
      value.clearTaskResult(task.id),
    ]);
    expect(retry).toEqual(cleared);
    expect(cleared).toMatchObject({
      id: task.id,
      operationId: command.operationId,
      status: "completed",
      resultClearedAt: expect.any(Number),
    });
    expect(cleared.result).toBeUndefined();
    expect(cleared.resultClearedAt).toBeGreaterThanOrEqual(
      before.snapshot.updatedAt
    );
    expect(cleared.updatedAt).toBe(before.snapshot.updatedAt);
    expect(
      (await value.read(task.id, cursor)).events.filter(
        (event) => event.kind === "resultCleared"
      )
    ).toHaveLength(1);
    expect(
      (await value.history({})).tasks.find((item) => item.id === task.id)
    ).toMatchObject(cleared);
    expect(await value.findTask(command.operationId)).toEqual(cleared);
    const settings = await value.getSettings();
    await value.saveSettings({
      ...settings,
      tools: { tool: { enabled: false, settings: {} } },
    });
    expect(await value.submit(command)).toEqual(cleared);
    await expect(
      value.submit({ ...command, args: { changed: true } })
    ).rejects.toMatchObject({ code: "OPERATION_CONFLICT" });
    await value.shutdown();
    await expect(value.clearTaskResult(task.id)).rejects.toMatchObject({
      code: "TOOL_RUNTIME_BUSY",
    });
    const restored = await runtime(invoke);
    expect((await restored.read(task.id)).snapshot).toEqual(cleared);
    expect(await restored.clearTaskResult(task.id)).toEqual(cleared);
    if (tier === "cold") expect(await restored.list()).toEqual([]);
    expect(invoke).toHaveBeenCalledOnce();
  }
);

// A failure between the marker update and result removal must roll both back and keep the available body.
it("rolls back a denied result removal before allowing the same clear request to retry", async () => {
  const value = await runtime(() => "retained output");
  const receipt = await value.submit(command);
  const before = (await settled(value, receipt.id)).snapshot;
  await value.cancelAndDrain(receipt.id);
  const db = new DatabaseSync(path.join(root, "backend/tool-runtime.sqlite"));
  try {
    db.exec(
      "CREATE TRIGGER deny_result_removal BEFORE DELETE ON tool_results BEGIN SELECT RAISE(ABORT,'injected storage failure'); END"
    );
    await expect(value.clearTaskResult(receipt.id)).rejects.toMatchObject({
      code: "TASK_RESULT_NOT_CLEARED",
    });
    expect((await value.read(receipt.id)).snapshot).toEqual(before);
    expect(
      JSON.parse(
        String(
          db
            .prepare("SELECT snapshot_json FROM tool_tasks WHERE id=?")
            .get(receipt.id)!.snapshot_json
        )
      ).resultClearedAt
    ).toBeUndefined();
    expect(
      JSON.parse(
        String(
          db
            .prepare("SELECT result_json FROM tool_results WHERE task_id=?")
            .get(receipt.id)!.result_json
        )
      )
    ).toBe("retained output");
    db.exec("DROP TRIGGER deny_result_removal");
    const cleared = await value.clearTaskResult(receipt.id);
    expect(cleared.resultClearedAt).toEqual(expect.any(Number));
    expect(
      db.prepare("SELECT 1 FROM tool_results WHERE task_id=?").get(receipt.id)
    ).toBeUndefined();
  } finally {
    db.close();
  }
});

it("protects terminal results while their parent generation still owns them", async () => {
  const repository = storage();
  const original = record("owned", "parent input");
  original.snapshot.owner = {
    kind: "chatGeneration",
    sessionId: "session",
    generationId: "generation",
  };
  original.snapshot.approval = {
    id: "approval",
    title: "Allowed",
    details: { permission: "write" },
    requestedAt: 1,
    resolvedAt: 2,
    status: "approved",
  };
  const recovery = record("recovery", "actionable recovery paths");
  recovery.snapshot.status = "failed";
  recovery.snapshot.error = {
    code: "FILE_REPLACE_BACKUP_RETAINED",
    message: "Recovery required",
  };
  await repository.write(state([original, recovery]));
  let inUse = true;
  const registry = new BackendToolRegistry({
    debug() {},
    info() {},
    warn() {},
    error() {},
  });
  const value = new BackendToolRuntime(
    registry,
    repository,
    undefined,
    undefined,
    undefined,
    (task) => inUse && task.owner?.generationId === "generation"
  );
  runtimes.push(value);
  await value.initialize();
  await expect(value.clearTaskResult("owned")).rejects.toMatchObject({
    code: "TASK_RESULT_IN_USE",
  });
  expect((await value.read("owned")).snapshot.result).toBe("parent input");
  await expect(value.clearTaskResult("recovery")).rejects.toMatchObject({
    code: "TASK_RESULT_RECOVERY_REQUIRED",
  });
  expect((await value.read("recovery")).snapshot.result).toBe(
    "actionable recovery paths"
  );
  inUse = false;
  expect((await value.clearTaskResult("owned")).approval).toEqual(
    original.snapshot.approval
  );
});

// Startup recovery must retain the original operation/approval/cold boundary and survive a second owner restart.
it("attaches file recovery to hot and archived interrupted receipts without replaying physical effects", async () => {
  const repository = storage();
  const originals = [
    record("file-hot", "pending"),
    record("file-cold", "pending"),
    record("file-cancelled", "pending"),
  ];
  for (const original of originals) {
    original.snapshot.toolId = "aio-file-operator";
    original.snapshot.method = "move_file";
    original.snapshot.status =
      original.snapshot.id === "file-cold"
        ? "interrupted"
        : original.snapshot.id === "file-cancelled"
          ? "cancelled"
          : "running";
    original.snapshot.approval = {
      id: "approved",
      title: "Replace",
      details: { targetPath: "/target" },
      requestedAt: 1,
      resolvedAt: 2,
      status: "approved",
    };
  }
  await repository.write(state(originals));
  await repository.archive(["file-cold"], 3);
  const value = await runtime(async () => {
    throw Error("Must never invoke");
  }, repository);
  for (const id of ["file-hot", "file-cold", "file-cancelled"]) {
    const before = (await value.read(id)).snapshot;
    const outcome = new ToolRecoveryError(
      "FILE_TRANSFER_RECOVERY_REQUIRED",
      "Inspect retained paths",
      { sourcePath: "/source", targetPath: "/target", backupPath: "/backup" }
    );
    if (id === "file-hot") {
      vi.spyOn(repository, "write").mockRejectedValueOnce(
        new Error("Recovery receipt disk full")
      );
      await expect(value.recordFileRecovery(id, outcome)).rejects.toThrow(
        "Recovery receipt disk full"
      );
      expect((await value.read(id)).snapshot).toEqual(before);
    }
    await expect(value.recordFileRecovery(id, outcome)).resolves.toBe(true);
    const saved = (await value.read(id)).snapshot;
    expect(saved).toMatchObject({
      id,
      status: id === "file-cancelled" ? "cancelled" : "interrupted",
      updatedAt: before.updatedAt,
      approval: originals[0].snapshot.approval,
      error: { code: outcome.code },
      result: outcome.details,
    });
    if (id === "file-cold")
      expect((await value.list()).some((task) => task.id === id)).toBe(false);
    expect((await repository.findTask({ id }))?.fingerprint).toBe(
      originals[0].fingerprint
    );
    await expect(value.clearTaskResult(id)).rejects.toMatchObject({
      code: "TASK_RESULT_RECOVERY_REQUIRED",
    });
  }
  await value.shutdown();
  const next = await runtime(async () => null);
  expect((await next.read("file-cold")).snapshot).toMatchObject({
    status: "interrupted",
    error: { code: "FILE_TRANSFER_RECOVERY_REQUIRED" },
    result: { backupPath: "/backup" },
  });
  expect(
    await next.recordFileRecovery(
      "missing",
      new ToolRecoveryError("FILE_TRANSFER_RECOVERED", "Recovered")
    )
  ).toBe(false);
  const recovered = new ToolRecoveryError(
    "FILE_TRANSFER_RECOVERED",
    "Old target restored",
    { recovery: "rolledBack" }
  );
  await next.recordFileRecovery("file-cold", recovered);
  const cleared = await next.clearTaskResult("file-cold");
  await next.recordFileRecovery("file-cold", recovered);
  expect((await next.read("file-cold")).snapshot).toEqual(cleared);
});

// User review protects the recovery outcome shown in the dialog and preserves cold receipts across restarts.
it.each(["hot", "cold"])(
  "settles reviewed %s file recovery once without losing its original outcome",
  async (tier) => {
    const repository = storage();
    const original = record("reviewed", "retained paths");
    Object.assign(original.snapshot, {
      toolId: "aio-file-operator",
      method: "move_file",
      status: "cancelled",
      error: {
        code:
          tier === "hot"
            ? "FILE_REPLACE_BACKUP_RETAINED"
            : "FILE_MOVE_SOURCE_RETAINED",
        message: "Inspect paths",
      },
      approval: {
        id: "approval",
        title: "Allowed",
        details: {},
        status: "approved",
        requestedAt: 1,
        resolvedAt: 2,
      },
    });
    await repository.write(state([original, record("unrelated", "keep me")]));
    if (tier === "cold") await repository.archive(["reviewed"], 3);
    const value = await runtime(vi.fn(), repository);
    const before = await value.read("reviewed");
    expect(before.fileRecoveryVersion).toMatch(/^[a-f0-9]{64}$/);
    await expect(value.clearTaskResult("reviewed")).rejects.toMatchObject({
      code: "TASK_RESULT_RECOVERY_REQUIRED",
    });
    const [resolved, retry] = await Promise.all([
      value.resolveFileRecovery("reviewed", before.fileRecoveryVersion!),
      value.resolveFileRecovery("reviewed", before.fileRecoveryVersion!),
    ]);
    expect(retry).toEqual(resolved);
    expect(resolved).toEqual({
      ...before.snapshot,
      fileRecoveryResolvedAt: expect.any(Number),
    });
    expect(
      (await value.read("reviewed", before.cursor)).events.filter(
        (event) => event.kind === "fileRecoveryResolved"
      )
    ).toHaveLength(1);
    expect((await value.read("reviewed")).fileRecoveryVersion).toBeUndefined();
    expect((await repository.findTask({ id: "reviewed" }))?.fingerprint).toBe(
      original.fingerprint
    );
    expect((await value.read("unrelated")).snapshot.result).toBe("keep me");
    await value.recordFileRecovery(
      "reviewed",
      new ToolRecoveryError(
        "FILE_TRANSFER_RECOVERY_REQUIRED",
        "Old journal replay",
        { changed: true }
      )
    );
    expect((await value.read("reviewed")).snapshot).toEqual(resolved);
    await value.shutdown();
    await expect(
      value.resolveFileRecovery("reviewed", before.fileRecoveryVersion!)
    ).rejects.toMatchObject({ code: "TOOL_RUNTIME_BUSY" });
    const restored = await runtime(vi.fn());
    expect((await restored.read("reviewed")).snapshot).toEqual(resolved);
    if (tier === "cold")
      expect(
        (await restored.list()).some((task) => task.id === "reviewed")
      ).toBe(false);
    const cleared = await restored.clearTaskResult("reviewed");
    expect(cleared.fileRecoveryResolvedAt).toBe(
      resolved.fileRecoveryResolvedAt
    );
    expect(cleared.result).toBeUndefined();
    expect(
      await restored.resolveFileRecovery(
        "reviewed",
        before.fileRecoveryVersion!
      )
    ).toEqual(cleared);
  }
);

it("rejects stale recovery review and rolls back a denied acknowledgment before retry", async () => {
  const repository = storage();
  const original = record("review", "first paths");
  Object.assign(original.snapshot, {
    toolId: "aio-file-operator",
    method: "copy_file",
    status: "interrupted",
    error: { code: "FILE_TRANSFER_RECOVERY_REQUIRED", message: "Inspect" },
  });
  await repository.write(state([original]));
  const value = await runtime(vi.fn(), repository);
  const old = await value.read("review");
  const enteredRestore = deferred(),
    releaseRestore = deferred();
  const restoring = value.withRepositoryRestore(undefined, false, async () => {
    enteredRestore.resolve();
    await releaseRestore.promise;
  });
  await enteredRestore.promise;
  try {
    await expect(
      value.resolveFileRecovery("review", old.fileRecoveryVersion!)
    ).rejects.toMatchObject({ code: "TOOL_RUNTIME_BUSY" });
  } finally {
    releaseRestore.resolve();
    await restoring;
  }
  await value.recordFileRecovery(
    "review",
    new ToolRecoveryError("FILE_TRANSFER_RECOVERY_REQUIRED", "Inspect", {
      backupPath: "/current-backup",
    })
  );
  const current = await value.read("review");
  expect(current.snapshot.updatedAt).toBe(old.snapshot.updatedAt);
  expect(current.fileRecoveryVersion).not.toBe(old.fileRecoveryVersion);
  await expect(
    value.resolveFileRecovery("review", old.fileRecoveryVersion!)
  ).rejects.toMatchObject({ code: "FILE_RECOVERY_CHANGED" });
  const db = new DatabaseSync(path.join(root, "backend/tool-runtime.sqlite"));
  try {
    db.exec(
      "CREATE TRIGGER deny_review BEFORE UPDATE ON tool_tasks WHEN json_extract(NEW.snapshot_json,'$.fileRecoveryResolvedAt') IS NOT NULL BEGIN SELECT RAISE(ABORT,'injected disk failure'); END"
    );
    await expect(
      value.resolveFileRecovery("review", current.fileRecoveryVersion!)
    ).rejects.toMatchObject({ code: "FILE_RECOVERY_NOT_SAVED" });
    expect(await value.read("review")).toEqual(current);
    expect((await repository.findTask({ id: "review" }))?.snapshot).toEqual(
      current.snapshot
    );
    db.exec("DROP TRIGGER deny_review");
    const saved = await value.resolveFileRecovery(
      "review",
      current.fileRecoveryVersion!
    );
    expect(saved.fileRecoveryResolvedAt).toEqual(expect.any(Number));
    expect(saved.result).toEqual({ backupPath: "/current-backup" });
  } finally {
    db.close();
  }
});

it("keeps parent-owned recovery pending and rejects acknowledgment on unrelated tasks", async () => {
  const repository = storage();
  const original = record("owned-recovery", "paths");
  Object.assign(original.snapshot, {
    toolId: "aio-file-operator",
    method: "move_file",
    status: "failed",
    error: { code: "FILE_TRANSFER_RECOVERY_REQUIRED", message: "Inspect" },
    owner: {
      kind: "chatGeneration",
      sessionId: "session",
      generationId: "generation",
    },
  });
  const unrelated = record("unrelated-recovery", "paths");
  unrelated.snapshot.error = original.snapshot.error;
  await repository.write(state([original, unrelated]));
  let inUse = true;
  const value = new BackendToolRuntime(
    new BackendToolRegistry({ debug() {}, info() {}, warn() {}, error() {} }),
    repository,
    undefined,
    undefined,
    undefined,
    () => inUse
  );
  runtimes.push(value);
  const before = await value.read("owned-recovery");
  await expect(
    value.resolveFileRecovery("owned-recovery", before.fileRecoveryVersion!)
  ).rejects.toMatchObject({ code: "TASK_RESULT_IN_USE" });
  expect((await value.read("owned-recovery")).snapshot).toEqual(
    before.snapshot
  );
  inUse = false;
  await expect(
    value.resolveFileRecovery("unrelated-recovery", before.fileRecoveryVersion!)
  ).rejects.toMatchObject({ code: "FILE_RECOVERY_NOT_REQUIRED" });
  await expect(
    value.clearTaskResult("unrelated-recovery")
  ).rejects.toMatchObject({ code: "TASK_RESULT_RECOVERY_REQUIRED" });
  expect(
    (
      await value.resolveFileRecovery(
        "owned-recovery",
        before.fileRecoveryVersion!
      )
    ).fileRecoveryResolvedAt
  ).toEqual(expect.any(Number));
});
