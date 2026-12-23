// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  resolveAgentAssetRef,
  resolveOwnedAssetRef,
} from "../../shared/agents/asset-refs";
import type { ChatAgent } from "../../shared/agents/types";
import { AGENT_ASSET_TOOL } from "../../shared/runtime/agent-assets";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import type { ToolArguments, ToolRuntimeRpc } from "../../shared/runtime/tools";
import { openWorkspaceDirectory } from "../../background-runtime/host/tool-work-directory";
import { BackendServices } from "../services";
import { sanitizeImportedAgent } from "./import-config";
import { AgentPrivateAssets } from "./private-assets";

const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const image = (bytes: Buffer) => ({
  type: "image" as const,
  b64: `data:image/png;base64,${bytes.toString("base64")}`,
});
const readImage = vi.fn(async (id: string) =>
  image(id === "other" ? Buffer.concat([pixel, Buffer.from([1])]) : pixel)
);
let root: string, owner: BackendServices;
const client = createBackendToolsClient({
  async call<M extends keyof ToolRuntimeRpc>(
    method: M,
    payload: ToolRuntimeRpc[M]["params"]
  ) {
    return (await owner.call(method, payload)) as ToolRuntimeRpc[M]["result"];
  },
});
const target = { id: "gugu" };
const request = {
  asset_id: "second",
  group: "handmade",
  name: "雨夜.v2",
  description: "适合下雨",
};
const scope = {
  referenceMediaAssetIds: ["second", "other", "foreign"],
};
const command = (method: string, args: ToolArguments) => ({
  operationId: crypto.randomUUID(),
  toolId: AGENT_ASSET_TOOL,
  method,
  args,
});
async function run(method: string, args: ToolArguments) {
  const task = await owner.tools.submitOwnedAgent(
    { ...command(method, args), agent: target },
    {
      kind: "chatGeneration",
      sessionId: "visible",
      generationId: crypto.randomUUID(),
    },
    undefined,
    scope
  );
  return client.waitForTask(task.id);
}
async function edit(changes: Partial<ChatAgent>) {
  const agent = (await owner.agents.get(target.id))!;
  await owner.agents.save({
    agent: { ...agent, ...changes },
    expectedRevision: agent.repositoryRevision!,
    operationId: crypto.randomUUID(),
  });
}
function race(changes: Partial<ChatAgent>) {
  const restore = AgentPrivateAssets.prototype.restoreBytes;
  return vi
    .spyOn(AgentPrivateAssets.prototype, "restoreBytes")
    .mockImplementationOnce(async function (this: AgentPrivateAssets, ...args) {
      const result = await restore.apply(this, args);
      await edit(changes);
      return result;
    });
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-agent-library-"));
  readImage.mockClear();
  owner = new BackendServices({
    root,
    mediaAgent: {
      profiles: async () => [],
      generate: vi.fn(),
      readReferenceImage: readImage,
      resolveAssetPath: vi.fn(),
    },
  });
  const agent = sanitizeImportedAgent({
    ...target,
    name: "咕咕",
    profileId: "profile",
    modelId: "model",
    createdAt: new Date().toISOString(),
    assetGroups: [
      { id: "handmade", displayName: "自制" },
      { id: "portrait", displayName: "立绘" },
    ],
    assetCollection: {
      enabled: true,
      group: "handmade",
      maxCount: 1,
      maxBytes: pixel.length,
    },
  });
  agent.toolCallConfig!.enabled = true;
  agent.toolCallConfig!.toolToggles[AGENT_ASSET_TOOL] = true;
  agent.toolCallConfig!.autoApproveTools[AGENT_ASSET_TOOL] = true;
  await owner.agents.save({
    agent,
    expectedRevision: null,
    operationId: crypto.randomUUID(),
  });
  await client.list();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await owner.shutdown();
  await fs.rm(root, { recursive: true, force: true });
});

