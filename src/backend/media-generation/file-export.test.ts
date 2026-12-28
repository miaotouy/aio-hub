// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Asset } from "../../types/asset-management";
import type { LlmProfile } from "../../types/llm-profiles";
import type { ToolArguments } from "../../shared/runtime/tools";
import type { ContextFilePolicy } from "../../background-runtime/host/context-file-policy";
import { containedApplicationPath } from "../../background-runtime/host/application-files";
import { openWorkspaceDirectory } from "../../background-runtime/host/tool-work-directory";
import { workspaceImageReader } from "../agents/workspace-image";
import { FileReplacementJournals } from "../file-operator/transfer-journal";
import { getAssetMediaPath } from "../file-operator/inspect-media";
import { isAgentMethodEnabled } from "../tools/agent-policy";
import { requiresVcpAgentContext } from "../vcp/tools";
import { ToolRuntimeError, type ToolCallContext } from "../tools/types";
import { MediaFileExports } from "./file-export";
import { createMediaAgentTool, type MediaAgentPorts } from "./tool";
import { queryMediaTask } from "./task-status";

let home: string, storage: string, external: string;
let journals: FileReplacementJournals;
let policy: ContextFilePolicy;
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
beforeEach(async () => {
  home = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-media-export-"))
  );
  storage = path.join(home, "assets");
  external = path.join(home, "project");
  await fs.mkdir(storage);
  await fs.mkdir(external);
  journals = new FileReplacementJournals(path.join(home, "app"));
  policy = {
    sandboxMode: "whitelist",
    allowedDirectories: [external],
    blackListRules: [],
    maxFileSize: 1024 * 1024,
    overwritePolicy: "follow",
  };
});
afterEach(async () => {
  await journals.close();
  if (
    path.dirname(home) !== os.tmpdir() ||
    !path.basename(home).startsWith("aio-media-export-")
  )
    throw Error("Unsafe cleanup");
  await fs.rm(home, { recursive: true, force: true });
});
async function fixture(count = 1) {
  const assets: Asset[] = [];
  for (let index = 0; index < count; index++) {
    const name = `image-${index}.png`;
    await fs.writeFile(path.join(storage, name), pixel);
    assets.push({
      id: `asset-${index}`,
      name,
      path: name,
      type: "image",
      mimeType: "image/png",
      size: pixel.length,
      metadata: { width: 1, height: 1 },
    } as Asset);
  }
  const resolveAssetPath = async (relative: string) =>
    containedApplicationPath(storage, relative);
  const exporter = new MediaFileExports(
    path.join(home, "app"),
    async () => policy,
    journals,
    resolveAssetPath
  );
  const generate = vi.fn<MediaAgentPorts["generate"]>(async () => ({
    assets,
    assetIds: assets.map((asset) => asset.id),
  }));
  const context = {
    signal: new AbortController().signal,
    taskId: "generation",
    chatSessionId: "chat",
    referenceMediaAssetIds: assets.map((asset) => asset.id),
    settings: { autoReturnImages: false },
    reportProgress: vi.fn(),
    requestApproval: vi.fn(async () => {}),
  } as unknown as ToolCallContext;
  const tool = createMediaAgentTool({
    exports: exporter,
    readWorkspaceImage: workspaceImageReader(home, async () => policy),
    settings: async () => ({ image: "profile:model" }),
    profiles: async () =>
      [
        {
          id: "profile",
          name: "Profile",
          type: "openai",
          enabled: true,
          models: [
            {
              id: "model",
              name: "Model",
              capabilities: { imageGeneration: true },
              mediaGenParams: {
                batchSize: { supported: true, default: 1, max: 4 },
              },
            },
          ],
        },
      ] as LlmProfile[],
    generate,
    resolveAssetPath,
    readReferenceImage: vi.fn(),
    queryTask: vi.fn(),
    cancelTask: vi.fn(),
  });
  const methods = await tool.getMethods!(context.signal);
  const invoke = (args: ToolArguments) =>
    methods
      .find((method) => method.metadata.name === "generate")!
      .invoke({ kind: "image", prompt: "draw", ...args }, context);
  const getAsset = vi.fn(
    async (id: string) => assets.find((asset) => asset.id === id) ?? null
  );
  const query = (id: string) =>
    getAssetMediaPath({ getAsset, resolveAssetPath }).invoke(
      { asset_id: id },
      context
    );
  return { invoke, generate, context, assets, query, getAsset, exporter };
}

