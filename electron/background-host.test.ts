// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackgroundRuntime } from "./background-runtime";
import { BackgroundHostClient } from "./background-host-client";
import { createBackgroundHostServices } from "./background-host-services";
import {
  BACKGROUND_RUNTIME_VERSION,
  type BackgroundHostMessage,
} from "./background-runtime-protocol";
import type {
  HostServiceHandler,
  HostServiceRequest,
} from "./background-host-protocol";
import { LlmConfiguration } from "./llm-configuration";
import { LlmKeyState } from "./llm-key-state";
import type { LlmProfile } from "../src/types/llm-profiles";

const environment = {
  root: "fixture-data",
  runtimeRoot: "fixture-app",
};
const profile: LlmProfile = {
  id: "fixture",
  name: "Fixture",
  enabled: true,
  type: "openai-compatible",
  baseUrl: "http://127.0.0.1:9",
  apiKeys: ["fixture-alpha", "fixture-beta"],
  models: [],
};
class Worker extends EventEmitter {
  pid = 1234;
  client = new BackgroundHostClient((message) => this.emit("message", message));
  replies: BackgroundHostMessage[] = [];
  postMessage(message: BackgroundHostMessage) {
    this.replies.push(message);
    if (message.type === "host-response") this.client.receive(message);
    if (message.type === "shutdown") this.kill();
  }
  kill() {
    this.emit("exit", 0);
    this.client.close();
    return true;
  }
  ready() {
    this.emit("message", {
      type: "ready",
      runtimeVersion: BACKGROUND_RUNTIME_VERSION,
    });
  }
}
const runtimes: BackgroundRuntime[] = [];
const owners: Array<{ shutdown(): Promise<void> }> = [];
const roots: string[] = [];
const releaseGates: Array<() => void> = [];
const clients: BackgroundHostClient[] = [];
afterEach(async () => {
  for (const release of releaseGates.splice(0)) release();
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
  for (const owner of owners.splice(0)) await owner.shutdown();
  for (const client of clients.splice(0)) client.close();
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
  vi.useRealTimers();
});
function setup(services: HostServiceHandler) {
  const workers: Worker[] = [];
  const runtime = new BackgroundRuntime({
    services,
    spawnWorker: () => {
      const worker = new Worker();
      workers.push(worker);
      return worker;
    },
  });
  runtimes.push(runtime);
  async function start() {
    const pending = runtime.start();
    const worker = workers.at(-1)!;
    expect(await worker.client.call("host.initialize", undefined)).toEqual(
      environment
    );
    worker.ready();
    await pending;
    return worker;
  }
  return { runtime, workers, start };
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  releaseGates.push(resolve);
  return { promise, resolve };
}

