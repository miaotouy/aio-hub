// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { NodeToolRuntimeStorage } from "../node-storage";
import { BackendToolRegistry } from "../registry";
import { BackendToolRuntime } from "../runtime";
import type { StoredToolTask, ToolRuntimeState } from "../storage";
import { ToolRuntimeError, type ToolMethod } from "../types";
import { until } from "./fixture";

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
  // Watch only the persistence port; no client read triggers this retry.
  await until(
    () => saved,
    (value) => value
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
