// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { BackgroundRuntimeServices } from "../src/background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../src/background-runtime/protocol";
import { createNodeLlmTransport } from "./llm-transport";
import * as network from "../src/background-runtime/host/network/node-fetch";
import type { LlmProfile } from "../src/types/llm-profiles";
import type { RepositorySnapshot } from "../src/shared/runtime/repository-archive";
import type { TranscriptionResultsPort } from "../src/shared/transcription/results";
import type { ChannelTaskMetadata } from "../src/background-runtime/channel-task-protocol";

const fixtures: { root: string; services: BackgroundRuntimeServices[] }[] = [];
function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function fixture(getAssetById = async (_id: string) => null) {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-worker-repository-"))
  );
  const create = () =>
    new BackgroundRuntimeServices(
      root,
      undefined,
      {
        createTransport: ({ proxy }) =>
          createNodeLlmTransport({
            getProxy: () => proxy,
            resolveProxy: async () => "",
          }),
        resolveProxy: async () => "",
        diagnostics: {
          logger: { debug() {}, info() {}, warn() {} },
          errors: { error() {}, warn() {} },
        },
      },
      {
        runtimeRoot: root,
        getAssetRoot: async () => root,
        getAssetById,
        getLocalSecurity: async () => ({
          allowedDirectories: [root],
          blackListRules: [],
          sandboxMode: "whitelist",
          maxFileSize: 1024,
        }),
      }
    );
  const services = create(),
    item = { root, services: [services] };
  fixtures.push(item);
  await services.backend!.initialize();
  return {
    root,
    services,
    restart: async () => {
      await item.services.at(-1)!.shutdown();
      const next = create();
      item.services.push(next);
      await next.backend!.initialize();
      return next;
    },
  };
}
const call = (
  services: BackgroundRuntimeServices,
  method: string,
  payload: unknown = null
) =>
  services.dispatch(
    {
      protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
      id: crypto.randomUUID(),
      method,
      payload,
    },
    {}
  );
async function ok<T = any>(
  services: BackgroundRuntimeServices,
  method: string,
  payload: unknown = null
): Promise<T> {
  const response = await call(services, method, payload);
  expect(response.error).toBeUndefined();
  expect(response.ok).toBe(true);
  return response.result as T;
}
const profile = (name: string): LlmProfile => ({
  id: "channel",
  name,
  type: "openai",
  enabled: true,
  baseUrl: "https://example.test",
  apiKeys: ["fixture-" + name],
  models: [],
});
const options = {
  headers: {
    appName: "fixture",
    appVersion: "fixture",
    userAgent: "fixture",
    secChUa: "fixture",
    secChUaPlatform: "Windows",
    acceptLanguage: "zh-CN",
  },
  proxy: { mode: "none" as const },
  vcpWsUrl: "",
};
async function stage(root: string, files: Record<string, string>) {
  const prefix = "backend/repository-transfer/" + crypto.randomUUID() + "-";
  const entries: { relative: string; staged: string }[] = [];
  await fs.mkdir(path.join(root, "backend/repository-transfer"), {
    recursive: true,
  });
  for (const [relative, content] of Object.entries(files)) {
    const staged = prefix + entries.length + ".bin";
    await fs.writeFile(path.join(root, staged), content);
    entries.push({ relative, staged });
  }
  const manifest = prefix + "files.json";
  await fs.writeFile(path.join(root, manifest), JSON.stringify(entries));
  return { operationId: crypto.randomUUID(), files: manifest, merge: false };
}
async function full(services: BackgroundRuntimeServices, root: string) {
  const snapshot = await ok<RepositorySnapshot>(
    services,
    "repositories.export",
    { id: crypto.randomUUID() }
  );
  const sessions =
    "llm-chat/session-transfer/" + crypto.randomUUID() + ".sqlite";
  try {
    await fs.mkdir(path.dirname(path.join(root, sessions)), {
      recursive: true,
    });
    await fs.copyFile(snapshot.sessions, path.join(root, sessions));
  } finally {
    await ok(services, "repositories.release", {
      id: snapshot.id,
      lease: snapshot.lease,
    });
  }
  return {
    operationId: crypto.randomUUID(),
    sessions,
    merge: false,
    hold: true,
  };
}
function record(
  status: ChannelTaskMetadata["status"] = "succeeded"
): ChannelTaskMetadata {
  const now = Date.now();
  return {
    ownerId: crypto.randomUUID(),
    requestId: now + ":abcdefghijklmnop",
    profileId: "channel",
    modelId: "model",
    kind: "chat",
    status,
    createdAt: now,
    ...(["preparing", "running"].includes(status) ? {} : { finishedAt: now }),
  };
}
const historyFile = (records: ChannelTaskMetadata[]) =>
  JSON.stringify({ version: 1, records });
