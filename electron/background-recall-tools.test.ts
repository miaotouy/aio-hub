// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { Recall } from "./recall";
import { BackgroundRuntime } from "./background-runtime";
import { createBackgroundHostServices } from "./background-host-services";
import { spawnBackgroundBun } from "./background-bun-process";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  DEFAULT_AGENT_EXTENSION_CONFIG,
  type ChatAgent,
} from "../src/shared/agents/types";
import type {
  ToolTaskSnapshot,
  ToolArguments,
} from "../src/shared/runtime/tools";

// Exercises the actual bundled Bun owner, private Electron host protocol and SQLite addon.
it("discovers scoped Recall tools and persists Agent writes across Bun and native owner restarts", async () => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "aio-recall-tools-")
  );
  let runtime: BackgroundRuntime | undefined;
  let recall: Recall | undefined;
  const hostErrors: string[] = [];
  try {
    const exec = promisify(execFile);
    const { stdout } = await exec("bun", ["--print", "process.execPath"], {
      windowsHide: true,
    });
    await fs.copyFile(
      stdout.trim(),
      path.join(directory, process.platform === "win32" ? "bun.exe" : "bun")
    );
    if (process.platform !== "win32")
      await fs.chmod(path.join(directory, "bun"), 0o755);
    await exec(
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
    const root = path.join(directory, "data");
    const runtimeRoot = process.env.AIO_FILE_METADATA_RUNTIME_ROOT!;
    const open = () => {
      recall = new Recall(root, runtimeRoot);
      const services = createBackgroundHostServices({
        environment: { root, runtimeRoot, recallArchiveEnabled: true },
        recall,
        configuration: {
          load: async () => {
            throw Error("Unexpected credential read");
          },
        },
        keys: {
          run: async () => {
            throw Error("Unexpected key call");
          },
        },
      });
      runtime = new BackgroundRuntime({
        services: async (request) => {
          try {
            return await services(request);
          } catch (error) {
            hostErrors.push(`${request.method}: ${String(error)}`);
            throw error;
          }
        },
        spawnWorker: () => spawnBackgroundBun(directory),
        shutdownTimeoutMs: 10000,
      });
    };
    open();
    const call = (method: string, payload: unknown = null) =>
      runtime!.call(1, method, payload);
    const id = crypto.randomUUID();
    await recall!.run("recall_save_base_meta", {
      recallId: id,
      meta: {
        id,
        name: "Agent memory",
        vectorization: {
          isIndexed: false,
          modelUsed: "",
          dimension: 0,
          totalTokens: 0,
        },
      },
    });
    const agent: ChatAgent = {
      id: crypto.randomUUID(),
      name: "Memory writer",
      profileId: "fixture-profile",
      modelId: "fixture-model",
      parameters: {},
      createdAt: "2026-12-08T00:00:00Z",
      presetMessages: [],
      greetings: [],
      extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
      toolCallConfig: {
        ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
        enabled: true,
        toolToggles: { "recall-basic": true },
        defaultAutoApprove: true,
      },
      recallConfig: {
        enabled: true,
        bindings: [{ recallId: id, recallName: "Agent memory", enabled: true }],
      },
    };
    await call("agents.save", {
      operationId: crypto.randomUUID(),
      expectedRevision: null,
      agent,
    });
    const directoryResult = await call("tools.describeAgent", {
      agent: { id: agent.id },
      kind: "definitions",
    });
    expect(JSON.stringify(directoryResult)).toContain("searchEntries");
    const execute = async (method: string, args: ToolArguments = {}) => {
      const receipt = (await call("tools.submitAgent", {
        operationId: crypto.randomUUID(),
        toolId: "recall-basic",
        method,
        args,
        agent: { id: agent.id },
      })) as ToolTaskSnapshot;
      for (let attempt = 0; attempt < 200; attempt++) {
        const { snapshot } = (await call("tools.getTask", {
          taskId: receipt.id,
        })) as { snapshot: ToolTaskSnapshot };
        if (["completed", "failed", "cancelled"].includes(snapshot.status))
          return snapshot;
        await new Promise((done) => setTimeout(done, 25));
      }
      throw Error("Recall tool did not settle");
    };
    expect(await execute("listRecallCollections")).toMatchObject({
      status: "completed",
      result: { bases: [{ id, name: "Agent memory" }] },
    });
    const created = await execute("upsertEntry", {
      key: "Preference",
      content: "Choose cobalt notebooks.",
      tags: ["stationery"],
    });
    expect(created).toMatchObject({
      status: "completed",
      result: { isNew: true },
    });
    const entryId = (created.result as { entryId: string }).entryId;
    expect(await execute("searchEntries", { query: "cobalt" })).toMatchObject({
      status: "completed",
      result: {
        results: [
          { id: entryId, recallId: id, content: "Choose cobalt notebooks." },
        ],
      },
    });
    expect(
      await execute("updateEntryContent", {
        entryId,
        targetContent: "cobalt",
        replaceWith: "violet",
      })
    ).toMatchObject({ status: "completed" });
    expect(
      await execute("readEntry", { recallId: crypto.randomUUID(), entryId })
    ).toMatchObject({
      status: "failed",
      error: { code: "RECALL_UNAUTHORIZED" },
    });
    await runtime!.shutdown();
    await recall!.shutdown();
    open();
    const restored = await execute("readEntry", { entryId });
    expect(
      restored,
      JSON.stringify({ error: restored.error, hostErrors })
    ).toMatchObject({
      status: "completed",
      result: {
        entry: {
          content: "Choose violet notebooks.",
          tags: [{ name: "stationery" }],
        },
      },
    });
    expect(await execute("searchEntries", { query: "violet" })).toMatchObject({
      status: "completed",
      result: { results: [{ id: entryId }] },
    });
  } finally {
    await runtime?.shutdown();
    await recall?.shutdown();
    await fs.rm(directory, { recursive: true, force: true });
  }
}, 60000);
