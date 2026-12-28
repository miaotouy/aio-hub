// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import {
  AGENT_IMPORT_TOOL,
  type AgentImportEntry,
  type AgentImportResult,
} from "../../shared/runtime/agent-imports";
import {
  AGENT_COPY_TOOL,
  type AgentCopyResult,
} from "../../shared/runtime/agent-copies";
import {
  AGENT_ASSET_INPUT_DIRECTORY,
  AGENT_ASSET_TOOL,
} from "../../shared/runtime/agent-assets";
import type { ToolArguments, JsonValue } from "../../shared/runtime/tools";
import { resolveMessageAsset } from "../../shared/agents/asset-bindings";
import { getMessageText } from "../../shared/chat/message-parts";
import { AgentRepository } from "./repository";
import * as transfer from "../file-operator/transfer";
let root: string, runtime: BackgroundRuntimeServices;
const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const client = () =>
  createBackendToolsClient({
    call: async (method, payload) => {
      const result = await runtime.dispatch(
        {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: crypto.randomUUID(),
          method,
          payload,
        },
        {}
      );
      if (!result.ok)
        throw Object.assign(Error(result.error?.message), result.error);
      return result.result as never;
    },
  });
const config = (name = "Imported") => ({
  name,
  parameters: { temperature: 0.3 },
  presetMessages: [
    {
      id: "prompt",
      role: "system",
      content: "  <description>内容</description>\r\n{{CHAR}} <user> ",
      status: "complete",
    },
  ],
  category: "编程",
  plugin: { keep: true },
});
const entry = (
  overrides: Partial<AgentImportEntry> = {}
): AgentImportEntry => ({
  mode: "create",
  name: "Imported",
  profileId: "profile",
  modelId: "model",
  config: config(),
  files: [],
  worldbooks: [],
  ...overrides,
});
const book = (text = "fact") => ({
  entries: { "0": { uid: 0, key: ["key"], content: text } },
  metadata: { name: "Shared" },
});
async function input(entries: AgentImportEntry[], bytes = Buffer.alloc(0)) {
  const source = path.join(
    root,
    AGENT_ASSET_INPUT_DIRECTORY,
    crypto.randomUUID() + ".bin"
  );
  await fs.mkdir(path.dirname(source), { recursive: true });
  await fs.writeFile(source, bytes);
  return JSON.parse(
    JSON.stringify({ source: { kind: "path", path: source }, entries })
  ) as ToolArguments;
}
const run = async (args: ToolArguments, operationId = crypto.randomUUID()) => {
  const task = await client().submit({
    toolId: AGENT_IMPORT_TOOL,
    method: "import",
    args,
    operationId,
  });
  return client().waitForTask(task.id);
};
const result = (task: { result?: JsonValue }) =>
  task.result as unknown as AgentImportResult;
