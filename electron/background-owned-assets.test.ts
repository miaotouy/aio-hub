// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { createBackgroundChannelClient } from "../src/services/background-channel-client";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { spawnBackgroundBun } from "./background-bun-process";
import { BackgroundRuntime } from "./background-runtime";
import { AssetRuntimeClient } from "./asset-runtime-client";
import { createBackgroundHostServices } from "./background-host-services";
import { createBackendToolsClient } from "../src/shared/runtime/tool-client";
import type { ToolRuntimeRpc } from "../src/shared/runtime/tools";
import type { Asset } from "../src/types/asset-management";
import type { UtilityWorker as NativeWorker } from "./utility-worker";
let directory: string,
  root: string,
  runtime: BackgroundRuntime,
  client: AssetRuntimeClient;
let worker: NativeWorker;
const exits: Array<number | null> = [];
const events: Array<{ event: string; payload: unknown }> = [];
const native = vi.fn(
  async (_command: string, _args: Record<string, unknown>): Promise<unknown> =>
    null
);
const inspect = vi.fn(async () => ({ metadata: {} }));
beforeAll(async () => {
  directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "aio-owned-asset-worker-")
  );
  const run = promisify(execFile);
  const { stdout } = await run("bun", ["--print", "process.execPath"], {
    windowsHide: true,
  });
  await fs.copyFile(
    stdout.trim(),
    path.join(directory, process.platform === "win32" ? "bun.exe" : "bun")
  );
  if (process.platform !== "win32")
    await fs.chmod(path.join(directory, "bun"), 0o755);
  await run(
    "bun",
    [
      "build",
      "src/background-runtime/worker.ts",
      "--target=bun",
      "--format=cjs",
      "--outfile",
      path.join(directory, "worker.cjs"),
    ],
    { windowsHide: true, timeout: 30000 }
  );
}, 30000);
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(directory, "data-"));
  exits.length = 0;
  events.length = 0;
  native.mockReset().mockResolvedValue(null);
  inspect.mockReset().mockResolvedValue({ metadata: {} });
  runtime = new BackgroundRuntime({
    services: createBackgroundHostServices({
      environment: {
        root,
        runtimeRoot: process.env.AIO_FILE_METADATA_RUNTIME_ROOT!,
        assetStorageEnabled: true,
        appVersion: "test",
      },
      configuration: {
        load: async () => {
          throw Error("unexpected credential read");
        },
      },
      keys: {
        run: async () => {
          throw Error("unexpected key call");
        },
      },
      assetStorage: {
        inspectMedia: inspect,
        trashItem: async (file) => {
          await fs.rm(file);
        },
      },
      recall: { run: (command, args) => native(command, args) },
      // No host catalog ports: any recursive forwarding fails the operation.
    }),
    spawnWorker: () => {
      worker = spawnBackgroundBun(directory);
      worker.on("exit", (code) => exits.push(code));
      return worker;
    },
    onBackupOwnerClosed: async () => {
      await native("_recall_backup_reset_sessions", {});
    },
    onAssetEvent: (event, payload) => {
      events.push({ event, payload });
      throw Error("detached observer");
    },
    shutdownTimeoutMs: 5000,
  });
  client = new AssetRuntimeClient((method, payload) =>
    runtime.callPrivate(method, payload)
  );
});
afterEach(async () => {
  await runtime.shutdown();
});
afterAll(async () => {
  await fs.rm(directory, { recursive: true, force: true });
});
const tools = () =>
  createBackendToolsClient({
    call: <M extends keyof ToolRuntimeRpc>(
      method: M,
      payload: ToolRuntimeRpc[M]["params"]
    ) =>
      runtime.call(1, method, payload) as Promise<ToolRuntimeRpc[M]["result"]>,
  });
const importText = (value: string) =>
  client.run("import_asset_from_bytes", {
    bytes: Buffer.from(value),
    originalName: "fixture.txt",
    options: {},
  }) as Promise<Asset>;
