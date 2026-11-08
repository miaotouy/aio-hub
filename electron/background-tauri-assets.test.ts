// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

// Protect the production stdio initialization contract, separate from Electron's handshake.
it("initializes one Tauri Bun asset owner and routes content, management, backup and events to it", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-tauri-assets-"));
  if (
    path.dirname(root) !== path.resolve(os.tmpdir()) ||
    !path.basename(root).startsWith("aio-tauri-assets-")
  )
    throw Error("Unsafe fixture root");
  const child = spawn(
    "bun",
    [path.resolve("src/background-runtime/worker.ts")],
    {
      env: {
        PATH: process.env.PATH ?? process.env.Path ?? "",
        SystemRoot: process.env.SystemRoot ?? "",
        AIO_BACKGROUND_INITIALIZE: "1",
        AIO_BACKGROUND_DATA_DIR: root,
        AIO_BACKGROUND_RUNTIME_ROOT: root,
      },
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    }
  );
  const events: any[] = [],
    callbacks: string[] = [];
  let stderr = "",
    next = 0,
    assetId = "";
  let resolveReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  const pending = new Map<
    string,
    { resolve(value: any): void; reject(error: any): void }
  >();
  const send = (message: unknown) =>
    child.stdin.write(JSON.stringify(message) + "\n");
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const frame = JSON.parse(line);
    if (frame.type === "ready") resolveReady();
    if (frame.type === "asset-event") events.push(frame);
    if (frame.type === "response") {
      const { id, ok, result, error } = frame.response;
      const waiter = pending.get(id);
      pending.delete(id);
      if (ok) waiter?.resolve(result);
      else waiter?.reject(error);
    }
    if (frame.type === "host-request") {
      callbacks.push(frame.method);
      let result: unknown;
      if (frame.method === "context.assets.inspect") result = { metadata: {} };
      else if (frame.method === "context.recall.backup") {
        const { command } = frame.params;
        if (command === "_recall_backup_prepare_export")
          result = { token: "snapshot", assetIds: [assetId] };
        else if (command === "_recall_backup_export")
          result = { assetCount: Object.keys(frame.params.args.assets).length };
        else if (command === "_recall_backup_discard_export") result = null;
        else throw Error("unexpected native backup operation");
      } else throw Error("unexpected native catalog callback: " + frame.method);
      send({ type: "host-response", id: frame.id, ok: true, result });
    }
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("exit", resolve);
    child.once("error", reject);
  });
  const call = (method: string, payload: unknown, hostOwned = false) =>
    new Promise<any>((resolve, reject) => {
      const id = String(++next);
      pending.set(id, { resolve, reject });
      send({ id, protocolVersion: 2, method, payload, hostOwned });
    });
  const asset = (command: string, args: object = {}) =>
    call("assets.hostRun", { command, args }, true);
  try {
    send({
      type: "host-initialize",
      protocolVersion: 2,
      assetStorageEnabled: true,
      appVersion: "fixture",
    });
    await ready;
    await expect(
      call("assets.hostRun", { command: "list_all_assets", args: {} })
    ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
    const imported = await asset("import_asset_from_bytes", {
      bytes: Array.from(Buffer.from("Tauri shared asset owner")),
      originalName: "fixture.txt",
    });
    assetId = imported.id;
    expect(
      await fs.readFile(path.join(root, "assets", imported.path), "utf8")
    ).toBe("Tauri shared asset owner");
    expect(
      await asset("get_asset_base64", { relativePath: imported.path })
    ).toBe(Buffer.from("Tauri shared asset owner").toString("base64"));
    expect(
      await call("tools.query", {
        toolId: "asset-manager",
        method: "get_asset_by_id",
        args: { assetId },
      })
    ).toMatchObject({ id: assetId });
    expect(
      await call(
        "recall.backupRun",
        {
          command: "recall_export_backup",
          args: { recallId: "fixture", targetDirectory: root },
          owner: 1,
        },
        true
      )
    ).toEqual({ assetCount: 1 });
    expect(
      events.some(
        (frame) =>
          frame.event === "asset-imported" && frame.payload.id === assetId
      )
    ).toBe(true);
    expect(
      callbacks.filter((method) => method === "context.assets.inspect")
    ).toHaveLength(1);
    expect(
      callbacks.filter((method) => method === "context.recall.backup")
    ).toHaveLength(3);
    send({ type: "shutdown" });
    expect(await exited).toBe(0);
    expect(stderr).toBe("");
    expect(
      await fs.readFile(path.join(root, "assets/.catalog/assets.jsonl"), "utf8")
    ).toContain(assetId);
  } finally {
    if (child.exitCode === null) {
      child.kill();
      await exited;
    }
    lines.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}, 30000);