describe("Main-owned services for the background utility process", () => {
  it("shares real configuration and key rotation with window calls, without exposing UI mutations", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "aiohub-worker-owner-")
    );
    roots.push(root);
    const configuration = new LlmConfiguration(root),
      keys = new LlmKeyState(root);
    owners.push(keys, configuration);
    const initial = await configuration.load();
    await configuration.save([profile], initial.revision);
    const services = createBackgroundHostServices({
      environment,
      configuration,
      keys,
    });
    const { runtime, start } = setup(services);
    const worker = await start();
    expect(
      (await worker.client.call("llm.configuration.load", undefined))
        .profiles[0]?.apiKeys
    ).toEqual(profile.apiKeys);
    expect(await worker.client.keys.pickKey(profile)).toBe("fixture-alpha");
    expect((await keys.run({ method: "pick", profile })).key).toBe(
      "fixture-beta"
    );
    await keys.run({
      method: "autoDisable",
      profileId: profile.id,
      enabled: true,
    });
    await worker.client.keys.reportFailure(
      profile.id,
      "fixture-alpha",
      new Error("bad fixture-alpha"),
      { forceBroken: true }
    );
    const state = await keys.run({ method: "load" });
    expect(JSON.stringify(state)).not.toContain("bad fixture-alpha");
    expect(await worker.client.keys.pickKey(profile)).toBe("fixture-beta");
    const reply = await worker.client.call("llm.keys.execute", {
      method: "success",
      profileId: profile.id,
      key: "fixture-beta",
    });
    expect(reply).toEqual({ key: undefined, unavailable: undefined });
    await expect(
      worker.client.call("llm.keys.execute", {
        method: "reset",
        profileId: profile.id,
      } as never)
    ).rejects.toMatchObject({ code: "HOST_SERVICE_FAILED" });
    const before = worker.replies.length;
    for (const method of [
      "host.initialize",
      "llm.configuration.load",
      "llm.proxy.resolve",
      "llm.keys.execute",
      "unknown",
    ])
      await expect(
        runtime.call(10, method, {
          type: "host-request",
          params: { method: "reset" },
        })
      ).rejects.toMatchObject({ code: "METHOD_NOT_IMPLEMENTED" });
    expect(worker.replies).toHaveLength(before);
  });
  it("resolves system proxy through the Main capability and validates URLs before dispatch", async () => {
    const resolveProxy = vi.fn(async () => "PROXY 127.0.0.1:7897");
    const services = createBackgroundHostServices({
      environment,
      configuration: {
        load: async () => ({ profiles: [], revision: "fixture" }),
      },
      keys: { run: async () => ({}) },
      resolveProxy,
    });
    const { start } = setup(services);
    const worker = await start();
    expect(
      await worker.client.call("llm.proxy.resolve", {
        url: "https://example.invalid/model",
      })
    ).toBe("PROXY 127.0.0.1:7897");
    await expect(
      worker.client.call("llm.proxy.resolve", { url: "file:///C:/fixture" })
    ).rejects.toMatchObject({ code: "HOST_SERVICE_FAILED" });
    await expect(
      worker.client.call("llm.proxy.resolve", {
        url: "https://user:secret@example.invalid",
      })
    ).rejects.toMatchObject({ code: "HOST_SERVICE_FAILED" });
    expect(resolveProxy.mock.calls).toEqual([
      ["https://example.invalid/model"],
    ]);
  });
  it("requires initialization before readiness and rejects pre-ready credential requests", async () => {
    const services = vi.fn(async () => environment);
    const { runtime, workers } = setup(services);
    const started = runtime.start();
    const check = expect(started).rejects.toMatchObject({
      code: "RUNTIME_HOST_NOT_INITIALIZED",
    });
    const worker = workers[0]!;
    await expect(
      worker.client.call("llm.configuration.load", undefined)
    ).rejects.toMatchObject({ code: "HOST_NOT_READY" });
    expect(services).not.toHaveBeenCalled();
    worker.ready();
    await check;
  });
  it("keeps admitted writes across worker crashes, isolates generations, and drains before owner shutdown", async () => {
    const gate = deferred();
    let calls = 0,
      committed = false;
    const { runtime, start, workers } = setup(async (request) => {
      if (request.method === "host.initialize") return environment;
      calls++;
      await gate.promise;
      committed = true;
      return { key: "fixture-alpha" };
    });
    const first = await start();
    const abandoned = first.client.call("llm.keys.execute", {
      method: "success",
      profileId: "fixture",
      key: "fixture-alpha",
    });
    const check = expect(abandoned).rejects.toMatchObject({
      code: "HOST_CLOSED",
    });
    first.kill();
    await check;
    const second = await start();
    expect(workers).toHaveLength(2);
    const before = second.replies.filter(
      (message) => message.type === "host-response"
    ).length;
    let drained = false;
    const shutdown = runtime.shutdown().then(() => {
      expect(committed).toBe(true);
      drained = true;
    });
    await tick();
    expect(drained).toBe(false);
    first.emit("message", {
      type: "host-request",
      id: 99,
      method: "llm.configuration.load",
    });
    second.emit("message", {
      type: "host-request",
      id: 99,
      method: "llm.configuration.load",
    });
    expect(calls).toBe(1);
    gate.resolve();
    await shutdown;
    expect(
      second.replies.filter((message) => message.type === "host-response")
    ).toHaveLength(before);
    expect(runtime.hasPendingOperations).toBe(false);
  });
  it("drains accepted owner work even when process termination fails", async () => {
    vi.useFakeTimers();
    const gate = deferred();
    const worker = new Worker();
    worker.kill = () => true;
    const runtime = new BackgroundRuntime({
      services: async (request) => {
        if (request.method === "host.initialize") return environment;
        await gate.promise;
        return null;
      },
      spawnWorker: () => worker,
      shutdownTimeoutMs: 10,
      terminateTree: async () => {
        throw new Error("fixture termination failed");
      },
    });
    runtimes.push(runtime);
    const starting = runtime.start();
    await worker.client.call("host.initialize", undefined);
    worker.ready();
    await starting;
    const pending = worker.client
      .call("llm.configuration.load", undefined)
      .catch(() => {});
    let finished = false;
    const stopping = runtime.shutdown().catch((error) => {
      finished = true;
      throw error;
    });
    const check = expect(stopping).rejects.toThrow(
      "fixture termination failed"
    );
    await vi.advanceTimersByTimeAsync(20);
    expect(finished).toBe(false);
    gate.resolve();
    await check;
    // The synthetic failed-kill process is released explicitly after verifying the drain.
    worker.emit("exit", 0);
    worker.client.close();
    await pending;
    runtimes.splice(runtimes.indexOf(runtime), 1);
  });
  it("bounds all accepted owner operations, rejects wire replays, and recovers after saturation", async () => {
    const gate = deferred();
    const received: HostServiceRequest[] = [];
    const { runtime, start } = setup(async (request) => {
      if (request.method === "host.initialize") return environment;
      received.push(request);
      await gate.promise;
      return null;
    });
    const worker = await start();
    const command = {
      method: "success",
      profileId: "fixture",
      key: "fixture-alpha",
    };
    for (let id = 2; id <= 33; id++)
      worker.emit("message", {
        type: "host-request",
        id,
        method: "llm.keys.execute",
        params: command,
      });
    worker.emit("message", {
      type: "host-request",
      id: 33,
      method: "llm.keys.execute",
      params: command,
    });
    worker.emit("message", {
      type: "host-request",
      id: 34,
      method: "llm.keys.execute",
      params: command,
    });
    expect(received).toHaveLength(32);
    expect(worker.replies.at(-1)).toMatchObject({
      id: 34,
      ok: false,
      error: { code: "HOST_BUSY" },
    });
    gate.resolve();
    await tick();
    worker.emit("message", {
      type: "host-request",
      id: 35,
      method: "llm.keys.execute",
      params: command,
    });
    await tick();
    expect(received).toHaveLength(33);
    expect(runtime.getStatus().ready).toBe(true);
  });
  it("sanitizes owner failures and rejects unknown internal methods without dispatch", async () => {
    const services = vi.fn(async (request: HostServiceRequest) => {
      if (request.method === "host.initialize") return environment;
      throw Object.assign(new Error("secret fixture-alpha"), {
        code: "fixture-alpha",
      });
    });
    const { start } = setup(services);
    const worker = await start();
    await expect(
      worker.client.call("llm.configuration.load", undefined)
    ).rejects.toMatchObject({
      code: "HOST_SERVICE_FAILED",
      message: "后台宿主服务调用失败",
    });
    await expect(
      worker.client.call("host.initialize", undefined)
    ).rejects.toMatchObject({ code: "HOST_ALREADY_INITIALIZED" });
    worker.emit("message", {
      type: "host-request",
      id: 4,
      method: "llm.configuration.save",
      params: { profiles: [] },
    });
    expect(worker.replies.at(-1)).toMatchObject({
      ok: false,
      error: { code: "HOST_METHOD_UNAVAILABLE" },
    });
    expect(services).toHaveBeenCalledTimes(2);
  });
});

