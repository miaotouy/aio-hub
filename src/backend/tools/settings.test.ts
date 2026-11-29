// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it } from "vitest";
import { createToolFixture } from "./__tests__/fixture";
import type { ToolService } from "./types";
const tool = (id = "configured"): ToolService => ({
  id,
  name: id,
  settingsFields: [
    { name: "mode", type: "string", defaultValue: "default" },
    { name: "count", type: "integer", defaultValue: 1 },
    { name: "flag", type: "boolean", defaultValue: true },
    { name: "literal.key", type: "object", defaultValue: { inherited: true } },
  ],
  defaultSettings: {
    mode: "default",
    count: 1,
    flag: true,
    "literal.key": { inherited: true },
  },
  methods: [
    {
      metadata: {
        name: "echo",
        parameters: [],
        agentCallable: true,
        returnType: "object",
      },
      invoke: (args) => args,
    },
  ],
});
const fixtures: ReturnType<typeof createToolFixture>[] = [];
function setup(...services: ToolService[]) {
  const f = createToolFixture(...services);
  fixtures.push(f);
  return f;
}
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.runtime.shutdown();
    await f.registry.shutdown();
  }
});
// Protects the public configuration/acceptance contract, independently of UI widgets or storage implementation.
it("publishes typed fields and applies defaults, global settings, saved Agent overrides and explicit arguments", async () => {
  const f = setup(tool());
  await f.ready;
  expect((await f.client.list())[0].settingsFields).toMatchObject([
    { name: "mode", type: "string", defaultValue: "default" },
    { type: "integer" },
    { type: "boolean" },
    { name: "literal.key" },
  ]);
  const before = await f.client.getToolSettings("configured");
  const settings = {
    mode: "global",
    count: 0,
    flag: false,
    "literal.key": { nested: [0, false, ""] },
    retained: "future",
  };
  const saved = await f.client.saveToolSettings({
    toolId: "configured",
    expectedRevision: before.revision,
    schemaRevision: before.schemaRevision,
    settings,
  });
  expect(saved.settings).toEqual(settings);
  expect(await f.client.execute("configured", "echo", {})).toEqual(settings);
  const agent = f.saveAgent({
    toolCallConfig: {
      ...f.saveAgent().toolCallConfig!,
      toolSettings: { configured: { mode: "agent" } },
      enabled: true,
      defaultToolEnabled: true,
      defaultAutoApprove: true,
    },
  });
  expect(
    await f.client.executeAgent({
      operationId: crypto.randomUUID(),
      toolId: "configured",
      method: "echo",
      args: { count: "2", flag: "true" },
      agent: { id: agent.id },
    })
  ).toMatchObject({
    mode: "agent",
    count: 2,
    flag: true,
    "literal.key": { nested: [0, false, ""] },
  });
  expect((await f.client.getToolSettings("configured")).settings).toEqual(
    settings
  );
});
it("merges only the chosen tool, preserves offline configurations and safely converges uncertain same-value retries", async () => {
  const f = setup(tool());
  await f.ready;
  await f.registry.registerFactory({
    id: "offline",
    create: () => [tool("offline")],
  });
  const a = await f.client.getToolSettings("configured"),
    b = await f.client.getToolSettings("offline");
  await f.client.saveToolSettings({
    toolId: "offline",
    expectedRevision: b.revision,
    schemaRevision: b.schemaRevision,
    settings: { mode: "retained-offline" },
  });
  await f.registry.unregisterFactory("offline");
  const command = {
    toolId: "configured",
    expectedRevision: a.revision,
    schemaRevision: a.schemaRevision,
    settings: { mode: "first" },
  };
  const receipt = await f.client.saveToolSettings(command);
  expect(await f.client.saveToolSettings(command)).toEqual(receipt);
  expect((await f.client.getSettings()).tools.offline.settings.mode).toBe(
    "retained-offline"
  );
  await expect(
    f.client.saveToolSettings({ ...command, settings: { mode: "late" } })
  ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
  expect((await f.client.getToolSettings("configured")).settings.mode).toBe(
    "first"
  );
});
it("keeps a failed save retryable and rejects obsolete schemas without touching saved values", async () => {
  const f = setup();
  await f.ready;
  await f.registry.registerFactory({
    id: "configured",
    create: () => [tool()],
  });
  const a = await f.client.getToolSettings("configured");
  const command = {
    toolId: "configured",
    expectedRevision: a.revision,
    schemaRevision: a.schemaRevision,
    settings: { mode: "saved" },
  };
  f.storage.fail = true;
  await expect(f.client.saveToolSettings(command)).rejects.toThrow(
    "disk unavailable"
  );
  expect((await f.client.getToolSettings("configured")).revision).toBe(
    a.revision
  );
  f.storage.fail = false;
  await f.client.saveToolSettings(command);
  await f.registry.unregisterFactory("configured");
  await f.registry.registerFactory({
    id: "configured",
    create: () => [
      {
        ...tool(),
        settingsFields: [
          { name: "mode", type: "string", defaultValue: "changed" },
        ],
      },
    ],
  });
  await expect(f.client.saveToolSettings(command)).rejects.toMatchObject({
    code: "SETTINGS_SCHEMA_CHANGED",
  });
  expect((await f.client.getToolSettings("configured")).settings.mode).toBe(
    "saved"
  );
});
it("validates configuration at save and execution, without exposing invalid values in errors", async () => {
  const f = setup(tool());
  await f.ready;
  const a = await f.client.getToolSettings("configured");
  await expect(
    f.client.saveToolSettings({
      toolId: "configured",
      expectedRevision: a.revision,
      schemaRevision: a.schemaRevision,
      settings: { count: "private-invalid" },
    })
  ).rejects.toMatchObject({
    code: "INVALID_SETTINGS",
    message: "工具配置类型无效：count",
  });
  await expect(
    f.client.execute("configured", "echo", { count: 1.5 })
  ).rejects.toMatchObject({ code: "INVALID_SETTINGS" });
  const bad = {
    ...tool("bad"),
    settingsFields: [{ name: "__proto__", type: "string" as const }],
  };
  await expect(f.registry.register(bad)).rejects.toMatchObject({
    code: "INVALID_SETTINGS_SCHEMA",
  });
  await expect(
    f.registry.register({
      ...tool("bad"),
      settingsFields: [
        { name: "count", type: "integer", defaultValue: "wrong" },
      ],
    })
  ).rejects.toMatchObject({ code: "INVALID_SETTINGS_SCHEMA" });
  expect((await f.client.getToolSettings("configured")).settings).toEqual({});
});

it("round-trips enumerated settings and rejects values outside the declared choices", async () => {
  const options = [{ value: "local", label: "本地" }];
  const f = setup({
    ...tool(),
    defaultSettings: {},
    settingsFields: [
      { name: "mode", type: "string", options },
      { name: "engines", type: "array", options },
    ],
  });
  await f.ready;
  const before = await f.client.getToolSettings("configured");
  expect((await f.client.list())[0].settingsFields).toEqual(before.fields);
  const command = {
    toolId: "configured",
    expectedRevision: before.revision,
    schemaRevision: before.schemaRevision,
  };
  await expect(
    f.client.saveToolSettings({
      ...command,
      settings: { mode: "local", engines: ["unknown"] },
    })
  ).rejects.toMatchObject({ code: "INVALID_SETTINGS" });
  const settings = { mode: "local", engines: [] };
  expect(
    (await f.client.saveToolSettings({ ...command, settings })).settings
  ).toEqual(settings);
  await expect(
    f.client.execute("configured", "echo", { mode: "unknown" })
  ).rejects.toMatchObject({ code: "INVALID_SETTINGS" });
});
