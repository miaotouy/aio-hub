// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { ReplacementOperation } from "../file-operator/transfer-journal";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import {
  AGENT_ASSET_TOOL,
  AGENT_ASSET_MAX_BYTES,
  AGENT_ASSET_INPUT_DIRECTORY,
  type AgentAssetSourceInfo,
  type AgentPrivateAssetInfo,
  type AgentAssetRestoreResult,
} from "../../shared/runtime/agent-assets";
import { applyAgentResourceChanges } from "../../shared/agents/resource-references";
import * as transfer from "../file-operator/transfer";
import type { ToolArguments } from "../../shared/runtime/tools";
let home: string,
  root: string,
  external: string,
  runtime: BackgroundRuntimeServices;
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const inspect = vi.fn(),
  trash = vi.fn();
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
const query = <T = unknown>(method: string, args: ToolArguments) =>
  client().query<T>(AGENT_ASSET_TOOL, method, args);
const run = async (
  method: string,
  args: ToolArguments,
  operationId = crypto.randomUUID()
) => {
  const c = client(),
    r = await c.submit({ toolId: AGENT_ASSET_TOOL, method, args, operationId });
  return c.waitForTask(r.id);
};
const stagedInput = async (name = "picture.png", bytes: Buffer = pixel) => {
  const source = await put(
    AGENT_ASSET_INPUT_DIRECTORY + "/" + crypto.randomUUID() + ".bin",
    bytes
  );
  return {
    agentId: "one",
    fileName: name,
    source: { kind: "path", path: source },
  };
};
const put = async (relative: string, bytes: string | Buffer) => {
  const target = path.join(root, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, bytes);
  return target;
};
beforeEach(async () => {
  home = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-agent-private-"))
  );
  root = path.join(home, "app");
  external = path.join(home, "source.png");
  await fs.mkdir(root);
  await fs.writeFile(external, pixel);
  inspect.mockReset().mockResolvedValue({
    metadata: { width: 600, height: 400 },
    thumbnail: pixel,
  });
  trash.mockReset().mockImplementation((p: string) => fs.unlink(p));
  runtime = new BackgroundRuntimeServices(root, undefined, undefined, {
    runtimeRoot: root,
    getLocalSecurity: async () => ({
      sandboxMode: "whitelist",
      allowedDirectories: [root],
      blackListRules: [],
      maxFileSize: 256 * 1024 * 1024,
    }),
    ownedAssets: { inspectMedia: inspect, trashItem: trash, emit: () => {} },
  } as never);
  await runtime.backend!.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await runtime?.shutdown();
  if (!path.basename(home).startsWith("aio-agent-private-"))
    throw Error("Unsafe cleanup");
  await fs.rm(home, { recursive: true, force: true });
});

it("previews a native source without publishing it and rejects a replaced source", async () => {
  const args = {
    agentId: "one",
    fileName: "picture.png",
    source: { kind: "path", path: external },
  };
  const source = await query<AgentAssetSourceInfo>("inspectSource", {
    fileName: args.fileName,
    source: args.source,
  });
  expect(source).toMatchObject({
    path: external,
    mimeType: "image/png",
    size: pixel.length,
  });
  expect(await query("list", { agentId: "one" })).toEqual([]);

  const task = await run("import", { ...args, sourceVersion: source.version });
  expect(task.status, JSON.stringify(task)).toBe("completed");
  const published = task.result as unknown as AgentPrivateAssetInfo;
  expect(published.version).toBe(
    await query("version", { agentId: "one", path: published.path })
  );
  expect(published.thumbnailVersion).toBeTruthy();

  await fs.rename(external, external + ".old");
  await fs.writeFile(external, "different bytes");
  const changed = await run("import", {
    ...args,
    sourceVersion: source.version,
  });
  expect(changed.status).toBe("failed");
  expect(changed.error?.message).toContain("请重新选择文件");
  expect(await query("list", { agentId: "one" })).toHaveLength(1);
});

