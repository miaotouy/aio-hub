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

import { textMessageParts } from "../../../../shared/chat/content";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { ChatAgent } from "../../../../shared/agents/types";
import { useAgentStore } from "../agentStore";

const storageMocks = vi.hoisted(() => ({
  loadAgentsState: vi.fn(),
  loadAgent: vi.fn(),
  persistAgent: vi.fn(),
  markUsed: vi.fn(),
}));
const startup = vi.hoisted(() => ({ profiles: [] as any[], prepare: vi.fn() }));
vi.mock("../../services/prepareAgentPreset", () => ({
  prepareAgentPreset: startup.prepare,
}));

vi.mock("../../composables/storage/useAgentStorage", () => ({
  useAgentStorage: () => storageMocks,
}));

vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({ enabledProfiles: { value: startup.profiles } }),
}));

vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({
    handle: vi.fn(),
    error: vi.fn(),
  }),
}));

const agent = {
  id: "agent-1",
  name: "Agent",
  profileId: "profile-1",
  modelId: "model-1",
  createdAt: "2026-01-01T00:00:00.000Z",
} as ChatAgent;

describe("agentStore migration loading", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    startup.profiles.splice(0);
    startup.prepare.mockResolvedValue(undefined);
    storageMocks.loadAgentsState.mockResolvedValue({
      agents: [agent],
      indexedCount: 1,
    });
  });

  it("creates the guide once after first-use model selection with its greeting and skill binding", async () => {
    startup.profiles.push({ id: "profile-1", models: [{ id: "model-1" }] });
    const store = useAgentStore();
    vi.spyOn(store, "persistAgent").mockImplementation(() => {});
    await Promise.all([
      store.createDefaultAgents({ profileId: "profile-1", modelId: "model-1" }),
      store.createDefaultAgents({ profileId: "profile-1", modelId: "model-1" }),
    ]);
    expect(store.agents).toHaveLength(1);
    const guide = store.agents[0];
    expect(guide).toMatchObject({
      profileId: "profile-1",
      modelId: "model-1",
      defaultGreetingId: "wizard-greeting",
      parameters: { imageCompression: { enabled: true, format: "webp" } },
      toolCallConfig: {
        enabled: true,
        skillAccess: { bindings: { "aio-guide": { enabled: true } } },
      },
    });
    expect(
      guide.greetings?.find(({ id }) => id === guide.defaultGreetingId)
    ).toBeDefined();
    expect(guide).not.toHaveProperty("builtinSkillIds");
    await store.createDefaultAgents();
    expect(store.agents).toHaveLength(1);
  });

  it("starts blank agents with automatic delivery and preserves existing text presets", () => {
    const store = useAgentStore();
    const id = store.createAgent("New", "profile", "model", {}, false);
    const config = store.getAgentById(id)!.toolCallConfig!;
    expect(config).toMatchObject({
      enabled: false,
      formatMode: "auto",
      autoInjectIfMacroMissing: true,
    });
    const legacy = {
      ...config,
      enabled: true,
      autoInjectIfMacroMissing: false,
    };
    delete legacy.formatMode;
    const copy = store.createAgent(
      "Copy",
      "profile",
      "model",
      { toolCallConfig: legacy },
      false
    );
    expect(store.getAgentById(copy)?.toolCallConfig).toEqual(legacy);
  });

  it("keeps an explicit opt-out when creating an agent from a preset", () => {
    const store = useAgentStore();
    const imageCompression = {
      enabled: false,
      format: "jpeg" as const,
      quality: 0.7,
    };
    const id = store.createAgent(
      "Custom",
      "profile",
      "model",
      {
        parameters: { imageCompression },
      },
      false
    );
    expect(store.getAgentById(id)?.parameters?.imageCompression).toEqual(
      imageCompression
    );
  });

  it("clears display overrides in both the saved document and the open agent", async () => {
    const store = useAgentStore();
    store.agents.push({
      ...agent,
      repositoryRevision: 1,
      defaultToolCallCollapsed: false,
      toolDisplay: { tool: "collapsed" },
    });
    storageMocks.persistAgent.mockResolvedValue({ revision: 2 });
    await store.saveAgentFromEditor(
      { ...agent, repositoryRevision: 1 },
      agent.id
    );
    for (const value of [
      storageMocks.persistAgent.mock.calls[0][0],
      store.getAgentById(agent.id),
    ]) {
      expect(value).not.toHaveProperty("toolDisplay");
      expect(value).not.toHaveProperty("defaultToolCallCollapsed");
    }
  });

  it("waits for a usable model before preparing the first-use guide", async () => {
    const store = useAgentStore();
    await store.createDefaultAgents();
    expect(startup.prepare).not.toHaveBeenCalled();
    expect(store.agents).toHaveLength(0);
  });

  it("skips empty channels and specialized models when preparing the first chat", async () => {
    startup.profiles.push(
      { id: "empty", models: [] },
      {
        id: "services",
        models: [
          { id: "index", capabilities: { embedding: true } },
          { id: "rank", capabilities: { rerank: true } },
          { id: "route", capabilities: { decision: true } },
        ],
      }
    );
    const store = useAgentStore();
    vi.spyOn(store, "persistAgent").mockImplementation(() => {});
    await store.createDefaultAgents();
    expect(store.agents).toHaveLength(0);
    startup.profiles.push({ id: "chat", models: [{ id: "assistant" }] });
    await store.createDefaultAgents();
    expect(store.defaultAgent).toMatchObject({
      profileId: "chat",
      modelId: "assistant",
    });
  });
  it("coalesces concurrent full loads", async () => {
    const store = useAgentStore();

    const results = await Promise.all([store.loadAgents(), store.loadAgents()]);

    expect(results).toEqual([true, true]);

    expect(storageMocks.loadAgentsState).toHaveBeenCalledTimes(1);
    expect(store.agents).toEqual([agent]);
  });

  it("refreshes added, edited and removed Agents from disk", async () => {
    const store = useAgentStore();
    store.agents = [agent, { ...agent, id: "removed-agent" }];
    const diskAgents = [
      { ...agent, name: "Edited Agent" },
      { ...agent, id: "added-agent", name: "Added Agent" },
    ];
    storageMocks.loadAgentsState.mockResolvedValue({
      agents: diskAgents,
      indexedCount: 2,
    });

    await expect(store.loadAgents()).resolves.toBe(true);

    expect(store.agents).toEqual(diskAgents);
  });

  it("reports an incomplete refresh when some indexed configs are unreadable", async () => {
    storageMocks.loadAgentsState.mockResolvedValue({
      agents: [agent],
      indexedCount: 2,
    });
    const store = useAgentStore();

    await expect(store.loadAgents()).resolves.toBe(false);

    expect(store.agents).toEqual([agent]);
  });

  it("does not create defaults when an indexed Agent temporarily fails to load", async () => {
    storageMocks.loadAgentsState.mockResolvedValue({
      agents: [],
      indexedCount: 1,
    });
    const store = useAgentStore();
    const createDefaults = vi
      .spyOn(store, "createDefaultAgents")
      .mockResolvedValue();

    await expect(store.loadAgents()).resolves.toBe(false);

    expect(createDefaults).not.toHaveBeenCalled();
  });

  it("only allows default creation for a verified empty index", async () => {
    storageMocks.loadAgentsState.mockResolvedValue({
      agents: [],
      indexedCount: 0,
    });
    const store = useAgentStore();
    store.agents = [agent];
    const createDefaults = vi
      .spyOn(store, "createDefaultAgents")
      .mockResolvedValue();

    await expect(store.loadAgents()).resolves.toBe(true);

    expect(createDefaults).toHaveBeenCalledTimes(1);
    expect(store.agents).toEqual([]);
  });

  it("preserves current in-memory Agents when loading fails", async () => {
    storageMocks.loadAgentsState.mockRejectedValue(
      new Error("migration failed")
    );
    const store = useAgentStore();
    store.agents = [agent];

    await expect(store.loadAgents()).resolves.toBe(false);

    expect(store.agents).toEqual([agent]);
  });
});

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe("agentStore preset persistence", () => {
  let disk: ChatAgent;
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.resetAllMocks();
    disk = {
      ...agent,
      parameters: { temperature: 0.2 },
      presetMessages: [
        {
          id: "preset-1",
          role: "system",
          content: textMessageParts("before"),
          parentId: null,
          childrenIds: [],
          status: "complete",
        },
        {
          id: "preset-2",
          role: "system",
          content: textMessageParts("other"),
          parentId: null,
          childrenIds: [],
          status: "complete",
        },
      ],
    } as ChatAgent;
    storageMocks.loadAgent.mockImplementation(async () => clone(disk));
    storageMocks.persistAgent.mockImplementation(async (value: ChatAgent) => {
      disk = clone(value);
    });
  });

  it("keeps sidebar changes and another edited preset in memory and on disk while a preset write is pending", async () => {
    const store = useAgentStore();
    store.agents = [clone(disk)];
    const started = deferred();
    const release = deferred();
    storageMocks.persistAgent.mockImplementationOnce(
      async (value: ChatAgent) => {
        started.resolve();
        await release.promise;
        disk = clone(value);
      }
    );
    const previous = clone(disk.presetMessages![0]);
    const saving = store.savePresetMessage(
      agent.id,
      { ...previous, content: textMessageParts("saved body") },
      previous
    );
    await started.promise;
    store.updateAgent(agent.id, {
      parameters: { temperature: 0.9 } as ChatAgent["parameters"],
    });
    store.agents[0].presetMessages![0].metadata = { contentTokens: 123 };
    store.updatePresetMessage(agent.id, "preset-2", "edited during save");
    release.resolve();
    await saving;
    await vi.waitFor(() => {
      expect(disk.parameters?.temperature).toBe(0.9);
      expect(
        disk.presetMessages?.map((message) => message.content[0]?.text)
      ).toEqual(["saved body", "edited during save"]);
    });
    expect(store.agents[0].parameters?.temperature).toBe(0.9);
    expect(
      store.agents[0].presetMessages?.map((message) => message.content[0]?.text)
    ).toEqual(["saved body", "edited during save"]);
  });

  it("merges changes made during disk loading and preserves independent disk configuration", async () => {
    const store = useAgentStore();
    store.agents = [clone(disk)];
    disk.name = "renamed externally";
    const started = deferred();
    const release = deferred();
    storageMocks.loadAgent.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return clone(disk);
    });
    const previous = clone(disk.presetMessages![0]);
    const saving = store.savePresetMessage(
      agent.id,
      { ...previous, content: textMessageParts("saved body") },
      previous
    );
    await started.promise;
    store.updateAgent(agent.id, {
      parameters: { temperature: 0.9 } as ChatAgent["parameters"],
    });
    release.resolve();
    await saving;
    await vi.waitFor(() => expect(disk.parameters?.temperature).toBe(0.9));
    expect(disk.name).toBe("renamed externally");
    expect(store.agents[0].name).toBe("renamed externally");
    expect(disk.presetMessages![0].content).toMatchObject([
      { type: "text", text: "saved body" },
    ]);
  });

  it("rejects an externally changed body without overwriting it", async () => {
    const store = useAgentStore();
    store.agents = [clone(disk)];
    const previous = clone(disk.presetMessages![0]);
    disk.presetMessages![0].content = textMessageParts("external change");
    await expect(
      store.savePresetMessage(
        agent.id,
        { ...previous, content: textMessageParts("draft") },
        previous
      )
    ).rejects.toThrow("文件中的消息已更新");
    expect(disk.presetMessages![0].content).toMatchObject([
      { type: "text", text: "external change" },
    ]);
    expect(store.agents[0].presetMessages![0].content).toMatchObject([
      { type: "text", text: "before" },
    ]);
  });

  it("keeps the original body on write failure and allows a later save", async () => {
    const store = useAgentStore();
    store.agents = [clone(disk)];
    const previous = clone(disk.presetMessages![0]);
    storageMocks.persistAgent.mockRejectedValueOnce(new Error("disk full"));
    await expect(
      store.savePresetMessage(
        agent.id,
        { ...previous, content: textMessageParts("draft") },
        previous
      )
    ).rejects.toThrow("disk full");
    expect(store.agents[0].presetMessages![0].content).toMatchObject([
      { type: "text", text: "before" },
    ]);
    await store.savePresetMessage(
      agent.id,
      { ...previous, content: textMessageParts("retry") },
      previous
    );
    expect(disk.presetMessages![0].content).toMatchObject([
      { type: "text", text: "retry" },
    ]);
    expect(store.agents[0].presetMessages![0].content).toMatchObject([
      { type: "text", text: "retry" },
    ]);
  });

  it("persists a move into a radio group with its previous member disabled", async () => {
    disk.presetGroups = [
      { id: "group", name: "choice", enabled: true, selectionMode: "radio" },
    ];
    disk.presetMessages![0].groupId = "group";
    const store = useAgentStore();
    store.agents = [clone(disk)];
    const previous = clone(disk.presetMessages![1]);
    await store.savePresetMessage(
      agent.id,
      { ...previous, groupId: "group" },
      previous
    );
    expect(
      disk.presetMessages
        ?.filter((message) => message.isEnabled !== false)
        .map((message) => message.id)
    ).toEqual(["preset-2"]);
    expect(store.agents[0].presetMessages).toEqual(disk.presetMessages);
  });
});