it("reloads the media concurrency setting while waiting and returns stored images from the Worker", async () => {
  const settingsDir = path.join(root, "media-generator");
  const saveLimit = (maxConcurrentTasks: number) =>
    fs.writeFile(
      path.join(settingsDir, "settings.json"),
      JSON.stringify({ maxConcurrentTasks }),
      "utf8"
    );
  await fs.mkdir(settingsDir, { recursive: true });
  await saveLimit(1);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64"
  );
  const secondPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQt88HAAFmANaTQCvhAAAAAElFTkSuQmCC",
    "base64"
  );
  let origin: string;
  let generationRequests = 0;
  let finishFirstDownload: (() => void) | undefined;
  const server = createServer((req, res) => {
    req.resume();
    if (req.url === "/v1/images/generations") {
      const id = ++generationRequests;
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ data: [{ url: `${origin}/download/${id}` }] }));
    } else if (req.url?.startsWith("/download/")) {
      res
        .writeHead(302, { location: req.url.replace("/download/", "/pixel/") })
        .end();
    } else if (req.url === "/pixel/1") {
      finishFirstDownload = () =>
        res.writeHead(200, { "content-type": "image/png" }).end(png);
    } else if (req.url === "/pixel/2") {
      res.writeHead(200, { "content-type": "image/png" }).end(secondPng);
    } else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  try {
    const call = <T>(method: string, payload: unknown) =>
      runtime.call(1, method, payload) as Promise<T>;
    const initial = await call<{ revision: string }>(
      "configuration.load",
      null
    );
    await call("configuration.save", {
      expectedRevision: initial.revision,
      profiles: [
        {
          id: "local-image",
          name: "Fixture image",
          type: "openai",
          enabled: true,
          baseUrl: origin + "/v1",
          apiKeys: ["fixture-key"],
          models: [
            {
              id: "image",
              name: "Image",
              capabilities: { imageGeneration: true },
            },
          ],
        },
      ],
    });
    const channels = createBackgroundChannelClient({
      call,
      getScope: () => ({
        headers: {
          appName: "Test",
          appVersion: "1",
          userAgent: "Test",
          secChUa: "",
          secChUaPlatform: "",
          acceptLanguage: "zh-CN",
        },
      }),
    });
    const options = {
      profileId: "local-image",
      modelId: "image",
      prompt: "test pixel",
    };
    const first = channels.sendRequest(options, {
      taskId: "fixture-image",
      type: "image",
    });
    // Observe rejections even if a precondition fails before the normal await.
    void first.catch(() => {});
    await vi.waitFor(() => expect(finishFirstDownload).toBeDefined(), {
      timeout: 3000,
    });
    const progress = vi.fn();
    const second = channels.sendRequest(
      { ...options, onMediaProgress: progress },
      { taskId: "second-image", type: "image" }
    );
    void second.catch(() => {});
    await vi.waitFor(() =>
      expect(progress).toHaveBeenCalledWith(
        expect.objectContaining({ status: "queued" })
      )
    );
    expect(generationRequests).toBe(1);
    await saveLimit(2);
    const secondResult = await second;
    expect(secondResult.generatedAssets?.assetIds).toHaveLength(1);
    finishFirstDownload!();
    finishFirstDownload = undefined;
    const result = await first;
    const stored = result.generatedAssets!;
    expect(stored.assetIds).toEqual([stored.assets[0].id]);
    expect(result.images).toBeUndefined();
    const asset = (await client.run("get_asset_by_id", {
      assetId: stored.assetIds[0],
    })) as Asset;
    expect(asset).toMatchObject({
      name: "generated-fixture-image-0.png",
      type: "image",
      mimeType: "image/png",
      metadata: { derived: { generation: { provider: "media-generator" } } },
    });
    const metadata = (await client.run("read_text_file", {
      relativePath: asset.metadata.derived!.generation.path,
    })) as string;
    expect(JSON.parse(metadata)).toMatchObject({
      prompt: "test pixel",
      modelId: "image",
    });
    // The workbench has not written any session snapshots yet.
    await tools().execute("asset-manager", "set_asset_favorite", {
      assetId: asset.id,
      favorite: true,
    });
    expect(
      await tools().query("asset-manager", "list_gallery_assets", {
        view: "favorites",
        searchQuery: "test pixel",
        page: 1,
        pageSize: 10,
      })
    ).toMatchObject({
      totalItems: 1,
      items: [{ id: asset.id, matchedSources: ["media-generator"] }],
    });
    const encoded = (await client.run("get_asset_base64", {
      relativePath: asset.path,
    })) as string;
    const storedBytes = Buffer.from(encoded, "base64");
    expect(storedBytes.subarray(0, 33)).toEqual(png.subarray(0, 33));
  } finally {
    finishFirstDownload?.();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 15000);