describe("utility host client lifetime", () => {
  it("detaches aborted/time-limited waiters, ignores late replies, closes pending waits and bounds admission", async () => {
    vi.useFakeTimers();
    const sent: HostServiceRequest[] = [];
    const client = new BackgroundHostClient(
      (message) => sent.push(message),
      10
    );
    clients.push(client);
    const abort = new AbortController();
    const first = client.call(
      "llm.configuration.load",
      undefined,
      abort.signal
    );
    const firstCheck = expect(first).rejects.toThrow("fixture abort");
    abort.abort(new Error("fixture abort"));
    await firstCheck;
    client.receive({
      type: "host-response",
      id: sent[0]!.id,
      ok: true,
      result: "stale",
    });
    const timeout = client.call("llm.configuration.load", undefined);
    const timeoutCheck = expect(timeout).rejects.toMatchObject({
      code: "HOST_TIMEOUT",
    });
    await vi.advanceTimersByTimeAsync(10);
    await timeoutCheck;
    const waits = Array.from({ length: 32 }, () =>
      client
        .call("llm.configuration.load", undefined)
        .catch((error) => error.code)
    );
    await expect(
      client.call("llm.configuration.load", undefined)
    ).rejects.toMatchObject({ code: "HOST_BUSY" });
    client.close();
    expect(await Promise.all(waits)).toEqual(Array(32).fill("HOST_CLOSED"));
    await expect(
      client.call("host.initialize", undefined)
    ).rejects.toMatchObject({ code: "HOST_CLOSED" });
    expect(vi.getTimerCount()).toBe(0);
  });
  it("preserves key-unavailable metadata for existing model middleware", async () => {
    let client!: BackgroundHostClient;
    client = new BackgroundHostClient((message) =>
      client.receive({
        type: "host-response",
        id: message.id,
        ok: true,
        result: {
          unavailable: {
            message: "cooldown",
            profileId: "fixture",
            reason: "all-enabled-circuit-broken",
            retryAt: 123,
          },
        },
      })
    );
    clients.push(client);
    await expect(client.keys.pickKey(profile)).rejects.toMatchObject({
      name: "ApiKeyUnavailableError",
      reason: "all-enabled-circuit-broken",
      retryAt: 123,
    });
  });
});

