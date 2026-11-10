// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import {
  AGENT_PRESET_ASSET_TOOL,
  type AgentPresetAssetResult,
} from "../../shared/runtime/agent-preset-assets";
import { sanitizeImportedAgent } from "./import-config";
import type { ChatAgent } from "../../shared/agents/types";
import type { JsonValue } from "../../shared/runtime/tools";
import * as transfer from "../file-operator/transfer";
let root: string, presets: string, runtime: BackgroundRuntimeServices;
const client = () =>
  createBackendToolsClient({
    call: async (method, payload) => {
      const r = await runtime.dispatch(
        {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: crypto.randomUUID(),
          method,
          payload,
        },
        {}
      );
      if (!r.ok) throw Object.assign(Error(r.error?.message), r.error);
      return r.result as never;
    },
  });
const start = () =>
  new BackgroundRuntimeServices(root, undefined, undefined, {
    runtimeRoot: root,
    agentPresetRoot: presets,
    getAssetRoot: async () => root,
    getLocalSecurity: async () => ({
      sandboxMode: "whitelist",
      allowedDirectories: [],
      blackListRules: [],
      maxFileSize: 1024,
    }),
  });
const folder = () => path.join(root, "agent-manager/agents/original");
const output = (task: { result?: JsonValue }) =>
  task.result as unknown as AgentPresetAssetResult;
