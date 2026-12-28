// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, it, expect, vi } from "vitest";
import JSZip from "jszip";
import { embedAgentBundle } from "@/backend/agents/export-png";
import { splitCharacterCards } from "@/tools/llm-chat/services/chatCharacterCards";
import { readFileSync } from "node:fs";
import type { LlmProfile } from "@/types/llm-profiles";
import { DEFAULT_SUB_AGENT_CONFIG } from "@/shared/agents/types";
const modelProfiles = (modelId = "model") => [
  { id: "profile", models: [{ id: modelId, name: modelId }] },
];
const mocks = vi.hoisted(() => ({
  agents: [] as any[],
  submit: vi.fn(),
  loadAgents: vi.fn(),
  loadWorldbooks: vi.fn(),
  profiles: [] as Pick<LlmProfile, "id" | "baseUrl" | "models">[],
}));
vi.mock("../agentImportClient", () => ({
  importAgentsInBackground: mocks.submit,
}));
vi.mock("../../stores/agentStore", () => ({
  useAgentStore: () => ({ agents: mocks.agents, loadAgents: mocks.loadAgents }),
}));
vi.mock("@/tools/st-worldbook-manager/stores/worldbookStore", () => ({
  useWorldbookStore: () => ({
    worldbooks: [],
    getWorldbookContent: vi.fn(),
    loadWorldbooks: mocks.loadWorldbooks,
  }),
}));
vi.mock("@/utils/logger", () => ({
  createModuleLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
  }),
}));
vi.mock("@/utils/errorHandler", () => ({
  createModuleErrorHandler: () => ({ handle: vi.fn() }),
}));
vi.mock("@/platform/native/fs", () => ({
  stat: async () => ({ size: 128 }),
  readFile: async (path: string) => {
    if (!path.endsWith(".JSON")) throw new Error("unreadable");
    return new TextEncoder().encode(
      JSON.stringify({ name: "Luna", description: "Guide", first_mes: "Hi" })
    );
  },
}));
vi.mock("@/composables/useLlmProfiles", () => ({
  useLlmProfiles: () => ({ enabledProfiles: { value: mocks.profiles } }),
}));
vi.mock("@/tools/vcp-connector/stores/vcpConnectorStore", () => ({
  useVcpStore: () => ({ config: { wsUrl: "ws://vcp.local:3001" } }),
}));
import {
  commitImportAgents,
  preflightImportAgents,
  preflightParsedAgentImportBundle,
} from "../agentImportService";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.agents.splice(0);
  mocks.profiles.splice(0);
  mocks.submit.mockResolvedValue({ saved: [], failed: [] });
});

it("recommends an eligible VCP host model and preserves its complete ID", async () => {
  mocks.profiles.push(
    {
      id: "empty-vcp",
      baseUrl: "http://vcp.local",
      models: [
        { id: "embed", name: "Embedding", capabilities: { embedding: true } },
      ],
    },
    {
      id: "first",
      baseUrl: "http://other.local",
      models: modelProfiles("llama3:latest")[0].models,
    },
    {
      id: "other-vcp",
      baseUrl: "http://vcp.local",
      models: modelProfiles("other")[0].models,
    },
    {
      id: "vcp-chat",
      baseUrl: "http://vcp.local",
      models: [
        { id: "wrong", name: "Other" },
        { id: "latest", name: "Latest" },
        ...modelProfiles("llama3:latest")[0].models,
      ],
    }
  );
  const file = new File(
    [
      JSON.stringify({
        name: "VCP Role",
        systemPrompt: "Guide",
        model: "llama3:latest",
      }),
    ],
    "config.json"
  );
  const preview = await preflightImportAgents(file, {
    existingAgentNames: [],
    availableProfiles: mocks.profiles,
  });
  expect(Object.values(preview.modelRecommendations ?? {})).toMatchObject([
    { profileId: "vcp-chat", modelId: "llama3:latest", reason: "vcp-host" },
  ]);
  expect(preview.unmatchedModels).toEqual([]);
});
it("numbers collisions without renaming the parsed source on cancel or retry", async () => {
  const bundle = {
    agents: [{ id: "one", name: "Self", modelId: "model", parameters: {} }],
    assets: {},
  };
  const preview = await preflightParsedAgentImportBundle(bundle, {
    existingAgentNames: ["Self"],
    availableProfiles: modelProfiles(),
  });
  expect(preview.agents[0].displayName).toBe("Self (1)");
  expect(bundle.agents[0]).not.toHaveProperty("displayName");
});

