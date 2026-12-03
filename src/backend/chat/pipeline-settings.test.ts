// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ChatPipelineSettingsRepository } from "./pipeline-settings";
import type {
  ChatPipelineSettings,
  ChatPipelineSettingsSnapshot,
} from "../../shared/runtime/chat-pipeline-settings";
let root: string, repository: ChatPipelineSettingsRepository;
const changed = vi.fn();
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-pipeline-settings-"));
  changed.mockClear();
  repository = new ChatPipelineSettingsRepository(root, changed);
});
afterEach(async () => {
  await repository.shutdown();
  if (
    path.dirname(root) === path.resolve(os.tmpdir()) &&
    path.basename(root).startsWith("aio-pipeline-settings-")
  )
    await fs.rm(root, { recursive: true, force: true });
});
const file = () => path.join(root, "llm-chat/pipeline-settings.json");
const command = (
  snapshot: ChatPipelineSettingsSnapshot,
  settings: ChatPipelineSettings = snapshot.settings
) => ({
  operationId: crypto.randomUUID(),
  expectedRevision: snapshot.revision,
  settings,
});
it.each([undefined, "1.0.0"])(
  "upgrades legacy worldbook order (%s), preserves selections, and honors subsequent custom order",
  async (version) => {
    const loader = "primary:session-loader";
    const scanner = "primary:worldbook-processor";
    const assembler = "primary:injection-assembler";
    const transcription = "transcription-processor";
    await fs.mkdir(path.dirname(file()), { recursive: true });
    await fs.writeFile(
      file(),
      JSON.stringify({
        version,
        enabledProcessorIds: [loader, scanner, assembler],
        orderedProcessorIds: [
          loader,
          "primary:regex-processor",
          assembler,
          transcription,
          scanner,
          "plugin:future",
        ],
      }),
      "utf8"
    );
    const upgraded = await repository.read();
    expect(upgraded.settings.orderedProcessorIds.slice(0, 5)).toEqual([
      loader,
      "primary:regex-processor",
      transcription,
      scanner,
      assembler,
    ]);
    expect(upgraded.settings.enabledProcessorIds).toContain(scanner);
    expect(upgraded.settings.enabledProcessorIds).not.toContain(transcription);
    expect((await repository.read()).settings).toEqual(upgraded.settings);
    await repository.save(command(upgraded));
    expect(JSON.parse(await fs.readFile(file(), "utf8"))).toMatchObject({
      version: "1.1.0",
      orderedProcessorIds: expect.arrayContaining(["plugin:future"]),
    });
    const saved = await repository.read();
    expect(saved.revision).toBe(upgraded.revision);
    const custom = {
      ...saved.settings,
      orderedProcessorIds: [...saved.settings.orderedProcessorIds].reverse(),
    };
    await repository.save(command(saved, custom));
    await repository.shutdown();
    repository = new ChatPipelineSettingsRepository(root, changed);
    expect((await repository.read()).settings).toEqual(custom);
  }
);

