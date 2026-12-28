// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import yaml from "js-yaml";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import {
  AGENT_EXPORT_TOOL,
  type AgentExportCommand,
} from "../../shared/runtime/agent-exports";
import { AGENT_ASSET_INPUT_DIRECTORY } from "../../shared/runtime/agent-assets";
import {
  AGENT_IMPORT_TOOL,
  type AgentImportResult,
} from "../../shared/runtime/agent-imports";
import { PUBLIC_LIBRARY, profileLibrary } from "../../shared/agents/library";
import { qualifiedAssetNamespace } from "../../shared/agents/exchange-format";
import { createDefaultUserProfileConfig } from "../../shared/user-profiles/types";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  DEFAULT_AGENT_EXTENSION_CONFIG,
  type ChatAgent,
} from "../../shared/agents/types";
import { embedAgentBundle } from "./export-png";
let home: string,
  root: string,
  external: string,
  runtime: BackgroundRuntimeServices;
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const fixture = (id = "one", name = "Agent"): ChatAgent => ({
  id,
  name,
  profileId: "profile",
  modelId: "model",
  createdAt: "2026-11-10T00:00:00Z",
  parameters: { temperature: 1 },
  presetMessages: [],
  greetings: [],
  toolCallConfig: structuredClone(DEFAULT_TOOL_CALL_CONFIG),
  extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
});
const client = () =>
  createBackendToolsClient({
    call: async (method, payload) => {
      const response = await runtime.dispatch(
        {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: crypto.randomUUID(),
          method,
          payload,
        },
        {}
      );
      if (!response.ok)
        throw Object.assign(Error(response.error?.message), response.error);
      return response.result as never;
    },
  });