it("shares native content and backend catalog reads through Worker restarts", async () => {
  await expect(
    runtime.call(1, "assets.hostRun", { command: "list_all_assets", args: {} })
  ).rejects.toMatchObject({ code: "METHOD_NOT_IMPLEMENTED" });
  await expect(runtime.call(1, "recall.backupRun", {})).rejects.toMatchObject({
    code: "METHOD_NOT_IMPLEMENTED",
  });
  const asset = await importText("shared worker fixture");
  expect(
    await tools().query("asset-manager", "get_asset_by_id", {
      assetId: asset.id,
    })
  ).toMatchObject({ id: asset.id });
  expect(
    await client.run("get_asset_binary", { relativePath: asset.path })
  ).toEqual(Array.from(Buffer.from("shared worker fixture")));
  worker.kill();
  await vi.waitFor(() => expect(exits).toHaveLength(1));
  expect(
    await tools().query("asset-manager", "get_asset_by_id", {
      assetId: asset.id,
    })
  ).toMatchObject({ id: asset.id });
}, 30000);
it("holds the local backup queue while ordinary readers fill their slots and keeps cancellation owner-bound", async () => {
  const asset = await importText("export fixture");
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((r) => {
    entered = r;
  });
  const gate = new Promise<void>((r) => {
    release = r;
  });
  native.mockImplementation(async (command, args) => {
    if (command === "_recall_backup_reset_sessions") return null;
    if (command === "_recall_backup_prepare_export")
      return { token: "snapshot", assetIds: [asset.id] };
    if (command === "_recall_backup_export") {
      entered();
      await gate;
      return {
        libraryId: "first",
        libraryName: "fixture",
        outputPath: path.join(
          args.targetDirectory as string,
          "export.aio-recall"
        ),
        entryCount: 1,
        assetCount: 1,
        warnings: [],
      };
    }
    if (command === "_recall_backup_discard_export") return null;
    if (command === "_recall_backup_finish_batch") return args;
    throw Error(command);
  });
  const backup = runtime.callPrivate("recall.backupRun", {
    command: "recall_export_backups",
    args: {
      recallIds: [
        "11111111-1111-4111-8111-111111111111",
        "22222222-2222-4222-8222-222222222222",
      ],
      targetDirectory: root,
    },
    owner: 1,
  });
  await started;
  const readers = Promise.all(
    Array.from({ length: 64 }, () =>
      tools().query("asset-manager", "get_asset_by_id", { assetId: asset.id })
    )
  );
  try {
    await expect(
      runtime.callPrivate("recall.backupRun", {
        command: "recall_cancel_backup_operation",
        args: {},
        owner: 2,
      })
    ).rejects.toThrow("另一个窗口");
    await expect(
      runtime.callPrivate("recall.backupRun", {
        command: "recall_cancel_backup_operation",
        args: {},
        owner: 1,
      })
    ).resolves.toBeNull();
  } finally {
    release();
  }
  expect(await backup).toMatchObject({
    cancelled: true,
    succeeded: [{ libraryId: "first" }],
    failed: [],
  });
  expect(await readers).toHaveLength(64);
  expect(
    native.mock.calls.filter(([c]) => c === "_recall_backup_prepare_export")
  ).toHaveLength(1);
}, 30000);
it("rolls back an explicit native commit failure and retains assets when a committed native reply loses its Worker", async () => {
  const incoming = path.join(root, "restored.txt");
  await fs.writeFile(incoming, "restored fixture");
  let restoredId = "",
    fail = true;
  native.mockImplementation(async (command, args) => {
    if (command === "_recall_backup_reset_sessions") return null;
    if (command === "_recall_backup_prepare_import")
      return {
        token: "restore",
        assets: [
          {
            originalAssetId: "archived",
            path: incoming,
            name: "restored.txt",
            mimeType: "text/plain",
          },
        ],
        legacyAssetIds: [],
      };
    if (command === "_recall_backup_commit_import") {
      restoredId = (args.assetMap as Record<string, { id: string }>).archived
        .id;
      if (fail) throw Error("native commit failed");
      // Native may have durably committed before its completion reply can reach Bun.
      worker.kill();
      return { status: "success" };
    }
    if (command === "_recall_backup_discard_import") return null;
    throw Error(command);
  });
  const request = {
    command: "recall_import_backup",
    args: {
      sourcePath: incoming,
      sourceEntry: null,
      options: { conflictStrategy: "copy" },
    },
    owner: 1,
  };
  await expect(
    runtime.callPrivate("recall.backupRun", request)
  ).rejects.toThrow();
  expect(await client.run("list_all_assets")).toEqual([]);
  fail = false;
  await expect(
    runtime.callPrivate("recall.backupRun", request)
  ).rejects.toMatchObject({ code: "RUNTIME_EXITED" });
  expect(
    await tools().query("asset-manager", "get_asset_by_id", {
      assetId: restoredId,
    })
  ).toMatchObject({ id: restoredId });
  expect(await fs.readFile(incoming, "utf8")).toBe("restored fixture");
}, 30000);
it("continues native leaves requested during graceful drain and waits for their physical completion", async () => {
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let enteredSecond!: () => void, releaseSecond!: () => void;
  const secondStarted = new Promise<void>((resolve) => {
    enteredSecond = resolve;
  });
  const secondGate = new Promise<void>((resolve) => {
    releaseSecond = resolve;
  });
  inspect
    .mockImplementationOnce(async () => {
      entered();
      await gate;
      return { metadata: {} };
    })
    .mockImplementationOnce(async () => {
      enteredSecond();
      await secondGate;
      return { metadata: {} };
    });
  const first = importText("first shutdown fixture").catch((error) => error);
  await started;
  const second = importText("second shutdown fixture").catch((error) => error);
  // Ping shares the pipe, confirming both requests reached the Worker before shutdown.
  await runtime.call(1, "runtime.ping", null);
  let stopped = false;
  const shutdown = runtime.shutdown().then(() => {
    stopped = true;
  });
  try {
    release();
    await vi.waitFor(() => expect(inspect).toHaveBeenCalledTimes(2));
    await secondStarted;
    expect(stopped).toBe(false);
    expect(inspect).toHaveBeenCalledTimes(2);
  } finally {
    release();
    releaseSecond();
  }
  await shutdown;
  await Promise.all([first, second]);
  expect(exits).toEqual([0]);
  const catalog = (
    await fs.readFile(path.join(root, "assets/.catalog/assets.jsonl"), "utf8")
  )
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(catalog).toHaveLength(2);
  expect(
    events.filter((value) => value.event === "asset-imported")
  ).toHaveLength(2);
}, 30000);