it("preserves unavailable plugin bindings and live retry receipts while reopened owners compare saved content", async () => {
  await fs.mkdir(path.dirname(file()), { recursive: true });
  const raw = JSON.stringify({
    version: "1.0.0",
    enabledProcessorIds: ["primary:session-loader", "plugin:future"],
    orderedProcessorIds: ["plugin:future", "primary:session-loader"],
    custom: { kept: true },
  });
  await fs.writeFile(file(), raw, "utf8");
  const initial = await repository.read();
  const first = command(initial, {
    ...initial.settings,
    enabledProcessorIds: initial.defaults.enabledProcessorIds,
  });
  const receipt = await repository.save(first);
  const saved = await repository.read();
  expect(saved.revision).toBe(receipt.revision);
  expect(saved.settings.enabledProcessorIds).toEqual(
    initial.defaults.enabledProcessorIds
  );
  const persisted = JSON.parse(await fs.readFile(file(), "utf8"));
  expect(persisted).toMatchObject({ custom: { kept: true } });
  expect(persisted.enabledProcessorIds).toContain("plugin:future");
  expect(persisted.orderedProcessorIds).toContain("plugin:future");
  await repository.save(
    command(saved, {
      ...saved.settings,
      orderedProcessorIds: [...saved.settings.orderedProcessorIds].reverse(),
    })
  );
  const latest = await fs.readFile(file(), "utf8");
  expect(
    await repository.save({
      ...first,
      settings: {
        orderedProcessorIds: first.settings.orderedProcessorIds,
        enabledProcessorIds: first.settings.enabledProcessorIds,
      },
    })
  ).toEqual(receipt);
  await expect(
    repository.save({
      ...first,
      settings: {
        ...first.settings,
        orderedProcessorIds: [...first.settings.orderedProcessorIds].reverse(),
      },
    })
  ).rejects.toMatchObject({ code: "PIPELINE_SETTINGS_OPERATION_CONFLICT" });
  await repository.shutdown();
  repository = new ChatPipelineSettingsRepository(root, changed);
  await expect(repository.save(first)).rejects.toMatchObject({
    code: "PIPELINE_SETTINGS_CONFLICT",
  });
  expect(await fs.readFile(file(), "utf8")).toBe(latest);
  await expect(repository.save(command(initial))).rejects.toMatchObject({
    code: "PIPELINE_SETTINGS_CONFLICT",
  });
  expect(changed).toHaveBeenCalledTimes(2);
});
it("serializes independent writers and rejects the stale editor without overwriting the winning selection", async () => {
  const snapshot = await repository.read(),
    other = new ChatPipelineSettingsRepository(root, changed);
  const commands = [
    command(snapshot, {
      ...snapshot.settings,
      enabledProcessorIds: snapshot.settings.enabledProcessorIds.filter(
        (id) => id !== "primary:regex-processor"
      ),
    }),
    command(snapshot, {
      ...snapshot.settings,
      enabledProcessorIds: snapshot.settings.enabledProcessorIds.filter(
        (id) => id !== "primary:worldbook-processor"
      ),
    }),
  ];
  const result = await Promise.allSettled([
    repository.save(commands[0]),
    other.save(commands[1]),
  ]);
  const winner = result.findIndex((r) => r.status === "fulfilled");
  expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(result[1 - winner]).toMatchObject({
    status: "rejected",
    reason: { code: "PIPELINE_SETTINGS_CONFLICT" },
  });
  expect((await repository.read()).settings).toEqual(commands[winner].settings);
  expect(changed).toHaveBeenCalledOnce();
  await other.shutdown();
});
it("honors explicit empty selections as core-only and validates the registered catalogue", async () => {
  await fs.mkdir(path.dirname(file()), { recursive: true });
  await fs.writeFile(
    file(),
    JSON.stringify({ enabledProcessorIds: [], orderedProcessorIds: [] }),
    "utf8"
  );
  const snapshot = await repository.read();
  const core = snapshot.processors.filter((p) => p.isCore).map((p) => p.id);
  expect(snapshot.settings.enabledProcessorIds).toEqual(core);
  expect(snapshot.settings.orderedProcessorIds).toEqual(
    snapshot.defaults.orderedProcessorIds
  );
  await repository.save(
    command(snapshot, { ...snapshot.settings, enabledProcessorIds: core })
  );
  const saved = await repository.read();
  expect(saved.settings.enabledProcessorIds).toEqual(core);
  for (const settings of [
    { ...saved.settings, enabledProcessorIds: [] },
    { ...saved.settings, enabledProcessorIds: [...core, "plugin:unknown"] },
    {
      ...saved.settings,
      orderedProcessorIds: saved.settings.orderedProcessorIds.slice(1),
    },
    {
      ...saved.settings,
      orderedProcessorIds: [
        saved.settings.orderedProcessorIds[0],
        ...saved.settings.orderedProcessorIds.slice(0, -1),
      ],
    },
  ])
    await expect(
      repository.save(command(saved, settings))
    ).rejects.toMatchObject({ code: "PIPELINE_SETTINGS_INVALID" });
  expect((await repository.read()).revision).toBe(saved.revision);
});
it("preserves malformed source files and drains an accepted save before shutdown", async () => {
  await fs.mkdir(path.dirname(file()), { recursive: true });
  await fs.writeFile(file(), "{broken", "utf8");
  await expect(repository.read()).rejects.toMatchObject({
    code: "PIPELINE_SETTINGS_INVALID",
  });
  expect(await fs.readFile(file(), "utf8")).toBe("{broken");
  await fs.writeFile(file(), "{}", "utf8");
  const snapshot = await repository.read(),
    accepted = repository.save(command(snapshot));
  await repository.shutdown();
  await expect(accepted).resolves.toMatchObject({
    revision: expect.any(String),
  });
  await expect(repository.save(command(snapshot))).rejects.toMatchObject({
    code: "PIPELINE_SETTINGS_STOPPED",
  });
  repository = new ChatPipelineSettingsRepository(root);
  expect((await repository.read()).settings).toEqual(snapshot.settings);
});

