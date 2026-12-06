// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BackendServices } from "../src/backend/services";
import { NodeToolRuntimeStorage } from "../src/backend/tools/node-storage";
import { AssetManager } from "./asset-manager";
import { createBackendToolsClient } from "../src/shared/runtime/tool-client";
import { ASSET_MANAGEMENT_TOOL_ID as id } from "../src/shared/runtime/assets";
import {
  assetManagementRequest,
  type AssetManagementPort,
} from "../src/background-runtime/host/asset-management";
import type { ToolRuntimeRpc } from "../src/shared/runtime/tools";
let root: string, backend: BackendServices, assets: AssetManager;
function start(
  run: AssetManagementPort = ({ command, args }) => assets.run(command, args)
) {
  return new BackendServices({ root, assets: run });
}
function connect() {
  return createBackendToolsClient({
    call: <M extends keyof ToolRuntimeRpc>(
      method: M,
      payload: ToolRuntimeRpc[M]["params"]
    ) => backend.call(method, payload) as Promise<ToolRuntimeRpc[M]["result"]>,
  });
}
const command = (
  method: string,
  args: Record<string, import("../src/shared/runtime/tools").JsonValue> = {}
) => ({ toolId: id, method, args, operationId: crypto.randomUUID() });
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-asset-runtime-"));
  assets = new AssetManager({
    root,
    emit() {},
    trashItem: (filename) => fs.unlink(filename),
    inspectMedia: async () => ({ metadata: {} }),
  });
  backend = start();
  await backend.initialize();
});
afterEach(async () => {
  await backend.shutdown();
  vi.restoreAllMocks();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-asset-runtime-")
  )
    throw Error("Unexpected cleanup root");
  await fs.rm(root, { recursive: true, force: true });
});
it("retains a detached import, replays its result after reconnect/restart and keeps bytes out of task storage", async () => {
  const host = assets.run.bind(assets);
  let release!: () => void;
  const entered = vi.fn();
  vi.spyOn(assets, "run").mockImplementation(async (method, args) => {
    if (method === "import_asset_from_bytes") {
      entered();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    return host(method, args);
  });
  const request = command("import_asset_from_bytes", {
    bytes: Array.from(Buffer.from("private-fixture-content")),
    originalName: "fixture.txt",
  });
  const receipt = await connect().submit(request);
  await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
  const observer = new AbortController();
  observer.abort();
  await expect(
    connect().waitForTask(receipt.id, { signal: observer.signal })
  ).rejects.toBeDefined();
  const retry = await connect().submit(request);
  expect(retry.id).toBe(receipt.id);
  release();
  const completed = await connect().waitForTask(receipt.id);
  expect(completed.status).toBe("completed");
  const asset =
    completed.result as unknown as import("../src/types/asset-management").Asset;
  const importLog = (
    await fs.readFile(path.join(root, "logs/asset-import.log"), "utf8")
  )
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(importLog.find((entry) => entry.event === "task")).toMatchObject({
    taskId: receipt.id,
    assetId: asset.id,
    firstImportId: asset.metadata?.importTiming?.importId,
    outcome: "completed",
    queueMs: expect.any(Number),
    executeMs: expect.any(Number),
  });
  expect(
    await connect().query(id, "get_asset_by_id", { assetId: asset.id })
  ).toMatchObject({ id: asset.id });
  expect(await fs.readFile(path.join(root, "assets", asset.path), "utf8")).toBe(
    "private-fixture-content"
  );
  await backend.shutdown();
  backend = start();
  await backend.initialize();
  expect((await connect().submit(request)).id).toBe(receipt.id);
  expect((await connect().read(receipt.id)).snapshot.result).toMatchObject({
    id: asset.id,
  });
  const storage = new NodeToolRuntimeStorage(root);
  let persisted: string;
  try {
    persisted = JSON.stringify(await storage.read());
  } finally {
    await storage.close();
  }
  expect(persisted).not.toContain(JSON.stringify(request.args.bytes));
  expect(persisted).not.toContain("private-fixture-content");
  expect(entered).toHaveBeenCalledOnce();
});
it("serializes writes, skips cancelled queued work and drains an admitted native write before shutdown", async () => {
  await backend.shutdown();
  let release!: () => void;
  const started = vi.fn();
  backend = start(async (request) => {
    started(request.command);
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return "native-completed";
  });
  await backend.initialize();
  const first = await connect().submit(command("rebuild_catalog_index"));
  await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
  const second = await connect().submit(command("rebuild_hash_index"));
  await connect().cancel(second.id);
  await connect().cancel(first.id);
  let stopped = false;
  const stop = backend.shutdown().then(() => {
    stopped = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(stopped).toBe(false);
  expect(started).toHaveBeenCalledOnce();
  release();
  await stop;
  expect(started).toHaveBeenCalledOnce();
});
it("keeps queries ephemeral, rejects writes on the query route and exposes human-only management", async () => {
  expect(await connect().query(id, "get_asset_stats", {})).toMatchObject({
    totalAssets: 0,
  });
  expect(await connect().listTasks()).toEqual([]);
  await expect(
    connect().query(id, "remove_asset_completely", { assetId: "missing" })
  ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
  const descriptor = (await connect().list()).find((tool) => tool.id === id)!;
  expect(descriptor.methods.every((method) => !method.agentCallable)).toBe(
    true
  );
});
it("reattaches provenance through a task, reports failures, and allows following writes", async () => {
  const imported = await connect().execute<
    import("../src/types/asset-management").Asset
  >(id, "import_asset_from_bytes", { bytes: [97], originalName: "a.txt" });
  await expect(
    connect().query(id, "find_asset_by_hash", {
      hash: imported.metadata!.sha256!,
      sourceToAdd: {
        type: "local",
        source: "fixture",
        sourceModule: "query-must-not-write",
      },
    })
  ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
  const lookup = await connect().execute<
    import("../src/types/asset-management").Asset
  >(id, "find_asset_by_hash", {
    hash: imported.metadata!.sha256!,
    sourceToAdd: {
      type: "local",
      source: "fixture",
      sourceModule: "fixture-consumer",
    },
  });
  expect(
    lookup.origins.some((origin) => origin.sourceModule === "fixture-consumer")
  ).toBe(true);
  const failed = await connect().submit(
    command("import_asset_from_path", {
      originalPath: path.join(root, "missing.txt"),
    })
  );
  expect((await connect().waitForTask(failed.id)).status).toBe("failed");
  await connect().execute(id, "remove_asset_completely", {
    assetId: imported.id,
  });
  expect(
    await connect().query(id, "get_asset_by_id", { assetId: imported.id })
  ).toBeNull();
});
it("limits the private host port to asset management commands and JSON arguments", () => {
  expect(
    assetManagementRequest({ command: "get_asset_stats", args: {} })
  ).toEqual({ command: "get_asset_stats", args: {} });
  for (const request of [
    { command: "read_text_file", args: { relativePath: "secret" } },
    { command: "get_asset_stats", args: [], root: "escape" },
    { command: "get_asset_stats", args: { bad: new Uint8Array([1]) } },
  ])
    expect(() => assetManagementRequest(request)).toThrow();
});
