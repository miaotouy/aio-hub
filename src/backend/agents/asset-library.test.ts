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
import {
  type batchReceipt,
  imageLibraryDirectory,
  PUBLIC_LIBRARY,
} from "../../shared/agents/library";
import type { ChatAgent } from "../../shared/agents/types";
import { AGENT_ASSET_TOOL } from "../../shared/runtime/agent-assets";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import type { ToolArguments, ToolRuntimeRpc } from "../../shared/runtime/tools";
import { openWorkspaceDirectory } from "../../background-runtime/host/tool-work-directory";
import { createNativeToolPlan } from "../chat/execution/native-tools";
import { BackendServices } from "../services";
import { sanitizeImportedAgent } from "./import-config";
import { AgentPrivateAssets } from "./private-assets";

const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const otherPixel = Buffer.concat([pixel, Buffer.from([1])]);
type ReplacementReceipt = { trash: ReturnType<typeof batchReceipt> };
const image = (bytes: Buffer) => ({
  type: "image" as const,
  b64: `data:image/png;base64,${bytes.toString("base64")}`,
});
const readImage = vi.fn(async (id: string) =>
  image(id === "other" ? otherPixel : pixel)
);
let root: string, owner: BackendServices;
const trash = vi.fn((file: string) => fs.unlink(file));
const privateFile = (file: string) =>
  path.join(root, "agent-manager/agents", target.id, file);
const originalRef = "agent-asset://self/handmade/雨夜.v2";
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
async function run(
  method: string,
  args: ToolArguments,
  observer?: Parameters<typeof client.waitForTask>[1]
) {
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
  return client.waitForTask(task.id, observer);
}
async function edit(changes: Partial<ChatAgent>) {
  const agent = (await owner.agents.get(target.id))!;
  await owner.agents.save({
    agent: { ...agent, ...changes },
    expectedRevision: agent.repositoryRevision!,
    operationId: crypto.randomUUID(),
  });
}
async function enableAllLibraries() {
  const saved = (await owner.agents.get(target.id))!;
  await edit({
    toolCallConfig: {
      ...saved.toolCallConfig!,
      toolSettings: { "agent-assets": { allLibraries: true } },
    },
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
  trash.mockClear();
  owner = new BackendServices({
    root,
    agentAssetPorts: { trashItem: trash, inspectMedia: vi.fn() },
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

it("restores one of two items after receipt eviction and a restart", async () => {
  await run("collect_asset", request);
  await run("collect_asset", { source: "other", name: "另一张" });
  const assets = (await owner.agents.get(target.id))!.assets!;
  const removed = await run("delete_assets", {
    refs: [originalRef, "agent-asset://self/default/另一张"],
  });
  expect(removed).toMatchObject({ result: { trash: { count: 2 } } });
  const [batch] = await owner.agents.trashBatches(target.id);
  for (let i = 0; i < 65; i++) await edit({ description: "描述" + i });
  await owner.shutdown();
  owner = new BackendServices({
    root,
    agentAssetPorts: { trashItem: trash, inspectMedia: vi.fn() },
  });
  await client.list();
  const [one] = batch.items;
  expect(
    await run("restore_assets", { batch_id: batch.id, item_ids: [one.id] })
  ).toMatchObject({ result: { count: 1, remaining: 1 } });
  expect((await owner.agents.get(target.id))!.assets).toEqual([assets[0]]);
  expect(await run("restore_assets", { batch_id: batch.id })).toMatchObject({
    result: { count: 1, remaining: 0 },
  });
  expect((await owner.agents.get(target.id))!.assets).toEqual(assets);
}, 30000);
it("collects two winter outfits into the speaking role and user, then restores the original library", async () => {
  await enableAllLibraries();
  const { createDefaultUserProfileConfig } =
    await import("../../shared/user-profiles/types");
  await owner.userProfiles.save({
    profile: {
      ...createDefaultUserProfileConfig(),
      id: "p1",
      name: "小米",
      createdAt: new Date().toISOString(),
    },
    expectedRevision: null,
    operationId: crypto.randomUUID(),
  });
  await edit({ userProfileId: "p1" });
  const query = await run("query_assets", {});
  const library = (query.result as { user_library: { shortId: string } })
    .user_library.shortId;
  const dress = { group: "冬装", name: "常服" };
  const ref = "aio-asset://" + library + "/冬装/常服";
  expect(
    await run("collect_asset", { ...dress, source: "second" })
  ).toMatchObject({
    result: { status: "created", ref: "aio-asset:/冬装/常服" },
  });
  expect(
    await run("collect_asset", { ...dress, source: "other", library })
  ).toMatchObject({ result: { status: "created", ref } });
  expect(
    await run("collect_asset", { ...dress, source: "other", library })
  ).toMatchObject({ result: { status: "existing", ref } });
  const [old] = (await owner.imageLibraries.get("profile:p1"))!.assets!;
  expect(await run("delete_assets", { ref })).toMatchObject({
    result: { trash: { count: 1 } },
  });
  expect((await owner.imageLibraries.get("profile:p1"))!.assets).toEqual([]);
  const [batch] = await owner.imageLibraries.batches("profile:p1");
  await edit({ userProfileId: undefined });
  expect(await run("restore_assets", { batch_id: batch.id })).toMatchObject({
    result: { count: 1 },
  });
  expect((await owner.imageLibraries.get("profile:p1"))!.assets).toEqual([old]);
  expect((await owner.agents.get(target.id))!.assets![0].size).toEqual(
    pixel.length
  );
});
it("numbers colliding avatar uploads after deduplication while preserving ordinary name conflicts", async () => {
  const library = owner.imageLibraries;
  const add = (bytes: Buffer, renameOnConflict = true) =>
    library.edit(
      "public:",
      { action: "add", group: "头像", name: "avatar.png", renameOnConflict },
      "我",
      bytes,
      false,
      true
    );
  expect((await add(pixel)).entry?.id).toBe("avatar.png");
  await expect(add(otherPixel, false)).rejects.toThrow("avatar.png");
  const second = await add(otherPixel);
  expect(second.entry?.id).toBe("avatar (2).png");
  expect(await add(otherPixel)).toMatchObject({
    status: "existing",
    ref: second.ref,
  });
});

it("keeps a legacy portrait bound through a replacement and restores it without undoing a later rename", async () => {
  const { createDefaultUserProfileConfig } =
    await import("../../shared/user-profiles/types");
  const group = "profile:legacy";
  const dir = path.join(root, "llm-chat", "materials", "profile-legacy");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "旧立绘.png"), pixel);
  await owner.userProfiles.save({
    profile: {
      ...createDefaultUserProfileConfig(),
      id: "legacy",
      name: "旧档案",
      portraitAsset: "旧立绘.png",
      createdAt: new Date().toISOString(),
    },
    operationId: crypto.randomUUID(),
    expectedRevision: null,
  });
  const library = owner.imageLibraries;
  const catalog = await client.query<ChatAgent>(
    AGENT_ASSET_TOOL,
    "image_library",
    { id: group }
  );
  const [original] = catalog.assets!;
  expect(original.legacyFilename).toBe("旧立绘.png");
  expect(await client.query(AGENT_ASSET_TOOL, "library_list", {})).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: group }),
      expect.objectContaining({ id: target.id }),
    ])
  );
  const entryIds = [original.entryId!];
  await library.edit(group, { action: "update", entryIds }, "我", otherPixel);
  const [replacement] = (await library.get(group))!.assets!;
  expect(replacement.legacyFilename).toBe("旧立绘.png");
  expect(replacement.path).not.toEqual(original.path);
  await expect(
    library.edit(group, { action: "delete", entryIds }, "我")
  ).rejects.toThrow("默认立绘");
  await library.edit(
    group,
    { action: "update", entryIds, name: "冬装", description: "保留描述" },
    "我"
  );
  const [batch] = await library.batches(group);
  expect(await library.process(batch, {}, crypto.randomUUID())).toMatchObject({
    count: 1,
  });
  expect((await library.get(group))!.assets).toMatchObject([
    {
      entryId: original.entryId,
      path: original.path,
      id: "冬装",
      description: "保留描述",
    },
  ]);
  const [undo] = await library.batches(group);
  await library.process(undo, {}, crypto.randomUUID(), true);
  expect(await fs.readdir(dir)).toEqual(["旧立绘.png"]);
});
it("can edit a newly discovered image using the catalog revision returned with it", async () => {
  const library = owner.imageLibraries;
  const dir = path.join(root, imageLibraryDirectory(PUBLIC_LIBRARY));
  await fs.mkdir(dir, { recursive: true });
  await library.edit(
    PUBLIC_LIBRARY,
    { action: "createGroup", group: "emotes" },
    "我"
  );
  await fs.writeFile(path.join(dir, "new.png"), pixel);
  const catalog = await client.query<ChatAgent>(
    AGENT_ASSET_TOOL,
    "image_library",
    { id: PUBLIC_LIBRARY }
  );
  const [image] = catalog.assets!;
  expect(image.filename).toBe("new.png");
  await expect(
    library.edit(
      PUBLIC_LIBRARY,
      { action: "move", entryIds: [image.entryId!], group: "emotes" },
      "我",
      undefined,
      false,
      false,
      catalog.repositoryRevision
    )
  ).resolves.toMatchObject({ status: "updated" });
  expect((await library.get(PUBLIC_LIBRARY))?.assets).toMatchObject([
    { entryId: image.entryId, group: "emotes" },
  ]);
});