const save = async (agent: ChatAgent) => {
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: agent.repositoryRevision ?? null,
    agent,
  });
  return (await runtime.backend!.agents.get(agent.id))!;
};
const put = async (relative: string, content: string | Buffer) => {
  const target = path.join(root, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
};
const command = (
  agents: ChatAgent[],
  options: Partial<AgentExportCommand> = {}
): AgentExportCommand => ({
  agents: agents.map((a) => ({
    id: a.id,
    expectedRevision: a.repositoryRevision!,
  })),
  destination: path.join(external, "result.zip"),
  includeAssets: true,
  format: "json",
  exportType: "zip",
  ...options,
});
const submit = (args: AgentExportCommand) =>
  client().submit({
    operationId: crypto.randomUUID(),
    toolId: AGENT_EXPORT_TOOL,
    method: "export",
    args: args as never,
  });
const run = async (args: AgentExportCommand) => {
  const tools = client(),
    accepted = await submit(args);
  return tools.waitForTask(accepted.id);
};
const bundle = async (name = path.join(external, "result.zip")) =>
  JSZip.loadAsync(await fs.readFile(name));
const config = async (zip: JSZip, name: string) =>
  JSON.parse(await zip.file(name)!.async("string"));
beforeEach(async () => {
  home = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "aio-agent-exports-"))
  );
  root = path.join(home, "app");
  external = path.join(home, "exports");
  await fs.mkdir(root);
  await fs.mkdir(external);
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await runtime.shutdown();
  if (!path.basename(home).startsWith("aio-agent-exports-"))
    throw Error("Unsafe cleanup");
  await fs.rm(home, { recursive: true, force: true });
});
// These protect the interchange/publication contracts through public task submission, independent of UI implementation.
it("bundles saved configuration, typed assets and collision-safe worldbooks without scanning prose as paths", async () => {
  const one = fixture();
  one.icon = "avatar.png";
  one.avatarHistory = ["avatar.png", "old.png"];
  one.description = "agent.json";
  one.assets = [
    {
      id: "pic",
      path: "assets/pic.png",
      thumbnailPath: "assets/thumb.png",
      filename: "pic.png",
      type: "image",
    },
  ];
  one.presetMessages = [
    {
      id: "message",
      role: "system",
      content: "  source\n\n",
      metadata: { lastCalcHash: "runtime", contentTokens: 2, custom: "keep" },
      presetComposition: { version: 1, role: "system", blocks: [] },
    } as unknown as NonNullable<ChatAgent["presetMessages"]>[number],
  ];
  one.worldbookIds = ["book-a", "book-b"];
  for (const [id, name] of [
    ["book-a", "Book"],
    ["book-b", "book"],
  ])
    await runtime.worldbooks!.write({
      operationId: "create-" + id,
      changes: [
        {
          id,
          expectedRevision: null,
          metadata: { name },
          content: { entries: {}, metadata: { custom: id } },
        },
      ],
    });
  const a = await save(one),
    b = await save({ ...fixture("two", "agent"), worldbookIds: ["book-a"] });
  for (const name of [
    "avatar.png",
    "old.png",
    "assets/pic.png",
    "assets/thumb.png",
  ])
    await put("agent-manager/agents/one/" + name, pixel);
  const task = await run(command([a, b], { includeWorldbooks: true }));
  expect(task).toMatchObject({
    status: "completed",
    requestSummary: null,
    result: { count: 2, paths: [path.join(external, "result.zip")] },
  });
  const zip = await bundle(),
    data = await config(zip, "Agent.agent.json");
  expect(data).toMatchObject({
    type: "AIO_Agent_Package",
    packageFormatVersion: 1,
  });
  expect(data.agents[0].agentSchemaVersion).toBe(5);
  expect(data).not.toHaveProperty("version");
  expect(data.agents[0]).not.toHaveProperty("version");
  expect(data.requiredFeatures).toEqual([
    "preset-composition-v1",
    "ordered-message-content-v1",
  ]);
  expect(data.agents[0]).toMatchObject({
    description: "agent.json",
    icon: "avatar.png",
    avatarHistory: ["avatar.png", "old.png"],
    presetMessages: [
      {
        content: [{ id: "legacy-text", type: "text", text: "  source\n\n" }],
        metadata: { custom: "keep" },
      },
    ],
  });
  expect(data.agents[0]).not.toHaveProperty("repositoryRevision");
  expect(data.agents[0]).not.toHaveProperty("profileId");
  expect(await zip.file("Agent/old.png")!.async("nodebuffer")).toEqual(pixel);
  expect(await zip.file("Agent/assets/pic.png")!.async("nodebuffer")).toEqual(
    pixel
  );
  expect(zip.file("agent.json")).toBeNull();
  expect(zip.file("agent_1.agent.json")).not.toBeNull();
  expect(
    data.agents[0].bundledWorldbooks.map(
      (b: { fileName: string }) => b.fileName
    )
  ).toEqual(["worldbooks/Book.json", "worldbooks/book_1.json"]);
  expect(
    JSON.parse(await zip.file("worldbooks/book_1.json")!.async("string"))
      .metadata.custom
  ).toBe("book-b");
});
it("round-trips a ZIP with two 33 MiB assets", async () => {
  const assets = ["a.bin", "b.bin"].map((filename) => ({
    id: filename,
    path: "assets/" + filename,
    filename,
    type: "file" as const,
  }));
  const agent = await save({ ...fixture(), assets });
  const sample = Buffer.alloc(33 * 1024 * 1024);
  for (const asset of assets)
    await put("agent-manager/agents/one/" + asset.path, sample.fill(asset.id));
  const task = await run(command([agent]));
  expect(task.status, JSON.stringify(task.error)).toBe("completed");
  const zip = await bundle();
  for (const asset of assets) {
    const data = await zip.file(asset.path)!.async("nodebuffer");
    expect(data.equals(sample.fill(asset.id))).toBe(true);
  }
});
it("exports available avatar history from imported paths without changing the saved history", async () => {
  const icon = "assets/import-1/assets/current.png";
  const avatarHistory = [
    "missing.png",
    "appdata://agent-manager/agents/one/" + icon,
    "appdata://llm-chat/agents/one/old.png",
    "appdata://agent-manager/agents/other/foreign.png",
  ];
  const agent = await save({ ...fixture(), icon, avatarHistory });
  await put("agent-manager/agents/one/" + icon, pixel);
  await put("agent-manager/agents/one/old.png", pixel);
  expect((await run(command([agent]))).status).toBe("completed");
  const zip = await bundle();
  expect((await config(zip, "Agent.agent.json")).agents[0]).toMatchObject({
    icon: "current.png",
    avatarHistory: ["current.png", "old.png"],
  });
  for (const name of ["current.png", "old.png"])
    expect(await zip.file(name)!.async("nodebuffer")).toEqual(pixel);
  expect((await runtime.backend!.agents.get(agent.id))!.avatarHistory).toEqual(
    avatarHistory
  );
});
it("publishes a complete YAML folder, embeds worldbooks and keeps an existing export intact", async () => {
  await runtime.worldbooks!.write({
    operationId: "create",
    changes: [
      {
        id: "book",
        expectedRevision: null,
        metadata: { name: "世界书" },
        content: { entries: {}, metadata: { extension: { keep: true } } },
      },
    ],
  });
  const a = await save({ ...fixture(), worldbookIds: ["book"] });
  const destination = path.join(external, "folder"),
    args = command([a], {
      destination,
      exportType: "folder",
      format: "yaml",
      separateFolders: true,
      includeWorldbooks: true,
      embedWorldbooks: true,
    });
  expect((await run(args)).status).toBe("completed");
  const exported = yaml.load(
    await fs.readFile(path.join(destination, "Agent/Agent.agent.yaml"), "utf8")
  ) as { agents: { bundledWorldbooks: unknown[] }[] };
  expect(exported.agents[0].bundledWorldbooks).toMatchObject([
    { name: "世界书", content: { metadata: { extension: { keep: true } } } },
  ]);
  expect((await run(args)).status).toBe("failed");
  expect(
    yaml.load(
      await fs.readFile(
        path.join(destination, "Agent/Agent.agent.yaml"),
        "utf8"
      )
    )
  ).toEqual(exported);
  expect((await fs.readdir(external)).sort()).toEqual(["folder"]);
});
it("exports single and batch config files while ignoring optional resources in file mode", async () => {
  const a = await save({
      ...fixture(),
      assets: [
        {
          id: "missing",
          path: "assets/missing",
          filename: "missing",
          type: "file",
        },
      ],
      worldbookIds: ["missing-book"],
    }),
    b = await save(fixture("two", "agent"));
  const target = path.join(external, "one.json");
  await fs.writeFile(target, "original");
  expect(
    (
      await run(
        command([a], {
          destination: target,
          exportType: "file",
          includeWorldbooks: true,
        })
      )
    ).status
  ).toBe("completed");
  expect(JSON.parse(await fs.readFile(target, "utf8")).agents[0].name).toBe(
    "Agent"
  );
  const task = await run(
    command([a, b], {
      destination: external,
      exportType: "file",
      separateFolders: true,
    })
  );
  expect(task.status).toBe("completed");
  expect(
    JSON.parse(
      await fs.readFile(
        path.join(external, "agent_1/agent_1.agent.json"),
        "utf8"
      )
    ).agents[0].name
  ).toBe("agent");
});
it("writes a compatible PNG bundle, replaces old embedded data and rejects malformed previews before writing", async () => {
  const a = await save(fixture()),
    target = path.join(external, "agent.png");
  const old = embedAgentBundle(pixel, Buffer.from("old bundle"));
  const task = await run(
    command([a], {
      destination: target,
      exportType: "png",
      preview: { kind: "bytes", data: old.toString("base64") },
    })
  );
  expect(task.status).toBe("completed");
  const bytes = await fs.readFile(target);
  let offset = 8;
  const payloads: string[] = [];
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    if (
      bytes.toString("ascii", offset + 4, offset + 8) === "tEXt" &&
      bytes.toString("ascii", offset + 8, offset + 13) === "aiob\0"
    )
      payloads.push(bytes.toString("ascii", offset + 13, offset + 8 + length));
    offset += length + 12;
  }
  expect(payloads).toHaveLength(1);
  const metadata = JSON.parse(
    Buffer.from(payloads[0], "base64").toString("utf8")
  );
  expect(metadata.type).toBe("AIO_Agent_Bundle");
  const zip = await JSZip.loadAsync(Buffer.from(metadata.data, "base64"));
  expect((await config(zip, "Agent.agent.json")).agents[0].name).toBe("Agent");
  const bad = command([a], {
    destination: target,
    exportType: "png",
    preview: { kind: "bytes", data: pixel.subarray(0, -5).toString("base64") },
  });
  expect((await run(bad)).status).toBe("failed");
  expect(await fs.readFile(target)).toEqual(bytes);
});
it("rejects stale saved selections, missing bound assets, unsafe private paths and application-owned destinations", async () => {
  let a = await save(fixture());
  const stale = command([a]);
  a = await save({ ...a, description: "new" });
  expect((await run(stale)).status).toBe("failed");
  a = await save({ ...a, icon: "missing.png", avatarHistory: ["missing.png"] });
  expect((await run(command([a]))).status).toBe("failed");
  a = await save({ ...a, icon: undefined, avatarHistory: ["../old.png"] });
  expect((await run(command([a]))).status).toBe("failed");
  a = await save({ ...a, avatarHistory: [] });
  for (const relative of [
    "assets/missing",
    "../agent.json",
    "assets/link/private.txt",
  ]) {
    a = await save({
      ...a,
      assets: [{ id: "file", path: relative, filename: "file", type: "file" }],
    });
    if (relative.includes("link")) {
      await fs.mkdir(path.join(root, "agent-manager/agents/one/assets"), {
        recursive: true,
      });
      await fs.writeFile(path.join(external, "private.txt"), "private");
      await fs.symlink(
        external,
        path.join(root, "agent-manager/agents/one/assets/link"),
        process.platform === "win32" ? "junction" : "dir"
      );
    }
    expect((await run(command([a]))).status).toBe("failed");
  }
  expect(
    (
      await run(
        command([a], {
          destination: path.join(root, "stolen.zip"),
          includeAssets: false,
        })
      )
    ).status
  ).toBe("failed");
  expect(await fs.readdir(external)).toEqual(["private.txt"]);
});
it("freezes saved Agents and books for accepted work, and protects a target changed during assembly", async () => {
  await runtime.worldbooks!.write({
    operationId: "create",
    changes: [
      {
        id: "book",
        expectedRevision: null,
        metadata: { name: "Old" },
        content: { entries: {} },
      },
    ],
  });
  const a = await save({ ...fixture(), worldbookIds: ["book"] });
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const original = runtime.worldbooks!.readMany.bind(runtime.worldbooks);
  const spy = vi
    .spyOn(runtime.worldbooks!, "readMany")
    .mockImplementation(async (ids, signal) => {
      const saved = await original(ids, signal);
      await gate;
      return saved;
    });
  const receipt = await submit(
    command([a], { includeWorldbooks: true, embedWorldbooks: true })
  );
  await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());
  await save({ ...a, name: "Updated" });
  const book = await runtime.worldbooks!.read("book");
  await runtime.worldbooks!.write({
    operationId: "update",
    changes: [
      {
        id: "book",
        expectedRevision: book.revision,
        metadata: { name: "New" },
      },
    ],
  });
  release();
  expect((await client().waitForTask(receipt.id)).status).toBe("completed");
  expect(
    (await config(await bundle(), "Agent.agent.json")).agents[0]
      .bundledWorldbooks[0].name
  ).toBe("Old");
  const now = (await runtime.backend!.agents.get("one"))!,
    target = path.join(external, "guard.zip");
  await fs.writeFile(target, "initial");
  let resume!: () => void;
  const block = new Promise<void>((r) => (resume = r));
  spy.mockImplementation(async (ids, signal) => {
    const saved = await original(ids, signal);
    await block;
    return saved;
  });
  spy.mockClear();
  const pending = await submit(
    command([now], { destination: target, includeWorldbooks: true })
  );
  await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());
  await fs.writeFile(target, "external change");
  resume();
  expect((await client().waitForTask(pending.id)).status).toBe("failed");
  expect(await fs.readFile(target, "utf8")).toBe("external change");
});
it("settles explicit cancellation without publishing a partial export", async () => {
  const a = await save({ ...fixture(), worldbookIds: ["book"] });
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const spy = vi
    .spyOn(runtime.worldbooks!, "readMany")
    .mockImplementation(async () => {
      await gate;
      return [{ entries: {}, metadata: { name: "Book" } }];
    });
  const receipt = await submit(command([a], { includeWorldbooks: true }));
  await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());
  const cancelled = client().cancel(receipt.id);
  release();
  await cancelled;
  expect((await client().waitForTask(receipt.id)).status).toBe("cancelled");
  expect(await fs.readdir(external)).toEqual([]);
});