describe("agentStore versioned draft writes", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.resetAllMocks();
  });
  it("advances the queued draft baseline only after its own save is acknowledged", async () => {
    const store = useAgentStore();
    store.agents = [{ ...agent, name: "First", repositoryRevision: 4 }];
    const started = deferred(),
      release = deferred();
    let revision = 4;
    storageMocks.persistAgent.mockImplementation(
      async (snapshot: ChatAgent) => {
        expect(snapshot.repositoryRevision).toBe(revision);
        if (revision === 4) {
          started.resolve();
          await release.promise;
        }
        return { id: snapshot.id, revision: ++revision, deleted: false };
      }
    );
    store.persistAgent(store.agents[0]);
    await started.promise;
    store.agents[0].name = "Second";
    store.persistAgent(store.agents[0]);
    expect(store.agents[0].repositoryRevision).toBe(4);
    release.resolve();
    await vi.waitFor(() => expect(store.agents[0].repositoryRevision).toBe(6));
    expect(
      storageMocks.persistAgent.mock.calls.map(([snapshot]) => [
        snapshot.name,
        snapshot.repositoryRevision,
      ])
    ).toEqual([
      ["First", 4],
      ["Second", 5],
    ]);
    expect(store.agents[0].name).toBe("Second");
  });
  it("edits the selected agent independently of a pending usage write", async () => {
    const store = useAgentStore();
    store.agents = [{ ...agent, repositoryRevision: 4 }];
    const release = deferred();
    storageMocks.markUsed.mockImplementation(async () => {
      await release.promise;
      return "2026-04-01";
    });
    storageMocks.persistAgent.mockResolvedValue({ id: agent.id, revision: 5 });
    store.updateLastUsed(agent.id);
    await store.saveAgentDraft(agent.id, () => ({ modelId: "changed" }));
    release.resolve();
    expect(store.getAgentById(agent.id)).toMatchObject({
      repositoryRevision: 5,
      modelId: "changed",
    });
    expect(storageMocks.persistAgent).toHaveBeenCalledOnce();
  });
  it("retains a rejected stale draft and its baseline for user-directed merge", async () => {
    const store = useAgentStore();
    store.agents = [{ ...agent, name: "Unsaved draft", repositoryRevision: 2 }];
    storageMocks.persistAgent.mockRejectedValue(
      Object.assign(new Error("conflict"), { code: "AGENT_REVISION_CONFLICT" })
    );
    store.persistAgent(store.agents[0]);
    await vi.waitFor(() =>
      expect(storageMocks.persistAgent).toHaveBeenCalledTimes(1)
    );
    expect(store.agents[0]).toMatchObject({
      name: "Unsaved draft",
      repositoryRevision: 2,
    });
  });
});

it("submits the opened editor baseline even when the store has since read a newer version", async () => {
  setActivePinia(createPinia());
  vi.resetAllMocks();
  const store = useAgentStore();
  store.agents = [
    { ...agent, name: "Newer accepted name", repositoryRevision: 8 },
  ];
  storageMocks.persistAgent.mockRejectedValue(new Error("version conflict"));
  await expect(
    store.saveAgentDraft(agent.id, {
      name: "Old editor draft",
      repositoryRevision: 7,
    })
  ).rejects.toThrow("version conflict");
  expect(storageMocks.persistAgent.mock.calls[0][0]).toMatchObject({
    name: "Old editor draft",
    repositoryRevision: 7,
  });
  expect(store.agents[0]).toMatchObject({
    name: "Newer accepted name",
    repositoryRevision: 8,
  });
});