it("exposes only the context Recall command allowlist through the private host port", async () => {
  const run = vi.fn(async () => [{ id: "fixture" }]);
  const handler = createBackgroundHostServices({
    environment,
    configuration: { load: vi.fn() },
    keys: { run: vi.fn() },
    recall: { run },
  });
  const { start } = setup(handler);
  const worker = await start();
  const request = (params: unknown) =>
    worker.client.call(
      "context.recall.run",
      params as import("../src/background-runtime/host/context-recall").ContextRecallRequest
    );
  await expect(
    request({ command: "recall_get_entries", args: { ids: ["fixture"] } })
  ).resolves.toEqual([{ id: "fixture" }]);
  for (const params of [
    { command: "recall_delete_base", args: { recallId: "fixture" } },
    { command: "recall_get_entries", args: { ids: "fixture" } },
    {
      command: "recall_get_entries",
      args: { ids: ["fixture"], path: "arbitrary" },
    },
    {
      command: "recall_set_embedding_cache",
      args: { modelId: "fixture", text: "query", vector: [1], maxItems: -1 },
    },
  ])
    await expect(request(params)).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(1);
});

it("limits the private Knowledge capability to a parameter-free library directory read", async () => {
  const run = vi.fn(async () => [{ id: "library" }]);
  const { start } = setup(
    createBackgroundHostServices({
      environment,
      configuration: { load: vi.fn() },
      keys: { run: vi.fn() },
      knowledge: { run },
    })
  );
  const worker = await start();
  await expect(
    worker.client.call("context.knowledge.listLibraries", undefined)
  ).resolves.toEqual([{ id: "library" }]);
  await expect(
    worker.client.call("context.knowledge.listLibraries", {
      command: "knowledge_delete_library",
    } as never)
  ).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledWith("knowledge_list_libraries", {});
});