it("recycles only files that match the recorded version and leaves unrelated thumbnails alone", async () => {
  const agentId = "one";
  const old = "assets/old.png",
    changed = "assets/changed.png";
  const thumb = await put(
    "agent-manager/agents/one/assets/.thumbnails/old.jpg",
    pixel
  );
  const oldFile = await put("agent-manager/agents/one/" + old, pixel);
  const changedFile = await put("agent-manager/agents/one/" + changed, pixel);
  const expectedVersions = {
    [old]: await query<string>("version", { agentId, path: old }),
    [changed]: await query<string>("version", { agentId, path: changed }),
  };
  await fs.writeFile(changedFile, "new contents");
  const task = await run("remove", {
    agentId,
    paths: [changed, old],
    expectedVersions,
  });
  expect(task.status, JSON.stringify(task)).toBe("completed");
  expect(task.result).toMatchObject({
    removed: [old],
    failed: [{ path: changed }],
  });
  expect(trash).toHaveBeenCalledTimes(1);
  expect(trash).toHaveBeenCalledWith(oldFile);
  expect(await fs.readFile(changedFile, "utf8")).toBe("new contents");
  expect(await fs.readFile(thumb)).toEqual(pixel);
});

it("does not claim a pre-existing thumbnail in a publication receipt", async () => {
  const thumbnailPath = "assets/.thumbnails/picture.jpg";
  const thumbnail = await put(
    "agent-manager/agents/one/" + thumbnailPath,
    pixel
  );
  const task = await run("import", await stagedInput());
  expect(task.status, JSON.stringify(task)).toBe("completed");
  const published = task.result as unknown as AgentPrivateAssetInfo;
  expect(published.path).toBe("assets/picture.png");
  expect(published.thumbnailVersion).toBeUndefined();

  const cleaned = await run("remove", {
    agentId: "one",
    paths: [published.path],
    expectedVersions: { [published.path]: published.version! },
  });
  expect(cleaned.result).toMatchObject({ removed: [published.path] });
  expect(await fs.readFile(thumbnail)).toEqual(pixel);
});