it("requires a readable source, a permitted group and the narrow method", async () => {
  await expect(
    client.submitAgent({
      ...command("collect", { agentId: "other" }),
      agent: target,
    })
  ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
  for (const [args, code] of [
    [{ asset_id: "hidden" }, "REFERENCE_NOT_IN_CONTEXT"],
    [{ group: "portrait" }, "ASSET_COLLECTION_DENIED"],
    [{ agent_id: "other" }, "INVALID_ARGUMENTS"],
    [{ source: "foreign" }, "INVALID_ARGUMENTS"],
  ] as const) {
    expect(await run("collect_asset", { ...request, ...args })).toMatchObject({
      status: "failed",
      error: { code },
    });
  }
  expect(readImage).not.toHaveBeenCalled();
});

it("collects a readable chat attachment with the configured group by default", async () => {
  expect(
    await run("collect_asset", { source: "foreign", name: "附件" })
  ).toMatchObject({
    status: "completed",
    result: { status: "created", ref: "agent-asset://self/handmade/附件" },
  });
  expect(readImage.mock.calls[0]?.[0]).toBe("foreign");
  const agent = (await owner.agents.get(target.id))!;
  expect(agent.assets?.[0].collectionSource).toBe("chat");
});

it("collects an encoded workspace ref into an independent copy and deduplicates a later chat attachment", async () => {
  const dir = await openWorkspaceDirectory(root, "visible");
  const file = path.join(dir, "工作稿 v1.png");
  const source = "workspace:工作稿%20v1.png";
  const ref = "agent-asset://self/handmade/工作稿";
  await fs.writeFile(file, "not an image");
  expect(await run("collect_asset", { source, name: "工作稿" })).toMatchObject({
    error: { code: "INVALID_IMAGE" },
  });
  await fs.writeFile(file, pixel);
  expect(await run("collect_asset", { source, name: "工作稿" })).toMatchObject({
    result: { status: "created", ref },
  });
  await fs.unlink(file);
  const saved = (await owner.agents.get(target.id))!;
  const entry = resolveAgentAssetRef(ref, saved)!;
  expect(entry.collectionSource).toBe("workspace");
  expect(
    await fs.readFile(
      path.join(root, "agent-manager/agents", saved.id, entry.path)
    )
  ).toEqual(pixel);
  expect(
    await run("collect_asset", { source: "foreign", name: "聊天附件" })
  ).toMatchObject({ result: { status: "existing", ref } });
});

it("reuses one private copy across a simultaneous edit and returns a live ref even at quota", async () => {
  const copy = race({ description: "同时编辑的人设" });
  const ref = "agent-asset://self/handmade/雨夜.v2";
  const { shortId } = (await owner.agents.get(target.id))!;
  expect(await run("collect_asset", request)).toMatchObject({
    status: "completed",
    result: {
      status: "created",
      ref,
      library: { name: "咕咕", shortId },
    },
  });
  expect(
    await run("collect_asset", { ...request, name: "别名" })
  ).toMatchObject({ result: { status: "existing", ref } });
  expect(
    await run("collect_asset", { ...request, asset_id: "other" })
  ).toMatchObject({
    error: {
      code: "ASSET_NAME_CONFLICT",
      message: expect.stringContaining("雨夜.v2_2"),
    },
  });
  expect(
    await run("collect_asset", { ...request, asset_id: "other", name: "新图" })
  ).toMatchObject({ error: { code: "ASSET_COUNT_LIMIT" } });
  expect(copy).toHaveBeenCalledTimes(1);
  const agent = (await owner.agents.get(target.id))!;
  expect(agent).toMatchObject({
    repositoryRevision: 3,
    description: "同时编辑的人设",
  });
  const added = resolveAgentAssetRef(ref, agent)!;
  expect(added).toMatchObject({
    entryId: expect.any(String),
    collectionSource: "chat",
    sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    collectedAt: expect.any(Number),
  });
  expect(
    await fs.readFile(
      path.join(root, "agent-manager/agents", agent.id, added.path)
    )
  ).toEqual(pixel);
  readImage.mockClear();
  expect(
    await run("query_assets", { name: "雨夜", description: "下雨" })
  ).toMatchObject({
    result: { collectionGroup: "handmade", items: [{ ref }] },
  });
  expect(
    await run("query_assets", {
      group: "self/handmade",
      name: "雨夜",
      description: "下雨",
    })
  ).toMatchObject({
    result: {
      items: [{ ref, type: "image", description: "适合下雨" }],
      usage: {
        usedCount: 1,
        usedBytes: pixel.length,
        remainingBytes: 0,
        remainingCount: 0,
      },
    },
  });
  expect(readImage).not.toHaveBeenCalled();
});

it("queries a selected short code using only the current grants and returns usable refs", async () => {
  const asset = (id: string, group?: string) => ({
    id,
    group,
    type: "image" as const,
    path: `assets/${id}.png`,
    filename: `${id}.png`,
  });
  const source = sanitizeImportedAgent({
    ...(await owner.agents.get(target.id))!,
    id: "source",
    assets: [
      asset("开心", "portrait"),
      asset("疑问", "portrait"),
      asset("隐藏", "handmade"),
      asset("旧图"),
    ],
  });
  await owner.agents.save({
    agent: source,
    expectedRevision: null,
    operationId: crypto.randomUUID(),
  });
  await edit({
    assets: [asset("开心", "portrait")],
    assetLibraries: [{ agentId: source.id, groupIds: ["portrait"] }],
  });

  const viewer = (await owner.agents.get(target.id))!;
  const savedSource = (await owner.agents.get(source.id))!;
  const shortId = savedSource.shortId!;
  const library = { namespace: shortId, shortId, name: "咕咕" };
  expect(await run("query_assets", {})).toMatchObject({
    result: {
      library: { namespace: "self", shortId: viewer.shortId, name: "咕咕" },
      libraries: [library],
      items: [{ ref: "agent-asset://self/portrait/开心" }],
    },
  });
  const ref = `agent-asset://${shortId}/portrait/开心`;
  expect(
    await run("query_assets", { library: shortId, limit: 1 })
  ).toMatchObject({
    result: {
      library,
      groups: ["portrait"],
      total: 2,
      next_offset: 1,
      items: [{ ref }],
    },
  });
  expect(resolveOwnedAssetRef(ref, viewer, [savedSource])?.owner.id).toBe(
    source.id
  );
  expect(
    await run("query_assets", { library: shortId, group: "handmade" })
  ).toMatchObject({
    result: { items: [], total: 0 },
  });
  await edit({ assetLibraries: [{ agentId: source.id }] });
  expect(
    await run("query_assets", { library: shortId, name: "隐藏" })
  ).toMatchObject({
    result: {
      items: [{ ref: `agent-asset://${shortId}/handmade/隐藏` }],
      total: 1,
    },
  });
  expect(
    await run("query_assets", { library: shortId, group: "default" })
  ).toMatchObject({
    result: { items: [{ ref: `agent-asset://${shortId}/default/旧图` }] },
  });
  await edit({ assetLibraries: [{ agentId: source.id, groupIds: [] }] });
  expect(await run("query_assets", { library: shortId })).toMatchObject({
    error: { code: "ASSET_LIBRARY_UNAVAILABLE" },
  });
  expect(await run("query_assets", {})).toMatchObject({
    result: { libraries: [] },
  });
  await edit({
    assetGroups: [
      ...viewer.assetGroups!,
      { id: "self/portrait", displayName: "旧分组" },
    ],
    assets: [...viewer.assets!, asset("旧立绘", "self/portrait")],
  });
  expect(await run("query_assets", { group: "self/portrait" })).toMatchObject({
    result: { items: [{ ref: "agent-asset://self/self%2Fportrait/旧立绘" }] },
  });
});

it.each([
  [{ assetGroups: [] }, "ASSET_COLLECTION_DENIED"],
  [
    { assetCollection: { enabled: false, group: "handmade" } },
    "ASSET_COLLECTION_DENIED",
  ],
  [
    {
      assetCollection: {
        enabled: true,
        group: "handmade",
        maxBytes: pixel.length - 1,
      },
    },
    "ASSET_BYTES_LIMIT",
  ],
] satisfies [Partial<ChatAgent>, string][])(
  "rechecks a concurrent policy change after publication: %s",
  async (changes, code) => {
    race(changes);
    const task = await run("collect_asset", request);
    expect(task).toMatchObject({ status: "failed", error: { code } });
    expect(task.result).toBeUndefined();
    expect((await owner.agents.get(target.id))!.assets ?? []).toHaveLength(0);
  }
);

it("retains the private copy for manual recovery if the selected group disappears", async () => {
  race({ assetGroups: [] });
  const task = await client.submit(
    command("collect", {
      agentId: target.id,
      assetId: "foreign",
      group: "portrait",
      name: "立绘",
    })
  );
  const done = await client.waitForTask(task.id);
  expect(done).toMatchObject({
    status: "failed",
    error: { code: "AGENT_ASSET_SAVED" },
    result: {
      directory: expect.stringMatching(/^assets\/import-/),
      asset: { id: "立绘", collectionSource: "manual" },
    },
  });
  const { asset } = done.result as { asset: { path: string } };
  expect(
    await fs.readFile(
      path.join(root, "agent-manager/agents", target.id, asset.path)
    )
  ).toEqual(pixel);
});

it("lets the user file an old attachment and recognizes the bytes of legacy entries before checking names", async () => {
  await edit({ assetCollection: { enabled: false, group: "handmade" } });
  const add = async (assetId: string, name: string) => {
    const task = await client.submit(
      command("collect", {
        agentId: target.id,
        assetId,
        group: "default",
        name,
      })
    );
    return client.waitForTask(task.id);
  };
  expect(await add("foreign", "旧图")).toMatchObject({
    result: { status: "created", ref: "agent-asset://self/default/旧图" },
  });
  const agent = (await owner.agents.get(target.id))!;
  expect(agent.assets![0].collectionSource).toBe("manual");
  agent.assets![0].collectionSource = "generated";
  delete agent.assets![0].sha256;
  delete agent.assets![0].size;
  await edit({ assets: agent.assets });
  await add("other", "新图");
  expect(await add("foreign", "新图")).toMatchObject({
    result: { status: "existing", ref: "agent-asset://self/default/旧图" },
  });
  expect(
    (await owner.agents.get(target.id))!.assets?.[0].collectionSource
  ).toBe("generated");
  expect(await run("query_assets", { limit: 1 })).toMatchObject({
    result: { total: 2, next_offset: 1, items: [{ name: "旧图" }] },
  });
  expect(await run("query_assets", { limit: 1, offset: 1 })).toMatchObject({
    result: { total: 2, next_offset: null, items: [{ name: "新图" }] },
  });
});