async function savedAgent(configOverrides: Record<string, JsonValue> = {}) {
  const task = await run(
    await input([entry({ config: { ...config(), ...configOverrides } })])
  );
  expect(task.status, JSON.stringify(task)).toBe("completed");
  return (await runtime.backend!.agents.get(result(task).saved[0].id))!;
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-agent-import-"));
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await runtime.shutdown();
  if (!path.basename(root).startsWith("aio-agent-import-"))
    throw Error("unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
// Protect accepted import lifecycle, saved version boundaries and domain-owned interpretation.
it("remaps a batch's forward references while shielding external and unidentified short codes", async () => {
  const occupied = await savedAgent({
    assetNamespace: { agentId: "other-role", shortId: "taken123" },
  });
  const externalCollision = await savedAgent({
    assetNamespace: { agentId: "local-lookalike", shortId: "ext00001" },
  });
  expect(occupied.shortId).toBe("taken123");
  expect(externalCollision.shortId).toBe("ext00001");
  const local = await savedAgent();
  const assets = [
    {
      id: "happy",
      entryId: "package-entry",
      path: "assets/happy.png",
      filename: "happy.png",
      type: "image",
    },
  ];
  const external = {
    agentId: "absent-role",
    shortId: "ext00001",
    name: "外部角色",
  };
  const text = "agent-asset://taken123/default/happy";
  const targetText = `agent-asset://${local.shortId}/default/happy`;
  const task = await run(
    await input(
      [
        entry({
          config: {
            ...config("Viewer"),
            id: "preflight-key",
            shortId: "override",
            assetLibraries: [{ agentId: local.id }],
            assetNamespace: { agentId: "package-viewer", shortId: "viewer01" },
            assetDependencies: [
              { agentId: "package-library", shortId: "taken123" },
              external,
              { agentId: local.id, shortId: "other123" },
            ],
            presetMessages: [
              {
                ...config().presetMessages[0],
                content: text,
                presetAttachments: [
                  { assetId: "happy" },
                  {
                    assetId: "happy",
                    binding: {
                      agentId: "package-library",
                      entryId: "package-entry",
                    },
                  },
                  {
                    assetId: "happy",
                    binding: {
                      agentId: external.agentId,
                      entryId: "external-entry",
                    },
                  },
                ],
              },
            ],
            greetings: [
              {
                id: "hello",
                role: "assistant",
                content:
                  "![a](agent-asset://self/default/happy) ![b](agent-asset://ext00001/default/happy) ![c](agent-asset://unknown1/default/happy) ![d](agent-asset://other123/default/happy)",
              },
            ],
          },
        }),
        entry({
          config: {
            ...config("Library"),
            assetNamespace: { agentId: "package-library", shortId: "taken123" },
            assets,
            description: text,
          },
          files: [{ path: "assets/happy.png", offset: 0, size: pixel.length }],
        }),
      ],
      pixel
    )
  );
  expect(task.status, JSON.stringify(task)).toBe("completed");
  const [viewer, library] = await Promise.all(
    result(task).saved.map(({ id }) => runtime.backend!.agents.get(id))
  );
  expect(viewer?.shortId).toBe("viewer01");
  expect(viewer?.assetLibraries).toBeUndefined();
  expect(viewer).not.toHaveProperty("assetNamespace");
  expect(library?.shortId).not.toBe(occupied.shortId);
  expect(library?.assets?.[0].entryId).not.toBe("package-entry");
  const remappedText = `agent-asset://${library?.shortId}/default/happy`;
  expect(getMessageText(viewer!.presetMessages![0])).toBe(remappedText);
  expect(library?.description).toBe(remappedText);
  expect(viewer?.presetMessages?.[0].presetAttachments).toMatchObject([
    { assetId: "happy" },
    {
      binding: {
        agentId: library!.id,
        entryId: library!.assets![0].entryId,
        shortId: library!.shortId,
      },
    },
    { binding: { ...external, entryId: "external-entry" } },
  ]);
  expect(
    viewer?.presetMessages?.[0].presetAttachments?.[0].binding
  ).toBeUndefined();
  expect(viewer?.greetings?.[0].content).toBe(
    `![a](agent-asset://self/default/happy) ![b](agent-asset://ext00001~absent-role/default/happy) ![c](agent-asset://unbound~unknown1/default/happy) ![d](${targetText})`
  );
});

it("preserves the selected role's namespace and local grants when applying an imported card", async () => {
  const current = await savedAgent();
  const agents = runtime.backend!.agents;
  const assetLibraries = [
    { agentId: "approved-library", groupIds: ["emotes"] },
  ];
  const receipt = await agents.save({
    agent: { ...current, assetLibraries },
    expectedRevision: current.repositoryRevision!,
    operationId: crypto.randomUUID(),
  });
  const task = await run(
    await input([
      entry({
        mode: "overwrite",
        target: { id: current.id, revision: receipt.revision },
        config: {
          ...config(),
          shortId: "other001",
          chatAppearance: {
            activeId: "own",
            profiles: [
              { id: "own", name: "Own", layers: [], css: ".chat-input{}" },
            ],
          },
          assetLibraries: [{ agentId: "unapproved-library" }],
          assetNamespace: { agentId: "original-role", shortId: "origin01" },
          description: "agent-asset://origin01/default/happy",
        },
      }),
    ])
  );
  expect(task.status, JSON.stringify(task)).toBe("completed");
  expect(await agents.get(current.id)).toMatchObject({
    shortId: current.shortId,
    chatAppearance: {
      disabled: true,
      activeId: "own",
      profiles: [{ css: ".chat-input{}" }],
    },
    assetLibraries,
    description: `agent-asset://${current.shortId}/default/happy`,
  });
});

it("persists complete Agents with resources, shared books and opaque native preset bodies before reporting completion", async () => {
  const composed = {
    id: "composed",
    role: "system",
    content: "",
    status: "complete",
    presetComposition: {
      version: 1,
      separator: "\r\n",
      parts: [
        {
          id: "choice",
          kind: "choice",
          selectedOptionId: "a",
          options: [
            { id: "a", content: "  {{CHAR}} <user>\r\n" },
            { id: "b", content: "<char>未选中</char>" },
          ],
        },
      ],
    },
  };
  const messages = [
    ...config().presetMessages,
    {
      id: "disabled",
      role: "system",
      content: "other",
      status: "complete",
      groupId: "g",
      isEnabled: true,
    },
    composed,
  ];
  const args = await input(
    [
      entry({
        config: {
          ...config(),
          icon: "avatar.png",
          avatarHistory: ["assets/avatar.png"],
          assetCollection: { enabled: true, group: "g" },
          assetImageAccess: [
            {
              group: "g",
              vision: ["local"],
              transcription: [],
              generation: [],
            },
          ],
          assetGroups: [
            { id: "g", displayName: "Group", icon: "assets/avatar.png" },
          ],
          assets: [
            {
              id: "p",
              path: "assets/pic.png",
              thumbnailPath: "assets/avatar.png",
              filename: "pic.png",
              type: "image",
            },
          ],
          description: "assets/pic.png",
          presetMessages: messages,
          presetGroups: [
            {
              id: "g",
              name: "Disabled",
              selectionMode: "radio",
              enabled: false,
            },
          ],
        },
        files: [
          { path: "assets/avatar.png", offset: 0, size: pixel.length },
          { path: "assets/pic.png", offset: pixel.length, size: pixel.length },
        ],
        worldbooks: [{ name: "Shared", content: book(), normalize: false }],
      }),
      entry({
        name: "Second",
        config: config("Second"),
        worldbooks: [{ name: "Shared", content: book(), normalize: false }],
      }),
    ],
    Buffer.concat([pixel, pixel])
  );
  const operationId = crypto.randomUUID(),
    task = await run(args, operationId);
  expect(task.status, JSON.stringify(task)).toBe("completed");
  expect(task.requestSummary).toBeNull();
  const output = result(task);
  expect(output.saved).toHaveLength(2);
  expect(output.failed).toEqual([]);
  expect(output.pending).toEqual([]);
  const first = (await runtime.backend!.agents.get(output.saved[0].id))!,
    second = (await runtime.backend!.agents.get(output.saved[1].id))!;
  expect(first.repositoryRevision).toBe(1);
  expect(first).not.toHaveProperty("assetCollection");
  expect(first).not.toHaveProperty("assetImageAccess");
  expect(first.category).toBe("expert");
  expect((first as unknown as Record<string, unknown>).plugin).toEqual({
    keep: true,
  });
  expect(first.parameters!.maxTokens).toBeGreaterThan(0);
  expect(first.presetMessages![0].content).toEqual([
    { id: "legacy-text", type: "text", text: messages[0].content },
  ]);
  expect(first.presetMessages![1].isEnabled).toBe(false);
  expect(first.presetMessages![2]).toEqual({ ...composed, content: [] });
  expect(first.description).toBe("assets/pic.png");
  expect(first.worldbookIds).toHaveLength(1);
  expect(first.worldbookIds).toEqual(second.worldbookIds);
  expect((await runtime.worldbooks!.list()).items).toHaveLength(1);
  const folder = output.saved[0].directory!;
  expect(first.icon).toBe(folder + "/assets/avatar.png");
  expect(first.avatarHistory![0]).toBe(
    "appdata://agent-manager/agents/" +
      first.id +
      "/" +
      folder +
      "/assets/avatar.png"
  );
  expect(
    await fs.readFile(
      path.join(root, "agent-manager/agents", first.id, first.assets![0].path)
    )
  ).toEqual(pixel);
  const persisted = JSON.parse(
    await fs.readFile(
      path.join(root, "agent-manager/agents", first.id, "agent.json"),
      "utf8"
    )
  );
  expect(persisted.worldbookIds).toEqual(first.worldbookIds);
  expect(
    (
      await client().submit({
        toolId: AGENT_IMPORT_TOOL,
        method: "import",
        args,
        operationId,
      })
    ).id
  ).toBe(task.id);
  await runtime.shutdown();
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
  expect((await client().read(task.id)).snapshot.status).toBe("completed");
  expect((await runtime.backend!.agents.list()).agents).toHaveLength(2);
});
it.each(["merge", "overwrite"] as const)(
  "owns %s upgrade policy while retaining durable identity and original resources",
  async (mode) => {
    const created = await run(
      await input([
        entry({
          worldbooks: [
            { name: "First book", content: book("original"), normalize: false },
          ],
          config: {
            ...config(),
            icon: "old.png",
            tags: ["local"],
            description: "old description",
            presetOrigin: { id: "translator", baseVersion: "1.0.0" },
            parameters: { temperature: 1, topP: 0.9 },
            presetSources: ["worldbook"],
            profileId: "old-profile",
            modelId: "old-model",
          },
        }),
      ])
    );
    const current = (await runtime.backend!.agents.get(
      result(created).saved[0].id
    ))!;
    expect(current.presetOrigin).toBeUndefined();
    const previous = current.worldbookIds![0];
    const original = path.join(
      root,
      "agent-manager/agents",
      current.id,
      "old.png"
    );
    await fs.writeFile(original, pixel);
    const task = await run(
      await input(
        [
          entry({
            mode,
            target: { id: current.id, revision: current.repositoryRevision! },
            name: undefined,
            profileId: undefined,
            modelId: undefined,
            config: {
              name: "Incoming",
              icon: "assets/avatar.png",
              tags: ["incoming"],
              parameters: { temperature: 0.1 },
              presetMessages: [],
              description: "new description",
              presetOrigin: { id: "translator", baseVersion: "2.0.0" },
              worldbookIds: ["foreign"],
            },
            files: [
              { path: "assets/avatar.png", offset: 0, size: pixel.length },
            ],
            worldbooks: [
              {
                content: {
                  entries: [
                    { id: 0, content: "<char> {{USER}}", keys: ["key"] },
                  ],
                  metadata: { name: "Upgrade" },
                },
                normalize: true,
              },
            ],
          }),
        ],
        pixel
      )
    );
    expect(task.status, JSON.stringify(task)).toBe("completed");
    const after = (await runtime.backend!.agents.get(current.id))!;
    expect(after.id).toBe(current.id);
    expect(after.createdAt).toBe(current.createdAt);
    expect(after.repositoryRevision).toBe(2);
    expect(after.presetOrigin).toBeUndefined();
    expect(after.presetSources).toEqual([]);
    expect(await fs.readFile(original)).toEqual(pixel);
    if (mode === "merge") {
      expect(after.name).toBe(current.name);
      expect(after.icon).toBe("old.png");
      expect(after.description).toBe("old description");
      expect(after.tags).toEqual(["local", "incoming"]);
      expect(after.parameters).toMatchObject({ temperature: 0.1, topP: 0.9 });
      expect(after.worldbookIds).toContain(previous);
    } else {
      expect(after.name).toBe("Incoming");
      expect(after.icon).toContain("assets/import-");
      expect(after.description).toBe("new description");
      expect(after.tags).toEqual(["incoming"]);
      expect(after.parameters!.topP).toBeUndefined();
    }
    expect(after.worldbookIds).toHaveLength(mode === "merge" ? 2 : 1);
    const wb = await runtime.worldbooks!.read(
      after.worldbookIds!.find((id) => id !== previous)!
    );
    expect(wb.content.entries["0"].content).toBe("{{char}} {{user}}");
  }
);
it.each(["merge", "overwrite"] as const)(
  "keeps local files readable after %s of a copy with another installation's config",
  async (mode) => {
    const asset = {
      id: "smile",
      filename: "笑.png",
      type: "image",
      path: "assets/笑.png",
      thumbnailPath: "assets/.thumbnails/笑.jpg",
    };
    const original = await run(
      await input(
        [
          entry({
            config: { ...config(), assets: [asset] },
            files: [asset.path, asset.thumbnailPath].map((path, i) => ({
              path,
              offset: i * pixel.length,
              size: pixel.length,
            })),
          }),
        ],
        Buffer.concat([pixel, pixel])
      )
    );
    const copy = await client().submit({
      toolId: AGENT_COPY_TOOL,
      method: "copy",
      operationId: crypto.randomUUID(),
      args: { id: result(original).saved[0].id, expectedRevision: 1 },
    });
    const target = (await client().waitForTask(copy.id))
      .result as unknown as AgentCopyResult;
    const task = await run(
      await input([
        entry({
          mode,
          target: { id: target.id, revision: target.revision },
          config: {
            ...config(),
            assets: [
              {
                ...asset,
                description: "新描述",
                group: "faces",
                path: "assets/import-other/" + asset.path,
                thumbnailPath: "assets/import-other/" + asset.thumbnailPath,
              },
            ],
          },
        }),
      ])
    );
    expect(task.status, JSON.stringify(task)).toBe("completed");
    const saved = (await runtime.backend!.agents.get(target.id))!.assets![0];
    expect(saved).toMatchObject({ description: "新描述", group: "faces" });
    for (const relative of [saved.path, saved.thumbnailPath!]) {
      const file = await client().query<string>(AGENT_ASSET_TOOL, "path", {
        agentId: target.id,
        path: relative,
      });
      expect(file).toContain(target.id);
      expect(await fs.readFile(file)).toEqual(pixel);
    }
  }
);
it.each(["update", "overwrite"] as const)(
  "keeps the local imported avatar on a configuration-only %s without an asset list",
  async (mode) => {
    const icon = "avatar-1770695141721.png";
    const created = await run(
      await input(
        [
          entry({
            config: { ...config(), icon },
            files: [{ path: `assets/${icon}`, offset: 0, size: pixel.length }],
          }),
        ],
        pixel
      )
    );
    const target = result(created).saved[0];
    const previous = (await runtime.backend!.agents.get(target.id))!.icon!;
    const task = await run(
      await input([
        entry({
          mode,
          target: { id: target.id, revision: target.revision },
          config: { ...config(), icon },
        }),
      ])
    );
    expect(task.status, JSON.stringify(task)).toBe("completed");
    const saved = (await runtime.backend!.agents.get(target.id))!;
    expect(saved.icon).toBe(previous);
    expect(
      await fs.readFile(
        path.join(root, "agent-manager/agents", target.id, saved.icon!)
      )
    ).toEqual(pixel);
  }
);
it("replays a renamed and moved asset after a bundled overwrite with a foreign entry ID", async () => {
  const filename = crypto.randomUUID() + ".png";
  const asset = {
    id: "测试图像",
    filename,
    path: `assets/${filename}`,
    type: "image",
  };
  const files = [{ path: asset.path, offset: 0, size: pixel.length }];
  const created = await run(
    await input(
      [entry({ config: { ...config(), assets: [asset] }, files })],
      pixel
    )
  );
  const agents = runtime.backend!.agents;
  const current = (await agents.get(result(created).saved[0].id))!;
  const original = current.assets![0];
  const ref = "agent-asset://self/default/测试图像";
  const bindings = {
    [ref]: { agentId: current.id, entryId: original.entryId! },
  };
  const assetGroups = [{ id: "faces", displayName: "表情" }];
  const renamed = { id: "改名实验", group: "faces" };
  const receipt = await agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: current.repositoryRevision!,
    agent: { ...current, assetGroups, assets: [{ ...original, ...renamed }] },
  });
  const task = await run(
    await input(
      [
        entry({
          mode: "overwrite",
          target: { id: current.id, revision: receipt.revision },
          files,
          config: {
            ...config(),
            assetGroups,
            assetNamespace: { agentId: "source", shortId: "source01" },
            assets: [{ ...asset, ...renamed, entryId: "source-entry" }],
          },
        }),
      ],
      pixel
    )
  );
  expect(task.status, JSON.stringify(task)).toBe("completed");
  const saved = (await agents.get(current.id))!;
  const restored = resolveMessageAsset(ref, saved, bindings)?.asset;
  expect(restored).toMatchObject({ ...renamed, entryId: original.entryId });
  expect(
    await fs.readFile(
      path.join(root, "agent-manager/agents", current.id, restored!.path)
    )
  ).toEqual(pixel);
});

