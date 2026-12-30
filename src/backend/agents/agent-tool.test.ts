// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAgentImageAccess } from "./image-access";
import { AgentRepository } from "./repository";
import { AgentImports } from "./imports";
import { WorldbooksRepository } from "../worldbooks/repository";
import {
  mediaReferences,
  collectMediaReferenceIds,
} from "../chat/image-references";
import { fromAsset } from "../../shared/chat/pipeline-attachment";
import guide from "../../config/agent-presets/agent-config-wizard";
import { AgentPrivateAssets } from "./private-assets";
import { sanitizeImportedAgent } from "./import-config";
import {
  createAgentManagementTool,
  AGENT_MANAGEMENT_TOOL_ID,
} from "./agent-tool";
import { FileReplacementJournals } from "../file-operator/transfer-journal";
import { createCharacterCardFiles } from "./character-card";
import { getToolWorkDirectory } from "../../background-runtime/host/tool-work-directory";
import { BackendToolRegistry } from "../tools/registry";
import type { ToolCallContext } from "../tools/types";
import type { ChatAgent } from "../../shared/agents/types";
import type { ToolArguments, ToolRuntimeRpc } from "../../shared/runtime/tools";
import { BackendServices } from "../services";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import { getMessageText } from "../../shared/chat/content";
import { until } from "../tools/__tests__/fixture";

let home: string, root: string;
const owners: (BackendServices | WorldbooksRepository)[] = [];
const journals: FileReplacementJournals[] = [];
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const profiles = [
  {
    id: "profile",
    name: "Channel",
    models: [{ id: "model", name: "Chat model" }, { id: "other" }],
  },
];
beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "aio-agent-authoring-"));
  root = path.join(home, "app");
  await fs.mkdir(root);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const owner of owners.splice(0)) await owner.shutdown();
  for (const journal of journals.splice(0)) await journal.close();
  await fs.rm(home, { recursive: true, force: true });
});
async function fixture(
  splitSheet?: Parameters<typeof createAgentManagementTool>[0]["splitSheet"]
) {
  const agents = new AgentRepository(root);
  const caller = sanitizeImportedAgent({
    id: "creator",
    name: "Creator",
    profileId: "profile",
    modelId: "model",
    createdAt: "2026-12-08T00:00:00Z",
  });
  await agents.save({
    agent: caller,
    operationId: crypto.randomUUID(),
    expectedRevision: null,
  });
  const journal = new FileReplacementJournals(root);
  journals.push(journal);
  const assets = new AgentPrivateAssets(root, undefined, journal);
  const readImage = vi.fn(async () => ({
    type: "image" as const,
    b64: `data:image/png;base64,${pixel.toString("base64")}`,
  }));
  const registry = new BackendToolRegistry({
    debug() {},
    info() {},
    warn() {},
    error() {},
  });
  const books = new WorldbooksRepository(root);
  owners.push(books);
  const fetchResource =
    vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  const attachment = {
    id: "attachment",
    name: "role.json",
    type: "document" as const,
    mimeType: "application/json",
    size: 200,
    sourceModule: "llm-chat",
    path: "role.json",
    createdAt: new Date().toISOString(),
    origins: [],
  };
  const getAsset = vi.fn(async () => attachment);
  const tool = createAgentManagementTool({
    splitSheet,
    imports: new AgentImports(agents, assets, books),
    assetMedia: {
      getAsset,
      resolveAssetPath: async (name) => path.join(home, name),
    },
    fetchResource,
    agents,
    assets,
    registry,
    readImage,
    profiles: async () => profiles,
    files: createCharacterCardFiles(root, async () => ({
      sandboxMode: "whitelist",
      allowedDirectories: [home],
      blackListRules: [],
      maxFileSize: 1024 * 1024,
    })),
  });
  const invoke = async (
    method: string,
    args: ToolArguments = {},
    extra: Partial<ToolCallContext> = {}
  ) => {
    const context: ToolCallContext = {
      agent: {
        id: caller.id,
        revision: 1,
        knowledgeAccess: caller.knowledgeAccess!,
      },
      taskId: crypto.randomUUID(),
      signal: new AbortController().signal,
      settings: {},
      reportProgress() {},
      requestApproval: vi.fn(async () => {}),
      ...extra,
    };
    return JSON.parse(
      JSON.stringify(
        await tool.methods
          .find((entry) => entry.metadata.name === method)!
          .invoke(args, context)
      )
    ) as {
      agent: ChatAgent;
      directory: string;
      files: string[];
      agent_id: string;
      revision: number;
      asset_url?: string;
      asset_urls?: string[];
    };
  };
  return {
    agents,
    assets,
    readImage,
    invoke,
    books,
    fetchResource,
    attachment,
    getAsset,
  };
}

