// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { RecallWorkspaceRepository } from "./workspace";
import { ChatContextConfiguration } from "../chat/context-configuration";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
let root: string;
const repositories: RecallWorkspaceRepository[] = [];
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-recall-workspace-"));
});
afterEach(async () => {
  await Promise.all(
    repositories.splice(0).map((repository) => repository.shutdown())
  );
  await fs.rm(root, { recursive: true, force: true });
});
function repository(changed?: () => void) {
  const value = new RecallWorkspaceRepository(root, changed);
  repositories.push(value);
  return value;
}
async function put(relative: string, value: unknown) {
  const target = path.join(root, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const bytes = Buffer.isBuffer(value)
    ? value
    : Buffer.from(JSON.stringify(value));
  await fs.writeFile(target, bytes);
  return bytes;
}
it("imports missing legacy capacities once, preserves explicit values and backs up exact original bytes", async () => {
  const legacy = await put(
    "llm-chat/chat-settings.json",
    Buffer.from(
      '\ufeff{ "knowledgeBase": { "embeddingCacheMaxItems": 720, "retrievalCacheMaxItems": 81 }, "future": true }'
    )
  );
  const original = await put("knowledge/workspace.json", {
    version: "custom",
    config: {
      defaultEmbeddingModel: "profile:model",
      cache: { embeddingCacheMaxItems: 321, future: "keep" },
      vectorIndex: { dimension: 4, texture: "fine", future: 9 },
    },
    future: { keep: true },
    bases: [{ id: "legacy-index" }],
    lastActiveBaseId: "base",
  });
  const changed = vi.fn(),
    owner = repository(changed);
  const first = await owner.read();
  expect(first.config.cache).toEqual({
    embeddingCacheMaxItems: 321,
    retrievalCacheMaxItems: 81,
    future: "keep",
  });
  expect(first.config.vectorIndex).toEqual({
    autoIndex: true,
    dimension: 4,
    future: 9,
  });
  expect(first.config.embeddingAssetGeneration?.modelIdentity).toBe(
    "profile:model"
  );
  const backups = await Promise.all(
    (await fs.readdir(path.join(root, "knowledge/backups"))).map((name) =>
      fs.readFile(path.join(root, "knowledge/backups", name))
    )
  );
  expect(backups.some((bytes) => bytes.equals(original))).toBe(true);
  expect(backups.some((bytes) => bytes.equals(legacy))).toBe(true);
  expect(
    await fs.readFile(path.join(root, "llm-chat/chat-settings.json"))
  ).toEqual(legacy);
  await put("llm-chat/chat-settings.json", {
    knowledgeBase: { retrievalCacheMaxItems: 999 },
  });
  const next = {
    ...first.config,
    cache: { ...first.config.cache, retrievalCacheMaxItems: 42 },
  };
  await owner.save({
    operationId: "edit",
    expectedRevision: first.revision,
    config: next,
  });
  const after = await repository().read();
  expect(after.config.cache.retrievalCacheMaxItems).toBe(42);
  expect(after.config.embeddingAssetGeneration).toEqual(
    first.config.embeddingAssetGeneration
  );
  expect(
    JSON.parse(
      await fs.readFile(path.join(root, "knowledge/workspace.json"), "utf8")
    )
  ).toMatchObject({
    version: "custom",
    future: { keep: true },
    bases: [{ id: "legacy-index" }],
    lastActiveBaseId: "base",
  });
  expect(changed).toHaveBeenCalledTimes(2);
});
it("serializes first import and independent editors, rejects stale same-value saves and replays stable receipts after restart", async () => {
  const a = repository(),
    b = repository();
  const [one, two] = await Promise.all([a.read(), b.read()]);
  expect(one).toEqual(two);
  const command = {
    operationId: "save",
    expectedRevision: one.revision,
    config: one.config,
  };
  const receipts = await Promise.all([a.save(command), b.save(command)]);
  expect(receipts[0]).toEqual(receipts[1]);
  await expect(
    b.save({ ...command, operationId: "stale" })
  ).rejects.toMatchObject({ code: "RECALL_WORKSPACE_CONFLICT" });
  const current = await b.read();
  await b.save({
    operationId: "newer",
    expectedRevision: current.revision,
    config: { ...current.config, defaultEmbeddingModel: "profile:new" },
  });
  await expect(repository().save(command)).resolves.toEqual(receipts[0]);
  await expect(
    a.save({
      ...command,
      config: { ...one.config, defaultEmbeddingModel: "other" },
    })
  ).rejects.toMatchObject({ code: "RECALL_WORKSPACE_OPERATION_CONFLICT" });
});
it("rotates the saved embedding generation on model changes and ignores a caller's old generation", async () => {
  await put("knowledge/workspace.json", {
    config: { defaultEmbeddingModel: "profile:a" },
  });
  const owner = repository(),
    initial = await owner.read();
  const change = async (config: typeof initial.config) => {
    const before = await owner.read();
    await owner.save({
      operationId: crypto.randomUUID(),
      expectedRevision: before.revision,
      config,
    });
    return (await owner.read()).config;
  };
  const b = await change({
    ...initial.config,
    defaultEmbeddingModel: "profile:b",
  });
  const a = await change(initial.config);
  expect(b.embeddingAssetGeneration?.modelIdentity).toBe("profile:b");
  expect(a.embeddingAssetGeneration?.generationId).not.toBe(
    initial.config.embeddingAssetGeneration?.generationId
  );
  expect(
    (await change({ ...a, defaultEmbeddingModel: "" })).embeddingAssetGeneration
  ).toBeUndefined();
});
it.each([
  ["knowledge/workspace.json", Buffer.from("{ broken")],
  ["llm-chat/chat-settings.json", Buffer.from("{ broken")],
  [
    "knowledge/workspace.json",
    Buffer.from(
      JSON.stringify({ config: { cache: { retrievalCacheMaxItems: "bad" } } })
    ),
  ],
])(
  "preserves damaged configuration at %s without publishing defaults",
  async (relative, bytes) => {
    await put(relative, bytes);
    const changed = vi.fn();
    await expect(repository(changed).read()).rejects.toMatchObject({
      code: "RECALL_WORKSPACE_INVALID",
    });
    expect(await fs.readFile(path.join(root, relative))).toEqual(bytes);
    expect(changed).not.toHaveBeenCalled();
  }
);
it("retains forward configuration fields when a defaults-shaped editor saves", async () => {
  await put("knowledge/workspace.json", {
    config: {
      future: { keep: true },
      cache: { embeddingCacheMaxItems: 100, retrievalCacheMaxItems: 200 },
    },
  });
  const owner = repository(),
    before = await owner.read();
  const config = { ...before.config } as typeof before.config & {
    future?: unknown;
  };
  delete config.future;
  await owner.save({
    operationId: "reset",
    expectedRevision: before.revision,
    config,
  });
  expect((await owner.read()).config).toMatchObject({ future: { keep: true } });
});
it("serves the same saved workspace to RPC editors and backend recall scopes", async () => {
  const owner = new BackgroundRuntimeServices(root);
  const call = (method: string, payload: unknown) =>
    owner.dispatch(
      {
        protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
        id: crypto.randomUUID(),
        method,
        payload,
      },
      {}
    );
  try {
    const initial = await call("recall.readWorkspace", null);
    expect(initial.ok).toBe(true);
    const snapshot = initial.result as Awaited<
      ReturnType<RecallWorkspaceRepository["read"]>
    >;
    const config = {
      ...snapshot.config,
      cache: { embeddingCacheMaxItems: 456, retrievalCacheMaxItems: 78 },
    };
    expect(
      (
        await call("recall.saveWorkspace", {
          operationId: "rpc",
          expectedRevision: snapshot.revision,
          config,
        })
      ).ok
    ).toBe(true);
    expect(
      (
        await new ChatContextConfiguration(root).read(
          "knowledge/workspace.json"
        )
      )?.config
    ).toEqual(config);
    expect((await call("recall.readWorkspace", {})).error?.code).toBe(
      "RECALL_WORKSPACE_INVALID"
    );
  } finally {
    await owner.shutdown();
  }
});

it("rejects legacy capacities outside the native cache contract before creating the workspace", async () => {
  const original = await put("llm-chat/chat-settings.json", {
    knowledgeBase: { embeddingCacheMaxItems: 100001 },
  });
  await expect(repository().read()).rejects.toMatchObject({
    code: "RECALL_WORKSPACE_INVALID",
  });
  expect(
    await fs.readFile(path.join(root, "llm-chat/chat-settings.json"))
  ).toEqual(original);
  await expect(
    fs.stat(path.join(root, "knowledge/workspace.json"))
  ).rejects.toMatchObject({ code: "ENOENT" });
});