it("preserves earlier config outputs and the old second target when a later batch publication fails", async () => {
  const a = await save(fixture("first", "First")),
    b = await save(fixture("second", "Second"));
  const target = path.join(external, "Second.agent.json");
  await fs.writeFile(target, "old second target");
  const rename = fs.rename.bind(fs);
  let failed = false;
  vi.spyOn(fs, "rename").mockImplementation(async (source, destination) => {
    if (String(destination) === target && !failed) {
      failed = true;
      throw Object.assign(Error("Disk full"), { code: "ENOSPC" });
    }
    return rename(source, destination);
  });
  const task = await run(
    command([a, b], { destination: external, exportType: "file" })
  );
  expect(task).toMatchObject({
    status: "failed",
    error: { code: "AGENT_EXPORT_PARTIAL" },
    result: { paths: [path.join(external, "First.agent.json")] },
  });
  expect(
    JSON.parse(
      await fs.readFile(path.join(external, "First.agent.json"), "utf8")
    ).agents[0].name
  ).toBe("First");
  expect(await fs.readFile(target, "utf8")).toBe("old second target");
});

it("publishes Agent exports through a user-selected directory junction", async () => {
  const agent = await save(fixture());
  const volume = path.join(home, "mounted-exports");
  await fs.rename(external, volume);
  await fs.symlink(
    volume,
    external,
    process.platform === "win32" ? "junction" : "dir"
  );
  const task = await run(command([agent], { includeAssets: false }));
  expect(task.status).toBe("completed");
  expect(
    Object.keys(
      (
        await JSZip.loadAsync(
          await fs.readFile(path.join(volume, "result.zip"))
        )
      ).files
    ).length
  ).toBeGreaterThan(0);
});