it("repairs earlier YAML paths while honoring replacement files from the same import", async () => {
  const assets = ["歪头", "大哭", "原名"].map((id) => ({
    id,
    filename: id + ".png",
    type: "image",
    path: `assets/import-other/assets/${id}.png`,
    thumbnailPath: `assets/import-other/assets/.thumbnails/${id}.jpg`,
  }));
  const current = await savedAgent({ assets });
  const dir = path.join(root, "agent-manager/agents", current.id);
  await fs.mkdir(path.join(dir, "assets/.thumbnails"), { recursive: true });
  for (const asset of assets) {
    await fs.writeFile(path.join(dir, "assets", asset.filename), "old");
    await fs.writeFile(
      path.join(dir, "assets/.thumbnails", asset.id + ".jpg"),
      pixel
    );
  }
  const task = await run(
    await input(
      [
        entry({
          mode: "update",
          target: { id: current.id, revision: current.repositoryRevision! },
          config: {
            ...config(),
            assets: [assets[0], assets[1], { ...assets[2], id: "新名" }],
          },
          files: [assets[1].path, assets[1].thumbnailPath, assets[2].path].map(
            (path, i) => ({
              path,
              offset: i * 3,
              size: 3,
            })
          ),
        }),
      ],
      Buffer.from("newpicold")
    )
  );
  expect(task.status, JSON.stringify(task)).toBe("completed");
  const [local, replaced, renamed] = (await runtime.backend!.agents.get(
    current.id
  ))!.assets!;
  expect(renamed).toMatchObject({
    id: "新名",
    entryId: current.assets![2].entryId,
  });
  expect(local.entryId).toBeTruthy();
  expect(local.entryId).toBe(current.assets![0].entryId);
  expect(replaced.entryId).toBeTruthy();
  expect(replaced.entryId).not.toBe(current.assets![1].entryId);
  expect(local).toMatchObject({
    path: "assets/歪头.png",
    thumbnailPath: "assets/.thumbnails/歪头.jpg",
  });
  expect(await fs.readFile(path.join(dir, replaced.path), "utf8")).toBe("new");
  expect(
    await fs.readFile(path.join(dir, replaced.thumbnailPath!), "utf8")
  ).toBe("pic");
});
it("rejects stale target versions before publication and preserves saved data", async () => {
  const current = await savedAgent();
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: 1,
    agent: { ...current, description: "peer" },
  });
  const task = await run(
    await input(
      [
        entry({
          mode: "update",
          target: { id: current.id, revision: 1 },
          config: { ...config(), icon: "assets/avatar.png" },
          files: [{ path: "assets/avatar.png", offset: 0, size: pixel.length }],
        }),
      ],
      pixel
    )
  );
  expect(task.error?.code).toBe("AGENT_REVISION_CONFLICT");
  expect((await runtime.backend!.agents.get(current.id))!.description).toBe(
    "peer"
  );
  expect(
    await fs.readdir(path.join(root, "agent-manager/agents", current.id))
  ).toEqual(["agent.json"]);
});
it("validates every incoming worldbook before creating resource directories or publishing any Agent", async () => {
  const task = await run(
    await input(
      [
        entry({
          config: { ...config(), icon: "assets/avatar.png" },
          files: [{ path: "assets/avatar.png", offset: 0, size: pixel.length }],
        }),
        entry({
          worldbooks: [
            {
              content: { entries: { bad: { uid: 0, content: "bad" } } },
              normalize: false,
            },
          ],
        }),
      ],
      pixel
    )
  );
  expect(task.error?.code).toBe("WORLDBOOK_INVALID");
  expect((await runtime.backend!.agents.list()).agents).toEqual([]);
  expect((await runtime.worldbooks!.list()).items).toEqual([]);
  await expect(
    fs.stat(path.join(root, "agent-manager/agents"))
  ).rejects.toThrow();
});
it("reports accepted earlier Agents and retained resources/worldbooks when a later save fails", async () => {
  const original = runtime.backend!.agents.save.bind(runtime.backend!.agents);
  let count = 0;
  vi.spyOn(runtime.backend!.agents, "save").mockImplementation(
    async (command, references) => {
      if (++count === 2) throw Error("disk full");
      return original(command, references);
    }
  );
  const task = await run(
    await input(
      [
        entry({
          config: {
            ...config(),
            description: "agent-asset://forward1/default/happy",
            assetDependencies: [
              { agentId: "failed-package-member", shortId: "forward1" },
            ],
          },
        }),
        entry({
          name: "Second",
          config: {
            ...config("Second"),
            icon: "assets/avatar.png",
            assetNamespace: {
              agentId: "failed-package-member",
              shortId: "forward1",
            },
          },
          files: [{ path: "assets/avatar.png", offset: 0, size: pixel.length }],
          worldbooks: [{ name: "New book", content: book(), normalize: false }],
        }),
      ],
      pixel
    )
  );
  expect(task.error?.code, JSON.stringify(task)).toBe("AGENT_IMPORT_PARTIAL");
  const output = result(task);
  expect(output.saved).toHaveLength(1);
  expect(output.failed[0]).toMatchObject({
    index: 1,
    name: "Second",
    message: "disk full",
    directory: expect.stringMatching(/^assets\/import-/),
    worldbookIds: [expect.any(String)],
  });
  expect((await runtime.backend!.agents.list()).agents).toHaveLength(1);
  expect((await runtime.worldbooks!.list()).items).toHaveLength(1);
  expect(
    await fs.readFile(
      path.join(
        root,
        "agent-manager/agents",
        output.failed[0].id!,
        output.failed[0].directory!,
        "assets/avatar.png"
      )
    )
  ).toEqual(pixel);
  const reopened = new AgentRepository(root);
  expect((await reopened.get(output.saved[0].id))?.description).toBe(
    "agent-asset://forward1/default/happy"
  );
  const unrelated = await savedAgent({
    assetNamespace: { agentId: "new-package-member", shortId: "forward1" },
  });
  expect(unrelated.shortId).not.toBe("forward1");
});
it("preserves durable success details when cancellation arrives after repository acceptance", async () => {
  const original = runtime.backend!.agents.save.bind(runtime.backend!.agents);
  let taskId = "";
  let release!: () => void, entered!: () => void;
  const saving = new Promise<void>((resolve) => {
    entered = resolve;
  });
  vi.spyOn(runtime.backend!.agents, "save").mockImplementationOnce(
    async (command) => {
      const result = await original(command);
      entered();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return result;
    }
  );
  const receipt = await client().submit({
    toolId: AGENT_IMPORT_TOOL,
    method: "import",
    operationId: crypto.randomUUID(),
    args: await input([entry(), entry({ name: "Pending" })]),
  });
  taskId = receipt.id;
  await saving;
  await client().cancel(taskId);
  release();
  await client().cancelAndDrain(taskId);
  const task = await client().waitForTask(taskId);
  expect(task.status).toBe("cancelled");
  expect(task.error?.code).toBe("AGENT_IMPORT_PARTIAL");
  expect(result(task).saved).toHaveLength(1);
  expect(result(task).pending).toEqual([{ index: 1, name: "Pending" }]);
  expect((await runtime.backend!.agents.list()).agents).toHaveLength(1);
});
it("keeps external edits made during resource publication and reports the retained batch", async () => {
  const current = await savedAgent();
  const original = transfer.publishDirectory;
  vi.spyOn(transfer, "publishDirectory").mockImplementationOnce(
    async (...args) => {
      const result = await original(...args);
      await fs.writeFile(
        path.join(root, "agent-manager/agents", current.id, "agent.json"),
        "external edit"
      );
      return result;
    }
  );
  const task = await run(
    await input(
      [
        entry({
          mode: "update",
          target: { id: current.id, revision: 1 },
          config: { ...config(), icon: "assets/avatar.png" },
          files: [{ path: "assets/avatar.png", offset: 0, size: pixel.length }],
        }),
      ],
      pixel
    )
  );
  expect(task.error?.code).toBe("AGENT_IMPORT_PARTIAL");
  expect(result(task).failed[0].directory).toBeTruthy();
  expect(
    await fs.readFile(
      path.join(root, "agent-manager/agents", current.id, "agent.json"),
      "utf8"
    )
  ).toBe("external edit");
  expect(
    (await runtime.backend!.agents.get(current.id))!.repositoryRevision
  ).toBe(1);
});