async function stageArchive(files: Record<string, string | Uint8Array>) {
  const operationId = crypto.randomUUID(),
    prefix = "backend/repository-transfer/" + operationId + "-";
  const entries: { relative: string; staged: string }[] = [];
  for (const [relative, bytes] of Object.entries(files)) {
    const staged = prefix + entries.length + ".bin",
      target = path.join(root, staged);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes);
    entries.push({ relative, staged });
  }
  const manifest = prefix + "files.json";
  await fs.writeFile(path.join(root, manifest), JSON.stringify(entries));
  return { operationId, files: manifest, merge: false };
}
async function stageSession() {
  const snapshot = (await runtime.call(1, "repositories.export", {
    id: crypto.randomUUID(),
  })) as { id: string; sessions: string; lease: unknown };
  try {
    const relative =
      "llm-chat/session-transfer/" + crypto.randomUUID() + ".sqlite";
    await fs.mkdir(path.dirname(path.join(root, relative)), {
      recursive: true,
    });
    await fs.copyFile(snapshot.sessions, path.join(root, relative));
    return relative;
  } finally {
    await runtime.call(1, "repositories.release", {
      id: snapshot.id,
      lease: snapshot.lease,
    });
  }
}
// Published asset files and the in-memory catalog must describe the same saved state.
it.each([false, true])(
  "restores the owned asset catalog before later edits (full database archive=%s)",
  async (full) => {
    const original = await importText("old asset bytes");
    const catalogPath = path.join(root, "assets/.catalog/assets.jsonl");
    const entry = JSON.parse((await fs.readFile(catalogPath, "utf8")).trim());
    const content = Buffer.from("restored asset bytes");
    const input = await stageArchive({
      "assets/.catalog/assets.jsonl":
        JSON.stringify({
          ...entry,
          name: "Restored asset",
          size: content.length,
        }) + "\n",
      ["assets/" + original.path]: content,
    });
    const sessions = full ? await stageSession() : undefined;
    await runtime.call(
      1,
      full ? "repositories.import" : "repositories.importFiles",
      {
        ...input,
        ...(sessions ? { sessions } : {}),
        ...(full ? { hold: true } : {}),
      }
    );
    if (full) {
      try {
        await expect(
          client.run("get_asset_by_id", { assetId: original.id })
        ).rejects.toMatchObject({ code: "REPOSITORY_RESTORING" });
        await expect(
          runtime.callPrivate("recall.backupRun", {
            command: "recall_export_backup",
            args: { recallId: "library", targetDirectory: root },
            owner: 1,
          })
        ).rejects.toMatchObject({ code: "REPOSITORY_RESTORING" });
        expect(native).not.toHaveBeenCalled();
      } finally {
        await runtime.call(1, "repositories.finishImport", {
          operationId: input.operationId,
        });
      }
    }
    expect(
      await client.run("get_asset_by_id", { assetId: original.id })
    ).toMatchObject({ name: "Restored asset", size: content.length });
    expect(
      await client.run("get_asset_binary", { relativePath: original.path })
    ).toEqual(Array.from(content));
    await client.run("add_asset_source", {
      assetId: original.id,
      origin: {
        type: "local",
        source: "archive",
        sourceModule: "archive-fixture",
      },
    });
    const saved = JSON.parse((await fs.readFile(catalogPath, "utf8")).trim());
    expect(saved.name).toBe("Restored asset");
    expect(saved.origins).toContainEqual(
      expect.objectContaining({ sourceModule: "archive-fixture" })
    );
    worker.kill();
    await vi.waitFor(() => expect(exits).toHaveLength(1));
    expect(
      await client.run("get_asset_by_id", { assetId: original.id })
    ).toMatchObject({ name: "Restored asset" });
  },
  30000
);
it("rejects a corrupt published catalog before the receipt and reloads the restored before-image", async () => {
  const original = await importText("preserved bytes");
  const catalogPath = path.join(root, "assets/.catalog/assets.jsonl"),
    before = await fs.readFile(catalogPath, "utf8");
  const input = await stageArchive({
    "assets/.catalog/assets.jsonl": "{damaged",
    ["assets/" + original.path]: "incoming bytes",
  });
  await expect(
    runtime.call(1, "repositories.importFiles", input)
  ).rejects.toThrow("索引");
  expect(await fs.readFile(catalogPath, "utf8")).toBe(before);
  expect(
    await client.run("get_asset_binary", { relativePath: original.path })
  ).toEqual(Array.from(Buffer.from("preserved bytes")));
  expect(
    await client.run("get_asset_by_id", { assetId: original.id })
  ).toMatchObject({ name: original.name });
  const entries = JSON.parse(
    await fs.readFile(path.join(root, input.files), "utf8")
  );
  await fs.writeFile(path.join(root, entries[0].staged), before);
  await expect(
    runtime.call(1, "repositories.importFiles", input)
  ).resolves.toMatchObject({ fileCount: 2 });
  expect(
    await client.run("get_asset_binary", { relativePath: original.path })
  ).toEqual(Array.from(Buffer.from("incoming bytes")));
}, 30000);
it("refuses restore while admitted asset work or native Recall backup is still settling", async () => {
  let release!: () => void, entered!: () => void;
  const started = new Promise<void>((r) => {
      entered = r;
    }),
    gate = new Promise<void>((r) => {
      release = r;
    });
  inspect.mockImplementationOnce(async () => {
    entered();
    await gate;
    return { metadata: {} };
  });
  const active = importText("admitted asset");
  await started;
  const input = await stageArchive({ "module/config.json": "accepted" });
  try {
    await expect(
      runtime.call(1, "repositories.importFiles", input)
    ).rejects.toMatchObject({ code: "REPOSITORY_REQUESTS_ACTIVE" });
  } finally {
    release();
    await active;
  }
  let releaseBackup!: () => void, enteredBackup!: () => void;
  const backupStarted = new Promise<void>((r) => {
      enteredBackup = r;
    }),
    backupGate = new Promise<void>((r) => {
      releaseBackup = r;
    });
  native.mockImplementation(async (command) => {
    if (command === "_recall_backup_prepare_export")
      return { token: "snapshot", assetIds: [] };
    if (command === "_recall_backup_export") {
      enteredBackup();
      await backupGate;
      return {};
    }
    if (
      command === "_recall_backup_discard_export" ||
      command === "_recall_backup_reset_sessions"
    )
      return null;
    throw Error(command);
  });
  const backup = runtime.callPrivate("recall.backupRun", {
    command: "recall_export_backup",
    args: { recallId: "library", targetDirectory: root },
    owner: 1,
  });
  await backupStarted;
  try {
    await expect(
      runtime.call(1, "repositories.importFiles", input)
    ).rejects.toMatchObject({ code: "REPOSITORY_REQUESTS_ACTIVE" });
  } finally {
    releaseBackup();
    await backup;
  }
  await expect(
    runtime.call(1, "repositories.importFiles", input)
  ).resolves.toMatchObject({ fileCount: 1 });
}, 30000);
it("holds asset publication behind a snapshot and releases it on graceful shutdown before draining queued backup work", async () => {
  await importText("first bytes");
  const snapshot = (await runtime.call(1, "repositories.export", {
    id: crypto.randomUUID(),
  })) as { sessions: string };
  expect((await fs.stat(snapshot.sessions)).size).toBeGreaterThan(0);
  const second = importText("second bytes").catch((error) => error);
  let settled = false;
  void second.then(() => {
    settled = true;
  });
  let entered!: () => void;
  const prepared = new Promise<void>((r) => {
    entered = r;
  });
  native.mockImplementation(async (command) => {
    if (command === "_recall_backup_prepare_export") {
      entered();
      return { token: "snapshot", assetIds: [] };
    }
    if (command === "_recall_backup_export") return {};
    if (
      command === "_recall_backup_discard_export" ||
      command === "_recall_backup_reset_sessions"
    )
      return null;
    throw Error(command);
  });
  const backup = runtime
    .callPrivate("recall.backupRun", {
      command: "recall_export_backup",
      args: { recallId: "library", targetDirectory: root },
      owner: 1,
    })
    .catch((error) => error);
  await prepared;
  await runtime.call(1, "runtime.ping", null);
  expect(settled).toBe(false);
  expect(inspect).toHaveBeenCalledTimes(1);
  const lines = (
    await fs.readFile(path.join(root, "assets/.catalog/assets.jsonl"), "utf8")
  )
    .trim()
    .split("\n");
  expect(lines).toHaveLength(1);
  await runtime.shutdown();
  await Promise.all([second, backup]);
  expect(exits).toEqual([0]);
  await expect(fs.stat(snapshot.sessions)).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(
    (await fs.readFile(path.join(root, "assets/.catalog/assets.jsonl"), "utf8"))
      .trim()
      .split("\n")
  ).toHaveLength(2);
}, 30000);