it("forwards scoped Knowledge reads and rejects mutation and unscoped search requests", async () => {
  const run = vi.fn(async () => []);
  const { start } = setup(
    createBackgroundHostServices({
      environment,
      configuration: { load: vi.fn() },
      keys: { run: vi.fn() },
      knowledge: { run },
    })
  );
  const worker = await start();
  const request = (params: unknown) =>
    worker.client.call(
      "context.knowledge.run",
      params as import("../src/background-runtime/host/context-knowledge").ContextKnowledgeRequest
    );
  await expect(
    request({
      command: "knowledge_list_chunks",
      args: { libraryId: "allowed", documentId: "doc" },
    })
  ).resolves.toEqual([]);
  await expect(
    request({
      command: "knowledge_search",
      args: {
        request: {
          query: "fact",
          libraryIds: ["allowed"],
          strategy: "keyword",
          limit: 8,
          minScore: 0,
        },
      },
    })
  ).resolves.toEqual([]);
  await expect(
    request({
      command: "knowledge_ingest_document",
      args: { request: { libraryId: "allowed", content: "write" } },
    })
  ).rejects.toThrow();
  await expect(
    request({
      command: "knowledge_search",
      args: {
        request: {
          query: "fact",
          libraryIds: [],
          strategy: "keyword",
          limit: 8,
          minScore: 0,
        },
      },
    })
  ).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(2);
});

it("rechecks nested file policy before forwarding an approved private recycle request", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-host-recycle-"));
  roots.push(root);
  const directory = path.join(root, "folder"),
    child = path.join(directory, "note.txt");
  await fs.mkdir(directory);
  await fs.writeFile(child, "keep");
  const trashItem = vi.fn(async () => {});
  const { start } = setup(
    createBackgroundHostServices({
      environment,
      configuration: { load: vi.fn() },
      keys: { run: vi.fn() },
      trashItem,
    })
  );
  const worker = await start();
  const security = {
    sandboxMode: "whitelist" as const,
    allowedDirectories: [root],
    blackListRules: [{ path: child, type: "block" as "block" | "approve" }],
    approvalGranted: true,
  };
  await expect(
    worker.client.call("context.files.recycle", { path: directory, security })
  ).rejects.toMatchObject({ code: "HOST_SERVICE_FAILED" });
  security.blackListRules[0].type = "approve";
  security.approvalGranted = false;
  await expect(
    worker.client.call("context.files.recycle", { path: directory, security })
  ).rejects.toMatchObject({ code: "HOST_SERVICE_FAILED" });
  expect(trashItem).not.toHaveBeenCalled();
  security.approvalGranted = true;
  await expect(
    worker.client.call("context.files.recycle", { path: directory, security })
  ).resolves.toBeNull();
  expect(trashItem).toHaveBeenCalledExactlyOnceWith(directory);
  expect(await fs.readFile(child, "utf8")).toBe("keep");
});
it("keeps completion-bound asset calls attached across timeout and cancellation", async () => {
  vi.useFakeTimers();
  const send = vi.fn();
  const client = new BackgroundHostClient(send, 20);
  clients.push(client);
  const controller = new AbortController();
  let settled = false;
  const pending = client
    .call(
      "context.assets.manage",
      { command: "rebuild_catalog_index", args: {} },
      controller.signal,
      { waitForCompletion: true }
    )
    .finally(() => {
      settled = true;
    });
  controller.abort();
  await vi.advanceTimersByTimeAsync(100);
  expect(settled).toBe(false);
  client.receive({
    type: "host-response",
    id: send.mock.calls[0][0].id,
    ok: true,
    result: "rebuilt",
  });
  await expect(pending).resolves.toBe("rebuilt");
  const aborted = new AbortController();
  aborted.abort();
  await expect(
    client.call(
      "context.assets.manage",
      { command: "get_asset_stats", args: {} },
      aborted.signal,
      { waitForCompletion: true }
    )
  ).rejects.toBeDefined();
  expect(send).toHaveBeenCalledOnce();
});
it("delivers an admitted asset reply during graceful shutdown to release the worker lease", async () => {
  const gate = deferred();
  const { runtime, start } = setup(async (request) => {
    if (request.method === "host.initialize") return environment;
    await gate.promise;
    return "committed";
  });
  const worker = await start();
  const original = worker.postMessage.bind(worker);
  let shutdownRequested = false;
  worker.postMessage = (message) => {
    if (message.type === "shutdown") {
      shutdownRequested = true;
      return;
    }
    original(message);
  };
  const operation = worker.client.call(
    "context.assets.manage",
    { command: "rebuild_hash_index", args: {} },
    undefined,
    { waitForCompletion: true }
  );
  const release = operation.then((result) => {
    expect(result).toBe("committed");
    worker.kill();
  });
  const stopping = runtime.shutdown();
  await tick();
  expect(shutdownRequested).toBe(true);
  gate.resolve();
  await release;
  await stopping;
});

