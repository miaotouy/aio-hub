// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { assertAgentExchange } from "./exchange-format";
import {
  createAgentPackage,
  createLegacyAgentPackage,
  portableAgent,
  rewriteAgentAssetReferences,
} from "./exchange-policy";
import { migrateAgentSchema } from "./agent-schema";
import { importModuleConfig } from "./module-contributions";
import {
  agentResourceReferences,
  applyAgentResourceChanges,
} from "./resource-references";
import type { ChatAgent } from "./types";

// Stand in for a future module without registering a product feature.
vi.mock("../vcp/agent-contribution", () => ({
  vcpAgentContribution: {
    moduleId: "voice",
    exchange: {
      fields: {
        provider: "local",
        speed: "portable",
        audio: "resource",
        enabled: "portable",
      },
      defaults: { speed: 1 },
      merge: "patch",
    },
  },
}));

it("shares module content and rewrites declared files while keeping the target device binding", () => {
  const source = {
    name: "Voice",
    id: "source",
    profileId: "source-profile",
    presetOrigin: { id: "translator", baseVersion: "2.0.0" },
    modelId: "m",
    createdAt: "2026-12-14",
    moduleConfig: {
      voice: {
        provider: "source-device",
        enabled: false,
        audio: "assets/a.wav",
      },
      future: { note: "assets/note.txt" },
    },
  } satisfies ChatAgent;
  const shared = portableAgent(source);
  expect(shared).not.toHaveProperty("presetOrigin");
  expect(shared.moduleConfig).toEqual({
    voice: { enabled: false, audio: "assets/a.wav" },
    future: { note: "assets/note.txt" },
  });
  const refs = agentResourceReferences(shared);
  expect(refs.map((ref) => ref.value)).toEqual(["assets/a.wav"]);
  const patched = applyAgentResourceChanges(shared, [
    {
      slot: refs[0].slot,
      expected: refs[0].value,
      value: "assets/import-1/assets/a.wav",
    },
  ]);
  const imported = importModuleConfig(patched.moduleConfig!, {
    voice: { provider: "target-device", enabled: true },
  });
  expect(imported.voice).toEqual({
    provider: "target-device",
    enabled: false,
    speed: 1,
    audio: "assets/import-1/assets/a.wav",
  });
  expect(source.moduleConfig.voice.provider).toBe("source-device");
});

it("checks the package header and every role schema independently before import", () => {
  const bundle = createAgentPackage(
    portableAgent({
      id: "hero",
      name: "Demo",
      modelId: "m",
      profileId: "p",
      createdAt: "2026-12-14",
      agentVersion: "20.1",
    })
  );
  expect(() => assertAgentExchange(bundle)).not.toThrow();
  const agent = bundle.agents[0];
  expect(() =>
    assertAgentExchange({ ...bundle, packageFormatVersion: 999 })
  ).toThrow("导出包版本");
  expect(() =>
    assertAgentExchange({
      ...bundle,
      agents: [agent, { ...agent, agentSchemaVersion: 999 }],
    })
  ).toThrow("角色的结构版本");
  expect(() =>
    assertAgentExchange({ ...bundle, agents: [{ ...agent, version: 2 }] })
  ).toThrow("版本字段冲突");
  expect(() => assertAgentExchange({ ...bundle, version: 1 })).toThrow(
    "版本字段"
  );
});

it("round-trips display choices through current and legacy packages", () => {
  const source = {
    id: "a",
    name: "A",
    modelId: "m",
    profileId: "p",
    createdAt: "",
    toolDisplay: {
      tool: "expanded",
      record: "writing",
      failure: "summary",
      tools: {
        "recall-basic": { mode: "writing", methods: { search: "collapsed" } },
      },
    },
  } satisfies ChatAgent;
  const shared = portableAgent(source);
  const current = createAgentPackage(shared).agents[0];
  expect(current.toolDisplay).toEqual(source.toolDisplay);
  expect(current).not.toHaveProperty("defaultToolCallCollapsed");
  const legacy = createLegacyAgentPackage(shared).agents[0];
  expect(legacy.defaultToolCallCollapsed).toBe(false);
  const imported = JSON.parse(JSON.stringify(legacy));
  migrateAgentSchema(imported);
  expect(imported.toolDisplay).toEqual(source.toolDisplay);
  expect(imported).not.toHaveProperty("defaultToolCallCollapsed");
  for (const collapsed of [true, false, undefined]) {
    const old = portableAgent({
      ...source,
      toolDisplay: undefined,
      defaultToolCallCollapsed: collapsed,
    });
    expect(old.toolDisplay).toEqual(
      collapsed === undefined
        ? undefined
        : { tool: collapsed ? "collapsed" : "expanded" }
    );
  }
});

it("remaps short-code library refs in packages and keeps relative paths intact", () => {
  const external = "aio-asset://m7k3p9xa/冬装/常服";
  const relative = "aio-asset:/冬装/常服";
  const profile = { id: "profile:portrait", shortId: "m7k3p9xa", name: "User" };
  const source = {
    id: "agent-a",
    name: "A",
    modelId: "m",
    profileId: "p",
    createdAt: "",
    description: `<img src="${external}"> ![常服](${relative})`,
  } satisfies ChatAgent;
  const contents = portableAgent(source, [profile]);
  expect(contents.assetDependencies).toEqual([
    { agentId: profile.id, shortId: profile.shortId, name: profile.name },
  ]);
  expect(() => assertAgentExchange(createAgentPackage(contents))).not.toThrow();
  rewriteAgentAssetReferences(
    contents,
    () => "k7m3x9pa",
    (binding) => binding
  );
  expect(contents.description).toBe(
    `<img src="aio-asset://k7m3x9pa/冬装/常服"> ![常服](${relative})`
  );
});
