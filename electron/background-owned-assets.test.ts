// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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
        runtimeRoot: root,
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