it("creates a saved usable character with caller model, system preset and greeting, and survives a fresh repository", async () => {
  const { invoke } = await fixture();
  const created = await invoke("create_agent", {
    name: "青绡",
    system_prompt: "温和少话。",
    greeting: "我在这里。",
  });
  const saved = (await new AgentRepository(root).get(created.agent.id))!;
  expect(saved).toMatchObject({
    name: "青绡",
    profileId: "profile",
    modelId: "model",
    repositoryRevision: 1,
    greetings: [{ role: "assistant", content: "我在这里。" }],
    defaultGreetingId: "agent-greeting",
  });
  expect(getMessageText(saved.presetMessages![0])).toBe("温和少话。");
  expect(saved.presetMessages![0]).toMatchObject({
    role: "system",
    isEnabled: true,
  });
  expect(created.agent.shortId).toMatch(/^[a-z0-9]{8}$/);
  expect(created.agent.shortId).toBe(saved.shortId);
  expect(saved.toolCallConfig).toMatchObject({
    enabled: false,
    formatMode: "auto",
  });
});

it("copies the current workspace draft on create and update, independently of the source file", async () => {
  const { invoke } = await fixture();
  const chat = { chatSessionId: "chat" };
  const directory = await getToolWorkDirectory(root, "chat");
  const file = path.join(directory, "scene", "开场 白.md");
  await fs.mkdir(path.dirname(file), { recursive: true });
  const draft = "  **早安** {{user}}\r\n\r\n";
  await fs.writeFile(file, "\uFEFF" + draft);
  const { agent, revision } = await invoke(
    "create_agent",
    { name: "青绡", greeting_file: "scene/开场 白.md" },
    chat
  );
  expect(agent.greetings).toMatchObject([{ content: draft }]);
  const final = draft + '<Button type="input" value="走吧">出发</Button>\n';
  await fs.writeFile(file, final);
  const updated = await invoke(
    "update_agent",
    {
      agent_id: agent.shortId!,
      expected_revision: revision,
      greeting_file: "workspace:scene/开场%20白.md",
    },
    chat
  );
  await fs.unlink(file);
  expect(await new AgentRepository(root).get(agent.id)).toMatchObject({
    defaultGreetingId: "agent-greeting",
    greetings: [{ id: "agent-greeting", content: final }],
  });
  const cleared = await invoke("update_agent", {
    agent_id: agent.id,
    expected_revision: updated.revision,
    greeting: "",
  });
  expect(cleared.agent.greetings).toEqual([]);
  expect(cleared.agent.defaultGreetingId).toBeUndefined();
});

it("keeps the saved greeting and version when the draft is ambiguous, invalid or outside the session", async () => {
  const { invoke, agents } = await fixture();
  const { agent, revision } = await invoke("create_agent", {
    name: "青绡",
    greeting: "原稿",
  });
  const directory = await getToolWorkDirectory(root, "chat");
  await fs.mkdir(directory, { recursive: true });
  const file = path.join(directory, "draft.md");
  await fs.writeFile(file, "新稿");
  const update = (patch: ToolArguments, chatSessionId?: string) =>
    invoke(
      "update_agent",
      {
        agent_id: agent.id,
        expected_revision: revision,
        greeting_file: "draft.md",
        ...patch,
      },
      { chatSessionId }
    );
  await expect(update({ greeting: "" }, "chat")).rejects.toMatchObject({
    code: "INVALID_ARGUMENTS",
  });
  await expect(update({})).rejects.toMatchObject({
    code: "REFERENCE_CHAT_REQUIRED",
  });
  await expect(update({}, "other")).rejects.toMatchObject({
    code: "FILE_NOT_FOUND",
  });
  await expect(
    update({ greeting_file: "workspace:%2e%2e/draft.md" }, "chat")
  ).rejects.toMatchObject({ code: "INVALID_FILE_PATH" });
  for (const content of ["  \r\n", Buffer.from([0xff, 0x61]), "a\0b"]) {
    await fs.writeFile(file, content);
    await expect(update({}, "chat")).rejects.toMatchObject({
      code: "INVALID_FILE",
    });
  }
  expect(await agents.get(agent.id)).toMatchObject({
    repositoryRevision: revision,
    greetings: [{ content: "原稿" }],
  });
});

