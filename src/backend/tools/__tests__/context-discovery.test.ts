// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { afterEach, describe, expect, it, vi } from "vitest";
import { BackendToolDiscovery } from "../discovery";
import { createToolFixture, deferred } from "./fixture";
import type { ToolService } from "../types";
import type { ToolRuntimeRpc } from "../../../shared/runtime/tools";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  DEFAULT_AGENT_EXTENSION_CONFIG,
} from "../../../shared/agents/types";
import { createBackendMacroScope } from "../../chat/macros";
import { executeContextPipeline } from "../../chat/pipeline/executeContextPipeline";
import type { PipelineContext } from "../../../shared/chat/pipeline/types";

const owners: ReturnType<typeof createToolFixture>[] = [];
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const diagnostics = { logger, errorHandler: { handle: vi.fn() } };
const config = () => ({
  ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
  enabled: true,
  defaultToolEnabled: false,
  toolToggles: { probe: true },
});
function tool(id = "probe", extra: Partial<ToolService> = {}): ToolService {
  return {
    id,
    name: "Probe",
    methods: [
      {
        metadata: {
          name: "read",
          agentCallable: true,
          parameters: [],
          returnType: "string",
        },
        invoke: () => "ok",
      },
      {
        metadata: {
          name: "private",
          agentCallable: false,
          parameters: [],
          returnType: "string",
        },
        invoke: () => "private",
      },
    ],
    ...extra,
  };
}
async function setup(...tools: ToolService[]) {
  const owner = createToolFixture(...tools);
  owners.push(owner);
  await owner.ready;
  return owner;
}
afterEach(async () => {
  for (const owner of owners.splice(0)) {
    await owner.runtime.shutdown();
    await owner.registry.shutdown();
  }
});

