import { describe, expect, it } from "vitest";
import {
  compileActiveRules,
  createCatalogSnapshot,
  getMatchedRuleChain,
  mergeRuleProperties,
  materializeModelMetadata,
  detachModifiedMetadataPaths,
  migrateV2Store,
  syncCatalogSnapshot,
  testRuleMatch,
  type MaterializableModel,
  type ModelMetadataRule,
} from "../src";

const rule = (
  id: string,
  matchType: ModelMetadataRule["matchType"],
  matchValue: string,
  properties: Record<string, unknown> = {},
  extras: Partial<ModelMetadataRule> = {}
): ModelMetadataRule => ({ id, matchType, matchValue, properties, ...extras });

describe("model metadata matching and merging", () => {
  it("uses case-insensitive normalized match types", () => {
    expect(
      testRuleMatch(rule("provider", "provider", "OpenAI"), {
        modelId: "gpt-4o",
        provider: "openai",
      })
    ).toBe(true);
    expect(
      testRuleMatch(rule("exact", "modelExact", "GPT-4O"), {
        modelId: "gpt-4o",
      })
    ).toBe(true);
    expect(
      testRuleMatch(rule("prefix", "modelPrefix", "gpt-"), {
        modelId: "gpt-4o",
      })
    ).toBe(true);
    expect(
      testRuleMatch(rule("contains", "modelContains", "4o"), {
        modelId: "gpt-4o",
      })
    ).toBe(true);
    expect(
      testRuleMatch(rule("regex", "modelRegex", "^gpt-[0-9]+o$"), {
        modelId: "gpt-4o",
      })
    ).toBe(true);
    expect(
      testRuleMatch(rule("invalid", "modelRegex", "["), { modelId: "gpt-4o" })
    ).toBe(false);
  });

  it("orders same-priority rules deterministically and honors exclusive boundaries", () => {
    const chain = getMatchedRuleChain(
      [
        rule("z-provider", "provider", "openai", {}, { priority: 20 }),
        rule("contains", "modelContains", "gpt", {}, { priority: 20 }),
        rule("prefix", "modelPrefix", "gpt-", {}, { priority: 20 }),
        rule("regex", "modelRegex", "^gpt", {}, { priority: 20 }),
        rule("exact", "modelExact", "gpt-4o", {}, { priority: 20 }),
        rule("low", "modelContains", "gpt", {}, { priority: 10 }),
        rule(
          "exclusive",
          "modelContains",
          "gpt",
          {},
          { priority: 20, exclusive: true }
        ),
      ],
      { modelId: "gpt-4o", provider: "openai" }
    );

    expect(chain.map((item) => item.id)).toEqual([
      "z-provider",
      "contains",
      "exclusive",
      "prefix",
      "regex",
      "exact",
    ]);
  });

  it("deep merges objects, replaces arrays, retains falsey values, and applies unset paths", () => {
    const result = mergeRuleProperties([
      rule("base", "modelContains", "gpt", {
        capabilities: { vision: true, toolUse: true },
        recommendedFor: ["chat", "code"],
        enabled: true,
        retry: 3,
      }),
      rule(
        "override",
        "modelExact",
        "gpt-4o",
        {
          capabilities: { vision: false },
          recommendedFor: ["analysis"],
          enabled: false,
          retry: 0,
          label: "",
        },
        { unsetPaths: ["capabilities.toolUse", "__proto__.polluted"] }
      ),
    ]);

    expect(result).toEqual({
      capabilities: { vision: false },
      recommendedFor: ["analysis"],
      enabled: false,
      retry: 0,
      label: "",
    });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("model metadata store migration and catalog diff", () => {
  const builtin = rule("builtin-openai", "modelContains", "gpt", {
    group: "OpenAI",
    recommendedFor: ["chat"],
  });
  const catalog = createCatalogSnapshot(
    [builtin],
    "2026.08.24.1",
    "2026-08-24T00:00:00.000Z"
  );

  it("preserves v2 custom values, disabled rules, and removed builtins without guessing user intent", () => {
    const result = migrateV2Store(
      {
        version: "2.0.0",
        rules: [
          {
            id: "builtin-openai",
            matchType: "modelPrefix",
            matchValue: "gpt",
            properties: { group: "My OpenAI" },
            enabled: false,
          },
          {
            id: "custom-user",
            matchType: "model",
            matchValue: "custom",
            properties: { icon: "custom.svg" },
          },
        ],
      },
      catalog,
      "2026-08-24T00:00:00.000Z"
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.store?.builtinOverrides["builtin-openai"]).toMatchObject({
      matchType: "modelContains",
      enabled: false,
      properties: { group: "My OpenAI" },
    });
    expect(result.store?.customRules).toMatchObject([
      { id: "custom-user", matchType: "modelExact" },
    ]);
    expect(compileActiveRules(result.store!).map((item) => item.id)).toEqual([
      "builtin-openai",
      "custom-user",
    ]);
  });

  it("blocks migration for legacy modelGroup rules", () => {
    const result = migrateV2Store(
      {
        rules: [
          {
            id: "group",
            matchType: "modelGroup",
            matchValue: "legacy",
            properties: {},
          },
        ],
      },
      catalog,
      "2026-08-24T00:00:00.000Z"
    );
    expect(result.store).toBeUndefined();
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "legacy-model-group", blocking: true })
    );
  });

  it("returns the same store when the shipped revision is unchanged", () => {
    const store = {
      version: "3.0.0" as const,
      sourceSnapshot: catalog,
      builtinOverrides: {},
      suppressedBuiltinRuleIds: [],
      customRules: [],
      updatedAt: "2026-08-24T00:00:00.000Z",
    };
    expect(syncCatalogSnapshot(store, catalog)).toBe(store);
  });
});

describe("built-in catalog auto-update", () => {
  const store = {
    version: "3.0.0" as const,
    sourceSnapshot: createCatalogSnapshot(
      [
        rule("builtin-openai", "modelContains", "gpt", { group: "OpenAI" }),
        rule("builtin-suppressed", "provider", "anthropic", {
          group: "Anthropic",
        }),
        rule("builtin-removed", "provider", "legacy", { group: "Legacy" }),
      ],
      "2026.08.24.1",
      "2026-08-24T00:00:00.000Z"
    ),
    builtinOverrides: {
      "builtin-openai": rule("builtin-openai", "modelContains", "gpt", {
        group: "My OpenAI",
      }),
    },
    suppressedBuiltinRuleIds: ["builtin-suppressed"],
    customRules: [
      rule("custom-user", "modelExact", "custom", { group: "Custom" }),
    ],
    updatedAt: "2026-08-24T00:00:00.000Z",
  };

  const nextCatalog = createCatalogSnapshot(
    [
      rule("builtin-openai", "modelContains", "gpt", { group: "OpenAI Next" }),
      rule("builtin-added", "provider", "newco", { group: "NewCo" }),
    ],
    "2026.09.09.1",
    "2026-09-09T00:00:00.000Z"
  );

  it("adopts the shipped catalog automatically while keeping local overrides, suppressions, and custom rules", () => {
    const synced = syncCatalogSnapshot(store, nextCatalog);

    expect(synced.sourceSnapshot.revision).toBe("2026.09.09.1");
    // A suppressed built-in that no longer exists upstream is dropped.
    expect(synced.suppressedBuiltinRuleIds).toEqual([]);
    // A pure built-in removed upstream disappears without user action.
    expect(
      synced.sourceSnapshot.rules.some((item) => item.id === "builtin-removed")
    ).toBe(false);
    expect(compileActiveRules(synced).map((item) => item.id)).toEqual([
      "builtin-openai",
      "builtin-added",
      "custom-user",
    ]);
    expect(
      compileActiveRules(synced).find((item) => item.id === "builtin-openai")
        ?.properties
    ).toEqual({ group: "My OpenAI" });
  });

  it("retains a locally edited built-in that upstream removed", () => {
    const withOrphan = {
      ...store,
      builtinOverrides: {
        ...store.builtinOverrides,
        "builtin-removed": rule("builtin-removed", "provider", "legacy", {
          group: "My Legacy",
        }),
      },
    };
    const synced = syncCatalogSnapshot(withOrphan, nextCatalog);

    expect(compileActiveRules(synced).map((item) => item.id)).toEqual([
      "builtin-openai",
      "builtin-added",
      "builtin-removed",
      "custom-user",
    ]);
  });
});

describe("shared model metadata materialization", () => {
  it.each(["manual", "fillMissing", "followSource"] as const)(
    "reapplies a selected preset to a %s model draft while retaining its binding mode",
    (mode) => {
      const source = {
        id: "reasoning-model",
        capabilities: {
          thinking: false,
          thinkingConfigType: "none",
          reasoningEffortOptions: ["low"],
          vision: false,
        },
        tokenLimits: { output: 8192 },
        metadataBinding: { mode, managedPaths: [] },
      };
      const properties = {
        capabilities: {
          thinking: true,
          thinkingConfigType: "effort",
          reasoningEffortOptions: ["low", "high"],
        },
        maxOutputTokens: 65536,
      };
      expect(materializeModelMetadata(source, properties).model).toMatchObject(
        source
      );
      const result = materializeModelMetadata(source, properties, {
        overwrite: true,
        fields: ["capabilities"],
      });
      expect(result.model).toMatchObject({
        capabilities: { ...properties.capabilities, vision: false },
        tokenLimits: source.tokenLimits,
        metadataBinding: { mode },
      });
      expect(result.changes.map((change) => change.path)).toEqual([
        "capabilities.thinking",
        "capabilities.thinkingConfigType",
        "capabilities.reasoningEffortOptions",
      ]);
      expect(source.capabilities.thinking).toBe(false);
      expect(
        materializeModelMetadata(result.model, properties, {
          overwrite: true,
          fields: ["capabilities"],
        }).changes
      ).toEqual([]);
    }
  );

  it("fills blank metadata and legacy empty effort options while preserving explicit capability choices", () => {
    const source = {
      id: "reasoning-model",
      group: "",
      icon: "  ",
      description: "",
      tokenizerProfileId: "",
      capabilities: {
        thinking: true,
        thinkingConfigType: "effort",
        reasoningEffortOptions: [] as string[],
        vision: false,
        maxImageDimension: 0,
      },
      mediaGenParams: {},
    };
    const properties = {
      group: "Gemini",
      icon: "gemini.svg",
      description: "Reasoning model",
      tokenizer: "gemini",
      capabilities: {
        thinkingConfigType: "effort",
        reasoningEffortOptions: ["low", "medium", "high", "xhigh"],
        vision: true,
        maxImageDimension: 8192,
      },
      mediaGenParams: { seed: { supported: true } },
    };
    const { model, changes, binding } = materializeModelMetadata(
      source,
      properties
    );
    expect(model).toMatchObject({
      group: properties.group,
      icon: properties.icon,
      description: properties.description,
      tokenizerProfileId: properties.tokenizer,
      capabilities: {
        ...source.capabilities,
        reasoningEffortOptions: properties.capabilities.reasoningEffortOptions,
      },
      mediaGenParams: properties.mediaGenParams,
    });
    expect(binding.managedPaths).toContain(
      "capabilities.reasoningEffortOptions"
    );
    expect(changes).toContainEqual({
      path: "capabilities.reasoningEffortOptions",
      previous: [],
      next: properties.capabilities.reasoningEffortOptions,
    });
    expect(model.capabilities.reasoningEffortOptions).not.toBe(
      properties.capabilities.reasoningEffortOptions
    );
    expect(source.capabilities.reasoningEffortOptions).toEqual([]);
    expect(materializeModelMetadata(model, properties).changes).toEqual([]);

    const customized = {
      ...source,
      capabilities: {
        ...source.capabilities,
        reasoningEffortOptions: ["custom"],
      },
      mediaGenParams: { seed: { supported: false } },
    };
    expect(
      materializeModelMetadata(customized, properties).model
    ).toMatchObject({
      capabilities: customized.capabilities,
      mediaGenParams: customized.mediaGenParams,
    });
    expect(
      materializeModelMetadata(source, properties, { mode: "manual" }).model
    ).toEqual(source);
  });

  it("materializes ordered protocol preferences, refreshes managed operations and respects cleared user choices", () => {
    const properties = {
      protocolPreferences: {
        chat: ["anthropic-messages", "openai-chat-completions"],
      },
    };
    const initial = materializeModelMetadata(
      { id: "claude-test" },
      properties,
      { mode: "followSource" }
    );
    expect(initial.model.routing?.preferences?.chat).toEqual(
      properties.protocolPreferences.chat
    );
    expect(initial.model.routing?.preferences?.chat).not.toBe(
      properties.protocolPreferences.chat
    );
    expect(initial.binding.managedPaths).toContain("routing.preferences.chat");

    const next = { protocolPreferences: { chat: ["openai-chat-completions"] } };
    const refreshed = materializeModelMetadata(initial.model, next);
    expect(refreshed.model.routing?.preferences?.chat).toEqual(
      next.protocolPreferences.chat
    );

    const edited = detachModifiedMetadataPaths(initial.model, {
      ...initial.model,
      routing: { preferences: { chat: [] } },
    });
    expect(edited.metadataBinding?.managedPaths).not.toContain(
      "routing.preferences.chat"
    );
    expect(
      materializeModelMetadata(edited, properties).model.routing?.preferences
        ?.chat
    ).toEqual([]);
  });

  it("refreshes only selected metadata fields and preserves model route bindings", () => {
    const source = {
      id: "claude-test",
      provider: "anthropic",
      group: "My group",
      capabilities: { vision: false },
      routing: {
        bindings: { chat: { adapterId: "openai-chat-completions" } },
        supportedEndpointTypes: ["anthropic", "openai"],
      },
    };
    const result = materializeModelMetadata(
      source,
      {
        group: "Claude",
        capabilities: { vision: true },
        protocolPreferences: { chat: ["anthropic-messages"] },
        maxOutputTokens: 8192,
      },
      { fields: ["protocolPreferences"] }
    );
    expect(result.model).toMatchObject({
      group: "My group",
      capabilities: { vision: false },
      routing: {
        ...source.routing,
        preferences: { chat: ["anthropic-messages"] },
      },
    });
    expect(result.model.apiFamily).toBeUndefined();
    expect(result.changes.map((change) => change.path)).toEqual([
      "routing.preferences.chat",
    ]);
    expect(source.routing).not.toHaveProperty("preferences");
  });

  it("preserves existing fill-missing and manual preferences", () => {
    const source = { id: "model", routing: { preferences: { chat: [] } } };
    const properties = {
      protocolPreferences: { chat: ["anthropic-messages"] },
    };
    expect(
      materializeModelMetadata(source, properties).model.routing?.preferences
        ?.chat
    ).toEqual([]);
    expect(
      materializeModelMetadata({ id: "model" }, properties, { mode: "manual" })
        .model.routing
    ).toBeUndefined();
  });
  it("persists resolved metadata on the model and only refreshes managed follow-source fields", () => {
    const source: MaterializableModel & { name: string } = {
      id: "gpt-4o",
      provider: "openai",
      name: "GPT-4o",
    };
    const initial = materializeModelMetadata(
      source,
      {
        group: "OpenAI",
        tokenizer: "gpt4o",
        contextLength: 128000,
        maxOutputTokens: 16384,
        capabilities: { vision: true },
      },
      {
        mode: "followSource",
        sourceRevision: "2026.08.24.1",
        appliedRuleIds: ["builtin-openai"],
        now: "2026-08-24T00:00:00.000Z",
      }
    );

    expect(initial.model).toMatchObject({
      group: "OpenAI",
      tokenizerProfileId: "gpt4o",
      apiFamily: "openai",
      tokenLimits: { contextLength: 128000, output: 16384 },
      capabilities: { vision: true },
      metadataBinding: {
        mode: "followSource",
        sourceRevision: "2026.08.24.1",
      },
    });

    const refreshed = materializeModelMetadata(
      initial.model,
      { group: "OpenAI Next", contextLength: 200000, maxOutputTokens: 32768 },
      { sourceRevision: "2026.08.25.1" }
    );
    expect(refreshed.model.group).toBe("OpenAI Next");
    expect(refreshed.model.tokenLimits?.contextLength).toBe(200000);
    expect(refreshed.model.tokenLimits?.output).toBe(32768);
    expect(refreshed.changes).toContainEqual({
      path: "tokenLimits.output",
      previous: 16384,
      next: 32768,
    });

    const detached = detachModifiedMetadataPaths(refreshed.model, {
      ...refreshed.model,
      group: "My group",
      tokenLimits: { ...refreshed.model.tokenLimits, output: 4096 },
    });
    expect(detached.metadataBinding?.managedPaths).not.toContain("group");
    expect(
      materializeModelMetadata(detached, { maxOutputTokens: 65536 }).model
        .tokenLimits?.output
    ).toBe(4096);
  });

  it("fills a missing output limit independently and preserves explicit model limits", () => {
    const properties = { contextLength: 128000, maxOutputTokens: 16384 };
    const source = {
      id: "chat-pro",
      tokenLimits: { contextLength: 64000, contextLengthRange: [4096, 64000] },
    };
    const filled = materializeModelMetadata(source, properties);
    expect(filled.model.tokenLimits).toEqual({
      ...source.tokenLimits,
      output: 16384,
    });
    expect(filled.binding.managedPaths).toContain("tokenLimits.output");
    expect(
      materializeModelMetadata(filled.model, { maxOutputTokens: 32768 }).model
        .tokenLimits?.output
    ).toBe(16384);
    expect(
      materializeModelMetadata(source, properties, { mode: "manual" }).model
    ).toEqual(source);
    expect(source.tokenLimits).toEqual({
      contextLength: 64000,
      contextLengthRange: [4096, 64000],
    });
  });
});
