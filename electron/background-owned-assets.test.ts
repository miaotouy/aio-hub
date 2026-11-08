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
import type { NativeWorker } from "./native-plugins";
let directory: string,
  root: string,
  runtime: BackgroundRuntime,
  client: AssetRuntimeClient;
let worker: NativeWorker;
const exits: Array<number | null> = [];
const events: Array<{ event: string; payload: unknown }> = [];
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
  inspect.mockReset().mockResolvedValue({ metadata: {} });
  runtime = new BackgroundRuntime({
    services: createBackgroundHostServices({
      environment: { root, runtimeRoot: root, assetStorageEnabled: true },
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
      // No host catalog ports: any recursive forwarding fails the operation.
    }),
    spawnWorker: () => {
      worker = spawnBackgroundBun(directory);
      worker.on("exit", (code) => exits.push(code));
      return worker;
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
it("owns files in the actual Bun Worker and retains committed assets through a lost backup acknowledgement and restart", async () => {
  await expect(
    runtime.call(1, "assets.hostRun", { command: "list_all_assets", args: {} })
  ).rejects.toMatchObject({ code: "METHOD_NOT_IMPLEMENTED" });
  const asset = await importText("shared worker fixture");
  expect(
    await tools().query("asset-manager", "get_asset_by_id", {
      assetId: asset.id,
    })
  ).toMatchObject({ id: asset.id });
  expect(
    await client.run("get_asset_binary", { relativePath: asset.path })
  ).toEqual(Array.from(Buffer.from("shared worker fixture")));
  const incoming = path.join(root, "restored.txt");
  await fs.writeFile(incoming, "backup fixture");
  const lostAck = new AssetRuntimeClient(async (method, payload) => {
    const result = await runtime.callPrivate(method, payload);
    if (
      method === "assets.backupEnd" &&
      (payload as { commit: boolean }).commit
    )
      throw Error("lost acknowledgement");
    return result;
  });
  let restored!: Asset;
  await expect(
    lostAck.withBackupAssets(async (access) => {
      restored = await access.restore(
        { path: incoming, name: "restored.txt", mimeType: "text/plain" },
        "backup.aio-recall"
      );
      return "native database committed";
    })
  ).rejects.toThrow("lost acknowledgement");
  expect(
    await client.run("get_asset_by_id", { assetId: restored.id })
  ).toMatchObject({ id: restored.id });
  const lease = await runtime.callPrivate("assets.backupBegin", null);
  const readers = Promise.all(
    Array.from({ length: 64 }, () =>
      tools().query("asset-manager", "get_asset_by_id", { assetId: asset.id })
    )
  );
  try {
    expect(
      await runtime.callPrivate("assets.backupCall", {
        token: lease,
        operation: "existing",
        args: { id: asset.id },
      })
    ).toMatchObject({ id: asset.id });
  } finally {
    await runtime.callPrivate("assets.backupEnd", {
      token: lease,
      commit: true,
    });
  }
  expect(await readers).toHaveLength(64);
  const token = await runtime.callPrivate("assets.backupBegin", null);
  const uncertainPath = path.join(root, "uncertain.txt");
  await fs.writeFile(
    uncertainPath,
    "native database may already reference this asset"
  );
  const uncertain = (await runtime.callPrivate("assets.backupCall", {
    token,
    operation: "restore",
    args: {
      path: uncertainPath,
      name: "uncertain.txt",
      mimeType: "text/plain",
      sourcePath: "backup.aio-recall",
    },
  })) as Asset;
  worker.kill();
  await vi.waitFor(() => expect(exits).toHaveLength(1));
  // Unknown leases from an exited generation cannot delete a committed asset.
  await expect(
    runtime.callPrivate("assets.backupEnd", { token, commit: false })
  ).rejects.toThrow("后台已重启");
  expect(
    await tools().query("asset-manager", "get_asset_by_id", {
      assetId: uncertain.id,
    })
  ).toMatchObject({ id: uncertain.id });
  expect(
    await tools().query("asset-manager", "get_asset_by_id", {
      assetId: restored.id,
    })
  ).toMatchObject({ id: restored.id });
  expect(
    events.some(
      (value) =>
        value.event === "asset-imported" &&
        (value.payload as Asset).id === restored.id
    )
  ).toBe(true);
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