it("resets absent defaulted import fields on normal update while preserving the saved identity and name", async () => {
  const current = await savedAgent({
    greetings: ["old"],
    avatarHistory: ["old.png"],
    presetSources: ["tool_instructions", "worldbook"],
    description: "keep",
    toolCallConfig: { enabled: true },
    parameters: { temperature: 1, topP: 0.9 },
  });
  const task = await run(
    await input([
      entry({
        mode: "update",
        target: { id: current.id, revision: current.repositoryRevision! },
        name: "Incoming",
        config: { parameters: { temperature: 0.2 } },
      }),
    ])
  );
  expect(task.status, JSON.stringify(task)).toBe("completed");
  const after = (await runtime.backend!.agents.get(current.id))!;
  expect(after).toMatchObject({
    name: current.name,
    id: current.id,
    createdAt: current.createdAt,
    description: "keep",
    profileId: "profile",
    modelId: "model",
    greetings: [],
    avatarHistory: [],
    presetMessages: [],
    presetSources: [],
    toolCallConfig: { enabled: false },
    parameters: { temperature: 0.2 },
  });
  expect(after.parameters!.topP).toBeUndefined();
  expect(after.repositoryRevision).toBe(current.repositoryRevision! + 1);
});
it("rejects an invalid fallback worldbook name before publishing resources", async () => {
  const task = await run(
    await input(
      [
        entry({
          config: { ...config(), icon: "assets/avatar.png" },
          files: [{ path: "assets/avatar.png", offset: 0, size: pixel.length }],
          worldbooks: [
            {
              content: { ...book(), metadata: { name: "x".repeat(513) } },
              normalize: false,
            },
          ],
        }),
      ],
      pixel
    )
  );
  expect(task.error?.code).toBe("AGENT_IMPORT_INVALID");
  expect((await runtime.backend!.agents.list()).agents).toEqual([]);
  await expect(
    fs.stat(path.join(root, "agent-manager/agents"))
  ).rejects.toThrow();
});