it("exports ordered preset content losslessly and projects it only for legacy files", async () => {
  const parts = [
    { id: "a", type: "text" as const, text: " A" },
    { id: "r", type: "reasoning" as const, text: "Reason" },
    { id: "b", type: "text" as const, text: "B " },
  ];
  const agent = await save({
    ...fixture(),
    presetMessages: [
      {
        id: "preset",
        role: "assistant",
        parentId: null,
        childrenIds: [],
        status: "complete",
        content: parts,
      },
    ],
  });
  expect((await run(command([agent]))).status).toBe("completed");
  const ordered = await config(await bundle(), "Agent.agent.json");
  expect(ordered).toMatchObject({
    type: "AIO_Agent_Package",
    packageFormatVersion: 1,
    requiredFeatures: ["ordered-message-content-v1"],
    agents: [{ presetMessages: [{ content: parts }] }],
  });
  expect(ordered).not.toHaveProperty("name");
  const legacyPath = path.join(external, "legacy.zip");
  expect(
    (
      await run(
        command([agent], {
          destination: legacyPath,
          legacyMessageContent: true,
        })
      )
    ).status
  ).toBe("completed");
  const legacy = await config(await bundle(legacyPath), "Agent.agent.json");
  expect(legacy.agents[0]).not.toHaveProperty("agentSchemaVersion");
  expect(legacy).toMatchObject({
    type: "AIO_Agent_Export",
    version: 1,
    agents: [
      {
        presetMessages: [
          { content: " AB ", metadata: { reasoningContent: "Reason" } },
        ],
      },
    ],
  });
  expect(
    (await runtime.backend!.agents.get(agent.id))!.presetMessages![0].content
  ).toEqual(parts);
});

