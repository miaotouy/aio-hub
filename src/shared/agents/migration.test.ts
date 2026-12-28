// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { describe, expect, it } from "vitest";
import { AGENT_SCHEMA_VERSION, migrateAgentSchema } from "./agent-schema";
import { migrateAgent } from "./migration";
import type { ChatAgent } from "./types";

function legacyAgent(): ChatAgent {
  return {
    id: "agent-1",
    name: "legacy-agent",
    profileId: "profile-1",
    modelId: "model-1",
    createdAt: "2026-07-17T00:00:00.000Z",
    knowledgeBaseConfig: {
      enabled: true,
      bindings: [
        {
          kbId: "collection-1",
          kbName: "Engineering Recall",
          enabled: true,
          mode: "gate",
          modeParams: ["rust", "sqlite"],
          limit: 6,
          minScore: 0.35,
          group: "engineering",
        },
        {
          kbId: "collection-2",
          kbName: "Old static range",
          enabled: true,
          mode: "static",
          modeParams: ["3"],
        },
      ],
    },
    knowledgeSettings: {
      defaultEngineId: "lens",
      defaultLimit: 8,
      defaultMinScore: 0.4,
    },
    toolCallConfig: {
      enabled: true,
      mode: "manual",
      toolToggles: { "kb-basic": true },
      autoApproveTools: { "kb-admin": true },
      overrides: { "kb-basic:search": { enabled: true } },
      defaultToolEnabled: false,
      defaultAutoApprove: false,
      maxIterations: 5,
      timeout: 1000,
      parallelExecution: false,
    },
  } as unknown as ChatAgent;
}

describe("agent core detail migration", () => {
  it("upgrades old schema markers without changing the authored version or nested versions", () => {
    const agent = Object.assign(legacyAgent(), {
      version: 3,
      agentVersion: "12.0-beta",
      moduleConfig: { future: { version: 99 } },
    });
    expect(migrateAgent(agent)).toBe(true);
    expect(agent).toMatchObject({
      agentSchemaVersion: 5,
      agentVersion: "12.0-beta",
      moduleConfig: { future: { version: 99 } },
    });
    expect(agent).not.toHaveProperty("version");
    expect(migrateAgent(agent)).toBe(false);
  });

  it("fills omitted tool settings while retaining explicit bindings and approval choices", () => {
    const agent = legacyAgent();
    migrateAgent(agent);
    delete (
      agent.toolCallConfig as Partial<NonNullable<ChatAgent["toolCallConfig"]>>
    ).defaultAutoApprove;
    agent.toolCallConfig!.autoApproveTools = { kept: true, manual: false };
    expect(migrateAgent(agent)).toBe(true);
    expect(agent.toolCallConfig).toMatchObject({
      enabled: true,
      mode: "manual",
      timeout: 1000,
      defaultAutoApprove: false,
      autoApproveTools: { kept: true, manual: false },
    });
    expect(migrateAgent(agent)).toBe(false);
    agent.toolCallConfig!.defaultAutoApprove = true;
    migrateAgent(agent);
    expect(agent.toolCallConfig!.defaultAutoApprove).toBe(true);
  });

  it("retires injection flags on current agents while preserving placement and grants", () => {
    const agent = legacyAgent();
    migrateAgent(agent);
    const bindings = { demo: { enabled: true, autoApprove: true } };
    Object.assign(agent.toolCallConfig!, {
      autoInjectIfMacroMissing: false,
      skillAccess: { autoInject: false, bindings: structuredClone(bindings) },
    });
    Object.assign(agent.recallConfig!, {
      autoInjectIfMacroMissing: false,
      autoInjectPosition: "before_last_user",
    });
    expect(migrateAgent(agent)).toBe(true);
    expect(agent.toolCallConfig).not.toHaveProperty("autoInjectIfMacroMissing");
    expect(agent.toolCallConfig?.skillAccess).toEqual({ bindings });
    expect(agent.recallConfig).not.toHaveProperty("autoInjectIfMacroMissing");
    expect(agent.recallConfig).toMatchObject({
      enabled: true,
      bindings: [
        { recallId: "collection-1", enabled: true },
        { recallId: "collection-2", enabled: true, whenParams: [] },
      ],
      autoInjectPosition: "before_last_user",
    });
    expect(migrateAgent(agent)).toBe(false);
  });

  it("fills fields missing from legacy agent files so they can be persisted", () => {
    const agent = {
      id: "legacy-core",
      name: "legacy-agent",
      profileId: "profile-1",
      modelId: "model-1",
      createdAt: "2026-07-17T00:00:00.000Z",
    } as ChatAgent;

    expect(migrateAgent(agent)).toBe(true);
    expect(agent.parameters).toEqual({});
    expect(agent.presetMessages).toEqual([]);
    expect(agent.greetings).toEqual([]);
    expect(agent.toolCallConfig).toMatchObject({
      enabled: false,
      mode: "auto",
      toolToggles: {},
      autoApproveTools: {},
    });
    expect(agent.extensionConfig).toBeDefined();
    // 子智能体配置缺省时按完整默认契约补齐（含模型偏好、深度等新字段）
    expect(agent.subAgentConfig).toMatchObject({
      enabled: false,
      modelBindingMode: "inherit_caller",
      maxDelegationDepth: 1,
      isBuiltinBaseline: false,
      onlySubVisible: false,
    });
  });
});

