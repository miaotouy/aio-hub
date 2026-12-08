// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserCaptureError } from "../src/background-runtime/host/browser";
import { BackgroundRuntime } from "./background-runtime";
import { BACKGROUND_RUNTIME_VERSION } from "./background-runtime-protocol";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../src/background-runtime/protocol";
class Worker extends EventEmitter {
  pid = 1234;
  postMessage = vi.fn((message: any) => {
    if (message.type === "shutdown") this.emit("exit", 0);
  });
  kill = vi.fn(() => {
    this.emit("exit", 0);
    return true;
  });
  ready() {
    this.emit("message", {
      type: "ready",
      runtimeVersion: BACKGROUND_RUNTIME_VERSION,
    });
  }
  reply(index = 0, result: unknown = { pong: true }) {
    const { request } = this.postMessage.mock.calls[index]![0];
    this.emit("message", {
      type: "response",
      response: {
        protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
        id: request.id,
        ok: true,
        result,
      },
    });
  }
}
let workers: Worker[];
let runtime: BackgroundRuntime;
beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "performance",
    ],
  });
  workers = [];
  runtime = new BackgroundRuntime({
    spawnWorker: () => {
      const worker = new Worker();
      workers.push(worker);
      return worker;
    },
    readyTimeoutMs: 100,
    heartbeatTimeoutMs: 100,
    shutdownTimeoutMs: 10,
  });
});
afterEach(async () => {
  await runtime.shutdown();
  vi.useRealTimers();
});
async function start() {
  const connected = runtime.start();
  workers.at(-1)!.ready();
  return connected;
}
async function flush() {
  await vi.advanceTimersByTimeAsync(0);
}