// Public contracts: one-time private input, stable publication, original source safety and partial effects.
it("consumes private staged input once and exposes the saved media", async () => {
  const args = await stagedInput();
  const task = await run("import", args);
  expect(task.status, JSON.stringify(task)).toBe("completed");
  expect(task.result).toMatchObject({
    path: "assets/picture.png",
    mimeType: "image/png",
    thumbnailPath: "assets/.thumbnails/picture.jpg",
  });
  await client().cancelAndDrain(task.id);
  await expect(fs.stat(args.source.path)).rejects.toThrow();
  expect((await run("import", args)).status).toBe("failed");
  const read = await query<{ data: string; size: number; offset: number }>(
    "read",
    { agentId: "one", path: "assets/picture.png", offset: 1, length: 4 }
  );
  expect(Buffer.from(read.data, "base64")).toEqual(pixel.subarray(1, 5));
  expect(read.offset).toBe(5);
  expect(read.size).toBe(pixel.length);
  const avatar = await put("agent-manager/agents/one/avatar.png", pixel);
  expect(await query("path", { agentId: "one", path: "avatar.png" })).toBe(
    avatar
  );
  const hidden = await run("import", await stagedInput(".private.png"));
  expect(hidden.result).toMatchObject({ path: "assets/private.png" });
  expect(
    (await run("remove", { agentId: "one", paths: ["assets/private.png"] }))
      .result
  ).toMatchObject({ removed: ["assets/private.png"], failed: [] });
});
it("publishes unique stems across extensions and operation receipt retries without touching Agent config", async () => {
  const config = await put(
    "agent-manager/agents/one/agent.json",
    "draft remains explicit"
  );
  const args = await stagedInput();
  const op = crypto.randomUUID();
  const [a, b] = await Promise.all([
    run("import", args, op),
    run("import", args, op),
  ]);
  expect(a.id).toBe(b.id);
  const next = await stagedInput("picture.jpg");
  const others = await Promise.all([
    run("import", {
      agentId: "one",
      fileName: "PICTURE.webp",
      source: { kind: "path", path: external },
    }),
    run("import", next),
  ]);
  expect(others.map((t) => t.status)).toEqual(["completed", "completed"]);
  const names = others
    .map((t) =>
      (t.result as { filename: string }).filename
        .toLowerCase()
        .replace(/\.[^.]+$/, "")
    )
    .sort();
  expect(names).toEqual(["picture-1", "picture-2"]);
  for (const task of others)
    expect(task.result).toMatchObject({ mimeType: "image/png" });
  expect(await fs.readFile(config, "utf8")).toBe("draft remains explicit");
  expect(await query<unknown[]>("list", { agentId: "one" })).toHaveLength(3);
  expect(await client().findTask(op)).toMatchObject({
    id: a.id,
    status: "completed",
  });
});
it("cleans private sources on failed consumption while preserving external originals", async () => {
  const args = await stagedInput();
  args.agentId = "../invalid";
  const failed = await run("import", args);
  expect(failed.status).toBe("failed");
  await client().cancelAndDrain(failed.id);
  await expect(fs.stat(args.source.path)).rejects.toThrow();
  const saved = await run("import", {
    agentId: "one",
    fileName: "external.png",
    source: { kind: "path", path: external },
  });
  expect(saved.status).toBe("completed");
  await client().cancelAndDrain(saved.id);
  expect(await fs.readFile(external)).toEqual(pixel);
});
it("awaits private input cleanup when acceptance cannot be persisted", async () => {
  const args = await stagedInput();
  const storage = (
    runtime.backend!.tools as unknown as {
      storage: { write: (...args: unknown[]) => Promise<unknown> };
    }
  ).storage;
  vi.spyOn(storage, "write").mockRejectedValueOnce(
    Error("disk full before acceptance")
  );
  await expect(
    client().submit({
      operationId: crypto.randomUUID(),
      toolId: AGENT_ASSET_TOOL,
      method: "import",
      args,
    })
  ).rejects.toThrow("disk full before acceptance");
  await expect(fs.stat(args.source.path)).rejects.toThrow();
});
it("holds staged input through pre-invoke cancellation and removes it after physical drain", async () => {
  const args = await stagedInput();
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const registry = runtime.backend!.registry;
  const execute = registry.execute.bind(registry);
  vi.spyOn(registry, "execute").mockImplementationOnce(async (...input) => {
    entered();
    await gate;
    return execute(...input);
  });
  const accepted = await client().submit({
    operationId: crypto.randomUUID(),
    toolId: AGENT_ASSET_TOOL,
    method: "import",
    args,
  });
  await reached;
  try {
    expect(await fs.readFile(args.source.path)).toEqual(pixel);
    await client().cancel(accepted.id);
  } finally {
    release();
  }
  await client().cancelAndDrain(accepted.id);
  expect((await client().read(accepted.id)).snapshot.status).toBe("cancelled");
  await expect(fs.stat(args.source.path)).rejects.toThrow();
  expect(await query("list", { agentId: "one" })).toEqual([]);
});
it("clears abandoned private staging on backend startup", async () => {
  await runtime.shutdown();
  const orphan = await put(AGENT_ASSET_INPUT_DIRECTORY + "/orphan.bin", pixel);
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
  await expect(fs.stat(orphan)).rejects.toThrow();
  expect(await fs.readFile(external)).toEqual(pixel);
});
it("rejects app-owned sources, traversal and redirected resource directories before publishing", async () => {
  const inside = await put("private.png", pixel);
  for (const args of [
    {
      agentId: "../one",
      fileName: "a.png",
      source: { kind: "path", path: external },
    },
    {
      agentId: "one",
      fileName: "../a.png",
      source: { kind: "path", path: external },
    },
    {
      agentId: "one",
      fileName: "a.png",
      source: { kind: "path", path: inside },
    },
  ])
    expect((await run("import", args)).status).toBe("failed");
  await fs.mkdir(path.join(root, "agent-manager/agents/one"), {
    recursive: true,
  });
  const outside = path.join(home, "outside");
  await fs.mkdir(outside);
  await fs.symlink(
    outside,
    path.join(root, "agent-manager/agents/one/assets"),
    process.platform === "win32" ? "junction" : "dir"
  );
  expect(
    (
      await run("import", {
        agentId: "one",
        fileName: "a.png",
        source: { kind: "path", path: external },
      })
    ).status
  ).toBe("failed");
  await expect(
    query("path", { agentId: "one", path: "agent.json" })
  ).rejects.toThrow();
  expect(await fs.readdir(outside)).toEqual([]);
});
it("retains original with preview warning, and records saved path on cancel after native work drains", async () => {
  inspect.mockRejectedValueOnce(Error("thumbnail decoder failed"));
  const result = await run("import", await stagedInput());
  expect(result.status, JSON.stringify(result)).toBe("completed");
  expect(result.result).toMatchObject({
    path: "assets/picture.png",
    warning: expect.any(String),
  });
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((r) => (entered = r));
  inspect.mockImplementationOnce(async () => {
    entered();
    await new Promise<void>((r) => (release = r));
    return { metadata: {} };
  });
  const c = client(),
    receipt = await c.submit({
      operationId: crypto.randomUUID(),
      toolId: AGENT_ASSET_TOOL,
      method: "import",
      args: await stagedInput("second.png"),
    });
  await started;
  await c.cancel(receipt.id);
  release();
  await c.cancelAndDrain(receipt.id);
  const cancelled = await c.waitForTask(receipt.id);
  expect(cancelled.error?.code).toBe("AGENT_ASSET_SAVED");
  expect(cancelled.result).toMatchObject({ savedPath: "assets/second.png" });
  expect(
    await fs.readFile(
      path.join(root, "agent-manager/agents/one/assets/second.png")
    )
  ).toEqual(pixel);
});
it("reports external replacement after preview rather than claiming successful upload", async () => {
  inspect.mockImplementationOnce(async (p: string) => {
    await fs.writeFile(p, "external change");
    return { metadata: {} };
  });
  const result = await run("import", await stagedInput());
  expect(result.error?.code, JSON.stringify(result)).toBe("AGENT_ASSET_SAVED");
  expect(result.result).toMatchObject({ savedPath: "assets/picture.png" });
});
it("applies per-file trash outcomes, preserves failed originals and shared legacy thumbnails", async () => {
  await put("agent-manager/agents/one/assets/a.png", pixel);
  await put("agent-manager/agents/one/assets/a.webp", pixel);
  const thumb = await put(
    "agent-manager/agents/one/assets/.thumbnails/a.jpg",
    pixel
  );
  const b = await put("agent-manager/agents/one/assets/b.png", pixel);
  trash.mockImplementation(async (p: string) => {
    if (p === b) throw Error("trash denied");
    await fs.unlink(p);
  });
  const result = await run("remove", {
    agentId: "one",
    paths: ["assets/a.png", "assets/b.png"],
  });
  expect(result.status).toBe("completed");
  expect(result.result).toEqual({
    removed: ["assets/a.png"],
    failed: [{ path: "assets/b.png", message: "trash denied" }],
  });
  expect(await fs.readFile(thumb)).toEqual(pixel);
  expect(await fs.readFile(b)).toEqual(pixel);
  expect(
    (
      await run("remove", {
        agentId: "one",
        paths: ["assets/a.webp", "agent.json"],
      })
    ).status
  ).toBe("failed");
  expect(await fs.readFile(thumb)).toEqual(pixel);
  await run("remove", { agentId: "one", paths: ["assets/a.webp"] });
  await expect(fs.stat(thumb)).rejects.toThrow();
});