it("requires a readable source, an existing group and the narrow method", async () => {
  await expect(
    client.submitAgent({
      ...command("collect", { agentId: "other" }),
      agent: target,
    })
  ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
  for (const [args, code] of [
    [{ asset_id: "hidden" }, "REFERENCE_NOT_IN_CONTEXT"],
    [{ group: "missing" }, "INVALID_ARGUMENTS"],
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

it("creates a group, discovers it while empty and collects into it without overwriting an existing group", async () => {
  const group = "夜猫子";
  const details = {
    group,
    name: "夜猫子表情",
    icon: "🦉",
    description: "熬夜时用",
  };
  expect(await run("create_asset_group", details)).toMatchObject({
    result: { status: "created", group },
  });
  expect(await run("query_assets", {})).toMatchObject({
    result: {
      groups: expect.arrayContaining([group, "default", "portrait"]),
      group_details: expect.arrayContaining([
        { id: group, name: details.name, description: details.description },
      ]),
      total: 0,
    },
  });
  expect(await run("query_assets", { group: details.name })).toMatchObject({
    result: {
      items: [],
      groups: expect.arrayContaining([group]),
      group_details: expect.arrayContaining([
        expect.objectContaining({ id: group, name: details.name }),
      ]),
    },
  });
  expect(
    await run("create_asset_group", { group, name: "改名" })
  ).toMatchObject({
    result: { status: "existing", group, name: details.name },
  });
  const ref = `agent-asset://self/${group}/雨夜.v2`;
  expect(await run("collect_asset", { ...request, group })).toMatchObject({
    result: { status: "created", ref },
  });
  expect(await run("query_assets", { group })).toMatchObject({
    result: { items: [{ ref }] },
  });
  const saved = (await owner.agents.get(target.id))!;
  expect(saved.assetGroups?.filter((g) => g.id === group)).toMatchObject([
    {
      id: group,
      displayName: details.name,
      icon: details.icon,
      description: details.description,
    },
  ]);
});

it("keeps simultaneous edits when creating a group and uses the asset manager's reserved IDs", async () => {
  for (const group of ["default", "all", "other/portraits"]) {
    expect(await run("create_asset_group", { group })).toMatchObject({
      error: { code: "INVALID_ARGUMENTS" },
    });
  }
  const save = owner.agents.save.bind(owner.agents);
  vi.spyOn(owner.agents, "save").mockImplementationOnce(async (command) => {
    await edit({ assetGroups: [{ id: "other", displayName: "其他" }] });
    return save(command);
  });
  expect(await run("create_asset_group", { group: "stickers" })).toMatchObject({
    result: { status: "created" },
  });
  expect((await owner.agents.get(target.id))!.assetGroups).toMatchObject([
    { id: "other", displayName: "其他" },
    { id: "stickers", displayName: "stickers" },
  ]);
});

it("files chat attachments in default or an existing group regardless of legacy collection settings", async () => {
  const legacy = {
    assetCollection: {
      enabled: false,
      group: "handmade",
      maxCount: 0,
      maxBytes: 1,
    },
  };
  await edit({ ...legacy, name: "咕咕" });
  expect(
    await run("collect_asset", { source: "foreign", name: "附件" })
  ).toMatchObject({
    status: "completed",
    result: { status: "created", ref: "agent-asset://self/default/附件" },
  });
  const agent = (await owner.agents.get(target.id))!;
  expect(agent.assets?.[0].collectionSource).toBe("chat");
  expect(await fs.readFile(privateFile(agent.assets![0].path))).toEqual(pixel);
  expect(
    await run("collect_asset", {
      ...request,
      asset_id: "other",
      group: "portrait",
    })
  ).toMatchObject({
    result: { status: "created", ref: "agent-asset://self/portrait/雨夜.v2" },
  });
});

it("collects an encoded workspace ref into an independent copy and deduplicates a later chat attachment", async () => {
  const dir = await openWorkspaceDirectory(root, "visible");
  const file = path.join(dir, "工作稿 v1.png");
  const source = "workspace:工作稿%20v1.png";
  const ref = "agent-asset://self/default/工作稿";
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

it("reuses one private copy across a simultaneous edit and checks duplicate content and names across groups", async () => {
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
    await run("collect_asset", { ...request, group: "portrait", name: "别名" })
  ).toMatchObject({ result: { status: "existing", ref } });
  expect(
    await run("collect_asset", {
      ...request,
      group: "portrait",
      asset_id: "other",
    })
  ).toMatchObject({
    error: {
      code: "ASSET_NAME_CONFLICT",
      message: expect.stringContaining("雨夜.v2_2"),
    },
  });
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
    await run("query_assets", {
      library: shortId!,
      name: "雨夜",
      description: "晴天",
    })
  ).toMatchObject({ result: { items: [], total: 0 } });
  expect(
    await run("query_assets", {
      group: "self/handmade",
      name: "雨夜",
      description: "下雨",
    })
  ).toMatchObject({
    result: {
      items: [{ ref, type: "image", description: "适合下雨" }],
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
  const page = await run("query_assets", { library: shortId, limit: 1 });
  expect(page).toMatchObject({
    result: {
      library,
      groups: ["portrait"],
      total: 2,
      next_offset: 1,
      items: [{ ref }],
    },
  });
  expect(
    await run("query_assets", {
      library: shortId,
      names: ["开心", "疑", "隐藏"],
    })
  ).toMatchObject({
    result: { total: 1, items: [{ ref }] },
  });
  const { items } = page.result as { items: { ref: string }[] };
  expect(
    resolveOwnedAssetRef(items[0].ref, viewer, [savedSource])
  ).toMatchObject({
    owner: { id: source.id },
    asset: { entryId: savedSource.assets![0].entryId },
  });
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

it("rechecks the chosen group after a concurrent deletion instead of silently filing elsewhere", async () => {
  race({ assetGroups: [] });
  const task = await run("collect_asset", request);
  expect(task).toMatchObject({
    status: "failed",
    error: { code: "INVALID_ARGUMENTS" },
  });
  expect(task.result).toBeUndefined();
  expect((await owner.agents.get(target.id))!.assets ?? []).toHaveLength(0);
  expect(trash).toHaveBeenCalledTimes(1);
  await expect(fs.stat(trash.mock.calls[0][0])).rejects.toMatchObject({
    code: "ENOENT",
  });
});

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
  const page = await run("query_assets", { limit: 1 });
  expect(page).toMatchObject({
    result: { total: 2, next_offset: 1, items: [{ name: "旧图" }] },
  });
  const { next_offset } = page.result as { next_offset: number };
  expect(
    await run("query_assets", { limit: 1, offset: next_offset })
  ).toMatchObject({
    result: { total: 2, next_offset: null, items: [{ name: "新图" }] },
  });
});

it("replaces the bytes behind a ref and its historical binding, then lets the source be deleted", async () => {
  await run("collect_asset", request);
  await run("collect_asset", { source: "other", name: "修复版" });
  const agent = (await owner.agents.get(target.id))!;
  const old = agent.assets![0];
  const thumbnailPath = "assets/.thumbnails/old.jpg";
  await fs.mkdir(path.dirname(privateFile(thumbnailPath)), { recursive: true });
  await fs.writeFile(privateFile(thumbnailPath), pixel);
  await edit({
    assets: [{ ...old, thumbnailPath, usage: "background" }, agent.assets![1]],
  });
  const source = "agent-asset://self/default/修复版";
  expect(await run("update_asset", { ref: originalRef, source })).toMatchObject(
    {
      status: "completed",
      result: { status: "updated", ref: originalRef },
    }
  );
  expect(await run("delete_assets", { ref: source })).toMatchObject({
    result: { count: 1 },
  });
  const saved = (await owner.agents.get(target.id))!;
  const updated = resolveAgentAssetRef(originalRef, saved)!;
  expect(updated).toMatchObject({
    entryId: old.entryId,
    description: request.description,
    usage: "background",
    sha256: agent.assets![1].sha256,
  });
  expect(updated.thumbnailPath).toBeUndefined();
  expect(await fs.readFile(privateFile(updated.path))).toEqual(otherPixel);
  const before = (await owner.agents.trashBatches(target.id)).find(
    (b) => b.items[0].kind === "replace"
  )!;
  await run("update_asset", {
    ref: originalRef,
    description: "后来补充的描述",
    group: "portrait",
  });
  expect(await run("restore_assets", { batch_id: before.id })).toMatchObject({
    result: { count: 1 },
  });
  const restored = (await owner.agents.get(target.id))!.assets![0];
  expect(restored).toMatchObject({
    entryId: old.entryId,
    path: old.path,
    thumbnailPath,
    description: "后来补充的描述",
    group: "portrait",
  });
  expect(await fs.readFile(privateFile(restored.path))).toEqual(pixel);
  expect(
    (await owner.agents.trashBatches(target.id)).some(
      (b) => b.items[0].asset?.path === updated.path
    )
  ).toBe(true);
});

it("edits metadata, moves a handle and removes the group without dropping the entry", async () => {
  await run("collect_asset", request);
  const original = (await owner.agents.get(target.id))!.assets![0];
  const group = "portrait";
  const ref = "agent-asset://self/portrait/新%2F立绘";
  expect(
    await run("update_asset_group", {
      group,
      name: "人物",
      description: "定稿",
      icon: "🎨",
    })
  ).toMatchObject({ result: { group, name: "人物" } });
  expect(
    await run("update_asset", {
      ref: originalRef,
      group,
      name: "新/立绘",
      description: "",
    })
  ).toMatchObject({ result: { ref } });
  const moved = (await owner.agents.get(target.id))!;
  expect(moved.assetGroups?.find((g) => g.id === group)).toMatchObject({
    id: group,
    displayName: "人物",
    description: "定稿",
    icon: "🎨",
  });
  expect(resolveAgentAssetRef(ref, moved)).toMatchObject({
    entryId: original.entryId,
    path: original.path,
    description: "",
  });
  expect(await run("delete_asset_group", { group })).toMatchObject({
    result: { moved: 1 },
  });
  const saved = (await owner.agents.get(target.id))!;
  expect(saved.assetGroups?.map((g) => g.id)).toEqual(["handmade"]);
  expect(
    resolveAgentAssetRef("agent-asset://self/default/新%2F立绘", saved)
  ).toMatchObject({ group: "default", entryId: original.entryId });
  expect(trash).not.toHaveBeenCalled();
});

it("rejects fuzzy or shared targets for the entire batch and recycles only unreferenced files", async () => {
  await run("collect_asset", request);
  await run("collect_asset", { source: "other", name: "临时底片" });
  const agent = (await owner.agents.get(target.id))!;
  const [avatar, temp] = agent.assets!;
  const external = sanitizeImportedAgent({
    ...agent,
    id: "shared",
    assets: [avatar],
  });
  await owner.agents.save({
    agent: external,
    expectedRevision: null,
    operationId: crypto.randomUUID(),
  });
  const shared = (await owner.agents.get(external.id))!;
  await edit({
    assetLibraries: [{ agentId: shared.id }],
    avatarHistory: [
      `appdata://agent-manager/agents/${target.id}/${avatar.path}?v=2`,
    ],
  });
  const foreign = originalRef.replace("/self/", `/${shared.shortId}/`);
  for (const ref of [
    foreign,
    originalRef + ".png",
    originalRef.replace("handmade", "portrait"),
  ]) {
    expect(
      await run("delete_assets", { refs: [originalRef, ref] })
    ).toMatchObject({ status: "failed" });
  }
  expect(
    await run("update_asset", { ref: foreign, name: "覆盖" })
  ).toMatchObject({ status: "failed" });
  expect(
    await run("delete_asset_group", {
      group: "handmade",
      library: shared.shortId!,
    })
  ).toMatchObject({ status: "failed" });
  expect(
    await run("update_asset", { ref: originalRef, name: temp.id })
  ).toMatchObject({ error: { code: "ASSET_NAME_CONFLICT" } });
  expect(trash).not.toHaveBeenCalled();
  const refs = [
    originalRef,
    originalRef,
    "agent-asset://self/default/临时底片",
  ];
  expect(await run("delete_assets", { refs })).toMatchObject({
    result: { count: 2 },
  });
  expect((await owner.agents.get(target.id))!.assets).toEqual([]);
  expect((await owner.agents.get(shared.id))!.assets).toEqual(shared.assets);
  const [batch] = await owner.agents.trashBatches(target.id);
  expect(await fs.readFile(privateFile(temp.path))).toEqual(otherPixel);
  await owner.imageLibraries.process(batch, {}, crypto.randomUUID(), true);
  expect(trash.mock.calls).toEqual([[privateFile(temp.path)]]);
  expect(await fs.readFile(privateFile(avatar.path))).toEqual(pixel);
});

it("checks replacement media access and keeps the original after a conflicting save", async () => {
  await run("collect_asset", request);
  const old = (await owner.agents.get(target.id))!.assets![0];
  readImage.mockClear();
  expect(
    await run("update_asset", { ref: originalRef, source: "hidden" })
  ).toMatchObject({ error: { code: "REFERENCE_NOT_IN_CONTEXT" } });
  expect(readImage).not.toHaveBeenCalled();
  race({ assets: [{ ...old, description: "同时编辑" }] });
  expect(
    await run("update_asset", { ref: originalRef, source: "other" })
  ).toMatchObject({ error: { code: "AGENT_REVISION_CONFLICT" } });
  expect((await owner.agents.get(target.id))!.assets).toEqual([
    { ...old, description: "同时编辑" },
  ]);
  expect(await fs.readFile(privateFile(old.path))).toEqual(pixel);
  expect(trash).toHaveBeenCalledTimes(1);
  const dir = await openWorkspaceDirectory(root, "visible");
  await fs.writeFile(
    path.join(dir, "替换.png"),
    Buffer.concat([pixel, Buffer.from([2])])
  );
  trash.mockRejectedValueOnce(Error("trash offline"));
  expect(
    await run("update_asset", {
      ref: originalRef,
      source: "workspace:替换.png",
    })
  ).toMatchObject({
    status: "completed",
    result: { ref: originalRef, trash: { count: 1 } },
  });
  const [failed] = await owner.agents.trashBatches(target.id);
  expect(
    await owner.imageLibraries.process(failed, {}, crypto.randomUUID(), true)
  ).toMatchObject({ count: 0, remaining: 1 });
  expect(
    await owner.imageLibraries.process(failed, {}, crypto.randomUUID(), true)
  ).toMatchObject({ count: 1, remaining: 0 });
  expect((await owner.agents.get(target.id))!.assets![0]).toMatchObject({
    entryId: old.entryId,
    size: pixel.length + 1,
    collectionSource: "workspace",
  });
});

it("keeps relative preset attachments in sync and asks before removing them, leaving fixed bindings intact", async () => {
  await run("collect_asset", request);
  const asset = (await owner.agents.get(target.id))!.assets![0];
  const fixed = {
    assetId: asset.id,
    binding: { agentId: target.id, entryId: asset.entryId! },
  };
  await edit({
    presetMessages: [
      {
        id: "m",
        role: "system",
        content: [],
        parentId: null,
        childrenIds: [],
        status: "complete",
        timestamp: "2026-01-01",
        presetAttachments: [{ assetId: asset.id }, fixed],
      },
    ],
  });
  const name = "初雨";
  const ref = "agent-asset://self/handmade/初雨";
  expect(await run("update_asset", { ref: originalRef, name })).toMatchObject({
    result: { ref },
  });
  const attachments = async () =>
    (await owner.agents.get(target.id))!.presetMessages![0].presetAttachments;
  expect(await attachments()).toEqual([{ assetId: name }, fixed]);
  const deny = vi.fn(async () => "deny" as const);
  const denied = await run("delete_assets", { ref }, { onApproval: deny });
  expect(deny).toHaveBeenCalledOnce();
  expect(denied.status).toBe("failed");
  expect((await owner.agents.get(target.id))!.assets).toMatchObject([
    { entryId: asset.entryId, id: name },
  ]);
  expect(await attachments()).toEqual([{ assetId: name }, fixed]);
  expect(trash).not.toHaveBeenCalled();
  expect(
    await run("delete_assets", { ref }, { onApproval: async () => "approve" })
  ).toMatchObject({ result: { count: 1 } });
  expect(await attachments()).toEqual([fixed]);
  const [batch] = await owner.agents.trashBatches(target.id);
  expect(await run("restore_assets", { batch_id: batch.id })).toMatchObject({
    result: { count: 1, errors: [] },
  });
  expect(await attachments()).toEqual([{ assetId: name }, fixed]);
});

it("edits two pages of saved query results in one revision, preserving identities and group instructions", async () => {
  const saved = (await owner.agents.get(target.id))!;
  const assets = Array.from({ length: 111 }, (_, i) => ({
    id: "衣柜" + String(i).padStart(3, "0"),
    group: "handmade",
    type: "image" as const,
    path: `assets/${i}.png`,
    filename: `${i}.png`,
  }));
  await edit({
    assets,
    assetGroups: saved.assetGroups!.map((group) =>
      group.id === "handmade"
        ? { ...group, description: "搜衣柜000找常服" }
        : group
    ),
    toolCallConfig: {
      ...saved.toolCallConfig!,
      defaultToolEnabled: true,
      approveAll: true,
      toolToggles: {
        ...saved.toolCallConfig!.toolToggles,
        "aio-file-operator": true,
      },
    },
  });
  const dir = await openWorkspaceDirectory(root, "visible");
  const items: ToolArguments[] = [];
  for (const offset of [0, 100]) {
    const page = await run("query_assets", {
      offset,
      limit: 100,
      saveResult: true,
    });
    expect(page.status, JSON.stringify(page.error)).toBe("completed");
    const { relativePath } = page.result as { relativePath: string };
    const rows = JSON.parse(
      await fs.readFile(path.join(dir, relativePath), "utf8")
    ).items;
    for (const { ref, name } of rows)
      items.push({ ref, description: name + " 常服" });
  }
  expect(items).toHaveLength(111);
  await fs.writeFile(
    path.join(dir, "资产描述优化.json"),
    JSON.stringify({ items })
  );
  const before = (await owner.agents.get(target.id))!;
  expect(
    await run("update_asset", { sourceFile: "workspace:资产描述优化.json" })
  ).toMatchObject({
    result: { status: "updated", count: 111 },
  });
  const after = (await owner.agents.get(target.id))!;
  expect(after.repositoryRevision).toBe(before.repositoryRevision! + 1);
  expect(after.assets).toEqual(
    before.assets!.map((a) => ({ ...a, description: a.id + " 常服" }))
  );
  expect(await run("query_assets", { name: "衣柜000" })).toMatchObject({
    result: {
      group_details: expect.arrayContaining([
        { id: "handmade", name: "自制", description: "搜衣柜000找常服" },
      ]),
      items: [{ name: "衣柜000", description: "衣柜000 常服" }],
    },
  });
}, 15000);

it("uses original refs for swaps and moves and rejects invalid batches without partial edits", async () => {
  const other = "agent-asset://self/default/晴天";
  await run("collect_asset", {
    items: [request, { source: "other", name: "晴天" }],
  });
  const first = { ref: originalRef, description: "", group: "portrait" };
  const before = (await owner.agents.get(target.id))!;
  const directory = await openWorkspaceDirectory(root, "visible");
  const manifest = JSON.stringify([first]);
  await fs.writeFile(path.join(directory, "both.json"), manifest);
  await fs.writeFile(path.join(directory, "..", "outside.json"), manifest);
  for (const args of [
    { items: [first, { ref: other, group: "missing" }] },
    {
      items: [
        first,
        { ref: "aio-asset:/handmade/雨夜.v2", description: "重复" },
      ],
    },
    { items: [first, { ref: other, name: request.name }] },
    { items: [first, { ref: other, description: 12 }] },
    { items: [first], ref: other },
    { items: [first], library: "other" },
    { items: [first], sourceFile: "workspace:both.json" },
    { sourceFile: "workspace:../outside.json" },
  ] as ToolArguments[]) {
    const result = await run("update_asset", args);
    expect(result.status, JSON.stringify(args)).toBe("failed");
  }
  expect(await owner.agents.get(target.id)).toEqual(before);
  const items = [
    { ...first, name: "晴天" },
    { ref: other, name: request.name },
  ];
  const moved = "agent-asset://self/portrait/晴天";
  expect(await run("update_asset", { items, library: "self" })).toMatchObject({
    result: {
      count: 2,
      items: [
        { previous_ref: originalRef, ref: moved },
        { previous_ref: other, ref: "agent-asset://self/default/雨夜.v2" },
      ],
    },
  });
  expect((await owner.agents.get(target.id))!.assets).toMatchObject([
    {
      entryId: before.assets![0].entryId,
      id: "晴天",
      group: "portrait",
      description: "",
    },
    { entryId: before.assets![1].entryId, id: request.name },
  ]);
});

it("collects a static workspace SVG and reports unreadable formats separately from files changing during reads", async () => {
  const dir = await openWorkspaceDirectory(root, "visible");
  const svg = Buffer.from(
    '\uFEFF<?xml version="1.0"?>\n<!-- 立绘 --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0 L10 10"/></svg>'
  );
  const file = path.join(dir, "moon.svg");
  await fs.writeFile(file, svg);
  await fs.writeFile(path.join(dir, "fake.svg"), "<html><svg/></html>");
  await fs.writeFile(path.join(dir, "broken.svg"), "<svg><path>");
  expect(
    await run("collect_asset", {
      source: "workspace:moon.svg",
      name: "静夜·月",
    })
  ).toMatchObject({
    result: { status: "created", ref: "agent-asset://self/default/静夜·月" },
  });
  const [asset] = (await owner.agents.get(target.id))!.assets!;
  expect(asset).toMatchObject({ mimeType: "image/svg+xml", size: svg.length });
  expect(await fs.readFile(privateFile(asset.path))).toEqual(svg);
  for (const name of ["fake.svg", "broken.svg"])
    expect(
      await run("collect_asset", { source: `workspace:${name}`, name })
    ).toMatchObject({ error: { code: "INVALID_IMAGE" } });
  const readFile = fs.readFile;
  vi.spyOn(fs, "readFile").mockImplementation((filename, options) =>
    filename === file
      ? Promise.resolve(svg.subarray(0, -6))
      : readFile(filename, options)
  );
  expect(
    await run("collect_asset", { source: "workspace:moon.svg", name: "读写中" })
  ).toMatchObject({ error: { code: "WORKSPACE_IMAGE_INCOMPLETE" } });
});

it("preflights each replacement, swaps original bytes in one revision, and restores the shared batch by item or as a whole", async () => {
  const secondRef = "agent-asset://self/default/晴天";
  await run("collect_asset", {
    items: [request, { source: "other", name: "晴天", description: "暖色" }],
  });
  const dir = await openWorkspaceDirectory(root, "visible");
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg"><circle r="8"/></svg>'
  );
  await fs.writeFile(path.join(dir, "moon.svg"), svg);
  await fs.writeFile(path.join(dir, "bad.svg"), "<svg><circle>");
  const before = (await owner.agents.get(target.id))!;
  const rows = [
    { ref: originalRef, source: "workspace:moon.svg" },
    { ref: secondRef, source: originalRef },
  ];
  for (const [source, code] of [
    ["workspace:bad.svg", "INVALID_IMAGE"],
    ["hidden", "REFERENCE_NOT_IN_CONTEXT"],
  ]) {
    expect(
      await run("update_asset", {
        items: [rows[0], { ...rows[1], source }],
      })
    ).toMatchObject({
      status: "failed",
      error: { code },
      result: {
        items: [
          { index: 1, ref: originalRef, status: "skipped" },
          { index: 2, ref: secondRef, status: "failed", code },
        ],
      },
    });
  }
  expect(await owner.agents.get(target.id)).toEqual(before);
  expect(await owner.agents.trashBatches(target.id)).toEqual([]);
  await fs.writeFile(
    path.join(dir, "换图.json"),
    JSON.stringify({ items: rows })
  );
  const updated = await run("update_asset", {
    sourceFile: "workspace:换图.json",
  });
  expect(updated).toMatchObject({
    result: {
      count: 2,
      items: [
        { ref: originalRef, status: "updated" },
        { ref: secondRef, status: "updated" },
      ],
      trash: { count: 2, items: [{ kind: "replace" }, { kind: "replace" }] },
    },
  });
  const after = (await owner.agents.get(target.id))!;
  const first = resolveAgentAssetRef(originalRef, after)!;
  const second = resolveAgentAssetRef(secondRef, after)!;
  expect(after.repositoryRevision).toBe(before.repositoryRevision! + 1);
  expect(first).toMatchObject({
    entryId: before.assets![0].entryId,
    description: request.description,
    mimeType: "image/svg+xml",
  });
  expect(second).toMatchObject({
    entryId: before.assets![1].entryId,
    description: "暖色",
  });
  expect(await fs.readFile(privateFile(first.path))).toEqual(svg);
  expect(await fs.readFile(privateFile(second.path))).toEqual(pixel);
  const { batch_id, items } = (updated.result as ReplacementReceipt).trash;
  const rain = items.find((item) => item.name === request.name)!;
  expect(
    await run("restore_assets", { batch_id, item_ids: [rain.item_id] })
  ).toMatchObject({ result: { count: 1, remaining: 1 } });
  const partial = (await owner.agents.get(target.id))!;
  const restored = resolveAgentAssetRef(originalRef, partial)!;
  expect(restored.path).toBe(before.assets![0].path);
  expect(await fs.readFile(privateFile(restored.path))).toEqual(pixel);
  expect(resolveAgentAssetRef(secondRef, partial)).toEqual(second);
  expect(await fs.readFile(privateFile(second.path))).toEqual(pixel);
  expect(await run("restore_assets", { batch_id })).toMatchObject({
    result: { count: 1, remaining: 0 },
  });
  const complete = (await owner.agents.get(target.id))!;
  expect(complete.assets).toEqual(before.assets);
  const originalFiles = complete.assets!.map((a) =>
    fs.readFile(privateFile(a.path))
  );
  expect(await Promise.all(originalFiles)).toEqual([pixel, otherPixel]);
});

it("checks each collection source, deduplicates within one batch and discards copies on revision conflict", async () => {
  const items = [
    { source: "second", name: "第一张" },
    { source: "other", name: "第二张" },
    { source: "foreign", name: "重复" },
  ];
  // Repeated collection is valid, so only the batch size can reject this list.
  expect(
    await run("collect_asset", { items: Array(257).fill(items[0]) })
  ).toMatchObject({ error: { code: "INVALID_ARGUMENTS" } });
  expect(
    await run("collect_asset", {
      items: [items[0], { source: "hidden", name: "禁止" }],
    })
  ).toMatchObject({
    error: { code: "REFERENCE_NOT_IN_CONTEXT" },
  });
  race({ description: "同时编辑" });
  expect(await run("collect_asset", { items })).toMatchObject({
    error: { code: "AGENT_REVISION_CONFLICT" },
  });
  const before = (await owner.agents.get(target.id))!;
  expect(before.assets ?? []).toHaveLength(0);
  expect(trash).toHaveBeenCalledTimes(2);
  const dir = await openWorkspaceDirectory(root, "visible");
  await fs.writeFile(path.join(dir, "收藏.json"), JSON.stringify(items));
  const ref = "agent-asset://self/default/第一张";
  expect(
    await run("collect_asset", { sourceFile: "workspace:收藏.json" })
  ).toMatchObject({
    result: {
      count: 3,
      items: [
        { status: "created", ref },
        { status: "created" },
        { status: "existing", ref },
      ],
    },
  });
  const after = (await owner.agents.get(target.id))!;
  expect(after.repositoryRevision).toBe(before.repositoryRevision! + 1);
  expect(after.assets).toHaveLength(2);
  expect(await fs.readFile(privateFile(after.assets![1].path))).toEqual(
    otherPixel
  );
});

it("rolls back public-library files on a later conflict and commits metadata in one library revision", async () => {
  await enableAllLibraries();
  const query = await run("query_assets", {});
  const library = (query.result as { public_library: { shortId: string } })
    .public_library.shortId;
  const first = { source: "second", name: "甲", group: "冬装" };
  expect(
    await run("collect_asset", {
      library,
      items: [first, { ...first, source: "other" }],
    })
  ).toMatchObject({ status: "failed" });
  expect((await owner.imageLibraries.get(PUBLIC_LIBRARY))!.assets).toEqual([]);
  const batch = await run("collect_asset", {
    library,
    items: [first, { ...first, source: "other", name: "乙" }, first],
  });
  const prefix = "aio-asset://" + library + "/";
  expect(batch).toMatchObject({
    result: {
      items: [
        { status: "created" },
        { status: "created" },
        { status: "existing" },
      ],
    },
  });
  const before = (await owner.imageLibraries.get(PUBLIC_LIBRARY))!;
  const [firstSaved, secondSaved] = (
    batch.result as { items: { ref: string }[] }
  ).items;
  const items: ToolArguments[] = [
    { ref: firstSaved.ref, description: "厚" },
    { ref: secondSaved.ref, group: "default" },
  ];
  expect(
    await run("update_asset", {
      items: [...items, { ref: originalRef, description: "越库" }],
    })
  ).toMatchObject({ status: "failed" });
  expect(await run("update_asset", { items, library: "self" })).toMatchObject({
    status: "failed",
  });
  expect(await run("update_asset", { items })).toMatchObject({
    result: {
      count: 2,
      items: [{ ref: prefix + "冬装/甲" }, { ref: prefix + "default/乙" }],
    },
  });
  const after = (await owner.imageLibraries.get(PUBLIC_LIBRARY))!;
  expect(after.repositoryRevision).toBe(before.repositoryRevision! + 1);
  expect(after.assets).toMatchObject([
    { description: "厚" },
    { group: "default" },
  ]);
  const dir = await openWorkspaceDirectory(root, "visible");
  await fs.writeFile(
    path.join(dir, "moon.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg"><path/></svg>'
  );
  const changes = [
    { ref: firstSaved.ref, source: "other" },
    { ref: prefix + "default/乙", source: "second" },
  ];
  expect(
    await run("update_asset", {
      items: [changes[0], { ...changes[1], source: "workspace:moon.svg" }],
    })
  ).toMatchObject({
    error: { code: "LIBRARY_EDIT_FAILED" },
    result: { items: [{ status: "skipped" }, { status: "failed" }] },
  });
  expect(await owner.imageLibraries.get(PUBLIC_LIBRARY)).toEqual(after);
  const swap = await run("update_asset", { items: changes });
  expect(swap).toMatchObject({
    result: { count: 2, trash: { count: 2 } },
  });
  const replaced = (await owner.imageLibraries.get(PUBLIC_LIBRARY))!;
  expect(replaced.repositoryRevision).toBe(after.repositoryRevision! + 1);
  expect(replaced.assets!.map((a) => a.sha256)).toEqual(
    after.assets!.map((a) => a.sha256).reverse()
  );
  const readPublic = (asset: { path: string }) =>
    fs.readFile(
      path.join(root, imageLibraryDirectory(PUBLIC_LIBRARY), asset.path)
    );
  expect(await Promise.all(replaced.assets!.map(readPublic))).toEqual([
    otherPixel,
    pixel,
  ]);
  const { batch_id } = (swap.result as ReplacementReceipt).trash;
  expect(await run("restore_assets", { batch_id })).toMatchObject({
    result: { count: 2, remaining: 0 },
  });
  const restored = (await owner.imageLibraries.get(PUBLIC_LIBRARY))!;
  expect(restored.assets).toEqual(after.assets);
  expect(await Promise.all(restored.assets!.map(readPublic))).toEqual([
    pixel,
    otherPixel,
  ]);
});

it("routes native saves to the original method and honors partial grants, overrides and older receipts", async () => {
  async function plan(history = false) {
    const scope = await owner.discovery.createScope(target);
    return createNativeToolPlan(
      "openai-responses",
      scope.getToolDefinitions({}, history),
      scope.agent.toolCallConfig
    );
  }
  const native = await plan();
  const saves: [string, ToolArguments][] = [
    ["collect", { source: "second", name: "雨夜" }],
    ["update", { ref: originalRef, source: "other" }],
    ["collect", { items: [{ name: "雨夜", source: "second" }] }],
    ["update", { items: [{ ref: originalRef, description: "雨夜" }] }],
    ["update", { sourceFile: "workspace:整理.json" }],
  ];
  for (const [action, args] of saves) {
    const call = await native.bindChild!("save_asset", { action, ...args });
    expect(call.methodName).toBe(action + "_asset");
    expect(call.nativeArgs).toEqual(args);
  }
  const legacy = {
    type: "function" as const,
    id: "past",
    function: {
      name: native.methodSources!.find(
        (s) => s.registeredMethodName === "save_asset"
      )!.name,
      arguments: JSON.stringify({
        action: "update",
        ref: originalRef,
        name: "新版",
      }),
    },
  };
  const saved = (await owner.agents.get(target.id))!.toolCallConfig!;
  await edit({
    toolCallConfig: {
      ...saved,
      methodToggles: { "agent-assets_update_asset": false },
    },
  });
  const partial = await plan();
  await expect(
    partial.bindChild!("save_asset", {
      action: "update",
      ref: originalRef,
      name: "新版",
    })
  ).rejects.toThrow();
  expect(
    (await partial.parseCalls([legacy], true))[0].validation?.isValid
  ).toBe(false);
  const [stillAllowed] = await partial.parseCalls(
    [
      {
        ...legacy,
        function: {
          name: legacy.function.name,
          arguments: JSON.stringify({
            action: "collect",
            source: "second",
            name: "雨夜",
          }),
        },
      },
    ],
    true
  );
  expect(stillAllowed).toMatchObject({
    methodName: "collect_asset",
    nativeArgs: { source: "second", name: "雨夜" },
  });
  const oldName = partial.methodSources!.find(
    (s) => s.registeredMethodName === "collect_asset"
  )!.name;
  await edit({
    toolCallConfig: {
      ...saved,
      overrides: {
        "agent-assets:update_asset": {
          enabled: true,
          description: "仅在用户选定后编辑",
        },
      },
    },
  });
  const custom = await plan();
  expect(
    (
      await custom.bindChild!("update_asset", {
        ref: originalRef,
        name: "新版",
      })
    ).methodName
  ).toBe("update_asset");
  await edit({ toolCallConfig: saved });
  const replay = await plan(true);
  const [old] = await replay.parseCalls(
    [
      {
        ...legacy,
        function: { name: oldName, arguments: JSON.stringify(request) },
      },
    ],
    true
  );
  expect(old).toMatchObject({
    methodName: "collect_asset",
    nativeArgs: request,
  });
  const deleted = await native.bindChild!("manage_assets", {
    action: "delete",
    refs: [originalRef],
  });
  expect(deleted.nativeArgs).toEqual({ refs: [originalRef] });
  await expect(
    native.bindChild!("manage_assets", { action: "delete", ref: originalRef })
  ).rejects.toThrow();
});