it("uses the short ID from the caller's asset list to read and change its default greeting", async () => {
  const { owner, agent, client } = await managementFixture();
  const scope = await owner.createAgentMacroScope({ id: agent.id });
  const prompt = await scope
    .processText("{{assets::::full}}")
    .finally(() => scope.dispose());
  const shortId = (await owner.agents.get(agent.id))!.shortId!;
  expect(prompt).toContain(shortId);
  const ref = prompt.match(/aio-asset:\/\S+/)?.[0];
  expect(ref).toBe("aio-asset:/default/portrait");
  const run = async (method: string, args: ToolArguments) => {
    const task = await client.submitAgent({
      toolId: AGENT_MANAGEMENT_TOOL_ID,
      agent: { id: agent.id },
      operationId: crypto.randomUUID(),
      method,
      args,
    });
    return client.waitForTask(task.id);
  };
  const other = await run("create_agent", { name: agent.name });
  expect(other.status).toBe("completed");
  const listed = await run("list_agents", { query: shortId });
  expect(listed).toMatchObject({
    status: "completed",
    result: { agents: [{ id: agent.id, shortId }] },
  });
  const read = await run("get_agent", { agent_id: shortId });
  expect(read).toMatchObject({
    status: "completed",
    result: { agent: { id: agent.id, repositoryRevision: 1 } },
  });
  const edit = {
    agent_id: shortId,
    expected_revision: (
      read.result as { agent: { repositoryRevision: number } }
    ).agent.repositoryRevision,
    greeting: [
      '<div style="text-align:center">',
      "新开场",
      `<img src="${ref}" alt="肖像">`,
      "</div>",
      '<Button type="copy" value="引用示例',
      `[${ref}]`,
      '">复制示例</Button>',
    ].join("\n"),
  };
  expect(await run("update_agent", edit)).toMatchObject({
    status: "completed",
    result: { revision: 2 },
  });
  expect(
    await run("update_agent", { ...edit, greeting: "过期草稿" })
  ).toMatchObject({
    error: { code: "AGENT_REVISION_CONFLICT" },
  });
  const saved = (await new AgentRepository(root).get(agent.id))!;
  expect(
    saved.greetings?.find((g) => g.id === saved.defaultGreetingId)
  ).toMatchObject({
    content: edit.greeting,
  });
  expect(saved.shortId).toBe(shortId);
  expect(await run("get_agent", { agent_id: agent.id })).toMatchObject({
    result: {
      agent: {
        id: agent.id,
        repositoryRevision: 2,
        greetings: saved.greetings,
      },
    },
  });
  const sibling = (other.result as { agent: { id: string } }).agent;
  expect((await owner.agents.get(sibling.id))?.repositoryRevision).toBe(1);
});