it("exports source identity and human-readable referenced libraries without permissions", async () => {
  const textOwner = await save(fixture("text-library", "Text library"));
  const fixedOwner = await save(fixture("fixed-library", "Fixed library"));
  const body = `![example](agent-asset://${textOwner.shortId}/default/happy)`;
  const agent = await save({
    ...fixture(),
    assetLibraries: [
      { agentId: fixedOwner.id, groupIds: ["emotes"] },
      { agentId: "unused-library" },
    ],
    greetings: [{ id: "greeting", role: "assistant", content: body }],
    presetMessages: [
      {
        id: "attachment",
        role: "system",
        parentId: null,
        childrenIds: [],
        status: "complete",
        content: [],
        presetAttachments: [
          {
            assetId: "happy",
            binding: { agentId: fixedOwner.id, entryId: "specific-entry" },
          },
        ],
      },
    ],
  });
  const task = await run(command([agent]));
  expect(task.status, JSON.stringify(task)).toBe("completed");
  const exported = (await config(await bundle(), "Agent.agent.json")).agents[0];
  const fixed = {
    agentId: fixedOwner.id,
    shortId: fixedOwner.shortId,
    name: "Fixed library",
  };
  expect(exported.assetNamespace).toEqual({
    agentId: agent.id,
    shortId: agent.shortId,
    name: agent.name,
  });
  expect(exported.assetDependencies).toEqual(
    expect.arrayContaining([
      fixed,
      {
        agentId: textOwner.id,
        shortId: textOwner.shortId,
        name: "Text library",
      },
    ])
  );
  expect(exported.assetDependencies).toHaveLength(2);
  expect(exported.presetMessages[0].presetAttachments[0].binding).toEqual({
    ...fixed,
    entryId: "specific-entry",
  });
  expect(exported.greetings[0].content).toBe(body);
  expect(exported).not.toHaveProperty("assetLibraries");
});