it("keeps a restored custom asset root read-only until the database accepts the archive", async () => {
  const asset = await importText("existing root");
  const custom = path.join(root, "new-custom-root");
  const input = await stageArchive({
    "app-settings/settings.json": JSON.stringify({ customAssetPath: custom }),
  });
  const sessions =
    "llm-chat/session-transfer/" + crypto.randomUUID() + ".sqlite";
  await fs.mkdir(path.dirname(path.join(root, sessions)), { recursive: true });
  await fs.writeFile(path.join(root, sessions), "damaged database");
  await expect(
    runtime.call(1, "repositories.import", { ...input, sessions })
  ).rejects.toBeDefined();
  await expect(fs.stat(custom)).rejects.toMatchObject({ code: "ENOENT" });
  expect(
    await client.run("get_asset_by_id", { assetId: asset.id })
  ).toMatchObject({ name: asset.name });
}, 30000);

it("keeps unrelated config restoration available when an existing asset catalog needs repair", async () => {
  const catalogPath = path.join(root, "assets/.catalog/assets.jsonl");
  await fs.mkdir(path.dirname(catalogPath), { recursive: true });
  await fs.writeFile(catalogPath, "{damaged");
  const input = await stageArchive({ "module/config.json": "restored config" });
  await expect(
    runtime.call(1, "repositories.importFiles", input)
  ).resolves.toMatchObject({ fileCount: 1 });
  expect(await fs.readFile(path.join(root, "module/config.json"), "utf8")).toBe(
    "restored config"
  );
  expect(await fs.readFile(catalogPath, "utf8")).toBe("{damaged");
}, 30000);