it("uses session files directly for the original and mask and rejects a mask outside the session", async () => {
  const { invoke, generate } = await fixture();
  const dir = await openWorkspaceDirectory(home, "chat");
  await fs.mkdir(path.join(dir, "roll"));
  await fs.writeFile(path.join(dir, "roll", "草稿 v1.png"), pixel);
  const mask = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=",
    "base64"
  );
  await fs.writeFile(path.join(dir, "mask.png"), mask);
  const edit = (mask_asset_id: string) =>
    invoke({
      inputs: {
        reference_images: ["workspace:roll/草稿%20v1.png"],
        mask_asset_id,
      },
    });
  await fs.writeFile(path.join(dir, "..", "other.png"), mask);
  await expect(edit("workspace:%2e%2e/other.png")).rejects.toMatchObject({
    code: "WORKSPACE_FILE_UNAVAILABLE",
    message: expect.stringContaining("mask_asset_id"),
  });
  await edit("workspace:mask.png");
  expect(generate).toHaveBeenCalledOnce();
  expect(generate.mock.calls[0][0]).toMatchObject({
    inputAttachments: [
      {
        type: "image",
        b64: `data:image/png;base64,${pixel.toString("base64")}`,
      },
    ],
    mask: `data:image/png;base64,${mask.toString("base64")}`,
  });
});

it("exports original bytes, returns usable paths with auto image delivery off, and exposes paths in task status", async () => {
  const { invoke, generate, assets } = await fixture();
  const target = path.join(external, "images", "hero.png");
  const result = await invoke({
    params: { size: "1024x1024" },
    export_path: target,
  });
  expect(result).toMatchObject({
    success: true,
    assetIds: ["asset-0"],
    assets: [
      {
        id: "asset-0",
        path: "appdata://image-0.png",
        display: '<img src="【file::asset-0】" alt="生成图片">',
        localPath: path.join(storage, "image-0.png"),
        exportPath: target,
      },
    ],
    export: { success: true, files: [{ assetId: "asset-0", path: target }] },
    localMedia: [{ agentImageResult: "receipt" }],
  });
  expect(await fs.readFile(target)).toEqual(pixel);
  expect(await fs.readFile(path.join(storage, assets[0].path))).toEqual(pixel);
  expect(generate).toHaveBeenCalledOnce();
  expect(generate.mock.calls[0][0]).not.toHaveProperty("export_path");
  expect(generate.mock.calls[0][0]).not.toHaveProperty("allow_overwrite");
  const status = await queryMediaTask(
    {
      read: async () => ({
        snapshot: {
          id: "generation",
          toolId: "media-generator:agent",
          method: "generate_image",
          status: "completed",
          owner: { sessionId: "chat" },
          agent: { id: "agent" },
          result,
        },
      }),
      history: vi.fn(),
    } as never,
    "generation",
    { chatSessionId: "chat", agent: { id: "agent" } }
  );
  expect(status).not.toHaveProperty("localMedia");
  expect(status).toMatchObject({
    requested_size: "1024x1024",
    assets: [
      {
        actual_size: "1x1",
        localPath: path.join(storage, "image-0.png"),
        exportPath: target,
      },
    ],
    export: { success: true },
  });
});

it.each(["whitelist", "block", "rejected"])(
  "checks %s export permissions before calling the paid model",
  async (mode) => {
    const { invoke, generate, context } = await fixture();
    const target = path.join(external, "hero.png");
    if (mode === "whitelist") policy.allowedDirectories = [storage];
    else
      policy.blackListRules = [
        { path: external, type: mode === "block" ? "block" : "approve" },
      ];
    if (mode === "rejected")
      vi.mocked(context.requestApproval).mockRejectedValue(
        new ToolRuntimeError("APPROVAL_DENIED", "denied")
      );
    await expect(invoke({ export_path: target })).rejects.toThrow();
    expect(generate).not.toHaveBeenCalled();
    expect(await fs.readdir(external)).toEqual([]);
  }
);

it("waits for target approval before generation and reuses that grant when publishing", async () => {
  const { invoke, generate, context } = await fixture();
  Object.assign(context, { allowAsyncMedia: true });
  policy.blackListRules = [{ path: external, type: "approve" }];
  let approve!: () => void;
  let requested!: () => void;
  const waiting = new Promise<void>((resolve) => {
    requested = resolve;
  });
  vi.mocked(context.requestApproval).mockImplementation(() => {
    requested();
    return new Promise<void>((resolve) => {
      approve = resolve;
    });
  });
  const task = invoke({
    async: true,
    export_path: path.join(external, "hero.png"),
  });
  await waiting;
  expect(generate).not.toHaveBeenCalled();
  expect(context.reportProgress).not.toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    expect.objectContaining({ mediaAccepted: true })
  );
  approve();
  expect(await task).toMatchObject({
    success: true,
    export: { success: true },
  });
  expect(context.requestApproval).toHaveBeenCalledOnce();
  expect(generate).toHaveBeenCalledOnce();
});