describe("agent recall migration", () => {
  it("cleans stale static ranges on current agents while preserving explicit UUIDs", () => {
    const normal = "9f43a621-be26-45f3-a15b-6a77dc506b5b";
    const ids = [
      normal,
      "00000000000000000000000000000000",
      `{${normal.toUpperCase()}}`,
      `urn:uuid:${normal}`,
    ];
    const draft = {
      agentSchemaVersion: AGENT_SCHEMA_VERSION,
      recallConfig: {
        bindings: [
          { when: "static", whenParams: ["3"] },
          { when: "static", whenParams: ["rust"] },
          { when: "static", whenParams: ["all", "rust"] },
          { when: "static", whenParams: ["ALL"] },
          { when: "static", whenParams: ["3", ...ids, "all"] },
          { when: "gate", whenParams: ["rust"] },
        ],
      },
    };
    expect(migrateAgentSchema(draft)).toBe(true);
    expect(
      draft.recallConfig.bindings.map(({ whenParams }) => whenParams)
    ).toEqual([[], [], [], ["ALL"], ids, ["rust"]]);
    expect(migrateAgentSchema(draft)).toBe(false);
  });

  it("maps legacy bindings, profile and tool permissions once", () => {
    const agent = legacyAgent();

    expect(migrateAgent(agent)).toBe(true);
    expect(agent.agentSchemaVersion).toBe(5);
    expect(agent.recallConfig).toMatchObject({
      enabled: true,
      bindings: [
        {
          recallId: "collection-1",
          recallName: "Engineering Recall",
          when: "gate",
          whenParams: ["rust", "sqlite"],
          limit: 6,
          minScore: 0.35,
          group: "engineering",
        },
        {
          recallId: "collection-2",
          when: "static",
          whenParams: [],
        },
      ],
    });
    expect(agent.recallSettings?.defaultPresetId).toBe("comprehensive");
    expect(agent.recallSettings).not.toHaveProperty("defaultProfile");
    expect(agent.toolCallConfig?.toolToggles["recall-basic"]).toBe(true);
    expect(agent.toolCallConfig?.autoApproveTools["recall-admin"]).toBe(true);
    expect(agent.toolCallConfig?.overrides?.["recall-basic:search"]).toEqual({
      enabled: true,
    });
    expect(agent.toolCallConfig?.toolToggles).not.toHaveProperty("kb-basic");
    expect(agent.toolCallConfig?.autoApproveTools).not.toHaveProperty(
      "kb-admin"
    );
    expect(agent).not.toHaveProperty("knowledgeBaseConfig");
    expect(agent).not.toHaveProperty("knowledgeSettings");
    expect(migrateAgent(agent)).toBe(false);
  });

  it("migrates legacy tool keys even when Recall settings already exist", () => {
    const agent = legacyAgent();
    agent.recallConfig = { enabled: false, bindings: [] };
    agent.recallSettings = { defaultProfile: "semantic" };

    expect(migrateAgent(agent)).toBe(true);
    expect(agent.recallConfig.enabled).toBe(false);
    expect(agent.recallSettings.defaultPresetId).toBe("comprehensive");
    expect(agent.recallSettings).not.toHaveProperty("defaultProfile");
    expect(agent.toolCallConfig?.toolToggles).toEqual({ "recall-basic": true });
    expect(migrateAgent(agent)).toBe(false);
  });

  it("drops unpublished Knowledge staging fields without importing grants", () => {
    const agent = legacyAgent();
    Object.assign(agent, {
      knowledgeConfig: {
        enabled: true,
        bindings: [
          {
            libraryId: "library-1",
            libraryName: "Docs",
            enabled: true,
          },
          {
            libraryId: "library-disabled",
            libraryName: "Disabled",
            enabled: false,
          },
        ],
      },
      knowledgeSettings: {
        defaultStrategy: "hybrid",
        defaultCitation: true,
      },
    });

    expect(migrateAgent(agent)).toBe(true);
    expect(agent.knowledgeAccess).toEqual({
      enabled: false,
      allowedLibraryIds: [],
      allowSearchAll: false,
      allowDocumentRead: false,
      allowResearch: false,
    });
    expect(agent).not.toHaveProperty("knowledgeConfig");
    expect(agent).not.toHaveProperty("knowledgeSettings");
  });

  it("drops obsolete diagnostics while keeping an unknown legacy profile", () => {
    const agent = Object.assign(legacyAgent(), {
      recallMigrationIssues: [{ legacyValue: "experimental" }],
    });
    delete (agent as any).knowledgeBaseConfig;
    delete (agent as any).knowledgeSettings;
    agent.recallConfig = { enabled: true, bindings: [] };
    agent.recallSettings = { defaultProfile: "experimental" as any };

    expect(migrateAgent(agent)).toBe(true);
    expect(agent.recallSettings?.defaultPresetId).toBeUndefined();
    expect(agent.recallSettings?.defaultProfile).toBe("experimental");
    expect(agent).not.toHaveProperty("recallMigrationIssues");
    expect(migrateAgent(agent)).toBe(false);
  });
});

it("migrates Canvas diagnostics overrides while retaining extension fields and newer explicit values", () => {
  const agent = legacyAgent();
  agent.toolCallConfig!.toolSettings = {
    "web-canvas": {
      canvasId: "canvas",
      maxRuntimeErrors: 4,
      config: {
        maxRuntimeErrors: 20,
        autoIncludeErrors: false,
        extension: "keep",
      },
    },
  };
  migrateAgent(agent);
  expect(agent.toolCallConfig!.toolSettings!["web-canvas"]).toEqual({
    canvasId: "canvas",
    maxRuntimeErrors: 4,
    autoIncludeErrors: false,
    config: { extension: "keep" },
  });
  expect(migrateAgent(agent)).toBe(false);
});
