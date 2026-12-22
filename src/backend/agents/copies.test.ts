// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { textMessageParts } from "../../shared/chat/content";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import {
  AGENT_COPY_TOOL,
  type AgentCopyResult,
} from "../../shared/runtime/agent-copies";
import type { ChatAgent } from "../../shared/agents/types";
import type { JsonValue } from "../../shared/runtime/tools";
import { sanitizeImportedAgent } from "./import-config";
import * as transfer from "../file-operator/transfer";
let root: string, runtime: BackgroundRuntimeServices;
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
const folder = (id: string) => path.join(root, "agent-manager/agents", id);
const output = (task: { result?: JsonValue }) =>
  task.result as unknown as AgentCopyResult;
async function source(extra: Partial<ChatAgent> = {}) {
  const agent = sanitizeImportedAgent({
    id: "original",
    name: "Character",
    displayName: "Saved source",
    profileId: "profile",
    modelId: "model",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  });
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: null,
    agent,
  });
  return (await runtime.backend!.agents.get(agent.id))!;
}
async function run(
  id = "original",
  expectedRevision = 1,
  operationId = crypto.randomUUID()
) {
  const task = await client().submit({
    toolId: AGENT_COPY_TOOL,
    method: "copy",
    operationId,
    args: { id, expectedRevision },
  });
  return client().waitForTask(task.id);
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-agent-copy-"));
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await runtime.shutdown();
  if (!path.basename(root).startsWith("aio-agent-copy-"))
    throw Error("unsafe cleanup");
  await fs.rm(root, { recursive: true, force: true });
});
// Protect saved-state copying, independent resource ownership and durable physical completion.
it("copies the complete private tree, rebinds explicit own references and saves a fresh projection before completion", async () => {
  const uri = "appdata://agent-manager/agents/original/";
  const original = await source({
    presetOrigin: { id: "translator", baseVersion: "2.0.0" },
    assetLibraries: [{ agentId: "other" }],
    icon: "assets/import-batch/avatar.png",
    avatarHistory: [
      uri + "assets/import-batch/avatar.png",
      "appdata://llm-chat/agents/original/assets/import-batch/avatar.png",
      "appdata://agent-manager/agents/other/avatar.png",
    ],
    assetGroups: [
      {
        id: "g",
        displayName: "Group",
        icon: uri + "assets/import-batch/avatar.png",
        sortOrder: 0,
      },
    ],
    assets: [
      {
        id: "a",
        entryId: "original-a",
        path: uri + "assets/nested/data.bin",
        thumbnailPath: uri + "assets/import-batch/avatar.png",
        filename: "data.bin",
        type: "image",
        group: "g",
      },
      {
        id: "external-form",
        path: path.join(folder("original"), "unlisted.txt"),
        filename: "unlisted.txt",
        type: "file",
      },
    ],
    description: uri + "assets/nested/data.bin",
    presetMessages: [
      {
        id: "p",
        parentId: null,
        childrenIds: [],
        role: "system",
        content: textMessageParts("  <char> {{USER}} " + uri),
        presetAttachments: [
          { assetId: "a" },
          {
            assetId: "a",
            binding: { agentId: "original", entryId: "original-a" },
          },
        ],
        status: "complete",
      },
    ],
    lastUsedAt: "2026-10-01",
    knowledgeAccess: {
      enabled: true,
      allowedLibraryIds: ["library-a"],
      allowSearchAll: true,
      allowDocumentRead: true,
      allowResearch: false,
    },
  });
  await fs.mkdir(path.join(folder(original.id), "assets/import-batch"), {
    recursive: true,
  });
  await fs.mkdir(path.join(folder(original.id), "assets/nested"), {
    recursive: true,
  });
  await fs.mkdir(path.join(folder(original.id), "empty"));
  await fs.writeFile(
    path.join(folder(original.id), "assets/import-batch/avatar.png"),
    "avatar"
  );
  await fs.writeFile(
    path.join(folder(original.id), "assets/nested/data.bin"),
    "bytes"
  );
  await fs.writeFile(
    path.join(folder(original.id), "assets/nested/agent.json"),
    "user data"
  );
  await fs.writeFile(
    path.join(folder(original.id), "unlisted.txt"),
    "unlisted private file"
  );
  // The saved envelope is authoritative even when its external-editor projection differs.
  await fs.writeFile(
    path.join(folder(original.id), "agent.json"),
    "external draft"
  );
  const operationId = crypto.randomUUID(),
    task = await run(original.id, 1, operationId);
  expect(task.status, JSON.stringify(task)).toBe("completed");
  expect(task.requestSummary).toBeNull();
  const result = output(task),
    copy = (await runtime.backend!.agents.get(result.id))!;
  expect(copy.presetOrigin).toBeUndefined();
  expect(copy).toMatchObject({
    id: result.id,
    name: original.name,
    displayName: "Saved source 副本",
    repositoryRevision: 1,
    knowledgeAccess: original.knowledgeAccess,
  });
  expect(copy.createdAt).not.toBe(original.createdAt);
  expect(copy.shortId).toMatch(/^[a-z0-9]{8}$/);
  expect(copy.shortId).not.toBe(original.shortId);
  expect(copy.assetLibraries).toBeUndefined();
  expect(copy.lastUsedAt).toBeUndefined();
  expect(copy.icon).toBe(original.icon);
  expect(copy.avatarHistory![0]).toBe(
    "appdata://agent-manager/agents/" +
      copy.id +
      "/assets/import-batch/avatar.png"
  );
  expect(copy.avatarHistory![1]).toBe(copy.avatarHistory![0]);
  expect(copy.avatarHistory![2]).toBe(original.avatarHistory![2]);
  expect(copy.assets![0].entryId).toBeTruthy();
  expect(copy.assets![0].entryId).not.toBe(original.assets![0].entryId);
  expect(copy.assets![1].path).toBe("unlisted.txt");
  expect(copy.assetGroups![0].icon).toContain("/" + copy.id + "/");
  expect(copy.assets![0]).toMatchObject({
    path: "assets/nested/data.bin",
    thumbnailPath: "assets/import-batch/avatar.png",
  });
  expect(copy.description).toBe(original.description);
  expect(copy.presetMessages).toEqual(original.presetMessages);
  expect(
    await fs.readFile(path.join(folder(copy.id), "unlisted.txt"), "utf8")
  ).toBe("unlisted private file");
  expect(
    await fs.readFile(
      path.join(folder(copy.id), "assets/nested/agent.json"),
      "utf8"
    )
  ).toBe("user data");
  expect(
    (await fs.stat(path.join(folder(copy.id), "empty"))).isDirectory()
  ).toBe(true);
  const projection = JSON.parse(
    await fs.readFile(path.join(folder(copy.id), "agent.json"), "utf8")
  );
  expect(projection.id).toBe(copy.id);
  expect(projection.displayName).toBe(copy.displayName);
  expect(
    await fs.readFile(path.join(folder(original.id), "agent.json"), "utf8")
  ).toBe("external draft");
  await fs.writeFile(
    path.join(folder(copy.id), "assets/nested/data.bin"),
    "independent"
  );
  expect(
    await fs.readFile(
      path.join(folder(original.id), "assets/nested/data.bin"),
      "utf8"
    )
  ).toBe("bytes");
  expect(
    (
      await client().submit({
        toolId: AGENT_COPY_TOOL,
        method: "copy",
        operationId,
        args: { id: original.id, expectedRevision: 1 },
      })
    ).id
  ).toBe(task.id);
  await runtime.shutdown();
  runtime = new BackgroundRuntimeServices(root);
  await runtime.backend!.initialize();
  expect((await client().read(task.id)).snapshot.status).toBe("completed");
  expect((await runtime.backend!.agents.get(copy.id))!.displayName).toBe(
    copy.displayName
  );
});
it("unwraps imported assets and repairs a filename-only avatar in the copy, keeping the source intact", async () => {
  const batch = `assets/import-${crypto.randomUUID()}/assets`;
  const avatar = "avatar-1770695141721.png";
  const original = await source({
    icon: avatar,
    avatarHistory: [
      `appdata://agent-manager/agents/original/${batch}/${avatar}`,
    ],
    assets: [
      {
        id: "face",
        filename: "face.png",
        type: "image",
        group: "faces",
        path: `${batch}/face.png`,
        thumbnailPath: `${batch}/.thumbnails/face.jpg`,
      },
    ],
    description: `${batch}/face.png`,
  });
  const dir = path.join(folder(original.id), batch);
  await fs.mkdir(path.join(dir, ".thumbnails"), { recursive: true });
  await fs.writeFile(path.join(dir, avatar), "avatar");
  await fs.writeFile(path.join(dir, "face.png"), "face");
  await fs.writeFile(path.join(dir, ".thumbnails/face.jpg"), "thumb");
  await fs.writeFile(path.join(dir, "unlisted.txt"), "extra");
  const task = await run();
  expect(task.status, JSON.stringify(task)).toBe("completed");
  const copy = (await runtime.backend!.agents.get(output(task).id))!;
  expect(copy.icon).toBe(`assets/${avatar}`);
  expect(copy.avatarHistory).toEqual([
    `appdata://agent-manager/agents/${copy.id}/assets/${avatar}`,
  ]);
  expect(copy.description).toBe(original.description);
  expect(copy.assets![0]).toMatchObject({
    path: "assets/face.png",
    thumbnailPath: "assets/.thumbnails/face.jpg",
  });
  for (const [relative, value] of [
    [copy.icon!, "avatar"],
    [copy.assets![0].path, "face"],
    [copy.assets![0].thumbnailPath!, "thumb"],
    ["assets/unlisted.txt", "extra"],
  ]) {
    expect(
      await fs.readFile(path.join(folder(copy.id), relative), "utf8")
    ).toBe(value);
  }
  expect(await fs.readFile(path.join(dir, avatar), "utf8")).toBe("avatar");
  expect((await runtime.backend!.agents.get(original.id))!.icon).toBe(avatar);
});
it("preserves colliding batches and leaves an ambiguous missing avatar unresolved", async () => {
  const batches = [crypto.randomUUID(), crypto.randomUUID()].map(
    (id) => `assets/import-${id}/assets`
  );
  const original = await source({
    icon: "avatar.png",
    assets: batches.map((batch, i) => ({
      id: `face${i}`,
      filename: "face.png",
      type: "image",
      group: "faces",
      path: `${batch}/face.png`,
    })),
  });
  for (const [i, batch] of batches.entries()) {
    const dir = path.join(folder(original.id), batch);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "face.png"), `image${i}`);
    await fs.writeFile(path.join(dir, "avatar.png"), `avatar${i}`);
  }
  await fs.writeFile(
    path.join(folder(original.id), "assets/face.png"),
    "local"
  );
  const task = await run();
  expect(task.status, JSON.stringify(task)).toBe("completed");
  const copy = (await runtime.backend!.agents.get(output(task).id))!;
  expect(copy.icon).toBe("avatar.png");
  expect(
    await fs.readFile(path.join(folder(copy.id), "assets/face.png"), "utf8")
  ).toBe("local");
  for (const [i, asset] of copy.assets!.entries()) {
    expect(
      await fs.readFile(path.join(folder(copy.id), asset.path), "utf8")
    ).toBe(`image${i}`);
  }
});
it("serializes concurrent copies to select distinct visible names from saved state", async () => {
  await source();
  const results = await Promise.all([run(), run()]);
  expect(results.map((t) => t.status)).toEqual(["completed", "completed"]);
  expect(results.map((t) => output(t).displayName).sort()).toEqual([
    "Saved source 副本",
    "Saved source 副本 (1)",
  ]);
});
it("rejects a stale source before publishing a destination", async () => {
  await source();
  const task = await run("original", 2);
  expect(task.error?.code).toBe("AGENT_REVISION_CONFLICT");
  expect(await fs.readdir(path.join(root, "agent-manager/agents"))).toEqual([
    "original",
  ]);
});
it("detects source file changes during copying and leaves the original edit intact", async () => {
  await source();
  const file = path.join(folder("original"), "changing.bin");
  await fs.writeFile(file, "old");
  const copy = fs.copyFile.bind(fs);
  vi.spyOn(fs, "copyFile").mockImplementation(async (...args) => {
    const r = await copy(...args);
    if (String(args[0]) === file)
      await fs.writeFile(file, "changed externally");
    return r;
  });
  const task = await run();
  expect(task.status).toBe("failed");
  expect(task.error?.code).toBe("FILE_CHANGED");
  expect((await runtime.backend!.agents.list()).agents).toHaveLength(1);
  expect(await fs.readFile(file, "utf8")).toBe("changed externally");
});
it("rejects linked private directories and preserves their external contents", async () => {
  await source();
  const outside = path.join(root, "outside");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "secret.txt"), "external");
  await fs.symlink(
    outside,
    path.join(folder("original"), "linked"),
    "junction"
  );
  const task = await run();
  expect(task.status).toBe("failed");
  expect((await runtime.backend!.agents.list()).agents).toHaveLength(1);
  expect(await fs.readFile(path.join(outside, "secret.txt"), "utf8")).toBe(
    "external"
  );
});
it("retains the published directory with recovery details when saving the copy fails", async () => {
  await source();
  await fs.writeFile(path.join(folder("original"), "extra.txt"), "retained");
  vi.spyOn(runtime.backend!.agents, "save").mockRejectedValueOnce(
    Error("disk full")
  );
  const task = await run();
  expect(task.error?.code).toBe("AGENT_COPY_RETAINED");
  const result = task.result as unknown as {
    id: string;
    directory: string;
    reason: string;
  };
  expect(result.reason).toBe("disk full");
  expect(
    await fs.readFile(path.join(folder(result.id), "extra.txt"), "utf8")
  ).toBe("retained");
  await expect(
    fs.stat(path.join(folder(result.id), "agent.json"))
  ).rejects.toThrow();
  expect((await runtime.backend!.agents.list()).agents).toHaveLength(1);
});
it("preserves a newly saved source and its copied directory when its revision changes during publication", async () => {
  const current = await source();
  const copy = transfer.copyDirectory;
  vi.spyOn(transfer, "copyDirectory").mockImplementationOnce(
    async (...args) => {
      const r = await copy(...args);
      await runtime.backend!.agents.save({
        operationId: crypto.randomUUID(),
        expectedRevision: 1,
        agent: { ...current, description: "new saved source" },
      });
      return r;
    }
  );
  const task = await run();
  expect(task.error?.code).toBe("AGENT_COPY_RETAINED");
  expect((await runtime.backend!.agents.list()).agents).toHaveLength(1);
  expect((await runtime.backend!.agents.get("original"))!.description).toBe(
    "new saved source"
  );
});
it("reports a saved copy after cancellation arrives beyond repository acceptance", async () => {
  await source();
  const save = runtime.backend!.agents.save.bind(runtime.backend!.agents);
  let entered!: () => void, release!: () => void;
  const saving = new Promise<void>((r) => {
    entered = r;
  });
  vi.spyOn(runtime.backend!.agents, "save").mockImplementationOnce(
    async (command) => {
      const receipt = await save(command);
      entered();
      await new Promise<void>((r) => {
        release = r;
      });
      return receipt;
    }
  );
  const receipt = await client().submit({
    toolId: AGENT_COPY_TOOL,
    method: "copy",
    operationId: crypto.randomUUID(),
    args: { id: "original", expectedRevision: 1 },
  });
  await saving;
  await client().cancel(receipt.id);
  release();
  await client().cancelAndDrain(receipt.id);
  const task = await client().waitForTask(receipt.id);
  expect(task.status).toBe("cancelled");
  expect(task.error?.code).toBe("AGENT_COPY_RETAINED");
  const result = task.result as unknown as {
    id: string;
    saved: AgentCopyResult;
  };
  expect(result.saved.id).toBe(result.id);
  expect(
    (await runtime.backend!.agents.get(result.id))!.repositoryRevision
  ).toBe(1);
});

it.skipIf(process.platform !== "win32")(
  "regenerates the destination projection when the source projection filename has different casing",
  async () => {
    await source();
    await fs.rename(
      path.join(folder("original"), "agent.json"),
      path.join(folder("original"), "AGENT.JSON")
    );
    const task = await run();
    expect(task.status, JSON.stringify(task)).toBe("completed");
    const result = output(task);
    const copy = JSON.parse(
      await fs.readFile(path.join(folder(result.id), "agent.json"), "utf8")
    );
    expect(copy.id).toBe(result.id);
    expect(copy.name).toBe("Character");
  }
);