it("retains final physical deletion details when cancellation arrives during native trash", async () => {
  const target = await put("agent-manager/agents/one/assets/a.png", pixel);
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((r) => (entered = r));
  trash.mockImplementationOnce(async (p: string) => {
    await fs.unlink(p);
    entered();
    await new Promise<void>((r) => (release = r));
  });
  const c = client();
  const receipt = await c.submit({
    operationId: crypto.randomUUID(),
    toolId: AGENT_ASSET_TOOL,
    method: "remove",
    args: { agentId: "one", paths: ["assets/a.png"] },
  });
  await started;
  await c.cancel(receipt.id);
  release();
  await c.cancelAndDrain(receipt.id);
  expect(await c.waitForTask(receipt.id)).toMatchObject({
    status: "cancelled",
    error: { code: "AGENT_ASSET_PARTIAL" },
    result: { removed: ["assets/a.png"] },
  });
  await expect(fs.stat(target)).rejects.toThrow();
});
it("preserves an externally replaced later file in a trash batch", async () => {
  await put("agent-manager/agents/one/assets/a.png", pixel);
  const second = await put("agent-manager/agents/one/assets/b.png", pixel);
  trash.mockImplementationOnce(async (p: string) => {
    await fs.unlink(p);
    await fs.writeFile(second, "new user file");
  });
  const result = await run("remove", {
    agentId: "one",
    paths: ["assets/a.png", "assets/b.png"],
  });
  expect(result.result).toMatchObject({
    removed: ["assets/a.png"],
    failed: [{ path: "assets/b.png" }],
  });
  expect(await fs.readFile(second, "utf8")).toBe("new user file");
});