it("drains accepted worldbook publication before closing its repository during application exit", async () => {
  const books = runtime.worldbooks!,
    tools = runtime.backend!.tools;
  const publish = books.importMany.bind(books),
    shutdown = tools.shutdown.bind(tools);
  let release!: () => void, admitted!: () => void, draining!: () => void;
  const entered = new Promise<void>((r) => {
      admitted = r;
    }),
    drainStarted = new Promise<void>((r) => {
      draining = r;
    });
  vi.spyOn(books, "importMany").mockImplementationOnce(async (...args) => {
    admitted();
    await new Promise<void>((r) => {
      release = r;
    });
    return publish(...args);
  });
  vi.spyOn(tools, "shutdown").mockImplementation(() => {
    const result = shutdown();
    draining();
    return result;
  });
  const task = await client().submit({
    toolId: AGENT_IMPORT_TOOL,
    method: "import",
    operationId: crypto.randomUUID(),
    args: await input([
      entry({
        worldbooks: [{ name: "Accepted", content: book(), normalize: false }],
      }),
    ]),
  });
  await entered;
  const stopping = runtime.shutdown();
  await drainStarted;
  await new Promise((r) => setTimeout(r, 0));
  release();
  await stopping;
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
  const after = (await client().read(task.id)).snapshot;
  expect(after.error?.code, JSON.stringify(after)).toBe("AGENT_IMPORT_PARTIAL");
  expect(result(after).failed[0].worldbookIds).toHaveLength(1);
  expect((await runtime.worldbooks!.list()).items.map((b) => b.name)).toEqual([
    "Accepted",
  ]);
});
it.each([
  {
    mode: "merge",
    incoming: { profileId: "incoming-profile", modelId: "" },
    expected: ["profile", "model"],
  },
  {
    mode: "overwrite",
    incoming: { profileId: "", modelId: "  " },
    expected: ["profile", "model"],
  },
  {
    mode: "merge",
    incoming: { profileId: "incoming-profile", modelId: "incoming-model" },
    expected: ["profile", "model"],
  },
  {
    mode: "overwrite",
    incoming: { profileId: "incoming-profile", modelId: "incoming-model" },
    expected: ["incoming-profile", "incoming-model"],
  },
] as const)(
  "applies $mode model policy to $incoming at admission and save",
  async ({ mode, incoming, expected }) => {
    const current = await savedAgent();
    const task = await run(
      await input([
        entry({
          mode,
          target: { id: current.id, revision: current.repositoryRevision! },
          name: undefined,
          profileId: undefined,
          modelId: undefined,
          config: { ...config(), ...incoming },
        }),
      ])
    );
    expect(task.status, JSON.stringify(task)).toBe("completed");
    const after = (await runtime.backend!.agents.get(current.id))!;
    expect([after.profileId, after.modelId]).toEqual(expected);
    expect(after.repositoryRevision).toBe(current.repositoryRevision! + 1);
  }
);