it("checks chat capabilities, recommendation pairs and recognized legacy prefixes in both preflight paths", async () => {
  const agents = [
    ["Full ID", "llama3:latest"],
    ["Known channel", "profile:llama3:latest"],
    ["Old channel", "llm-profile-old:llama3:latest"],
    ["Unrecognized prefix", "unknown:llama3:latest"],
    ["Embedding", "embed"],
    ["Rerank", "rank"],
    ["Decision", "judge"],
    ["Missing", ""],
    ["Inherited", ""],
  ].map(([name, modelId]) => ({
    id: name,
    name,
    modelId,
    parameters: {},
    ...(name === "Inherited" && {
      subAgentConfig: {
        ...DEFAULT_SUB_AGENT_CONFIG,
        modelBindingMode: "inherit_caller" as const,
      },
    }),
  }));
  const context = {
    existingAgentNames: [],
    availableProfiles: [
      {
        id: "profile",
        models: [
          { id: "embed", name: "embed", capabilities: { embedding: true } },
          { id: "rank", name: "rank", capabilities: { rerank: true } },
          { id: "judge", name: "judge", capabilities: { decision: true } },
          ...modelProfiles("llama3:latest")[0].models,
        ],
      },
    ],
  };
  const expected = [
    "Unrecognized prefix",
    "Embedding",
    "Rerank",
    "Decision",
    "Missing",
  ];
  const file = new File(
    [JSON.stringify({ type: "AIO_Agent_Export", version: 1, agents })],
    "models.agent.json"
  );
  const preview = await preflightImportAgents(file, context);
  expect(preview.unmatchedModels.map((agent) => agent.agentName)).toEqual(
    expected
  );

  const parsed = await preflightParsedAgentImportBundle(
    {
      agents,
      assets: {},
      modelRecommendations: {
        Embedding: {
          profileId: "profile",
          modelId: "embed",
          reason: "vcp-host",
        },
        Decision: {
          profileId: "missing-channel",
          modelId: "llama3:latest",
          reason: "exact-model",
        },
        Missing: {
          profileId: "profile",
          modelId: "llama3:latest",
          reason: "fallback",
        },
      },
    },
    context
  );
  expect(parsed.unmatchedModels.map((agent) => agent.agentName)).toEqual(
    expected.filter((name) => name !== "Missing")
  );
});
const resolved = () =>
  ({
    id: "source",
    name: "Imported",
    finalProfileId: "profile",
    finalModelId: "model",
    overwriteExisting: false,
  }) as any;
it("keeps mixed card sources and assets aligned from chat intake through hall preflight", async () => {
  // A 1px PNG with a ccv3 text chunk naming Aster. Reuse it as an AIO preview
  // to exercise real dual-format exports without mocking either PNG reader.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAlXRFWHRjY3YzAGV5SnpjR1ZqSWpvZ0ltTm9ZWEpoWDJOaGNtUmZkak1pTENBaVpHRjBZU0k2SUhzaWJtRnRaU0k2SUNKQmMzUmxjaUlzSUNKa1pYTmpjbWx3ZEdsdmJpSTZJQ0pCYmlCaGMzUnliMjV2YldWeUlpd2dJbVpwY25OMFgyMWxjeUk2SUNKSVpXeHNieUo5ZlE9PYpf4FIAAAAMSURBVHicYxBynQAAAVQA6DBVhcYAAAAASUVORK5CYII=",
    "base64"
  );
  const zip = new JSZip();
  zip.file(
    "Nora.agent.json",
    JSON.stringify({
      type: "AIO_Agent_Export",
      agents: [{ name: "Nora", modelId: "model", icon: "assets/avatar.png" }],
    })
  );
  zip.file("assets/avatar.png", png);
  const dual = embedAgentBundle(
    png,
    await zip.generateAsync({ type: "uint8array" })
  );
  const st = new File([new Uint8Array(png)], "Aster.PNG");
  const aio = new File([new Uint8Array(dual)], "Nora.agent.png");
  const notes = new File(["{}"], "notes.json");
  const { cards, ordinary } = await splitCharacterCards([st, notes, aio]);
  expect(ordinary).toHaveLength(1);
  expect(ordinary[0]).toBe(notes);
  expect(cards.map((card) => card.name)).toEqual(["Aster", "Nora"]);
  const result = await preflightImportAgents(
    cards.map((card) => card.file),
    { existingAgentNames: [], availableProfiles: modelProfiles() }
  );
  expect(result.agents.map((agent) => agent.name).sort()).toEqual([
    "Aster",
    "Nora",
  ]);
  for (const agent of result.agents) {
    const meta = result.sourceMeta![agent.id!];
    expect(meta.source).toBe(agent.name === "Aster" ? "silly-tavern" : "aio");
    expect(meta.originalPath).toBe(agent.name === "Aster" ? st.name : aio.name);
    expect(Buffer.from(result.assets[agent.id!][agent.icon!])).toEqual(png);
  }
  expect(mocks.submit).not.toHaveBeenCalled();
});