it("keeps an ambiguous short ID from editing another role with that exact id", async () => {
  const { agents, invoke } = await fixture();
  const caller = (await agents.get("creator"))!;
  const id = caller.shortId!;
  await agents.save({
    agent: { ...caller, id, name: "同名角色" },
    expectedRevision: null,
    operationId: crypto.randomUUID(),
  });
  await expect(
    invoke("update_agent", {
      agent_id: id,
      expected_revision: 1,
      greeting: "写错角色",
    })
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  expect(await invoke("list_agents", { query: id })).toMatchObject({
    agents: expect.arrayContaining([
      expect.objectContaining({ id }),
      expect.objectContaining({ id: caller.id }),
    ]),
  });
  expect((await agents.get(id))?.repositoryRevision).toBe(1);
  expect((await agents.get(caller.id))?.repositoryRevision).toBe(1);
  await agents.delete({
    id: caller.id,
    expectedRevision: 1,
    operationId: crypto.randomUUID(),
  });
  expect((await invoke("get_agent", { agent_id: id })).agent.id).toBe(id);
  await expect(
    invoke("get_agent", { agent_id: caller.id })
  ).rejects.toMatchObject({
    code: "AGENT_NOT_FOUND",
  });
});

it("merges nested settings, replaces arrays and rejects protected fields and unavailable model bindings", async () => {
  const { invoke, agents } = await fixture();
  const { agent } = await invoke("create_agent", {
    name: "角色",
    config: {
      tags: ["旧"],
      toolCallConfig: { toolToggles: { process: true } },
    },
  });
  const restricted: ToolArguments[] = [
    { shortId: "override" },
    { assetLibraries: [{ agentId: "caller" }] },
  ];
  for (const config of restricted) {
    await expect(
      invoke("create_agent", { name: "角色", config })
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
    await expect(
      invoke("update_agent", {
        agent_id: agent.id,
        expected_revision: 1,
        config,
      })
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  }
  const updated = await invoke("update_agent", {
    agent_id: agent.id,
    expected_revision: 1,
    config: {
      tags: ["新"],
      modelId: "other",
      toolCallConfig: {
        enabled: true,
        toolToggles: { "agent-manager": true },
        skillAccess: { bindings: { drawing: { enabled: true } } },
      },
    },
    system_prompt: "更新人设",
    greeting: "你好",
  });
  expect(await agents.get(agent.id)).toMatchObject({
    repositoryRevision: 2,
    modelId: "other",
    tags: ["新"],
    toolCallConfig: {
      enabled: true,
      mode: "auto",
      toolToggles: { process: true, "agent-manager": true },
      skillAccess: { bindings: { drawing: { enabled: true } } },
    },
  });
  await expect(
    invoke("update_agent", {
      agent_id: agent.id,
      expected_revision: 2,
      config: { modelId: "missing" },
    })
  ).rejects.toMatchObject({ code: "AGENT_MODEL_UNAVAILABLE" });
  expect(await agents.get(agent.id)).toMatchObject({
    modelId: "other",
    repositoryRevision: 2,
  });
  await invoke("update_agent", {
    agent_id: agent.id,
    expected_revision: updated.revision,
    system_prompt: "",
    greeting: "",
  });
  expect(await agents.get(agent.id)).toMatchObject({
    presetMessages: [],
    greetings: [],
  });
});

it("copies a current-chat image into role storage, sets its avatar and keeps its reference after the source goes away", async () => {
  const { invoke, agents, assets, readImage } = await fixture();
  const { agent } = await invoke("create_agent", { name: "角色" });
  const args = {
    agent_id: agent.shortId!,
    expected_revision: 1,
    asset_id: "image-1",
    handle: "focused",
    group: "expressions",
    as_avatar: true,
  };
  await expect(
    invoke("add_asset", args, {
      chatSessionId: "chat",
      referenceMediaAssetIds: [],
    })
  ).rejects.toMatchObject({ code: "REFERENCE_NOT_IN_CONTEXT" });
  expect(readImage).not.toHaveBeenCalled();
  const saved = await invoke("add_asset", args, {
    chatSessionId: "chat",
    referenceMediaAssetIds: ["image-1"],
  });
  readImage.mockRejectedValue(new Error("原附件已删除"));
  const role = (await agents.get(agent.id))!;
  expect(saved.asset_url).toBe(`aio-asset://${role.shortId}/default/focused`);
  expect(role.assets![0]).toMatchObject({
    id: "focused",
    type: "image",
    mimeType: "image/png",
    group: "expressions",
  });
  expect(
    await fs.readFile(
      path.join(root, "agent-manager/agents", agent.id, role.assets![0].path)
    )
  ).toEqual(pixel);
  expect(role.icon).toBe(role.assets![0].path);
  expect(role.avatarHistory).toHaveLength(1);

  const ref = saved.asset_url!;
  const images = createAgentImageAccess((id) => agents.get(id), assets);
  const context: ToolCallContext = {
    agent: {
      id: role.id,
      revision: saved.revision,
      knowledgeAccess: role.knowledgeAccess!,
    },
    chatSessionId: "chat",
    chatGenerationId: "turn",
    taskId: crypto.randomUUID(),
    signal: new AbortController().signal,
    settings: {},
    reportProgress() {},
    requestApproval: vi.fn(),
  };
  const image = await images.read(ref, context, "reference_images[2]");
  expect(image.b64).toBe(`data:image/png;base64,${pixel.toString("base64")}`);
});

it("adds XML-declared SVGs as images and rejects invalid SVG files in the hall", async () => {
  const { invoke, agents } = await fixture();
  const source_path = path.join(home, "moon.svg");
  const args = {
    source_path,
    agent_id: "creator",
    handle: "night.moon",
    expected_revision: 1,
  };
  await fs.writeFile(source_path, "<svg><path>");
  await expect(invoke("add_asset", args)).rejects.toThrow(/SVG/);
  await fs.writeFile(
    source_path,
    '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><circle r="2"/></svg>'
  );
  await invoke("add_asset", args);
  expect((await agents.get("creator"))?.assets).toContainEqual(
    expect.objectContaining({
      id: args.handle,
      type: "image",
      mimeType: "image/svg+xml",
    })
  );
});

it("previews the target's add_asset image even when the author has the same handle, and honors revocation", async () => {
  const { invoke, agents, assets } = await fixture();
  const { agent: target } = await invoke("create_agent", { name: "小鹿" });
  const source = path.join(home, "author.png");
  const other = Buffer.concat([pixel, Buffer.from("author")]);
  await fs.writeFile(source, other);
  const common = { handle: "山岚", expected_revision: 1 };
  const author = await invoke("add_asset", {
    ...common,
    agent_id: "creator",
    source_path: source,
  });
  expect(author.asset_url).toBe("agent-asset://self/default/山岚");
  const saved = await invoke(
    "add_asset",
    { ...common, agent_id: target.id, asset_id: "mountain" },
    { chatSessionId: "chat", referenceMediaAssetIds: ["mountain"] }
  );
  const images = createAgentImageAccess((id) => agents.get(id), assets);
  const viewer = (await agents.get("creator"))!;
  const context: ToolCallContext = {
    agent: {
      id: viewer.id,
      revision: author.revision,
      knowledgeAccess: viewer.knowledgeAccess!,
    },
    chatSessionId: "chat",
    taskId: crypto.randomUUID(),
    signal: new AbortController().signal,
    settings: {},
    reportProgress() {},
    requestApproval: vi.fn(),
  };
  const grant = await agents.save({
    agent: {
      ...viewer,
      assetLibraries: [{ agentId: target.id, groupIds: ["default"] }],
    },
    expectedRevision: author.revision,
    operationId: crypto.randomUUID(),
  });
  expect((await images.readPreview(author.asset_url!, context)).bytes).toEqual(
    other
  );
  expect(await images.readPreview(saved.asset_url!, context)).toMatchObject({
    library: { shortId: target.shortId },
    bytes: pixel,
  });
  await agents.save({
    agent: viewer,
    expectedRevision: grant.revision,
    operationId: crypto.randomUUID(),
  });
  await expect(
    images.readPreview(saved.asset_url!, context)
  ).rejects.toMatchObject({
    code: "AGENT_IMAGE_ACCESS_DENIED",
  });
});

it("imports only selected sheet cells in one revision, without changing the avatar", async () => {
  const cell = (n: number) => Buffer.concat([pixel, Buffer.alloc(n, n)]);
  const { invoke, agents } = await fixture(async (_bytes, sheet) =>
    sheet.cells.map(cell)
  );
  const { agent } = await invoke("create_agent", {
    name: "角色",
    config: {
      icon: "🌿",
      assetGroups: [{ id: "emotes", displayName: "表情" }],
    },
  });
  const args = {
    agent_id: agent.id,
    expected_revision: 1,
    handle: "face",
    group: "emotes",
    asset_id: "image-1",
    sheet: { rows: 3, columns: 3, cells: [9, 2] },
  };
  const ctx = { chatSessionId: "chat", referenceMediaAssetIds: ["image-1"] };
  await expect(
    invoke("add_asset", { ...args, sheet: { ...args.sheet, cells: [0] } }, ctx)
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  const result = await invoke("add_asset", args, ctx);
  expect(result.asset_urls).toEqual([
    `aio-asset://${agent.shortId}/emotes/face_9`,
    `aio-asset://${agent.shortId}/emotes/face_2`,
  ]);
  const saved = (await agents.get(agent.id))!;
  expect(saved.repositoryRevision).toBe(2);
  expect(saved.icon).toBe("🌿");
  expect(saved.assets?.map((a) => a.id)).toEqual(["face_9", "face_2"]);
  for (const [index, item] of saved.assets!.entries())
    expect(
      await fs.readFile(
        path.join(root, "agent-manager/agents", agent.id, item.path)
      )
    ).toEqual(cell(args.sheet.cells[index]));
});

it("copies a local SVG avatar with file access authorization, preserves image history and leaves the original intact", async () => {
  const { invoke, agents } = await fixture();
  const { agent } = await invoke("create_agent", {
    name: "角色",
    config: { icon: "🌿", avatarHistory: ["previous.png"] },
  });
  const source = path.join(home, "portrait.svg");
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'
  );
  await fs.writeFile(source, svg);
  await invoke("add_asset", {
    agent_id: agent.id,
    expected_revision: 1,
    source_path: source,
    handle: "portrait",
    as_avatar: true,
  });
  const saved = (await agents.get(agent.id))!;
  expect(await fs.readFile(source)).toEqual(svg);
  expect(saved.assets![0]).toMatchObject({
    type: "image",
    mimeType: "image/svg+xml",
  });
  expect(saved.avatarHistory).toEqual([
    `appdata://agent-manager/agents/${agent.id}/${saved.icon}`,
    "previous.png",
  ]);
  expect(
    await fs.readFile(
      path.join(root, "agent-manager/agents", agent.id, saved.assets![0].path)
    )
  ).toEqual(svg);
});

it("reports the retained asset when a concurrent hall edit prevents its role configuration from saving", async () => {
  const { invoke, assets, agents } = await fixture();
  const { agent } = await invoke("create_agent", { name: "角色" });
  const original = assets.restoreBytes.bind(assets);
  vi.spyOn(assets, "restoreBytes").mockImplementation(async (...args) => {
    const result = await original(...args);
    await agents.save({
      agent: { ...agent, name: "大厅更新" },
      expectedRevision: 1,
      operationId: crypto.randomUUID(),
    });
    return result;
  });
  const failure = await invoke(
    "add_asset",
    {
      agent_id: agent.id,
      expected_revision: 1,
      asset_id: "image-1",
      handle: "portrait",
    },
    { chatSessionId: "chat", referenceMediaAssetIds: ["image-1"] }
  ).catch((error: unknown) => error);
  expect(failure).toMatchObject({
    code: "AGENT_ASSET_SAVED",
    details: {
      asset: {
        id: "portrait",
        path: expect.stringContaining("assets/import-"),
      },
    },
  });
  const { details } = failure as { details: { asset: { path: string } } };
  expect(
    await fs.readFile(
      path.join(root, "agent-manager/agents", agent.id, details.asset.path)
    )
  ).toEqual(pixel);
  expect(await agents.get(agent.id)).toMatchObject({
    name: "大厅更新",
    repositoryRevision: 2,
  });
});

async function managementFixture() {
  const creator = sanitizeImportedAgent({
    assets: [
      {
        id: "portrait",
        type: "image",
        path: "assets/portrait.png",
        filename: "portrait.png",
      },
    ],
    id: "creator",
    name: "Creator",
    profileId: "profile",
    modelId: "model",
    createdAt: "2026-12-08T00:00:00Z",
  });
  creator.toolCallConfig!.enabled = true;
  creator.toolCallConfig!.toolSettings = {
    "agent-assets": { allLibraries: true },
  };
  creator.toolCallConfig!.toolToggles[AGENT_MANAGEMENT_TOOL_ID] = true;
  creator.toolCallConfig!.autoApproveTools[AGENT_MANAGEMENT_TOOL_ID] = true;
  return savedCallerFixture(creator);
}

it("registers character management in backend discovery and applies the saved caller's tool permissions", async () => {
  const { owner, agent: creator, client } = await managementFixture();
  const directory = (await owner.call("tools.describeAgent", {
    agent: { id: creator.id },
    kind: "definitions",
  })) as { text: string };
  expect(directory.text).toContain("create_agent");
  const command = {
    operationId: crypto.randomUUID(),
    toolId: AGENT_MANAGEMENT_TOOL_ID,
    method: "create_agent",
    args: { name: "青绡" },
    agent: { id: creator.id },
  };
  const receipt = await client.submitAgent(command);
  const done = await client.waitForTask(receipt.id);
  expect(done).toMatchObject({
    status: "completed",
    result: { agent: { name: "青绡", profileId: "profile" } },
  });
  expect((await client.submitAgent(command)).id).toBe(receipt.id);
  await expect(
    owner.vcpTools.submit({
      toolId: AGENT_MANAGEMENT_TOOL_ID,
      method: "create_agent",
      args: { name: "远程角色" },
      source: { serverId: "test-server", requestId: "create-agent" },
    })
  ).rejects.toMatchObject({ code: "VCP_AGENT_CONTEXT_REQUIRED" });
  const permissioned = await client.submitAgent({
    ...command,
    operationId: crypto.randomUUID(),
    args: {
      name: "执行助手",
      config: {
        toolCallConfig: {
          enabled: true,
          approveAll: true,
          toolToggles: { process: true },
        },
      },
    },
  });
  const waiting = await until(
    () => client.read(permissioned.id),
    (value) => value.snapshot.status === "waitingApproval"
  );
  expect(waiting.snapshot.approval).toMatchObject({
    kind: "permission",
    title: "配置角色工具权限",
    details: { 工具配置: { approveAll: true } },
  });
  await client.resolveApproval({
    taskId: permissioned.id,
    approvalId: waiting.snapshot.approval!.id,
    decision: "deny",
  });
  expect(await client.waitForTask(permissioned.id)).toMatchObject({
    status: "failed",
  });
  expect((await owner.agents.list()).agents).toHaveLength(2);
  const saved = (await owner.agents.get(creator.id))!;
  saved.toolCallConfig!.toolToggles[AGENT_MANAGEMENT_TOOL_ID] = false;
  await owner.agents.save({
    agent: saved,
    expectedRevision: saved.repositoryRevision!,
    operationId: crypto.randomUUID(),
  });
  await expect(
    client.submitAgent({ ...command, operationId: crypto.randomUUID() })
  ).rejects.toMatchObject({ code: "AGENT_TOOL_DISABLED" });
});

const tavern = {
  spec: "chara_card_v3",
  data: {
    name: "青绡",
    description: "图书管理员",
    first_mes: "你好，<user>",
    alternate_greetings: ["欢迎"],
    character_book: {
      entries: [
        { id: 0, content: "图书馆", keys: ["书"], secondary_keys: ["借阅"] },
      ],
    },
    extensions: {
      regex_scripts: [
        {
          scriptName: "转换",
          findRegex: "/foo/g",
          replaceString: "bar",
          placement: [2],
        },
      ],
    },
  },
};
function cardPng(dual = false) {
  const chunk = (key: string, data: unknown) => {
    const payload = Buffer.from(
      key + "\0" + Buffer.from(JSON.stringify(data)).toString("base64")
    );
    const header = Buffer.alloc(8);
    header.writeUInt32BE(payload.length);
    header.write("tEXt", 4);
    return Buffer.concat([header, payload, Buffer.alloc(4)]);
  };
  return Buffer.concat([
    pixel.subarray(0, -12),
    chunk("ccv3", tavern),
    ...(dual
      ? [
          chunk("aiob", {
            type: "AIO_Agent_Bundle",
            compressed: true,
            data: "AA==",
          }),
        ]
      : []),
    pixel.subarray(-12),
  ]);
}
it("imports the confirmed local PNG snapshot with its avatar, converted settings and worldbook, and keeps dual-format cards in the hall", async () => {
  const { invoke, agents, books } = await fixture();
  const source_path = path.join(home, "青绡.PNG");
  await fs.writeFile(source_path, cardPng(true));
  await expect(
    invoke("import_character_card", { source_path })
  ).rejects.toMatchObject({ code: "CARD_USE_HALL" });
  const bytes = cardPng();
  await fs.writeFile(source_path, bytes);
  const requestApproval = vi.fn(async () => {
    await fs.writeFile(source_path, "changed");
  });
  const result = await invoke(
    "import_character_card",
    { source_path },
    { requestApproval }
  );
  expect(requestApproval).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "permission",
      details: expect.objectContaining({ 新建角色: "青绡", 开场白: 2 }),
    }),
    expect.anything(),
    true
  );
  const saved = (await new AgentRepository(root).get(result.agent_id))!;
  expect(saved).toMatchObject({
    name: "青绡",
    profileId: "profile",
    modelId: "model",
    toolCallConfig: { enabled: false },
    regexConfig: { presets: [{ rules: [{ regex: "foo" }] }] },
  });
  expect(saved.greetings).toHaveLength(2);
  expect(saved.defaultGreetingId).toBe(saved.greetings![0].id);
  expect(
    saved.presetMessages!.some((p) => getMessageText(p).includes("图书管理员"))
  ).toBe(true);
  expect(saved.worldbookIds).toEqual(
    (await books.list()).items.map((b) => b.id)
  );
  expect(saved.worldbookIds).toHaveLength(1);
  const entry = (await books.read(saved.worldbookIds![0])).content.entries["0"];
  expect(entry).toMatchObject({ key: ["书"], keysecondary: ["借阅"] });
  expect(
    await fs.readFile(
      path.join(root, "agent-manager/agents", saved.id, saved.icon!)
    )
  ).toEqual(bytes);
  expect((await agents.list()).agents).toHaveLength(2);
});
it("only inspects in-context JSON attachments and leaves the hall untouched on rejection", async () => {
  const { invoke, agents, books, attachment, getAsset } = await fixture();
  await fs.writeFile(path.join(home, attachment.path), JSON.stringify(tavern));
  const args = { asset_id: attachment.id };
  const refs = mediaReferences([fromAsset(attachment)]);
  const context = {
    chatSessionId: "chat",
    referenceMediaAssetIds: collectMediaReferenceIds([
      { role: "user", content: "查看", _mediaReferences: refs },
    ]),
  };
  await expect(
    invoke("inspect_character_card", { asset_id: "elsewhere" }, context)
  ).rejects.toMatchObject({ code: "REFERENCE_NOT_IN_CONTEXT" });
  expect(getAsset).not.toHaveBeenCalled();
  expect(await invoke("inspect_character_card", args, context)).toMatchObject({
    name: "青绡",
    greetings: 2,
    worldbook_entries: 1,
    regex_rules: 1,
  });
  expect(
    await invoke(
      "inspect_character_card",
      { ...args, section: "greetings" },
      context
    )
  ).toMatchObject({ content: expect.stringContaining("欢迎") });
  await expect(
    invoke("import_character_card", args, {
      ...context,
      requestApproval: async () => {
        throw Error("denied");
      },
    })
  ).rejects.toThrow("denied");
  expect((await agents.list()).agents).toHaveLength(1);
  expect((await books.list()).items).toEqual([]);
});
it("requires consent before downloading, rejects redirects and imports a direct card with selected options", async () => {
  const { invoke, agents, fetchResource, books } = await fixture();
  const url = "https://example.org/download?id=3";
  await expect(
    invoke(
      "inspect_character_card",
      { url },
      {
        requestApproval: async () => {
          throw Error("denied");
        },
      }
    )
  ).rejects.toThrow("denied");
  expect(fetchResource).not.toHaveBeenCalled();
  fetchResource.mockResolvedValueOnce(
    new Response(null, {
      status: 302,
      headers: { location: "https://other.example/" },
    })
  );
  await expect(invoke("inspect_character_card", { url })).rejects.toMatchObject(
    { code: "CARD_DOWNLOAD_FAILED" }
  );
  fetchResource.mockResolvedValueOnce(new Response(JSON.stringify(tavern)));
  const requestApproval = vi.fn(async () => {});
  const { agent_id } = await invoke(
    "import_character_card",
    { url, name: "馆长", import_worldbook: false, import_regex: false },
    { requestApproval }
  );
  expect(requestApproval).toHaveBeenCalledTimes(2);
  expect(fetchResource).toHaveBeenLastCalledWith(
    url,
    expect.objectContaining({ redirect: "manual" })
  );
  const saved = await agents.get(agent_id);
  expect(saved?.name).toBe("馆长");
  expect(saved?.regexConfig?.presets ?? []).toEqual([]);
  expect((await books.list()).items).toEqual([]);
});
async function savedCallerFixture(agent: ChatAgent) {
  const fetchResource = vi.fn(async () => new Response(JSON.stringify(tavern)));
  const owner = new BackendServices({
    root,
    readExportProfiles: async () => profiles,
    fetchResource,
  });
  owners.push(owner);
  await owner.agents.save({
    agent,
    operationId: crypto.randomUUID(),
    expectedRevision: null,
  });
  await owner.call("tools.list", {});
  const client = createBackendToolsClient({
    async call<M extends keyof ToolRuntimeRpc>(
      method: M,
      payload: ToolRuntimeRpc[M]["params"]
    ) {
      return (await owner.call(method, payload)) as ToolRuntimeRpc[M]["result"];
    },
  });
  return { owner, agent, client, fetchResource };
}

