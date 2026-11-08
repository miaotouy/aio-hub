// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { spawnBackgroundBun } from "./background-bun-process";
import { BackgroundRuntime } from "./background-runtime";
import { createBackgroundHostServices } from "./background-host-services";
import { createBackendToolsClient } from "../src/shared/runtime/tool-client";
import type { ToolRuntimeRpc } from "../src/shared/runtime/tools";
it("keeps an actual Worker lease through native asset completion during shutdown and preserves the terminal receipt", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-asset-process-"));
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-asset-process-")
  )
    throw Error("Unexpected cleanup root");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = vi.fn();
  let runtime: BackgroundRuntime | undefined;
  const exits: Array<number | null> = [];
  try {
    const directory = path.join(root, "background-runtime");
    await fs.mkdir(directory);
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
    const createRuntime = () =>
      new BackgroundRuntime({
        services: createBackgroundHostServices({
          environment: { root, runtimeRoot: root },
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
          assets: {
            getRoot: async () => path.join(root, "assets"),
            manage: async () => {
              entered();
              await gate;
              await fs.writeFile(path.join(root, "native-committed"), "done");
              return "native-completed";
            },
          },
        }),
        spawnWorker: () => {
          const worker = spawnBackgroundBun(directory);
          worker.on("exit", (code) => exits.push(code));
          return worker;
        },
        shutdownTimeoutMs: 2000,
      });
    runtime = createRuntime();
    const client = createBackendToolsClient({
      call: <M extends keyof ToolRuntimeRpc>(
        method: M,
        payload: ToolRuntimeRpc[M]["params"]
      ) =>
        runtime!.call(1, method, payload) as Promise<
          ToolRuntimeRpc[M]["result"]
        >,
    });
    const receipt = await client.submit({
      operationId: crypto.randomUUID(),
      toolId: "asset-manager",
      method: "rebuild_catalog_index",
      args: {},
    });
    await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
    let stopped = false;
    const shutdown = runtime.shutdown().then(() => {
      stopped = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(stopped).toBe(false);
    release();
    await shutdown;
    expect(exits).toEqual([0]);
    expect(await fs.readFile(path.join(root, "native-committed"), "utf8")).toBe(
      "done"
    );
    runtime = createRuntime();
    const task = (await client.read(receipt.id)).snapshot;
    expect(task.status).toBe("cancelled");
    expect(entered).toHaveBeenCalledOnce();
  } finally {
    release();
    await runtime?.shutdown();
    await fs.rm(root, { recursive: true, force: true });
  }
}, 30000);