async function source(extra: Partial<ChatAgent> = {}) {
  const agent = sanitizeImportedAgent({
    id: "original",
    name: "Saved source",
    profileId: "profile",
    modelId: "model",
    createdAt: "2026-01-01T00:00:00.000Z",
    icon: "/agent-presets/char/icon.jpg",
    ...extra,
  });
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: null,
    agent,
  });
  return (await runtime.backend!.agents.get("original"))!;
}
async function run(expectedRevision = 1, operationId = crypto.randomUUID()) {
  const receipt = await client().submit({
    toolId: AGENT_PRESET_ASSET_TOOL,
    method: "import",
    operationId,
    args: { id: "original", expectedRevision },
  });
  return client().waitForTask(receipt.id);
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-agent-preset-"));
  presets = path.join(root, "bundled/agent-presets");
  await fs.mkdir(path.join(presets, "char/assets/nested"), { recursive: true });
  await fs.writeFile(
    path.join(presets, "char/icon.jpg"),
    Buffer.from([0, 128, 255])
  );
  await fs.writeFile(
    path.join(presets, "char/assets/nested/data.bin"),
    "binary data"
  );
  runtime = start();
  await runtime.backend!.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await runtime.shutdown();
  if (!path.basename(root).startsWith("aio-agent-preset-"))
    throw Error("unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
// Durable publication, explicit reference rebinding and receipt replay remain valid across implementation changes.
it("localizes every explicit preset slot without changing prose, foreign or existing relative references; replays after restart", async () => {
  await source({
    description: "/agent-presets/char/icon.jpg is prose",
    avatarHistory: ["/agent-icons/char.png"],
    assetGroups: [
      {
        id: "g",
        displayName: "Group",
        icon: "/agent-presets/char/icon.jpg",
        sortOrder: 0,
      },
    ],
    assets: [
      {
        id: "a",
        filename: "data.bin",
        path: "/agent-presets/char/assets/nested/data.bin",
        thumbnailPath: "/agent-presets/char/icon.jpg",
        type: "file",
        group: "g",
      },
      {
        id: "local",
        filename: "local.jpg",
        path: "char/icon.jpg",
        type: "image",
        group: "g",
      },
      {
        id: "foreign",
        filename: "foreign.jpg",
        path: "appdata://agent-manager/agents/other/assets/image.jpg",
        type: "image",
        group: "g",
      },
    ],
  });
  await fs.writeFile(path.join(folder(), "private.txt"), "keep private");
  const operationId = crypto.randomUUID(),
    task = await run(1, operationId),
    result = output(task);
  expect(task.status).toBe("completed");
  expect(result).toMatchObject({ id: "original", revision: 2, resources: 2 });
  const agent = (await runtime.backend!.agents.get("original"))!;
  const uri =
    "appdata://agent-manager/agents/original/" +
    result.directory +
    "/char/icon.jpg";
  expect(agent.icon).toBe(result.directory + "/char/icon.jpg");
  expect(agent.avatarHistory).toEqual([uri]);
  expect(agent.assetGroups![0].icon).toBe(uri);
  expect(agent.assets![0]).toMatchObject({
    path: result.directory + "/char/assets/nested/data.bin",
    thumbnailPath: result.directory + "/char/icon.jpg",
  });
  expect(agent.assets![1].path).toBe("char/icon.jpg");
  expect(agent.assets![2].path).toContain("/other/");
  expect(agent.description).toBe("/agent-presets/char/icon.jpg is prose");
  expect(
    await fs.readFile(path.join(folder(), result.directory!, "char/icon.jpg"))
  ).toEqual(Buffer.from([0, 128, 255]));
  expect(
    await fs.readFile(
      path.join(folder(), result.directory!, "char/assets/nested/data.bin"),
      "utf8"
    )
  ).toBe("binary data");
  expect(await fs.readFile(path.join(folder(), "private.txt"), "utf8")).toBe(
    "keep private"
  );
  expect(
    JSON.parse(await fs.readFile(path.join(folder(), "agent.json"), "utf8"))
      .icon
  ).toBe(result.directory + "/char/icon.jpg");
  expect((await run(1, operationId)).id).toBe(task.id);
  await runtime.shutdown();
  runtime = start();
  await runtime.backend!.initialize();
  expect((await run(1, operationId)).id).toBe(task.id);
  const second = await run(2);
  expect(output(second)).toEqual({
    id: "original",
    revision: 2,
    directory: null,
    resources: 0,
  });
});
it("supports legacy asset translation and percent-encoded Unicode paths without flattening nested names", async () => {
  await fs.mkdir(path.join(presets, "char/资料"));
  await fs.writeFile(path.join(presets, "char/资料/a.txt"), "中文");
  await source({
    assets: [
      {
        id: "a",
        filename: "icon",
        path: "/agent-icons/char.icon.jpg",
        type: "image",
        group: "g",
      },
      {
        id: "b",
        filename: "a.txt",
        path: "/agent-presets/char/%E8%B5%84%E6%96%99/a.txt",
        type: "file",
        group: "g",
      },
    ],
  });
  // Legacy asset translation is /<stem>/<extension>, matching its historical contract.
  await fs.mkdir(path.join(presets, "char.icon"));
  await fs.writeFile(path.join(presets, "char.icon/jpg"), "legacy");
  const task = await run();
  expect(task.status).toBe("completed");
  const agent = (await runtime.backend!.agents.get("original"))!;
  expect(
    await fs.readFile(path.join(folder(), agent.assets![0].path), "utf8")
  ).toBe("legacy");
  expect(
    await fs.readFile(path.join(folder(), agent.assets![1].path), "utf8")
  ).toBe("中文");
});
it.each([
  "/agent-presets/../outside.txt",
  "/agent-presets/char/%2e%2e/outside.txt",
  "/agent-presets/char/%5c..%5coutside.txt",
])("rejects unsafe bundle references before publication: %s", async (icon) => {
  await source({ icon });
  const task = await run();
  expect(task.status).toBe("failed");
  expect(
    (await runtime.backend!.agents.get("original"))!.repositoryRevision
  ).toBe(1);
  expect(await fs.readdir(folder())).toEqual(["agent.json"]);
});
it("refuses stale versions and missing bundled bytes before publishing any private resources", async () => {
  await source({
    assets: [
      {
        id: "a",
        filename: "missing",
        path: "/agent-presets/char/missing.txt",
        type: "file",
        group: "g",
      },
    ],
  });
  expect((await run(2)).error?.code).toBe("AGENT_REVISION_CONFLICT");
  expect((await run()).error?.code).toBe("AGENT_PRESET_ASSET_READ_FAILED");
  expect(await fs.readdir(folder())).toEqual(["agent.json"]);
});
it("refuses redirected bundle directories and leaves their external files intact", async () => {
  const outside = path.join(root, "outside");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "icon.jpg"), "secret");
  await fs.symlink(outside, path.join(presets, "linked"), "junction");
  await source({ icon: "/agent-presets/linked/icon.jpg" });
  expect((await run()).status).toBe("failed");
  expect(await fs.readdir(folder())).toEqual(["agent.json"]);
  expect(await fs.readFile(path.join(outside, "icon.jpg"), "utf8")).toBe(
    "secret"
  );
});
it("retains published resources and a concurrently saved Agent when final repository acceptance conflicts", async () => {
  const original = await source(),
    publish = transfer.publishDirectory;
  vi.spyOn(transfer, "publishDirectory").mockImplementationOnce(
    async (...args) => {
      const result = await publish(...args);
      await runtime.backend!.agents.save({
        operationId: crypto.randomUUID(),
        expectedRevision: 1,
        agent: { ...original, description: "external edit" },
      });
      return result;
    }
  );
  const task = await run();
  expect(task.error?.code).toBe("AGENT_PRESET_ASSET_RETAINED");
  expect(
    await fs.readFile(
      path.join(folder(), output(task).directory!, "char/icon.jpg")
    )
  ).toEqual(Buffer.from([0, 128, 255]));
  expect((await runtime.backend!.agents.get("original"))!).toMatchObject({
    description: "external edit",
    icon: "/agent-presets/char/icon.jpg",
    repositoryRevision: 2,
  });
});
it("drains cancellation after repository acceptance and exposes the saved result", async () => {
  await source();
  const save = runtime.backend!.agents.save.bind(runtime.backend!.agents);
  let entered!: () => void, release!: () => void;
  const saving = new Promise<void>((r) => (entered = r));
  vi.spyOn(runtime.backend!.agents, "save").mockImplementationOnce(
    async (command) => {
      const result = await save(command);
      entered();
      await new Promise<void>((r) => (release = r));
      return result;
    }
  );
  const receipt = await client().submit({
    toolId: AGENT_PRESET_ASSET_TOOL,
    method: "import",
    operationId: crypto.randomUUID(),
    args: { id: "original", expectedRevision: 1 },
  });
  await saving;
  await client().cancel(receipt.id);
  release();
  await client().cancelAndDrain(receipt.id);
  const task = await client().waitForTask(receipt.id);
  expect(task.status).toBe("cancelled");
  expect(task.error?.code).toBe("AGENT_PRESET_ASSET_RETAINED");
  expect(task.result).toMatchObject({
    saved: { id: "original", revision: 2, resources: 1 },
  });
  expect(
    (await runtime.backend!.agents.get("original"))!.repositoryRevision
  ).toBe(2);
});