it("keeps references to local image libraries when importing an exported card", async () => {
  const { userProfiles, imageLibraries, agents } = runtime.backend!;
  const profile = {
    ...createDefaultUserProfileConfig(),
    id: "library-owner",
    name: "Owner",
    createdAt: new Date().toISOString(),
  };
  const { revision } = await userProfiles.save({
    profile,
    expectedRevision: null,
    operationId: crypto.randomUUID(),
  });
  const personalId = profileLibrary(profile.id);
  const libraries = await imageLibraries.identities();
  const personal = libraries.find(({ id }) => id === personalId)!;
  const shared = libraries.find(({ id }) => id === PUBLIC_LIBRARY)!;
  const reference = (code: string) => `aio-asset://${code}/default/happy`;
  const text = `![mine](${reference(personal.shortId!)}) ![shared](${reference(shared.shortId!)})`;
  const agent = await save({ ...fixture(), description: text });
  const exported = await run(command([agent]));
  expect(exported.status, JSON.stringify(exported)).toBe("completed");
  const [configEntry] = (await config(await bundle(), "Agent.agent.json"))
    .agents;
  expect(configEntry.assetDependencies).toEqual([
    { agentId: personalId, shortId: personal.shortId, name: profile.name },
    { agentId: PUBLIC_LIBRARY, shortId: shared.shortId, name: shared.name },
  ]);

  const importCard = async () => {
    const input = `${AGENT_ASSET_INPUT_DIRECTORY}/${crypto.randomUUID()}.bin`;
    await put(input, Buffer.alloc(0));
    const tools = client();
    const accepted = await tools.submit({
      operationId: crypto.randomUUID(),
      toolId: AGENT_IMPORT_TOOL,
      method: "import",
      args: {
        source: { kind: "path", path: path.join(root, input) },
        entries: [
          {
            mode: "create",
            name: "Imported",
            profileId: agent.profileId,
            modelId: agent.modelId,
            config: configEntry,
            files: [],
            worldbooks: [],
          },
        ],
      },
    });
    const task = await tools.waitForTask(accepted.id);
    expect(task.status, JSON.stringify(task)).toBe("completed");
    const result = task.result as unknown as AgentImportResult;
    return agents.get(result.saved[0].id);
  };
  expect((await importCard())?.description).toBe(text);

  await userProfiles.delete({
    id: profile.id,
    expectedRevision: revision,
    operationId: crypto.randomUUID(),
  });
  const qualified = qualifiedAssetNamespace({
    agentId: personalId,
    shortId: personal.shortId,
  });
  expect((await importCard())?.description).toBe(
    text.replace(reference(personal.shortId!), reference(qualified))
  );
});

it("exports the knowledge macro without local grants or unshared worldbooks", async () => {
  const data = {
    ...fixture(),
    agentVersion: "7.5",
    knowledgeAccess: {
      enabled: true,
      allowedLibraryIds: ["local-library"],
      allowSearchAll: true,
      allowDocumentRead: true,
      allowResearch: false,
    },
    presetMessages: [
      {
        id: "directory",
        role: "system" as const,
        status: "complete" as const,
        parentId: null,
        childrenIds: [],
        content: [
          { id: "text", type: "text" as const, text: "{{knowledge_list}}" },
        ],
      },
    ],
    moduleConfig: { future: { enabled: false } },
    modelCombo: "local:model",
    bundledWorldbooks: [
      { name: "Old", content: { entries: {}, metadata: { name: "Private" } } },
    ],
    worldbookIds: ["stale"],
  };
  const agent = await save(data);
  const destination = path.join(external, "portable.json");
  expect(
    (await run(command([agent], { destination, exportType: "file" }))).status
  ).toBe("completed");
  const [saved] = JSON.parse(await fs.readFile(destination, "utf8")).agents;
  expect(saved).toMatchObject({
    agentVersion: "7.5",
    moduleConfig: data.moduleConfig,
    knowledgeAccess: {
      enabled: false,
      allowedLibraryIds: [],
      allowSearchAll: false,
    },
    presetMessages: [{ content: [{ text: "{{knowledge_list}}" }] }],
  });
  expect(saved.bundledWorldbooks).toBeUndefined();
  expect(saved.worldbookIds).toBeUndefined();
  expect(saved.modelCombo).toBeUndefined();
  expect(await runtime.backend!.agents.get(agent.id)).toHaveProperty(
    "bundledWorldbooks",
    data.bundledWorldbooks
  );
});