function guideFixture() {
  const agent = sanitizeImportedAgent({
    id: "guide",
    name: guide.name,
    toolCallConfig: guide.toolCallConfig,
    profileId: "profile",
    modelId: "model",
    createdAt: new Date().toISOString(),
  });
  return savedCallerFixture(agent);
}
it("exposes only card methods to the saved guide and separates download consent from creating the role", async () => {
  const { owner, agent, client, fetchResource } = await guideFixture();
  const scope = await owner.discovery.createScope({ id: agent.id });
  const hall = scope
    .getToolDefinitions()
    .find((t) => t.toolId === AGENT_MANAGEMENT_TOOL_ID);
  expect(hall?.methods.map((m) => m.name).sort()).toEqual([
    "import_character_card",
    "inspect_character_card",
    "unpack_character_card",
  ]);
  const approvals: ToolArguments[] = [];
  const receipt = await client.submitAgent({
    agent: { id: agent.id },
    toolId: AGENT_MANAGEMENT_TOOL_ID,
    method: "import_character_card",
    args: { url: "https://example.org/card.json", import_worldbook: false },
    operationId: crypto.randomUUID(),
  });
  const done = await client.waitForTask(receipt.id, {
    onApproval: async (task) => {
      approvals.push(task.approval!.details);
      return approvals.length === 1 ? "approve" : "deny";
    },
  });
  expect(fetchResource).toHaveBeenCalledTimes(1);
  expect(approvals).toMatchObject([
    { 地址: "https://example.org/card.json" },
    { 新建角色: "青绡" },
  ]);
  expect(done.status).toBe("failed");
  expect((await owner.agents.list()).agents).toHaveLength(1);
});