it("leaves unrelated and unreadable paths in order and accepts clipboard cards without extensions", async () => {
  const paths = ["notes.txt", "D:/Luna.JSON", "missing.png"];
  const result = await splitCharacterCards(paths);
  expect(result.ordinary).toEqual(["notes.txt", "missing.png"]);
  expect(result.cards.map((card) => card.name)).toEqual(["Luna"]);
  const clipboard = new File([result.cards[0].file], "clipboard", {
    type: "application/json",
  });
  const { cards } = await splitCharacterCards([clipboard]);
  const imported = await preflightImportAgents(cards[0].file, {
    existingAgentNames: [],
    availableProfiles: [],
  });
  expect(imported.agents[0].name).toBe("Luna");
});

it("accepts the guide's documented YAML through the real import preflight", async () => {
  const document = readFileSync(
    "docs/user-guide/tools/llm-chat/agents/config-format.md",
    "utf8"
  );
  const yaml = /```yaml\r?\n([\s\S]*?)\r?\n```/.exec(document)![1];
  const parsed = await preflightImportAgents(
    new File([yaml], "reading.agent.yaml"),
    {
      existingAgentNames: [],
      availableProfiles: modelProfiles(),
    }
  );
  expect(parsed.agents).toHaveLength(1);
  expect(parsed.agents[0]).toMatchObject({
    name: "阅读助手",
    greetings: [{ id: "reading-welcome", role: "assistant" }],
    parameters: { maxTokens: 4096 },
    toolCallConfig: { enabled: false },
  });
  expect(
    parsed.agents[0].presetMessages?.every(({ content }) =>
      Array.isArray(content)
    )
  ).toBe(true);
});
it("submits captured raw configuration, package bytes and the explicit overwrite baseline to one backend batch", async () => {
  mocks.agents.push({ id: "another", name: "Imported", repositoryRevision: 9 });
  const files = { "assets/avatar.png": new Uint8Array([1]).buffer };
  const source = {
    ...resolved(),
    modelId: "original:latest",
    finalModelId: "replacement:latest",
    overwriteExisting: true,
    target: { id: "target", revision: 7 },
    icon: "avatar.png",
    presetMessages: [{ id: "p", content: "<char> {{USER}}" }],
  };
  await commitImportAgents({
    resolvedAgents: [source],
    assets: { source: files },
    embeddedWorldbooks: {
      source: { entries: {}, metadata: { name: "Embedded" } },
    },
    bundledWorldbooks: {
      source: [{ id: "book", name: "Bundled", content: { entries: {} } }],
    },
  });
  expect(mocks.submit).toHaveBeenCalledTimes(1);
  expect(mocks.submit.mock.calls[0][0]).toEqual([
    {
      mode: "update",
      target: { id: "target", revision: 7 },
      name: "Imported",
      profileId: "profile",
      modelId: "replacement:latest",
      config: {
        id: "source",
        name: "Imported",
        modelId: "original:latest",
        icon: "avatar.png",
        presetMessages: [{ id: "p", content: "<char> {{USER}}" }],
      },
      assets: files,
      worldbooks: [
        {
          content: { entries: {}, metadata: { name: "Embedded" } },
          normalize: true,
        },
        { name: "Bundled", content: { entries: {} }, normalize: false },
      ],
    },
  ]);
  expect(mocks.loadAgents).toHaveBeenCalledOnce();
  expect(mocks.loadWorldbooks).toHaveBeenCalledOnce();
  expect(source.icon).toBe("avatar.png");
});
it("waits for durable batch completion, propagates failure and refreshes both projections", async () => {
  let reject!: (error: Error) => void;
  let completed = false;
  mocks.submit.mockImplementationOnce(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      })
  );
  const pending = commitImportAgents({
    resolvedAgents: [resolved()],
    assets: {},
  }).finally(() => {
    completed = true;
  });
  expect(completed).toBe(false);
  expect(mocks.loadAgents).not.toHaveBeenCalled();
  reject(Error("persist failed"));
  await expect(pending).rejects.toThrow("persist failed");
  expect(mocks.loadAgents).toHaveBeenCalledOnce();
  expect(mocks.loadWorldbooks).toHaveBeenCalledOnce();
});
it("requires an opened target version before replacing an existing Agent", async () => {
  mocks.agents.push({ id: "target", name: "Imported" });
  await expect(
    commitImportAgents({
      resolvedAgents: [{ ...resolved(), overwriteExisting: true }],
      assets: {},
    })
  ).rejects.toThrow("重新加载");
  expect(mocks.submit).not.toHaveBeenCalled();
});
it.each([
  { mode: undefined, expected: "咕咕 5 (2)" },
  { mode: "update" as const, expected: "咕咕 5" },
])(
  "preserves ZIP preflight display-name policy for $mode",
  async ({ mode, expected }) => {
    const zip = new JSZip();
    zip.file(
      "Imported.agent.json",
      JSON.stringify({
        type: "AIO_Agent_Export",
        agents: [{ name: "咕咕", displayName: "咕咕 5", modelId: "model" }],
      })
    );
    const parsed = await preflightImportAgents(
      new File(
        [await zip.generateAsync({ type: "uint8array" })],
        "Imported.agent.zip"
      ),
      {
        mode,
        existingAgentNames: ["咕咕 5", "咕咕 5 (1)"],
        availableProfiles: modelProfiles(),
      }
    );
    expect(parsed.agents[0].displayName).toBe(expected);
    expect(parsed.agents[0].name).toBe("咕咕");
  }
);
it("passes native preset bodies untouched while converting Tavern macros only at its parser boundary", async () => {
  const content = "  <description>内容</description>\r\n{{CHAR}} <user> ";
  const parsed = await preflightImportAgents(
    new File(
      [
        JSON.stringify({
          version: 2,
          type: "AIO_Agent_Export",
          agents: [
            {
              name: "Native",
              modelId: "model",
              presetMessages: [
                { id: "p", role: "system", content, status: "complete" },
              ],
            },
          ],
        }),
      ],
      "native.json"
    ),
    { existingAgentNames: [], availableProfiles: modelProfiles() }
  );
  expect(parsed.agents[0].presetMessages![0].content).toBe(content);
  const tavern = await preflightImportAgents(
    new File(
      [
        JSON.stringify({
          spec: "chara_card_v2",
          data: {
            name: "Tavern",
            description: "角色",
            first_mes: "hello",
            system_prompt: "{{CHAR}} <user>",
            personality: "",
            scenario: "",
            mes_example: "",
            creator_notes: "",
            post_history_instructions: "",
          },
        }),
      ],
      "card.json"
    ),
    { existingAgentNames: [], availableProfiles: modelProfiles() }
  );
  expect(
    tavern.agents[0].presetMessages!.some(
      (message) =>
        Array.isArray(message.content) &&
        message.content.some(
          (part) => part.type === "text" && part.text === "{{char}} {{user}}"
        )
    )
  ).toBe(true);
});