describe("accepted Agent context discovery", () => {
  it("reads saved policy on every command and applies method restrictions and display overrides", async () => {
    const owner = await setup(tool());
    const agent = owner.saveAgent({
      toolCallConfig: {
        ...config(),
        overrides: {
          probe: {
            enabled: true,
            displayName: "Saved name",
            description: "saved description",
          },
        },
      },
    });
    const input = {
      agent: { id: agent.id, expectedRevision: agent.repositoryRevision },
      kind: "definitions" as const,
    };
    const first = await owner.client.describeAgent(input);
    expect(first.agent).toEqual({
      id: agent.id,
      revision: agent.repositoryRevision,
    });
    expect(first.text).toContain("Saved name");
    expect(first.text).toContain("command:「始」read「末」");
    expect(first.text).not.toContain("command:「始」private「末」");
    const next = owner.saveAgent({
      ...agent,
      toolCallConfig: { ...config(), methodToggles: { probe_read: false } },
    });
    expect(await owner.client.describeAgent(input)).toEqual({
      agent: { id: next.id, revision: next.repositoryRevision },
      text: "",
    });
    await expect(
      owner.client.describeAgent({
        ...input,
        config: config(),
      } as ToolRuntimeRpc["tools.describeAgent"]["params"])
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
    const missing = owner.saveAgent({
      ...agent,
      toolCallConfig: { ...config(), toolToggles: { missing: true } },
    });
    await expect(
      owner.client.describeAgent({ agent: { id: missing.id }, kind: "context" })
    ).resolves.toMatchObject({ text: "" });
    owner.agents.delete(agent.id);
    await expect(
      owner.client.describeAgent({ ...input, agent: { id: agent.id } })
    ).rejects.toMatchObject({ code: "AGENT_NOT_FOUND" });
  });
  it("skips old bindings during assembly but rejects explicitly requested retired tools", async () => {
    const owner = await setup(
      tool("probe", { getExtraPromptContext: () => "probe context" })
    );
    const agent = owner.saveAgent({
      toolCallConfig: {
        ...config(),
        toolToggles: {
          probe: true,
          "json-formatter": true,
          "absent-plugin": true,
        },
      },
      extensionConfig: {
        ...DEFAULT_AGENT_EXTENSION_CONFIG,
        enabled: true,
        extensionToggles: { "directory-tree": true, "absent-extension": true },
      },
    });
    const reference = { id: agent.id };
    expect(
      (
        await owner.client.describeAgent({
          agent: reference,
          kind: "definitions",
        })
      ).text
    ).toContain("command:「始」read「末」");
    expect(
      (await owner.client.describeAgent({ agent: reference, kind: "context" }))
        .text
    ).toContain("probe context");
    const scope = await owner.discovery.createScope(reference);
    const mixed = scope.generatePrompt({
      includeToolIds: ["absent-plugin", "probe"],
    });
    expect(mixed).toContain("tool_name:「始」probe「末」");
    expect(mixed).not.toContain("absent-plugin");
    await owner.registry.register(tool("absent-plugin"));
    expect(
      (
        await owner.client.describeAgent({
          agent: reference,
          kind: "definitions",
        })
      ).text
    ).toContain("tool_name:「始」absent-plugin「末」");
    await expect(
      owner.client.describeAgent({
        agent: reference,
        kind: "context",
        includeToolIds: ["directory-tree"],
      })
    ).rejects.toMatchObject({ code: "TOOL_RETIRED" });
    await expect(
      owner.client.submitAgent({
        operationId: crypto.randomUUID(),
        toolId: "json-formatter",
        method: "old",
        args: {},
        agent: reference,
      })
    ).rejects.toMatchObject({ code: "TOOL_RETIRED" });
  });
  it("takes a fresh registry snapshot and explicit inclusion exposes definitions without enabling execution", async () => {
    const owner = await setup(tool());
    const agent = owner.saveAgent({
      toolCallConfig: { ...config(), enabled: false },
    });
    const command = {
      agent: { id: agent.id },
      kind: "definitions" as const,
      includeToolIds: ["probe"],
    };
    expect((await owner.client.describeAgent(command)).text).toContain(
      "command:「始」read「末」"
    );
    await expect(
      owner.client.submitAgent({
        operationId: crypto.randomUUID(),
        toolId: "probe",
        method: "read",
        args: {},
        agent: command.agent,
      })
    ).rejects.toMatchObject({ code: "AGENT_TOOL_DISABLED" });
    await owner.registry.register(tool("late"));
    expect(
      (
        await owner.client.describeAgent({
          ...command,
          includeToolIds: ["late"],
        })
      ).text
    ).toContain("tool_name:「始」late「末」");
    const settings = await owner.runtime.getSettings();
    await owner.runtime.saveSettings({
      ...settings,
      tools: { ...settings.tools, late: { enabled: false, settings: {} } },
    });
    await expect(
      owner.client.describeAgent({ ...command, includeToolIds: ["late"] })
    ).rejects.toMatchObject({ code: "TOOL_DISABLED" });
    await expect(
      owner.client.describeAgent({ ...command, includeToolIds: ["missing"] })
    ).rejects.toMatchObject({ code: "TOOL_NOT_FOUND" });
  });
  it("deduplicates tool/extension contexts and resolves settings from backend + accepted Agent", async () => {
    const provider = vi.fn(async (settings) => JSON.stringify(settings));
    const owner = await setup(
      tool("probe", {
        defaultSettings: { base: "default" },
        getExtraPromptContext: provider,
      })
    );
    const settings = await owner.runtime.getSettings();
    await owner.runtime.saveSettings({
      ...settings,
      tools: {
        probe: {
          enabled: true,
          settings: { global: "global", choice: "global" },
        },
      },
    });
    const agent = owner.saveAgent({
      toolCallConfig: {
        ...config(),
        toolSettings: { probe: { choice: "agent" } },
      },
      extensionConfig: {
        ...DEFAULT_AGENT_EXTENSION_CONFIG,
        enabled: true,
        defaultExtensionEnabled: true,
      },
    });
    const result = await owner.client.describeAgent({
      agent: { id: agent.id },
      kind: "context",
      includeToolIds: ["probe"],
    });
    expect(provider).toHaveBeenCalledTimes(1);
    expect(provider.mock.calls[0][0]).toEqual({
      base: "default",
      global: "global",
      choice: "agent",
    });
    expect(result.text.match(/<context_provider id="probe">/g)).toHaveLength(1);
  });
  it("cancels provider work with its owner and waits for its real lease before unloading", async () => {
    const started = deferred<AbortSignal>(),
      release = deferred();
    const disposed = vi.fn();
    const owner = await setup(
      tool("probe", {
        async getExtraPromptContext(_settings, signal) {
          started.resolve(signal);
          await release.promise;
          return "late";
        },
        dispose: disposed,
      })
    );
    const agent = owner.saveAgent({ toolCallConfig: config() });
    const discovery = new BackendToolDiscovery(
      {
        async get(id) {
          return owner.agents.get(id) ?? null;
        },
      },
      owner.registry,
      owner.runtime
    );
    const controller = new AbortController();
    const scope = await discovery.createScope(
      { id: agent.id },
      controller.signal
    );
    const macros = createBackendMacroScope({
      ...diagnostics,
      discovery: scope,
      userProfile: null,
    });
    const result = macros.processText("{{tool_context}}");
    const rejection = expect(result).rejects.toMatchObject({
      name: "AbortError",
    });
    const signal = await started.promise;
    macros.dispose();
    await rejection;
    expect(signal.aborted).toBe(true);
    const shutdown = owner.registry.shutdown();
    expect(disposed).not.toHaveBeenCalled();
    release.resolve();
    await shutdown;
    expect(disposed).toHaveBeenCalledTimes(1);
  });
});

describe("Bun macro assembly", () => {
  async function scopeFor(
    owner: Awaited<ReturnType<typeof setup>>,
    name = "Accepted"
  ) {
    const agent = owner.saveAgent({ name, toolCallConfig: config() });
    const discovery = new BackendToolDiscovery(
      {
        async get(id) {
          return owner.agents.get(id) ?? null;
        },
      },
      owner.registry,
      owner.runtime
    );
    return createBackendMacroScope({
      ...diagnostics,
      discovery: await discovery.createScope({ id: agent.id }),
      userProfile: null,
      system: {
        ...logger,
        logger,
        type: () => "Windows_NT",
        version: () => "test-os",
        arch: () => "x86_64",
        platform: () => "windows",
        hostname: async () => "test-host",
        locale: async () => "zh-CN",
        getVersion: async () => "test-app",
      },
    });
  }
  it("runs builtin, system, asset and tool macros in owner-local registries with a saved identity", async () => {
    const owner = await setup(tool());
    const one = await scopeFor(owner, "One"),
      two = await scopeFor(owner, "Two");
    expect(
      await one.processText(
        "{{char}}/{{os}}/{{appVersion}}/{{hostname}}/{{locale}}"
      )
    ).toBe("One/Windows_NT/test-app/test-host/zh-CN");
    expect(await two.processText("{{char}}")).toBe("Two");
    expect(await one.processText("{{tools}}")).toContain(
      "command:「始」read「末」"
    );
    expect(await one.processText("{{assets}}")).not.toContain("{{assets}}");
    const forged = one.buildMacroContext({
      agent: { name: "Forged" } as never,
    });
    expect(forged.charName).toBe("One");
    one.dispose();
    await expect(one.processText("{{char}}")).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(await two.processText("{{char}}")).toBe("Two");
    two.dispose();
  });
  it("propagates required-context failures through macro and pipeline tolerance; ordinary text remains valid", async () => {
    const owner = await setup(
      tool("probe", {
        async getExtraPromptContext() {
          throw new Error("provider offline");
        },
      })
    );
    const scope = await scopeFor(owner);
    const context = {
      signal: undefined,
      messages: [],
      sharedData: new Map(),
      logs: [],
    } as unknown as PipelineContext;
    const next = vi.fn(),
      report = vi.fn();
    await expect(
      executeContextPipeline(
        context,
        [
          {
            id: "macros",
            description: "macro assembly",
            name: "macros",
            priority: 1,
            async execute() {
              await scope.processText("{{tool_context}}");
            },
          },
          {
            id: "send",
            name: "send",
            description: "next step",
            priority: 2,
            execute: next,
          },
        ],
        { logger, reportProcessorError: report }
      )
    ).rejects.toThrow("provider offline");
    expect(next).not.toHaveBeenCalled();
    await expect(scope.processText("{{knowledge_list}} ")).resolves.toBe(
      "未授权任何 Knowledge 资料库。 "
    );
    expect(await scope.processText("ordinary {{user}}")).toBe("ordinary User");
    scope.dispose();
  });
});