it("shares plugin default order, rejects edits against changed catalogues, and preserves unavailable selections with accepted-save replay", async () => {
  let extensions = [
    {
      id: "plugin:test",
      name: "Test",
      description: "Plugin",
      priority: 210,
      defaultEnabled: true,
    },
  ];
  await repository.shutdown();
  repository = new ChatPipelineSettingsRepository(
    root,
    changed,
    () => extensions
  );
  const initial = await repository.read();
  expect(initial.settings.enabledProcessorIds).toContain("plugin:test");
  const at = initial.settings.orderedProcessorIds.indexOf("plugin:test");
  expect(initial.settings.orderedProcessorIds[at - 1]).toBe(
    "primary:regex-processor"
  );
  const accepted = command(initial);
  const result = await repository.save(accepted);
  extensions = [];
  expect(await repository.save(accepted)).toEqual(result);
  const unavailable = await repository.read();
  expect(unavailable.settings.enabledProcessorIds).not.toContain("plugin:test");
  await repository.save(command(unavailable));
  extensions = [
    {
      id: "plugin:test",
      name: "Test",
      description: "Plugin",
      priority: 210,
      defaultEnabled: true,
    },
  ];
  const restored = await repository.read();
  expect(restored.settings.enabledProcessorIds).toContain("plugin:test");
  extensions = [{ ...extensions[0], name: "Changed" }];
  expect((await repository.read()).revision).toBe(restored.revision);
  await repository.save(command(restored));
  extensions.push({ ...extensions[0], id: "plugin:new" });
  await expect(repository.save(command(restored))).rejects.toMatchObject({
    code: "PIPELINE_SETTINGS_CONFLICT",
  });
});

it("places newly introduced VCP memory after attachment resolution and honors later opt-out", async () => {
  const id = "primary:vcp-context-processor";
  const defaults = (await repository.read()).defaults;
  await fs.mkdir(path.dirname(file()), { recursive: true });
  await fs.writeFile(
    file(),
    JSON.stringify({
      enabledProcessorIds: defaults.enabledProcessorIds.filter((p) => p !== id),
      orderedProcessorIds: defaults.orderedProcessorIds.filter((p) => p !== id),
    }),
    "utf8"
  );
  const upgraded = await repository.read();
  expect(upgraded.settings.enabledProcessorIds).toContain(id);
  const order = upgraded.settings.orderedProcessorIds;
  expect(order.indexOf(id)).toBeGreaterThan(
    order.indexOf("primary:injection-assembler")
  );
  expect(order.indexOf(id)).toBeGreaterThan(order.indexOf("asset-resolver"));
  await repository.save(
    command(upgraded, {
      ...upgraded.settings,
      enabledProcessorIds: upgraded.settings.enabledProcessorIds.filter(
        (p) => p !== id
      ),
    })
  );
  expect((await repository.read()).settings.enabledProcessorIds).not.toContain(
    id
  );
});