// The package port must never become a generic mutation or owner-lifecycle port.
it("limits native backup callbacks to package work and sanitizes native failures", async () => {
  const run = vi.fn(
    async (
      _command: string,
      _args: Record<string, unknown>
    ): Promise<unknown> => null
  );
  const { start } = setup(
    createBackgroundHostServices({
      environment,
      configuration: { load: vi.fn() },
      keys: { run: vi.fn() },
      recall: { run },
    })
  );
  const worker = await start();
  await expect(
    worker.client.call("context.recall.backup", {
      command: "_recall_backup_prepare_export",
      args: { recallId: "fixture" },
    })
  ).resolves.toBeNull();
  expect(run).toHaveBeenCalledExactlyOnceWith("_recall_backup_prepare_export", {
    recallId: "fixture",
  });
  for (const request of [
    { command: "recall_delete_base", args: { recallId: "fixture" } },
    { command: "_recall_backup_reset_sessions", args: {} },
    { command: "recall_list_bases", args: {}, owner: 42 },
    { command: "recall_list_bases", args: { path: "fixture" } },
  ]) {
    await expect(
      worker.client.call("context.recall.backup", request as never)
    ).rejects.toMatchObject({
      code: "NATIVE_BACKUP_FAILED",
    });
  }
  expect(run).toHaveBeenCalledTimes(1);
  run.mockRejectedValueOnce(Error("private database path or contents"));
  await expect(
    worker.client.call("context.recall.backup", {
      command: "recall_list_bases",
      args: {},
    })
  ).rejects.toMatchObject({
    code: "NATIVE_BACKUP_FAILED",
    message: "备份包或数据库操作失败，请检查备份文件及思绪集状态",
  });
});

it.each(["knowledge", "recall"] as const)(
  "keeps %s release controls reachable when both host request queues are full",
  async (domain) => {
    const gate = deferred();
    const { start } = setup(async (request) => {
      if (request.method === "host.initialize") return environment;
      if (request.method === `context.${domain}.archive`) return "ready";
      await gate.promise;
      return null;
    });
    releaseGates.push(gate.resolve);
    const worker = await start();
    const pending: Promise<unknown>[] = Array.from({ length: 32 }, () =>
      worker.client.call("llm.configuration.load", undefined)
    );
    pending.push(
      ...Array.from({ length: 2 }, () =>
        worker.client.call("context.browser.cancel", {
          id: crypto.randomUUID(),
        })
      )
    );
    await expect(
      worker.client.call(`context.${domain}.archive`, {
        action: "begin",
        id: crypto.randomUUID(),
        mode: "capture",
      })
    ).rejects.toMatchObject({ code: "HOST_BUSY" });
    await expect(
      worker.client.call(`context.${domain}.archive`, {
        action: "end",
        id: crypto.randomUUID(),
      })
    ).resolves.toBe("ready");
    gate.resolve();
    await Promise.all(pending);
  }
);