it("unpacks a confirmed card into a fresh chat directory and returns only the inventory and summary", async () => {
  const { invoke, agents } = await fixture();
  const source_path = path.join(home, "original.png");
  const bytes = cardPng();
  await fs.writeFile(source_path, bytes);
  const workspace = await getToolWorkDirectory(root, "chat");
  const unpack = (extra: Partial<ToolCallContext> = {}) =>
    invoke(
      "unpack_character_card",
      { source_path },
      { chatSessionId: "chat", ...extra }
    );
  await expect(unpack({ chatSessionId: undefined })).rejects.toMatchObject({
    code: "INVALID_ARGUMENTS",
  });
  await expect(
    unpack({
      requestApproval: async () => {
        throw Error("declined");
      },
    })
  ).rejects.toThrow("declined");
  await expect(fs.stat(workspace)).rejects.toMatchObject({ code: "ENOENT" });
  const result = await unpack();
  expect(path.dirname(result.directory)).toEqual(workspace);
  expect(JSON.stringify(result)).not.toContain("图书管理员");
  expect(result.files.sort()).toEqual(
    (await fs.readdir(result.directory)).sort()
  );
  const read = (name: string) =>
    fs.readFile(path.join(result.directory, name), "utf8");
  expect(JSON.parse(await read("worldbook.json"))).toEqual(
    tavern.data.character_book
  );
  expect(await read("presets.json")).toContain("图书管理员");
  expect(await read("greetings.json")).toContain("欢迎");
  expect(await read("regex.json")).toContain("转换");
  expect((await unpack()).directory).not.toBe(result.directory);
  expect(await fs.readFile(source_path)).toEqual(bytes);
  expect((await agents.list()).agents).toHaveLength(1);
});