it("rejects oversized bundled resources before allocating or publishing their contents", async () => {
  await source();
  const file = await fs.open(path.join(presets, "char/icon.jpg"), "w");
  try {
    await file.truncate(256 * 1024 * 1024 + 1);
  } finally {
    await file.close();
  }
  const task = await run();
  expect(task.error?.code).toBe("AGENT_PRESET_ASSET_INVALID");
  expect(await fs.readdir(folder())).toEqual(["agent.json"]);
});

it("bounds simultaneous bundle reads across Agents while allowing accepted tasks to drain", async () => {
  const original = await source();
  for (const id of ["second", "third"])
    await runtime.backend!.agents.save({
      operationId: crypto.randomUUID(),
      expectedRevision: null,
      agent: { ...original, id, repositoryRevision: undefined },
    });
  const save = runtime.backend!.agents.save.bind(runtime.backend!.agents),
    releases: (() => void)[] = [];
  vi.spyOn(runtime.backend!.agents, "save").mockImplementation(
    async (command) => {
      const result = await save(command);
      await new Promise<void>((r) => releases.push(r));
      return result;
    }
  );
  const submit = (id: string) =>
    client().submit({
      toolId: AGENT_PRESET_ASSET_TOOL,
      method: "import",
      operationId: crypto.randomUUID(),
      args: { id, expectedRevision: 1 },
    });
  const first = await submit("original"),
    second = await submit("second");
  await vi.waitFor(() => expect(releases).toHaveLength(2));
  const third = await submit("third");
  expect((await client().waitForTask(third.id)).error?.code).toBe(
    "AGENT_PRESET_ASSET_BUSY"
  );
  releases.forEach((release) => release());
  expect((await client().waitForTask(first.id)).status).toBe("completed");
  expect((await client().waitForTask(second.id)).status).toBe("completed");
});