afterEach(async () => {
  for (const item of fixtures.splice(0)) {
    for (const service of item.services) await service.shutdown();
    const target = path.resolve(item.root);
    if (
      !path.basename(target).startsWith("aio-worker-repository-") ||
      path.dirname(target) !== path.resolve(os.tmpdir())
    )
      throw Error("unsafe fixture cleanup");
    await fs.rm(target, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

// Shared admission protects the public outer Worker surface, including RPCs with independent repositories.
it("holds outer RPC admission through host finish and preserves control/protocol responses", async () => {
  const { root, services } = await fixture(),
    input = await full(services, root);
  await ok(services, "repositories.import", input);
  try {
    for (const method of [
      "configuration.load",
      "keys.call",
      "worldbooks.list",
      "chatSettings.read",
      "channels.list",
      "network.cancel",
    ]) {
      expect(await call(services, method, {})).toMatchObject({
        ok: false,
        error: { code: "REPOSITORY_RESTORING", retryable: true },
      });
    }
    expect((await call(services, "runtime.ping")).ok).toBe(true);
    const mismatch = await services.dispatch(
      {
        protocolVersion: -1,
        id: "old",
        method: "keys.call",
        payload: { method: "load" },
      },
      {}
    );
    expect(mismatch).toMatchObject({
      ok: false,
      error: { code: "PROTOCOL_VERSION_MISMATCH" },
    });
    await expect(services.models!.createScope(options)).rejects.toMatchObject({
      code: "REPOSITORY_RESTORING",
    });
    expect(() => services.contexts!.createAttachmentScope()).toThrow();
  } finally {
    await ok(services, "repositories.finishImport", {
      operationId: input.operationId,
    });
  }
  await ok(services, "configuration.load");
});

it.each(["configuration", "keys"])(
  "rejects restore during an accepted %s save, then permits the same operation",
  async (owner) => {
    const { root, services } = await fixture();
    const initial = await ok(services, "configuration.load"),
      input = await stage(root, { "module/config.json": "saved" });
    const entered = deferred(),
      release = deferred(),
      rename = fs.rename.bind(fs);
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (
        String(to) ===
        path.join(
          root,
          "llm-service",
          owner === "configuration" ? "profiles.json" : "key-states.json"
        )
      ) {
        entered.resolve();
        await release.promise;
      }
      return rename(from, to);
    });
    const saving =
      owner === "configuration"
        ? call(services, "configuration.save", {
            profiles: [profile("local")],
            expectedRevision: initial.revision,
          })
        : call(services, "keys.call", {
            method: "pick",
            profile: profile("local"),
          });
    await entered.promise;
    try {
      expect(
        await call(services, "repositories.importFiles", input)
      ).toMatchObject({
        ok: false,
        error: { code: "REPOSITORY_REQUESTS_ACTIVE" },
      });
    } finally {
      release.resolve();
      expect((await saving).ok).toBe(true);
    }
    expect(await ok(services, "repositories.importFiles", input)).toMatchObject(
      { fileCount: 1 }
    );
  }
);

it.each(["release", "shutdown"])(
  "queues paired configuration, key state and history writes behind a snapshot until %s",
  async (finish) => {
    const { root, services } = await fixture(),
      archived = record();
    await fs.mkdir(path.join(root, "llm-runtime"), { recursive: true });
    await fs.writeFile(
      path.join(root, "llm-runtime/task-records.json"),
      historyFile([archived])
    );
    // A separate restore reloads the history even if eager initialization already read the missing file.
    await ok(
      services,
      "repositories.importFiles",
      await stage(root, {
        "llm-runtime/task-records.json": historyFile([archived]),
      })
    );
    const initial = await ok(services, "configuration.load");
    await ok(services, "keys.call", { method: "load" });
    const snapshot = await ok<RepositorySnapshot>(
      services,
      "repositories.export",
      { id: crypto.randomUUID() }
    );
    const settled: string[] = [];
    const saves = [
      call(services, "configuration.save", {
        profiles: [profile("queued")],
        expectedRevision: initial.revision,
      }).then((value) => {
        settled.push("configuration");
        return value;
      }),
      call(services, "keys.call", {
        method: "pick",
        profile: profile("queued"),
      }).then((value) => {
        settled.push("keys");
        return value;
      }),
      call(services, "channels.release", archived).then((value) => {
        settled.push("history");
        return value;
      }),
    ];
    await new Promise((done) => setImmediate(done));
    expect(settled).toEqual([]);
    expect(
      JSON.parse(
        await fs.readFile(path.join(root, "llm-service/profiles.json"), "utf8")
      ).secretRevision
    ).toBe(initial.revision);
    if (finish === "release")
      await ok(services, "repositories.release", {
        id: snapshot.id,
        lease: snapshot.lease,
      });
    else await services.shutdown();
    expect((await Promise.all(saves)).map((value) => value.ok)).toEqual([
      true,
      true,
      true,
    ]);
    expect(
      JSON.parse(
        await fs.readFile(
          path.join(root, "llm-runtime/task-records.json"),
          "utf8"
        )
      ).records
    ).toEqual([]);
  }
);

it("restores a coherent configuration pair and rolls back mismatched revisions before committing a receipt", async () => {
  const { root, services, restart } = await fixture();
  const empty = await ok(services, "configuration.load");
  const first = await ok(services, "configuration.save", {
    profiles: [profile("source")],
    expectedRevision: empty.revision,
  });
  const files: Record<string, string> = {};
  for (const name of ["profiles.json", "secrets.dat", "secrets.dat.bak"]) {
    try {
      files["llm-service/" + name] = await fs.readFile(
        path.join(root, "llm-service", name),
        "utf8"
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const local = await ok(services, "configuration.save", {
    profiles: [profile("local")],
    expectedRevision: first.revision,
  });
  const invalid = JSON.parse(files["llm-service/profiles.json"]);
  invalid.secretRevision = "unavailable-fixture-revision";
  const rejected = await stage(root, {
    ...files,
    "llm-service/profiles.json": JSON.stringify(invalid),
    "module/config.json": "should roll back",
  });
  expect((await call(services, "repositories.importFiles", rejected)).ok).toBe(
    false
  );
  expect(await ok(services, "configuration.load")).toEqual(local);
  const accepted = await stage(root, files);
  expect(
    await ok(services, "repositories.importFiles", accepted)
  ).toMatchObject({ fileCount: Object.keys(files).length });
  expect(await ok(services, "configuration.load")).toEqual(first);
  expect(await ok(await restart(), "configuration.load")).toEqual(first);
});

it("reloads restored channel history, interrupts imported active records and preserves subsequent edits across restart", async () => {
  const { root, services, restart } = await fixture();
  const old = record(),
    restored = record("running");
  await ok(
    services,
    "repositories.importFiles",
    await stage(root, { "llm-runtime/task-records.json": historyFile([old]) })
  );
  expect(await ok(services, "channels.list")).toMatchObject([old]);
  await ok(
    services,
    "repositories.importFiles",
    await stage(root, {
      "llm-runtime/task-records.json": historyFile([restored]),
    })
  );
  expect(await ok(services, "channels.list")).toMatchObject([
    { ...restored, status: "interrupted", resultAvailable: false },
  ]);
  await ok(services, "channels.release", restored);
  expect(await ok(await restart(), "channels.list")).toEqual([]);
});

it("rejects malformed incoming history, reloads rollback state and repairs corrupt existing history", async () => {
  const { root, services, restart } = await fixture(),
    local = record();
  await ok(
    services,
    "repositories.importFiles",
    await stage(root, { "llm-runtime/task-records.json": historyFile([local]) })
  );
  await ok(services, "channels.list");
  const invalid = await stage(root, {
    "llm-runtime/task-records.json": historyFile([local, local]),
    "module/config.json": "rollback",
  });
  expect((await call(services, "repositories.importFiles", invalid)).ok).toBe(
    false
  );
  expect(await ok(services, "channels.list")).toMatchObject([local]);
  await fs.writeFile(
    path.join(root, "llm-runtime/task-records.json"),
    "corrupt existing fixture"
  );
  const restarted = await restart();
  expect((await call(restarted, "channels.list")).ok).toBe(false);
  await ok(
    restarted,
    "repositories.importFiles",
    await stage(root, { "llm-runtime/task-records.json": historyFile([]) })
  );
  expect(await ok(restarted, "channels.list")).toEqual([]);
});

it("keeps model preparation and disposal inside restore exclusion", async () => {
  const { root, services } = await fixture(),
    input = await stage(root, { "module/config.json": "model-safe" });
  const entered = deferred(),
    release = deferred(),
    load = services.configuration!.load.bind(services.configuration!);
  vi.spyOn(services.configuration!, "load").mockImplementationOnce(async () => {
    entered.resolve();
    await release.promise;
    return load();
  });
  const preparing = services.models!.createScope(options);
  await entered.promise;
  try {
    expect(
      await call(services, "repositories.importFiles", input)
    ).toMatchObject({ ok: false, error: { code: "REPOSITORY_MODELS_ACTIVE" } });
  } finally {
    release.resolve();
  }
  const scope = await preparing;
  expect(await call(services, "repositories.importFiles", input)).toMatchObject(
    { ok: false, error: { code: "REPOSITORY_MODELS_ACTIVE" } }
  );
  await scope.dispose();
  await ok(services, "repositories.importFiles", input);
});

it.each(["attachment", "raster"])(
  "holds restore exclusion for a retained %s scope until cleanup",
  async (kind) => {
    const { root, services } = await fixture(),
      input = await stage(root, { "module/config.json": "context-safe" });
    const scope =
      kind === "attachment"
        ? services.contexts!.createAttachmentScope()
        : services.contexts!.createRasterScope();
    expect(
      await call(services, "repositories.importFiles", input)
    ).toMatchObject({
      ok: false,
      error: { code: "REPOSITORY_CONTEXT_ACTIVE" },
    });
    await scope.dispose();
    await ok(services, "repositories.importFiles", input);
  }
);

it("keeps cancelled network work excluded until the physical request settles", async () => {
  const { root, services } = await fixture(),
    input = await stage(root, { "module/config.json": "network-safe" });
  const response = deferred<Response>();
  vi.spyOn(network, "llmHttpFetch").mockImplementation(() => response.promise);
  await ok(services, "network.start", {
    id: "fixture",
    options: {
      url: "https://example.test",
      method: "GET",
      headers: [],
      redirect: "follow",
      credentials: "omit",
      llm: {
        bodyKind: "raw",
        expandJson: false,
        relaxIdCerts: false,
        proxy: { mode: "none" },
      },
    },
  });
  await vi.waitFor(() => expect(network.llmHttpFetch).toHaveBeenCalledOnce());
  await ok(services, "network.cancel", { id: "fixture" });
  try {
    expect(
      await call(services, "repositories.importFiles", input)
    ).toMatchObject({
      ok: false,
      error: { code: "REPOSITORY_NETWORK_ACTIVE" },
    });
  } finally {
    response.resolve(new Response(null));
  }
  await vi.waitFor(async () => {
    expect((await call(services, "repositories.importFiles", input)).ok).toBe(
      true
    );
  });
});

it("keeps a disposing attachment scope excluded until its accepted physical lookup settles", async () => {
  const entered = deferred(),
    release = deferred();
  const { root, services } = await fixture(async () => {
    entered.resolve();
    await release.promise;
    return null;
  });
  const input = await stage(root, { "module/config.json": "context-drained" });
  const scope = services.contexts!.createAttachmentScope();
  const reading = scope.getAssetById("fixture");
  await entered.promise;
  const disposing = scope.dispose();
  try {
    expect(
      await call(services, "repositories.importFiles", input)
    ).toMatchObject({
      ok: false,
      error: { code: "REPOSITORY_CONTEXT_ACTIVE" },
    });
  } finally {
    release.resolve();
    await reading;
    await disposing;
  }
  await ok(services, "repositories.importFiles", input);
});
it("drains a cancelled physical network request before completing Worker shutdown", async () => {
  const { services } = await fixture(),
    response = deferred<Response>();
  vi.spyOn(network, "llmHttpFetch").mockImplementation(() => response.promise);
  await ok(services, "network.start", {
    id: "shutdown",
    options: {
      url: "https://example.test",
      method: "GET",
      headers: [],
      redirect: "follow",
      credentials: "omit",
      llm: {
        bodyKind: "raw",
        expandJson: false,
        relaxIdCerts: false,
        proxy: { mode: "none" },
      },
    },
  });
  await vi.waitFor(() => expect(network.llmHttpFetch).toHaveBeenCalledOnce());
  let finished = false;
  const stopping = services.shutdown().then(() => {
    finished = true;
  });
  try {
    await new Promise((done) => setImmediate(done));
    expect(finished).toBe(false);
  } finally {
    response.resolve(new Response(null));
    await stopping;
  }
  expect((await call(services, "runtime.ping")).error).toMatchObject({
    code: "RUNTIME_STOPPED",
  });
});

// Archive-visible task recovery must be independent from the settings lock and configuration repair.
it("compacts cold transcription history and restores its archive without waiting on the configuration lock", async () => {
  const { services, restart } = await fixture();
  const usage = await ok(services, "repositories.readStorage");
  expect(usage).toEqual(
    expect.arrayContaining([expect.objectContaining({ key: "transcription" })])
  );
  const compacted = await ok(services, "repositories.compactStorage", {
    key: "transcription",
  });
  expect(compacted).toMatchObject({ key: "transcription" });
  const captureId = crypto.randomUUID();
  const captured = await ok(services, "repositories.export", { id: captureId });
  const root = fixtures.at(-1)!.root;
  const domainPath =
    "backend/repository-transfer/" + crypto.randomUUID() + ".sqlite";
  const sessions =
    "llm-chat/session-transfer/" + crypto.randomUUID() + ".sqlite";
  const tools = "backend/tool-transfer/" + crypto.randomUUID() + ".sqlite";
  await fs.mkdir(path.dirname(path.join(root, sessions)), { recursive: true });
  await fs.mkdir(path.dirname(path.join(root, tools)), { recursive: true });
  await fs.mkdir(path.dirname(path.join(root, domainPath)), {
    recursive: true,
  });
  await fs.copyFile(captured.sessions, path.join(root, sessions));
  await fs.copyFile(captured.tools, path.join(root, tools));
  await fs.copyFile(
    captured.domains.transcription,
    path.join(root, domainPath)
  );
  await ok(services, "repositories.release", {
    id: captureId,
    lease: captured.lease,
  });
  await fs.mkdir(path.join(root, "transcription"), { recursive: true });
  await fs.writeFile(path.join(root, "transcription/config.json"), "{broken");
  const cold = await restart();
  const repair = await stage(root, {
    "transcription/config.json": JSON.stringify({ timeout: 240 }),
  });
  await ok(cold, "repositories.importFiles", repair);
  const receipt = await ok(cold, "repositories.import", {
    operationId: crypto.randomUUID(),
    sessions,
    tools,
    domains: { transcription: domainPath },
    merge: false,
  });
  expect(receipt).toMatchObject({ sessionCount: 0, taskCount: 0 });
  expect(await ok(cold, "transcriptionSettings.read")).toMatchObject({
    config: { timeout: 240 },
  });
}, 15000);

// File-only imports share transcription admission even without a transcription database participant.
it("rejects file restore while a durable transcription deletion is pending and permits retry after cleanup", async () => {
  const { root, services } = await fixture(),
    input = await stage(root, { "module/config.json": "after-delete" }),
    owner = services.chatTranscriptionTasks!,
    snapshot = { assetId: "asset", revision: "b".repeat(64), text: null },
    cleanup = vi.fn<TranscriptionResultsPort["cleanup"]>(async () => {
      throw Error("locked body");
    });
  const results: TranscriptionResultsPort = {
    prepareDelete: async () => ({
      root,
      directory: "derived/audio/2026-11/asset",
    }),
    remove: async () => snapshot,
    cleanup,
    read: async () => snapshot,
    save: async () => snapshot,
    replay: async () => undefined,
  };
  owner.connectResults(results);
  const command = {
    operationId: "pending-delete",
    assetId: "asset",
    expectedRevision: "a".repeat(64),
  };
  await expect(owner.deleteResult(command)).rejects.toThrow("locked body");
  expect(await call(services, "repositories.importFiles", input)).toMatchObject(
    {
      ok: false,
      error: { message: "请先停止转写任务，再导入配置" },
    }
  );
  await expect(
    fs.readFile(path.join(root, "module/config.json"), "utf8")
  ).rejects.toMatchObject({ code: "ENOENT" });
  cleanup.mockImplementation(async () => {});
  await owner.deleteResult(command);
  await ok(services, "repositories.importFiles", input);
  expect(await fs.readFile(path.join(root, "module/config.json"), "utf8")).toBe(
    "after-delete"
  );
});