const restoreUpload = async (
  config: object,
  files: { path: string; offset: number; size: number }[],
  bytes = pixel
) => {
  const input = await stagedInput("bundle.bin", bytes);
  return {
    agentId: input.agentId,
    source: input.source,
    config: JSON.parse(JSON.stringify(config)),
    files,
  };
};
// Imported assets protect the resource-only patch contract and leave persisted configuration to its owner.
it("restores typed nested resources once, preserves prose and old files, and reuses the original receipt", async () => {
  const old = await put(
    "agent-manager/agents/one/agent.json",
    "original config"
  );
  const previous = await put(
    "agent-manager/agents/one/assets/pic.png",
    "previous image"
  );
  const names = [
    "assets/avatar.png",
    "assets/pic.png",
    "assets/thumb.png",
    "assets/empty.bin",
  ];
  const files = names.map((name, index) => ({
    path: name,
    offset: index < 3 ? index * pixel.length : 3 * pixel.length,
    size: index < 3 ? pixel.length : 0,
  }));
  const config = {
    icon: "avatar.png",
    avatarHistory: ["assets/avatar.png"],
    assetGroups: [{ icon: "assets/avatar.png" }],
    assets: [
      { path: "assets/pic.png", thumbnailPath: "assets/thumb.png" },
      { path: "assets/empty.bin" },
    ],
    description: "assets/pic.png",
    presetMessages: [{ content: "assets/avatar.png" }],
    plugin: { icon: "assets/avatar.png" },
  };
  const args = await restoreUpload(
    config,
    files,
    Buffer.concat([pixel, pixel, pixel])
  );
  const operationId = crypto.randomUUID();
  const c = client(),
    receipt = await c.submit({
      toolId: AGENT_ASSET_TOOL,
      method: "restore",
      args,
      operationId,
    });
  // A new observer stands in for a reloaded window, with no task/input state copied.
  const task = await client().waitForTask(receipt.id);
  expect(task.status, JSON.stringify(task)).toBe("completed");
  expect(task.requestSummary).toBeNull();
  const result = task.result as unknown as AgentAssetRestoreResult;
  expect(result.directory).toMatch(/^assets\/import-/);
  expect(result.changes).toHaveLength(6);
  const restored = applyAgentResourceChanges(config, result.changes);
  expect(restored.icon).toBe(
    "appdata://agent-manager/agents/one/" +
      result.directory +
      "/assets/avatar.png"
  );
  expect(restored.assetGroups[0].icon).toBe(restored.icon);
  expect(restored.avatarHistory[0]).toBe(restored.icon);
  expect(restored.assets[0]).toEqual({
    path: result.directory + "/assets/pic.png",
    thumbnailPath: result.directory + "/assets/thumb.png",
  });
  expect(restored.description).toBe(config.description);
  expect(restored.presetMessages).toEqual(config.presetMessages);
  expect(restored.plugin).toEqual(config.plugin);
  expect(config.icon).toBe("avatar.png");
  for (const [index, name] of names.entries())
    expect(
      await fs.readFile(
        path.join(root, "agent-manager/agents/one", result.directory!, name)
      )
    ).toEqual(index < 3 ? pixel : Buffer.alloc(0));
  expect(await fs.readFile(old, "utf8")).toBe("original config");
  expect(await fs.readFile(previous, "utf8")).toBe("previous image");
  expect(
    (
      await c.submit({
        toolId: AGENT_ASSET_TOOL,
        method: "restore",
        args,
        operationId,
      })
    ).id
  ).toBe(receipt.id);
  expect(
    await fs.readdir(path.join(root, "agent-manager/agents/one/assets"))
  ).toHaveLength(2);
  await expect(query("restore", args)).rejects.toThrow();
});
it("returns an empty patch without publishing when the package has no referenced resources", async () => {
  const args = await restoreUpload({ description: "assets/pic.png" }, [
    { path: "assets/pic.png", offset: 0, size: pixel.length },
  ]);
  expect((await run("restore", args)).result).toEqual({
    directory: null,
    changes: [],
  });
  await expect(
    fs.stat(path.join(root, "agent-manager/agents/one"))
  ).rejects.toThrow();
});
it.each([
  [{ path: "assets/../../outside", offset: 0, size: 1 }],
  [
    { path: "assets/A.png", offset: 0, size: 1 },
    { path: "assets/a.png", offset: 1, size: 1 },
  ],
  [
    { path: "assets/a", offset: 0, size: 1 },
    { path: "assets/a/b", offset: 1, size: 1 },
  ],
  [{ path: "assets/a.png", offset: 1, size: 1 }],
  [{ path: "assets/a.png", offset: 0, size: AGENT_ASSET_MAX_BYTES + 1 }],
  [{ path: "assets/a.png", offset: 0, size: 1 }],
])(
  "rejects malformed manifests and byte ranges before publication: %j",
  async (...manifest) => {
    const args = await restoreUpload(
      { icon: "assets/a.png" },
      manifest as { path: string; offset: number; size: number }[]
    );
    const task = await run("restore", args);
    expect(task.error?.code, JSON.stringify(task)).toBe("AGENT_ASSET_INVALID");
    await expect(
      fs.stat(path.join(root, "agent-manager/agents/one"))
    ).rejects.toThrow();
  }
);
it.each(["before", "after"])(
  "preserves cancellation effects %s directory publication",
  async (phase) => {
    const config = await put(
      "agent-manager/agents/one/agent.json",
      "current config"
    );
    const original = transfer.publishDirectory;
    vi.spyOn(transfer, "publishDirectory").mockImplementationOnce(
      async (...args) => {
        if (phase === "before") await client().cancel(args[3].taskId);
        const target = await original(...args);
        if (phase === "after") await client().cancel(args[3].taskId);
        return target;
      }
    );
    const c = client(),
      receipt = await c.submit({
        toolId: AGENT_ASSET_TOOL,
        method: "restore",
        operationId: crypto.randomUUID(),
        args: await restoreUpload({ icon: "assets/pic.png" }, [
          { path: "assets/pic.png", offset: 0, size: pixel.length },
        ]),
      });
    await c.waitForTask(receipt.id);
    await c.cancelAndDrain(receipt.id);
    const task = await c.waitForTask(receipt.id);
    expect(task.status).toBe("cancelled");
    expect(await fs.readFile(config, "utf8")).toBe("current config");
    if (phase === "after") {
      expect(task.error?.code).toBe("AGENT_ASSET_SAVED");
      const details = task.result as unknown as AgentAssetRestoreResult;
      expect(details.changes).toHaveLength(1);
      expect(
        await fs.readFile(
          path.join(
            root,
            "agent-manager/agents/one",
            details.directory!,
            "assets/pic.png"
          )
        )
      ).toEqual(pixel);
    } else {
      expect(
        await fs.readdir(path.join(root, "agent-manager/agents/one"))
      ).toEqual(["agent.json"]);
    }
  }
);
it("retains unexpected batch staging content and reattaches file recovery after restart", async () => {
  let retained = "";
  const original = ReplacementOperation.prototype.phase;
  vi.spyOn(ReplacementOperation.prototype, "phase").mockImplementation(
    function (this: ReplacementOperation, phase) {
      original.call(this, phase);
      if (phase === "publishing" && !retained) {
        retained = path.join(this.record.stage, "user.txt");
        writeFileSync(retained, "user content");
      }
    }
  );
  const task = await run(
    "restore",
    await restoreUpload({ icon: "assets/pic.png" }, [
      { path: "assets/pic.png", offset: 0, size: pixel.length },
    ])
  );
  expect(task.error?.code, JSON.stringify(task)).toBe(
    "FILE_TRANSFER_RECOVERY_REQUIRED"
  );
  expect(task.result).toMatchObject({
    directory: expect.stringMatching(/^assets\/import-/),
    changes: [expect.objectContaining({ slot: "icon" })],
  });
  vi.restoreAllMocks();
  await runtime.shutdown();
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
  const read = await client().read(task.id);
  expect(read.fileRecoveryVersion).toBeTruthy();
  await client().resolveFileRecovery(task.id, read.fileRecoveryVersion!);
  expect(await fs.readFile(retained, "utf8")).toBe("user content");
});
it("keeps unrelated root thumbnails when a restored nested asset is removed", async () => {
  await put(
    "agent-manager/agents/one/assets/import-batch/assets/pic.png",
    pixel
  );
  const rootThumb = await put(
    "agent-manager/agents/one/assets/.thumbnails/pic.jpg",
    pixel
  );
  expect(
    (
      await run("remove", {
        agentId: "one",
        paths: ["assets/import-batch/assets/pic.png"],
      })
    ).status
  ).toBe("completed");
  expect(await fs.readFile(rootThumb)).toEqual(pixel);
});