describe("application-owned background runtime", () => {
  it("rejects incompatible Worker replies while subsequent versioned requests remain available", async () => {
    await start();
    await expect(
      runtime.call(10, "runtime.ping", null, 30000, 99)
    ).rejects.toMatchObject({
      code: "PROTOCOL_VERSION_MISMATCH",
      retryable: false,
    });
    const pending = runtime.call(10, "runtime.ping", null);
    const rejected = expect(pending).rejects.toMatchObject({
      code: "PROTOCOL_VERSION_MISMATCH",
    });
    await flush();
    const { request } = workers[0]!.postMessage.mock.calls[0]![0];
    workers[0]!.emit("message", {
      type: "response",
      response: { protocolVersion: 99, id: request.id, ok: true, result: {} },
    });
    await rejected;
    const next = runtime.call(10, "runtime.ping", null);
    await flush();
    workers[0]!.reply(1);
    await expect(next).resolves.toEqual({ pong: true });
  });

  it("shares startup and preserves the worker across document detach/reconnect", async () => {
    const first = runtime.start(),
      second = runtime.start();
    expect(workers).toHaveLength(1);
    workers[0]!.ready();
    expect(await first).toMatchObject({ ready: true, generation: 1 });
    await second;
    const abandoned = runtime.call(10, "runtime.ping", null);
    const abandonedCheck = expect(abandoned).rejects.toMatchObject({
      code: "DOCUMENT_CLOSED",
    });
    const other = runtime.call(20, "runtime.ping", null);
    await flush();
    runtime.disposeOwner(10);
    await abandonedCheck;
    expect(workers[0]!.kill).not.toHaveBeenCalled();
    workers[0]!.reply(0, "stale reply");
    workers[0]!.reply(1, "other window");
    expect(await other).toBe("other window");
    const reconnect = runtime.call(10, "runtime.getInfo", null);
    await flush();
    workers[0]!.reply(2, "same runtime");
    expect(await reconnect).toBe("same runtime");
    expect(workers).toHaveLength(1);
  });
  it("rejects a document detached while waiting for worker startup", async () => {
    const call = runtime.call(10, "runtime.ping", null);
    const check = expect(call).rejects.toMatchObject({
      code: "DOCUMENT_CLOSED",
    });
    runtime.disposeOwner(10);
    workers[0]!.ready();
    await check;
    expect(workers[0]!.postMessage).not.toHaveBeenCalled();
    expect(runtime.getStatus().ready).toBe(true);
  });
  it("fails outstanding calls on exit and reconnects with a fresh generation", async () => {
    await start();
    const call = runtime.call(10, "runtime.ping", null);
    const check = expect(call).rejects.toMatchObject({
      code: "RUNTIME_EXITED",
    });
    await flush();
    workers[0]!.emit("exit", 1);
    await check;
    expect(runtime.getStatus().ready).toBe(false);
    expect(await start()).toMatchObject({ ready: true, generation: 2 });
  });
  it("times out startup and lost heartbeats, then recovers on demand", async () => {
    const first = runtime.start();
    const check = expect(first).rejects.toMatchObject({
      code: "RUNTIME_READY_TIMEOUT",
    });
    await vi.advanceTimersByTimeAsync(100);
    await check;
    expect(workers[0]!.kill).toHaveBeenCalledTimes(1);
    await start();
    await vi.advanceTimersByTimeAsync(80);
    workers[1]!.emit("message", { type: "heartbeat" });
    await vi.advanceTimersByTimeAsync(80);
    expect(runtime.getStatus().ready).toBe(true);
    await vi.advanceTimersByTimeAsync(140);
    expect(runtime.getStatus().ready).toBe(false);
    expect(workers[1]!.kill).toHaveBeenCalledTimes(1);
    expect(await start()).toMatchObject({ ready: true, generation: 3 });
  });
  it("replaces a stale heartbeat before returning from start, even between watchdog ticks", async () => {
    await start();
    await vi.advanceTimersByTimeAsync(101);
    expect(runtime.getStatus().ready).toBe(false);
    const reconnect = runtime.start();
    await flush();
    expect(workers[0]!.kill).toHaveBeenCalledOnce();
    workers[1]!.ready();
    expect(await reconnect).toMatchObject({ ready: true, generation: 2 });
  });
  it("bounds calls and preserves worker error codes without poisoning later requests", async () => {
    await start();
    await expect(
      runtime.call(10, "runtime.ping", null, Infinity)
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    const timed = runtime.call(10, "runtime.ping", null, 10);
    const timedCheck = expect(timed).rejects.toMatchObject({
      code: "RUNTIME_CALL_TIMEOUT",
    });
    await vi.advanceTimersByTimeAsync(10);
    await timedCheck;
    const unsupported = runtime.call(10, "runtime.getInfo", null);
    const unsupportedCheck = expect(unsupported).rejects.toMatchObject({
      code: "METHOD_NOT_IMPLEMENTED",
    });
    await flush();
    const { request } = workers[0]!.postMessage.mock.calls[1]![0];
    workers[0]!.emit("message", {
      type: "response",
      response: {
        protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
        id: request.id,
        ok: false,
        error: { code: "METHOD_NOT_IMPLEMENTED", message: "unknown method" },
      },
    });
    await unsupportedCheck;
    expect(runtime.getStatus().ready).toBe(true);
    const calls = Array.from({ length: 64 }, () =>
      runtime.call(10, "runtime.ping", null).catch((e) => e.code)
    );
    await flush();
    await expect(runtime.call(20, "runtime.ping", null)).rejects.toMatchObject({
      code: "RUNTIME_BUSY",
    });
    runtime.disposeOwner(10);
    expect(await Promise.all(calls)).toEqual(Array(64).fill("DOCUMENT_CLOSED"));
  });
  it.each(["snapshotSettings.read", "snapshotSettings.save"])(
    "forwards shared request capture settings RPC %s",
    async (method) => {
      await start();
      const payload = method.endsWith("read")
        ? null
        : {
            operationId: "op",
            expectedRevision: "base",
            config: { enabled: false, saveTextPreview: true },
          };
      const pending = runtime.call(1, method, payload);
      await flush();
      expect(workers[0]!.postMessage.mock.calls[0]![0].request).toMatchObject({
        method,
        payload,
      });
      workers[0]!.reply(0, { revision: "saved" });
      expect(await pending).toEqual({ revision: "saved" });
    }
  );
  it("shuts down once during startup and prevents resurrection", async () => {
    const start = runtime.start();
    const check = expect(start).rejects.toMatchObject({
      code: "RUNTIME_STOPPED",
    });
    await Promise.all([runtime.shutdown(), runtime.shutdown()]);
    await check;
    workers[0]!.ready();
    expect(workers[0]!.kill).toHaveBeenCalledTimes(1);
    expect(runtime.getStatus()).toMatchObject({
      available: false,
      ready: false,
    });
    await expect(runtime.start()).rejects.toMatchObject({
      code: "RUNTIME_STOPPED",
    });
  });
  it("requests graceful resource shutdown for a ready worker before using process termination", async () => {
    await start();
    const worker = workers[0]!;
    const pending = runtime.call(10, "runtime.ping", null);
    const check = expect(pending).rejects.toMatchObject({
      code: "RUNTIME_STOPPED",
    });
    await flush();
    await runtime.shutdown();
    await check;
    expect(worker.postMessage).toHaveBeenLastCalledWith({ type: "shutdown" });
    expect(worker.kill).not.toHaveBeenCalled();
    expect(runtime.hasPendingOperations).toBe(false);
  });
  it("escalates a stuck worker's shutdown to its process tree", async () => {
    await runtime.shutdown();
    const worker = new Worker();
    worker.postMessage.mockImplementation(() => {});
    worker.kill.mockImplementation(() => true);
    const terminateTree = vi.fn(async () => {
      worker.emit("exit", 0);
    });
    runtime = new BackgroundRuntime({
      spawnWorker: () => worker,
      terminateTree,
      shutdownTimeoutMs: 10,
    });
    const connected = runtime.start();
    worker.ready();
    await connected;
    const stopping = runtime.shutdown();
    await vi.advanceTimersByTimeAsync(20);
    await stopping;
    expect(terminateTree).toHaveBeenCalledWith(worker.pid);
    expect(runtime.hasPendingOperations).toBe(false);
  });
});
it("forwards current Worker key projections and ignores an exited owner", async () => {
  await runtime.shutdown();
  const projections = vi.fn();
  runtime = new BackgroundRuntime({
    spawnWorker: () => {
      const worker = new Worker();
      workers.push(worker);
      return worker;
    },
    onKeyState: projections,
    shutdownTimeoutMs: 10,
  });
  await start();
  const first = workers.at(-1)!;
  const snapshot = {
    ownerId: "first",
    revision: 1,
    storage: { states: {}, lastUsedIndices: {}, profileSettings: {} },
  };
  const request = runtime.call(1, "keys.call", { method: "load" });
  await vi.waitFor(() => expect(first.postMessage).toHaveBeenCalledTimes(1));
  first.emit("message", { type: "key-state", snapshot });
  first.reply(0, { snapshot });
  expect(await request).toEqual({ snapshot });
  expect(projections).toHaveBeenCalledExactlyOnceWith(snapshot);
  first.emit("exit", 1);
  await start();
  first.emit("message", {
    type: "key-state",
    snapshot: { ...snapshot, revision: 2 },
  });
  expect(projections).toHaveBeenCalledTimes(1);
});

it.each([
  ["skill-settings-changed", "onSkillSettingsChanged"],
  ["vcp-settings-changed", "onVcpSettingsChanged"],
  ["vcp-runtime-changed", "onVcpRuntimeChanged"],
  ["vcp-emoticons-changed", "onVcpEmoticonsChanged"],
  ["tool-settings-changed", "onToolSettingsChanged"],
  ["startup-changed", "onStartupChanged"],
  ["plugins-changed", "onPluginsChanged"],
  ["user-profiles-changed", "onUserProfilesChanged"],
  ["agents-changed", "onAgentsChanged"],
  ["chat-search-event", "onChatSearchEvent"],
  ["chat-pipeline-settings-changed", "onPipelineSettingsChanged"],
  ["chat-settings-changed", "onChatSettingsChanged"],
  ["request-snapshot-settings-changed", "onRequestSnapshotSettingsChanged"],
  ["session-imports-changed", "onSessionImportsChanged"],
  ["sub-agent-navigation-changed", "onSubAgentNavigationChanged"],
  ["quick-actions-changed", "onQuickActionsChanged"],
  ["worldbooks-changed", "onWorldbooksChanged"],
  ["recall-workspace-changed", "onRecallWorkspaceChanged"],
  ["canvas-files-changed", "onCanvasFilesChanged"],
  ["canvas-runtime-changed", "onCanvasRuntimeChanged"],
  ["distillery-settings-changed", "onDistillerySettingsChanged"],
  ["distillery-recipes-changed", "onDistilleryRecipesChanged"],
  ["distillery-cookies-changed", "onDistilleryCookiesChanged"],
] as const)(
  "projects %s from only the current live worker",
  async (type, hook) => {
    await runtime.shutdown();
    const changed = vi.fn();
    runtime = new BackgroundRuntime({
      spawnWorker: () => {
        const worker = new Worker();
        workers.push(worker);
        return worker;
      },
      [hook]: changed,
      shutdownTimeoutMs: 10,
    });
    await start();
    const first = workers.at(-1)!;
    const event = {
      requestId: "search-request",
      payload: {
        type: "progress",
        data: { filesScanned: 3, filesMatched: 1 },
      },
    };
    const message = {
      type,
      ...(type === "chat-search-event" ? { event } : {}),
    };
    first.emit("message", message);
    if (type === "chat-search-event")
      expect(changed).toHaveBeenLastCalledWith(event);
    expect(changed).toHaveBeenCalledTimes(1);
    first.emit("exit", 1);
    await start();
    first.emit("message", message);
    expect(changed).toHaveBeenCalledTimes(1);
    workers.at(-1)!.emit("message", message);
    expect(changed).toHaveBeenCalledTimes(2);
  }
);

it.each([
  ["context.files.directories", ["C:/redirected-documents"]],
  ["context.skills.builtinRoot", "C:/packaged/skills"],
])("serves %s over the Worker-private host channel", async (method, result) => {
  await runtime.shutdown();
  const services = vi.fn(async (request: { method: string }) =>
    request.method === "host.initialize"
      ? { root: "C:/app", runtimeRoot: "C:/runtime" }
      : result
  );
  runtime = new BackgroundRuntime({
    spawnWorker: () => {
      const worker = new Worker();
      workers.push(worker);
      return worker;
    },
    services,
    shutdownTimeoutMs: 10,
  });
  const connected = runtime.start();
  const worker = workers.at(-1)!;
  worker.emit("message", {
    type: "host-request",
    id: 1,
    method: "host.initialize",
    params: undefined,
  });
  await flush();
  worker.ready();
  await connected;
  worker.emit("message", {
    type: "host-request",
    id: 2,
    method,
    params: undefined,
  });
  await flush();
  expect(services).toHaveBeenCalledWith(expect.objectContaining({ method }));
  expect(worker.postMessage).toHaveBeenCalledWith({
    type: "host-response",
    id: 2,
    ok: true,
    result,
  });
});

// Protect replacement admission: an accepted native prepare may finish after Worker exit.
it.each([false, true])(
  "drains native backup work before recovery (reset fails: %s)",
  async (resetFails) => {
    await runtime.shutdown();
    let finishNative!: () => void;
    let finishReset!: () => void;
    const nativeWork = new Promise<void>((resolve) => {
      finishNative = resolve;
    });
    const resetWork = new Promise<void>((resolve) => {
      finishReset = resolve;
    });
    const reset = vi.fn(async () => {
      await resetWork;
      if (resetFails) throw Error("native cleanup unavailable");
    });
    runtime = new BackgroundRuntime({
      spawnWorker: () => {
        const worker = new Worker();
        workers.push(worker);
        return worker;
      },
      services: async (request) =>
        request.method === "host.initialize"
          ? { root: "C:/isolated", runtimeRoot: "C:/runtime" }
          : nativeWork,
      onBackupOwnerClosed: reset,
      shutdownTimeoutMs: 10,
    });
    const connected = runtime.start();
    const first = workers.at(-1)!;
    first.emit("message", {
      type: "host-request",
      id: 1,
      method: "host.initialize",
    });
    await flush();
    first.ready();
    await connected;
    first.emit("message", {
      type: "host-request",
      id: 2,
      method: "context.recall.backup",
      params: { command: "_recall_backup_prepare_import", args: {} },
    });
    await flush();
    first.emit("exit", 1);
    const replacement = runtime.start();
    const rejected = resetFails
      ? expect(replacement).rejects.toMatchObject({
          code: "RUNTIME_RECOVERY_FAILED",
        })
      : undefined;
    await flush();
    expect(workers).toHaveLength(1);
    expect(reset).not.toHaveBeenCalled();
    finishNative();
    await flush();
    expect(reset).toHaveBeenCalledTimes(1);
    expect(workers).toHaveLength(1);
    finishReset();
    await flush();
    if (resetFails) {
      await rejected;
      await expect(runtime.start()).rejects.toMatchObject({
        code: "RUNTIME_RECOVERY_FAILED",
      });
      expect(workers).toHaveLength(1);
      await expect(runtime.shutdown()).rejects.toThrow(
        "native cleanup unavailable"
      );
      // Cleanup failure intentionally remains sticky on this host; retire it for afterEach.
      runtime = new BackgroundRuntime({
        spawnWorker: () => new Worker(),
        shutdownTimeoutMs: 10,
      });
    } else {
      expect(workers).toHaveLength(2);
      const next = workers.at(-1)!;
      next.emit("message", {
        type: "host-request",
        id: 1,
        method: "host.initialize",
      });
      await flush();
      next.ready();
      await replacement;
      expect(
        first.postMessage.mock.calls.filter(([m]) => m.type === "host-response")
      ).toHaveLength(1);
    }
  }
);

it("routes VCP settings, controls and relative index requests through the shared Worker", async () => {
  await start();
  const methods = [
    "vcpSettings.read",
    "vcpSettings.save",
    "vcpAdminPanel.open",
    "vcpRuntime.read",
    "vcpRuntime.disconnect",
    "vcpEmoticons.read",
    "vcpEmoticons.refresh",
  ];
  for (let i = 0; i < methods.length; i++) {
    const pending = runtime.call(10, methods[i], {});
    await flush();
    expect(workers[0]!.postMessage.mock.calls[i]![0].request.method).toBe(
      methods[i]
    );
    workers[0]!.reply(i, { accepted: i });
    await expect(pending).resolves.toEqual({ accepted: i });
  }
});

// Browser reset must precede draining host requests: capture completion depends on page destruction.
it("closes old-generation browser pages before draining captures and admitting another Worker", async () => {
  await runtime.shutdown();
  let finishCapture!: () => void, finishTeardown!: () => void;
  const capture = new Promise<void>((resolve) => {
    finishCapture = resolve;
  });
  const teardown = new Promise<void>((resolve) => {
    finishTeardown = resolve;
  });
  const reset = vi.fn(async () => {
    finishCapture();
    await teardown;
  });
  runtime = new BackgroundRuntime({
    spawnWorker: () => {
      const worker = new Worker();
      workers.push(worker);
      return worker;
    },
    services: async (request) =>
      request.method === "host.initialize"
        ? {
            root: "C:/isolated",
            runtimeRoot: "C:/runtime",
            browserCaptureEnabled: true,
          }
        : capture,
    onBrowserOwnerClosed: reset,
    shutdownTimeoutMs: 10,
  });
  const connected = runtime.start();
  const old = workers[0];
  old.emit("message", {
    type: "host-request",
    id: 1,
    method: "host.initialize",
  });
  await flush();
  old.ready();
  await connected;
  old.emit("message", {
    type: "host-request",
    id: 2,
    method: "context.browser.capture",
    params: {},
  });
  await flush();
  old.emit("exit", 1);
  const replacement = runtime.start();
  await flush();
  expect(reset).toHaveBeenCalledTimes(1);
  expect(workers).toHaveLength(1);
  finishTeardown();
  await flush();
  expect(workers).toHaveLength(2);
  const next = workers[1];
  next.emit("message", {
    type: "host-request",
    id: 1,
    method: "host.initialize",
  });
  await flush();
  next.ready();
  await replacement;
  expect(
    old.postMessage.mock.calls.filter(
      ([message]) => message.type === "host-response"
    )
  ).toHaveLength(1);
});

it.each([true, false])(
  "returns actionable browser errors while keeping unknown native failures private (known: %s)",
  async (known) => {
    await runtime.shutdown();
    runtime = new BackgroundRuntime({
      spawnWorker: () => {
        const worker = new Worker();
        workers.push(worker);
        return worker;
      },
      services: async (request) => {
        if (request.method === "host.initialize")
          return { root: "C:/isolated", runtimeRoot: "C:/runtime" };
        throw known
          ? new BrowserCaptureError("BROWSER_TIMEOUT")
          : Error("private-query=secret");
      },
      shutdownTimeoutMs: 10,
    });
    const connected = runtime.start();
    const worker = workers[0];
    worker.emit("message", {
      type: "host-request",
      id: 1,
      method: "host.initialize",
    });
    await flush();
    worker.ready();
    await connected;
    worker.emit("message", {
      type: "host-request",
      id: 2,
      method: "context.browser.capture",
      params: {},
    });
    await flush();
    const response = worker.postMessage.mock.calls.find(
      ([message]) => message.id === 2
    )?.[0];
    expect(response).toMatchObject({
      ok: false,
      error: { code: known ? "BROWSER_TIMEOUT" : "BROWSER_FAILED" },
    });
    expect(response.error.message).toContain(known ? "超时" : "网页浏览失败");
    expect(response.error.message).not.toContain("private-query");
  }
);
it("restarts once, drains the old process, and admits calls on the new generation", async () => {
  await start();
  const pending = runtime.call(10, "runtime.ping", null);
  const rejected = expect(pending).rejects.toMatchObject({
    code: "RUNTIME_STOPPED",
  });
  await flush();
  const restarting = runtime.restart();
  expect(runtime.restart()).toBe(restarting);
  const later = runtime.call(10, "runtime.ping", null);
  await flush();
  expect(workers[0]!.postMessage).toHaveBeenCalledWith({
    type: "shutdown",
    reason: "restart",
  });
  expect(workers).toHaveLength(2);
  workers[1]!.ready();
  expect((await restarting).generation).toBe(2);
  await rejected;
  await flush();
  workers[1]!.reply();
  await expect(later).resolves.toEqual({ pong: true });
});