it("resolves directory links before applying the export whitelist", async () => {
  const { invoke, generate } = await fixture();
  const alias = path.join(external, "linked");
  await fs.symlink(
    storage,
    alias,
    process.platform === "win32" ? "junction" : "dir"
  );
  await expect(
    invoke({ export_path: path.join(alias, "hero.png") })
  ).rejects.toThrow();
  expect(generate).not.toHaveBeenCalled();
  await expect(fs.stat(path.join(storage, "hero.png"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it.each([
  ["never", true, false],
  ["always", false, true],
  ["follow", false, false],
  ["follow", true, true],
] as const)(
  "honors saved overwrite policy %s with allow_overwrite=%s",
  async (overwritePolicy, allow_overwrite, allowed) => {
    const { invoke, generate } = await fixture();
    policy.overwritePolicy = overwritePolicy;
    const target = path.join(external, "hero.png");
    await fs.writeFile(target, "original");
    const task = invoke({ export_path: target, allow_overwrite });
    if (allowed) {
      expect(await task).toMatchObject({ export: { success: true } });
      expect(await fs.readFile(target)).toEqual(pixel);
    } else {
      await expect(task).rejects.toMatchObject({ code: "FILE_EXISTS" });
      expect(generate).not.toHaveBeenCalled();
      expect(await fs.readFile(target, "utf8")).toBe("original");
    }
  }
);

it("exports a batch to a new directory and preserves completed files when a later target conflicts", async () => {
  const { invoke, assets } = await fixture(2);
  await expect(
    invoke({ params: { n: 2 }, export_path: path.join(external, "hero.png") })
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  const directory = path.join(external, "batch");
  expect(
    await invoke({ params: { n: 2 }, export_path: directory + path.sep })
  ).toMatchObject({
    export: {
      success: true,
      files: assets.map((asset) => ({
        assetId: asset.id,
        path: path.join(directory, asset.path),
      })),
    },
  });
  await fs.unlink(path.join(directory, assets[0].path));
  await fs.writeFile(path.join(directory, assets[1].path), "keep");
  expect(
    await invoke({ params: { n: 2 }, export_path: directory })
  ).toMatchObject({
    success: true,
    assetIds: ["asset-0", "asset-1"],
    export: {
      success: false,
      files: [
        { assetId: "asset-0", path: path.join(directory, assets[0].path) },
      ],
      error: { code: "FILE_EXISTS" },
    },
  });
  expect(await fs.readFile(path.join(directory, assets[0].path))).toEqual(
    pixel
  );
  expect(await fs.readFile(path.join(directory, assets[1].path), "utf8")).toBe(
    "keep"
  );
});

it.each(["target-change", "policy-change", "format", "size"])(
  "keeps generated assets and reports %s export failure without regenerating",
  async (mode) => {
    const { invoke, generate, assets } = await fixture();
    const target = path.join(
      external,
      mode === "format" ? "hero.jpg" : "hero.png"
    );
    generate.mockImplementationOnce(async () => {
      if (mode === "target-change") await fs.writeFile(target, "external edit");
      if (mode === "policy-change") policy.allowedDirectories = [];
      if (mode === "size")
        await fs.writeFile(
          path.join(storage, assets[0].path),
          Buffer.alloc(policy.maxFileSize! + 1)
        );
      return { assets, assetIds: [assets[0].id] };
    });
    const result = await invoke({ export_path: target, allow_overwrite: true });
    expect(result).toMatchObject({
      success: true,
      assetIds: ["asset-0"],
      assets: [{ localPath: path.join(storage, assets[0].path) }],
      export: { success: false },
    });
    expect(generate).toHaveBeenCalledOnce();
    if (mode === "target-change")
      expect(await fs.readFile(target, "utf8")).toBe("external edit");
    else
      await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await fs.stat(path.join(storage, assets[0].path))).isFile()).toBe(
      true
    );
  }
);

it("resolves only current-chat media and requires explicit Agent and VCP context", async () => {
  const { query, getAsset, assets } = await fixture();
  expect(await query("asset-0")).toMatchObject({
    success: true,
    id: "asset-0",
    localPath: path.join(storage, assets[0].path),
  });
  await expect(query("unshared")).rejects.toMatchObject({
    code: "REFERENCE_NOT_IN_CONTEXT",
  });
  expect(getAsset).toHaveBeenCalledTimes(1);
  await fs.unlink(path.join(storage, assets[0].path));
  await expect(query("asset-0")).rejects.toMatchObject({
    code: "MEDIA_ASSET_UNAVAILABLE",
  });
  expect(
    isAgentMethodEnabled({} as never, "aio-file-operator", "get_media_path")
  ).toBe(false);
  expect(requiresVcpAgentContext("aio-file-operator", "get_media_path")).toBe(
    true
  );
});