it("lets the guide search and read the tail of a large worldbook through the chat tools", async () => {
  const { owner, agent, client, fetchResource } = await guideFixture();
  const book = {
    entries: [{ content: "资料".repeat(360000) }, { content: "尾页线索" }],
  };
  fetchResource.mockImplementationOnce(
    async () =>
      new Response(
        JSON.stringify({
          ...tavern,
          data: { ...tavern.data, character_book: book },
        })
      )
  );
  const submit = async (
    toolId: string,
    method: string,
    args: ToolArguments
  ) => {
    const task = await owner.tools.submitOwnedAgent(
      {
        operationId: crypto.randomUUID(),
        toolId,
        method,
        args,
        agent: { id: agent.id },
      },
      {
        kind: "chatGeneration",
        sessionId: "reading",
        generationId: crypto.randomUUID(),
      }
    );
    const done = await client.waitForTask(task.id, {
      onApproval: async () => "approve",
    });
    expect(done).toMatchObject({ status: "completed" });
    return done.result as ToolArguments;
  };
  const { directory, files } = await submit(
    AGENT_MANAGEMENT_TOOL_ID,
    "unpack_character_card",
    { url: "https://example.org/card.json" }
  );
  const search = await submit("aio-file-operator", "search_content", {
    directoryPath: directory,
    query: "尾页线索",
  });
  const [hit] = (
    search.data as { matches: { relativePath: string; lineNumber: number }[] }
  ).matches;
  expect(files).toContain(hit.relativePath);
  const read = await submit("aio-file-operator", "read_file", {
    path: path.join(directory as string, hit.relativePath),
    startLine: hit.lineNumber,
    endLine: hit.lineNumber,
  });
  expect(read.data).toMatchObject({
    content: expect.stringContaining("尾页线索"),
  });
});
