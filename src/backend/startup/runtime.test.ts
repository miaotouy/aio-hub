// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { BackendStartupRuntime, type StartupTaskDefinition } from "./runtime";
import { ToolRuntimeError } from "../tools/types";
let root: string;
const runtimes: BackendStartupRuntime[] = [];
const file = () => path.join(root, "backend/startup/tasks.json");
function make(
  run: StartupTaskDefinition["run"] = async () => {},
  extra: Partial<StartupTaskDefinition> = {}
) {
  const runtime = new BackendStartupRuntime(root, [
    { id: "fixture", label: "Fixture", run, ...extra },
  ]);
  runtimes.push(runtime);
  return runtime;
}
const state = async (r: BackendStartupRuntime) => (await r.read()).tasks[0];
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}
async function until<T>(read: () => Promise<T> | T, accept: (v: T) => boolean) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const v = await read();
    if (accept(v)) return v;
    await new Promise((done) => setTimeout(done, 5));
  }
  throw Error("startup state did not settle");
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-startup-"));
});
afterEach(async () => {
  await Promise.allSettled(runtimes.splice(0).map((r) => r.shutdown()));
  const relative = path.relative(os.tmpdir(), root);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(root, { recursive: true, force: true });
});
// These cases protect ownership, durable policy and migration, independently of task implementation.
it("imports old startup policy once, preserving source bytes and offline fields in private storage", async () => {
  const legacy = path.join(root, "app-settings/settings.json");
  await fs.mkdir(path.dirname(legacy), { recursive: true });
  const raw = Buffer.from(
    "\uFEFF" +
      JSON.stringify({
        theme: "dark",
        startupTasks: {
          fixture: {
            enabled: true,
            consecutiveFailures: 1,
            future: { retain: true },
          },
          offline: { enabled: false, consecutiveFailures: 2 },
        },
      })
  );
  await fs.writeFile(legacy, raw);
  const r = make();
  expect((await state(r)).state).toMatchObject({
    enabled: true,
    consecutiveFailures: 1,
  });
  await expect(fs.stat(file())).rejects.toMatchObject({ code: "ENOENT" });
  await r.start();
  const stored = JSON.parse(await fs.readFile(file(), "utf8"));
  expect(stored.tasks.fixture.future).toEqual({ retain: true });
  expect(stored.tasks.offline.consecutiveFailures).toBe(2);
  expect(await fs.readFile(legacy)).toEqual(raw);
  const backup = (await fs.readdir(path.dirname(file()))).find((name) =>
    name.startsWith("legacy-app-settings-")
  )!;
  expect(await fs.readFile(path.join(path.dirname(file()), backup))).toEqual(
    raw
  );
  if (process.platform !== "win32") {
    expect((await fs.stat(file())).mode & 0o777).toBe(0o600);
    expect(
      (await fs.stat(path.join(path.dirname(file()), backup))).mode & 0o777
    ).toBe(0o600);
  }
  await r.shutdown();
  await fs.writeFile(
    legacy,
    JSON.stringify({ startupTasks: { fixture: { enabled: false } } })
  );
  expect((await state(make())).state.enabled).toBe(true);
});
it("runs each startup once per backend and persists three failures, manual recovery and idempotent save receipts", async () => {
  let calls = 0;
  const run = async () => {
    calls++;
    throw Error("private credential URL");
  };
  let r = make(run, { defaultEnabled: true });
  for (let count = 1; count <= 3; count++) {
    await Promise.all([r.start(), r.start()]);
    expect(calls).toBe(count);
    const view = await state(r);
    expect(view.state.consecutiveFailures).toBe(count);
    expect(JSON.stringify(view)).not.toContain("private credential");
    await r.shutdown();
    r = make(run, { defaultEnabled: true });
  }
  await r.start();
  expect(calls).toBe(3);
  const disabled = await state(r);
  expect(disabled.state).toMatchObject({
    enabled: false,
    autoDisabled: true,
    consecutiveFailures: 3,
  });
  const command = {
    id: "fixture",
    operationId: crypto.randomUUID(),
    expectedRevision: disabled.revision,
    enabled: true,
  };
  await r.setEnabled(command);
  await r.setEnabled(command);
  await expect(
    r.setEnabled({ ...command, enabled: false })
  ).rejects.toMatchObject({ code: "STARTUP_SETTINGS_OPERATION_CONFLICT" });
  expect((await state(r)).state).toMatchObject({
    enabled: true,
    autoDisabled: false,
    consecutiveFailures: 0,
  });
  await r.shutdown();
  r = make(run);
  await r.start();
  expect((await state(r)).state.consecutiveFailures).toBe(1);
  await expect(r.setEnabled(command)).rejects.toMatchObject({
    code: "VERSION_CONFLICT",
  });
  expect((await state(r)).state.consecutiveFailures).toBe(1);
  await expect(
    r.setEnabled({ ...command, operationId: crypto.randomUUID() })
  ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
});
it("signals timeout and waits for the actual task to release resources during shutdown", async () => {
  const held = deferred();
  let signal: AbortSignal | undefined;
  const r = make(
    async (s) => {
      signal = s;
      await held.promise;
    },
    { defaultEnabled: true, timeoutMs: 50 }
  );
  const started = r.start();
  await until(() => signal?.aborted, Boolean);
  await until(
    () => state(r),
    (v) => v.execution?.status === "failed"
  );
  expect((await state(r)).state.consecutiveFailures).toBe(1);
  let stopped = false;
  const stop = r.shutdown().then(() => {
    stopped = true;
  });
  await new Promise((done) => setTimeout(done, 20));
  expect(stopped).toBe(false);
  held.resolve();
  await Promise.all([started, stop]);
  expect(stopped).toBe(true);
});
it("keeps a manual reset authoritative when an earlier startup fails, and preserves malformed files until repair", async () => {
  const held = deferred();
  const r = make(
    async () => {
      await held.promise;
      throw new ToolRuntimeError("STARTUP_FAILED", "连接失败，请检查配置");
    },
    { defaultEnabled: true }
  );
  const started = r.start();
  const running = await until(
    () => state(r),
    (v) => v.execution?.status === "running"
  );
  await r.setEnabled({
    id: "fixture",
    operationId: crypto.randomUUID(),
    expectedRevision: running.revision,
    enabled: true,
  });
  held.resolve();
  await started;
  expect((await state(r)).state).toMatchObject({
    enabled: true,
    consecutiveFailures: 0,
  });
  const original = await fs.readFile(file());
  await fs.writeFile(file(), "{broken");
  await expect(r.read()).rejects.toMatchObject({
    code: "STARTUP_SETTINGS_INVALID",
  });
  expect(await fs.readFile(file(), "utf8")).toBe("{broken");
  await fs.writeFile(file(), original);
  expect((await state(r)).state.consecutiveFailures).toBe(0);
});
it("settles interrupted startup attempts before applying the persisted failure threshold", async () => {
  const r = make();
  await r.start();
  await r.shutdown();
  const doc = JSON.parse(await fs.readFile(file(), "utf8"));
  doc.tasks.fixture = {
    ...doc.tasks.fixture,
    enabled: true,
    consecutiveFailures: 2,
    execution: {
      id: crypto.randomUUID(),
      status: "running",
      startedAt: Date.now() - 100,
      duration: 0,
    },
  };
  await fs.writeFile(file(), JSON.stringify(doc));
  let calls = 0;
  const next = make(async () => {
    calls++;
  });
  await next.start();
  expect(calls).toBe(0);
  expect((await state(next)).state).toMatchObject({
    enabled: false,
    autoDisabled: true,
    consecutiveFailures: 3,
  });
  expect((await state(next)).execution?.status).toBe("interrupted");
});
it("keeps startup queries pure and serializes editors through the shared file queue", async () => {
  const first = make(),
    second = make();
  const one = await state(first),
    two = await state(second);
  expect(one).toEqual(two);
  expect(await fs.readdir(root)).toEqual([]);
  const results = await Promise.allSettled([
    first.setEnabled({
      id: "fixture",
      operationId: "first",
      expectedRevision: one.revision,
      enabled: true,
    }),
    second.setEnabled({
      id: "fixture",
      operationId: "second",
      expectedRevision: two.revision,
      enabled: true,
    }),
  ]);
  expect(results.filter((value) => value.status === "fulfilled")).toHaveLength(
    1
  );
  expect(results.filter((value) => value.status === "rejected")).toMatchObject([
    { reason: { code: "VERSION_CONFLICT" } },
  ]);
});

it("keeps restore excluded after startup timeout until the accepted physical action settles", async () => {
  const held = deferred();
  const runtime = make(
    async () => {
      await held.promise;
    },
    { defaultEnabled: true, timeoutMs: 10 }
  );
  const running = runtime.start();
  await until(
    () => state(runtime),
    (value) => value.execution?.status === "failed"
  );
  try {
    await expect(
      runtime.withRepositoryRestore(async () => {})
    ).rejects.toMatchObject({ code: "REPOSITORY_STARTUP_ACTIVE" });
  } finally {
    held.resolve();
    await running;
  }
  await runtime.withRepositoryRestore(async () => {});
});
it("normalizes imported running executions once without launching the enabled task in this generation", async () => {
  let calls = 0;
  const runtime = make(async () => {
    calls++;
  });
  await runtime.start();
  const doc = JSON.parse(await fs.readFile(file(), "utf8"));
  doc.tasks.fixture = {
    ...doc.tasks.fixture,
    enabled: true,
    consecutiveFailures: 2,
    execution: {
      id: crypto.randomUUID(),
      status: "running",
      startedAt: Date.now() - 100,
      duration: 0,
    },
  };
  const imported = JSON.stringify(doc);
  await runtime.withRepositoryRestore(() =>
    runtime.archiveScope(async () => {
      await fs.writeFile(file(), imported);
      await runtime.validateArchive(["backend/startup/tasks.json"]);
      expect(await fs.readFile(file(), "utf8")).toBe(imported);
    }, true)
  );
  const recovered = await state(runtime);
  expect(recovered.execution?.status).toBe("interrupted");
  expect(recovered.state).toMatchObject({
    enabled: false,
    consecutiveFailures: 3,
    autoDisabled: true,
  });
  expect(await state(runtime)).toEqual(recovered);
  expect(calls).toBe(0);
  await runtime.shutdown();
  const next = make(async () => {
    calls++;
  });
  await next.start();
  expect((await state(next)).state.consecutiveFailures).toBe(3);
  expect(calls).toBe(0);
});
it("accepts the first revision-checked edit after restoring compact startup bytes", async () => {
  const runtime = make();
  await runtime.start();
  const doc = JSON.parse(await fs.readFile(file(), "utf8"));
  await runtime.withRepositoryRestore(() =>
    runtime.archiveScope(async () => {
      await fs.writeFile(file(), JSON.stringify(doc));
      await runtime.validateArchive(["backend/startup/tasks.json"]);
    }, true)
  );
  const restored = await state(runtime);
  const result = await runtime.setEnabled({
    id: "fixture",
    operationId: crypto.randomUUID(),
    expectedRevision: restored.revision,
    enabled: true,
  });
  expect(result.tasks[0].state.enabled).toBe(true);
});