it("bounds resource references before publishing a highly repeated import configuration", async () => {
  const task = await run(
    "restore",
    await restoreUpload({ avatarHistory: Array(8193).fill("assets/pic.png") }, [
      { path: "assets/pic.png", offset: 0, size: pixel.length },
    ])
  );
  expect(task.error?.code).toBe("AGENT_ASSET_INVALID");
  await expect(
    fs.stat(path.join(root, "agent-manager/agents/one"))
  ).rejects.toThrow();
});

it("imports and reads private assets through a mounted Agent directory while rejecting nested escape links", async () => {
  const directory = path.join(root, "agent-manager"),
    volume = path.join(home, "agent-volume");
  try {
    await fs.rename(directory, volume);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await fs.mkdir(volume);
  }
  await fs.symlink(
    volume,
    directory,
    process.platform === "win32" ? "junction" : "dir"
  );
  const task = await run("import", {
    agentId: "one",
    fileName: "mounted.png",
    source: { kind: "path", path: external },
  });
  expect(task.status).toBe("completed");
  const result = task.result as { path: string };
  expect(
    await fs.readFile(path.join(volume, "agents/one", result.path))
  ).toEqual(pixel);
  expect(
    await query("path", { agentId: "one", path: result.path })
  ).toBeTruthy();
  const outside = path.join(home, "escape-target");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "private.png"), pixel);
  await fs.symlink(
    outside,
    path.join(volume, "agents/one/assets/escape"),
    process.platform === "win32" ? "junction" : "dir"
  );
  await expect(
    query("path", { agentId: "one", path: "assets/escape/private.png" })
  ).rejects.toThrow("超出所属数据目录");
});