it("keeps inheritance and drops source book data when the user declines the book", async () => {
  const task = await run(
    await input([
      entry({
        profileId: "",
        modelId: "",
        config: {
          ...config(),
          subAgentConfig: { enabled: true, modelBindingMode: "inherit_caller" },
          modelId: "",
          worldbookIds: ["foreign"],
          bundledWorldbooks: [{ content: book() }],
        },
      }),
    ])
  );
  expect(task.status, JSON.stringify(task)).toBe("completed");
  const agent = await runtime.backend!.agents.get(result(task).saved[0].id);
  expect(agent).toMatchObject({ profileId: "", modelId: "", worldbookIds: [] });
  expect(agent).not.toHaveProperty("bundledWorldbooks");
});

it("upgrades preset groups and messages as one unit and respects an explicit empty preset", async () => {
  let current = await savedAgent({
    presetGroups: [
      { id: "old", name: "Old", enabled: true, selectionMode: "checkbox" },
    ],
  });
  const merge = async (incoming: Record<string, JsonValue>) => {
    const task = await run(
      await input([
        entry({
          mode: "merge",
          target: { id: current.id, revision: current.repositoryRevision! },
          config: incoming,
        }),
      ])
    );
    expect(task.status, JSON.stringify(task)).toBe("completed");
    current = (await runtime.backend!.agents.get(current.id))!;
  };
  await merge({
    presetGroups: [
      { id: "off", name: "Off", enabled: false, selectionMode: "checkbox" },
    ],
    presetMessages: [
      { ...config().presetMessages[0], groupId: "off", isEnabled: true },
    ],
  });
  expect(current).toMatchObject({
    presetGroups: [{ id: "off", enabled: false }],
    presetMessages: [{ groupId: "off", isEnabled: false }],
  });
  await merge({ parameters: { temperature: 1 } });
  expect(current.presetGroups?.[0].id).toBe("off");
  await merge({ presetMessages: [] });
  expect(current.presetGroups).toEqual([]);
  expect(current.presetMessages).toEqual([]);
});