it("preflights an ordered export and rejects unsupported required features", async () => {
  const parts = [
    { id: "a", type: "text", text: "A" },
    { id: "r", type: "reasoning", text: "R" },
    { id: "b", type: "text", text: "B" },
  ];
  const payload = {
    type: "AIO_Agent_Ordered_Export",
    version: 1,
    requiredFeatures: ["ordered-message-content-v1"],
    agents: [
      {
        name: "Ordered",
        modelId: "model",
        presetMessages: [
          {
            id: "preset",
            role: "assistant",
            content: parts,
            status: "complete",
          },
        ],
      },
    ],
  };
  const file = (value: unknown) =>
    new File([JSON.stringify(value)], "ordered.agent.json");
  const context = {
    existingAgentNames: [],
    availableProfiles: modelProfiles(),
  };
  const parsed = await preflightImportAgents(file(payload), context);
  expect(parsed.agents[0].presetMessages![0].content).toEqual(parts);
  await expect(
    preflightImportAgents(
      file({
        ...payload,
        requiredFeatures: [...payload.requiredFeatures, "future-feature"],
      }),
      context
    )
  ).rejects.toThrow("尚未支持的功能");
});

// Exercise the same package writer and reader. Two independent fixtures can agree on the wrong layout.
it.each([
  ["zip", false],
  ["png", true],
  ["folder", false],
] as const)(
  "reads back all roles, distinct same-name files and books from %s (folders: %s)",
  async (exportType, separateFolders) => {
    const { AgentExports } = await import("@/backend/agents/exports");
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const os = await import("node:os");
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "aio-package-"));
    const root = path.join(home, "data");
    const destination = path.join(home, "pair." + exportType);
    const ids = ["Alpha", "Beta"];
    const asset = "assets/import-a/assets/import-b/assets/avatar.png";
    const service = new AgentExports(
      root,
      {
        get: async (id) => ({
          id,
          name: id,
          repositoryRevision: 1,
          modelId: "m",
          profileId: "p",
          createdAt: "2026-12-14",
          parameters: {},
          presetMessages: [],
          icon: "avatar.png",
          assets: [
            { id: "photo", type: "image", path: asset, filename: "avatar.png" },
          ],
          worldbookIds: ["book"],
        }),
      },
      async () => [{ entries: {}, metadata: { name: "Shared" } }],
      home
    ).tool();
    try {
      for (const id of ids) {
        const base = path.join(root, "agent-manager/agents", id);
        await fs.mkdir(path.dirname(path.join(base, asset)), {
          recursive: true,
        });
        await fs.writeFile(path.join(base, "avatar.png"), id + "-icon");
        await fs.writeFile(path.join(base, asset), id + "-photo");
      }
      await service.methods[0].invoke(
        {
          agents: ids.map((id) => ({ id, expectedRevision: 1 })),
          includeAssets: true,
          includeWorldbooks: true,
          destination,
          exportType: exportType === "png" ? "zip" : exportType,
          separateFolders,
          format: "yaml",
        },
        {
          signal: new AbortController().signal,
          reportProgress: vi.fn(),
        } as unknown as import("@/backend/tools/types").ToolCallContext
      );
      const readPackage = async () => {
        const bytes = await fs.readFile(destination);
        const data =
          exportType === "png"
            ? embedAgentBundle(
                Buffer.from(
                  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
                  "base64"
                ),
                bytes
              )
            : bytes;
        return new File([new Uint8Array(data)], path.basename(destination));
      };
      const members = new Map<string, () => Promise<ArrayBuffer>>();
      if (exportType === "folder")
        for (const file of await fs.readdir(destination, { recursive: true })) {
          const full = path.join(destination, file);
          if ((await fs.stat(full)).isFile())
            members.set(
              file.replace(/\\/g, "/"),
              async () => new Uint8Array(await fs.readFile(full)).buffer
            );
        }
      const result = await preflightImportAgents(
        exportType === "folder"
          ? { name: "pair", members }
          : await readPackage(),
        { existingAgentNames: [], availableProfiles: modelProfiles("m") }
      );
      expect(result.agents.map((a) => a.name).sort()).toEqual(ids);
      for (const agent of result.agents) {
        const key = agent.id!;
        const files = result.assets[key];
        expect(Buffer.from(files[agent.icon!]).toString()).toBe(
          agent.name + "-icon"
        );
        expect(agent.assets![0].path).toBe("assets/avatar.png");
        expect(Buffer.from(files[agent.assets![0].path]).toString()).toBe(
          agent.name + "-photo"
        );
        expect(result.bundledWorldbooks?.[key]).toMatchObject([
          { name: "Shared", content: { entries: {} } },
        ]);
        expect(agent.bundledWorldbooks).toBeUndefined();
      }
    } finally {
      await service.dispose?.();
      if (path.basename(home).startsWith("aio-package-"))
        await fs.rm(home, { recursive: true, force: true });
    }
  }
);
