import {
  createVcpEnvironmentAnchor,
  createVcpMemoryAnchor,
} from "../../shared/vcp/memory";
// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  pngFixture,
  installRasterRuntimeFixture,
} from "../../../electron/fixtures/raster-image";
import { getMessageText, textMessageParts } from "../../shared/chat/content";
import type { ChatMessageNode } from "../../shared/chat/types/message";
import { createBackendToolsClient } from "../../shared/runtime/tool-client";
import {
  BRANCH_EXPORT_TOOL,
  type BranchPreviewCommand,
  type BranchPreviewResult,
} from "../../shared/runtime/branch-exports";
import type { ToolArguments } from "../../shared/runtime/tools";
import { createSkillTools } from "../skills/management";
import { WorldbooksRepository } from "../worldbooks/repository";
import {
  beforeAll,
  beforeEach,
  afterEach,
  afterAll,
  it,
  expect,
  vi,
} from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { installBundledTokenizerFixture } from "../../../electron/fixtures/tokenizer-assets";
import {
  DEFAULT_AGENT_EXTENSION_CONFIG,
  DEFAULT_TOOL_CALL_CONFIG,
} from "../../shared/agents/types";
import type { SessionDocument } from "../../shared/runtime/sessions";
import { SKILL_AGENT_TOOL_ID } from "../../shared/runtime/skills";
import type { ContextPreviewData } from "../../shared/chat/context";
import { STWorldbookPosition } from "../../shared/worldbook/types";
import type { Asset } from "../../types/asset-management";
let runtimeRoot: string, root: string, runtime: BackgroundRuntimeServices;
let recall: import("../../background-runtime/host/context-recall").ContextRecallPort;
let listLibraries: () => Promise<
  import("../../shared/knowledge/types").KnowledgeLibrary[]
>;
let lookup: (id: string) => Promise<Asset | null>;
const cleanup = async (directory: string) => {
  const relative = path.relative(os.tmpdir(), directory);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(directory, { recursive: true, force: true });
};
const put = async (relative: string, value: unknown) => {
  const filename = path.join(root, relative);
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await fs.writeFile(filename, JSON.stringify(value), "utf8");
};
const call = (method: string, payload: unknown) =>
  runtime.dispatch(
    {
      protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
      id: crypto.randomUUID(),
      method,
      payload,
    },
    {}
  );
const command = (extra: object = {}) => ({
  requestId: crypto.randomUUID(),
  sessionId: "session",
  targetNodeId: "user",
  agent: { id: "agent" },
  ...extra,
});
const preview = async (extra: object = {}) => {
  const result = await call("chat.previewContext", command(extra));
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) throw new Error(result.error?.message);
  return result.result as ContextPreviewData;
};
const session = (): SessionDocument => ({
  id: "session",
  name: "Saved session",
  createdAt: "2026-11-07",
  updatedAt: "2026-11-07",
  messageCount: 1,
  rootNodeId: "root",
  activeLeafId: "user",
  history: [],
  historyIndex: -1,
  nodes: {
    root: {
      id: "root",
      parentId: null,
      childrenIds: ["user"],
      content: [],
      role: "system",
      status: "complete",
    },
    user: {
      id: "user",
      parentId: "root",
      childrenIds: [],
      content: textMessageParts("Saved history"),
      role: "user",
      status: "complete",
    },
  },
});
beforeAll(async () => {
  runtimeRoot = await fs.mkdtemp(path.join(os.tmpdir(), "aio-context-assets-"));
  await installBundledTokenizerFixture(
    path.join(runtimeRoot, "renderer/tokenizers")
  );
}, 30000);
afterAll(() => cleanup(runtimeRoot));
function createRuntime(contextRuntimeRoot = runtimeRoot) {
  return new BackgroundRuntimeServices(root, undefined, undefined, {
    runtimeRoot: contextRuntimeRoot,
    listKnowledgeLibraries: () => listLibraries(),
    recall: (command, args, signal) => recall(command, args, signal),
    getAssetRoot: async () => path.join(root, "assets"),
    getAssetById: (id) => lookup(id),
    getLocalSecurity: async () => ({
      allowedDirectories: [],
      blackListRules: [],
      sandboxMode: "whitelist",
      maxFileSize: 1024 * 1024,
    }),
  });
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-context-preview-"));
  lookup = async () => null;
  listLibraries = async () => [];
  recall = async () => {
    throw Error("unexpected Recall call");
  };
  runtime = createRuntime();
  const owner = runtime.backend!;
  await owner.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: null,
    agent: {
      id: "agent",
      name: "Saved Agent",
      profileId: "profile",
      modelId: "model",
      createdAt: "2026-11-07",
      parameters: {
        temperature: 0.4,
        custom: { enabled: true, params: { kept: "saved", replace: "old" } },
      },
      presetMessages: [
        {
          id: "preset",
          parentId: null,
          childrenIds: [],
          role: "system",
          content: textMessageParts("{{char}} greets {{user}}"),
          status: "complete",
        },
        {
          id: "history",
          parentId: null,
          childrenIds: [],
          role: "system",
          content: [],
          type: "chat_history",
          status: "complete",
        },
      ],
      greetings: [],
      toolCallConfig: structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
    },
  });
  await owner.userProfiles.save({
    operationId: crypto.randomUUID(),
    expectedRevision: null,
    profile: {
      id: "persona",
      name: "Saved persona",
      content: "Persona context",
      regexConfig: { presets: [] },
      enabled: true,
      createdAt: "2026-11-07",
    },
  });
  const settings = await owner.userProfiles.list();
  await owner.userProfiles.selectGlobal({
    operationId: crypto.randomUUID(),
    expectedRevision: settings.settingsRevision,
    globalProfileId: "persona",
  });
  await owner.sessions.save({
    operationId: crypto.randomUUID(),
    expectedRevision: null,
    session: session(),
  });
  const config = await runtime.configuration!.load();
  await runtime.configuration!.save(
    [
      {
        id: "profile",
        name: "Saved channel",
        type: "new-api",
        enabled: true,
        baseUrl: "https://fixture.invalid",
        apiKeys: ["fixture-secret-never-return"],
        models: [
          {
            id: "model",
            name: "Saved model",
            capabilities: {},
            tokenizerProfileId: "gpt4o",
          },
          {
            id: "temporary",
            name: "Temporary model",
            capabilities: {},
            tokenizerProfileId: "gpt4o",
          },
        ],
      },
    ],
    config.revision
  );
});
afterEach(async () => {
  await runtime.shutdown();
  await cleanup(root);
});

it("budgets a long Responses video as a reference and previews it without loading the original", async () => {
  const config = await runtime.configuration!.load();
  const profile = config.profiles[0];
  profile.models[0].routing = {
    bindings: { chat: { adapterId: "openai-responses" } },
  };
  profile.models[0].capabilities = { video: true };
  await runtime.configuration!.save(config.profiles, config.revision);
  const asset: Asset = {
    id: "long-video",
    name: "recording.mp4",
    type: "video",
    mimeType: "video/mp4",
    path: "recording.mp4",
    size: 256 * 1024 * 1024,
    sourceModule: "llm-chat",
    createdAt: "",
    origins: [],
    importStatus: "complete",
    metadata: { duration: 7200 },
  };
  lookup = async (id) => (id === asset.id ? asset : null);
  const { finalMessages } = await preview({
    pendingInput: { text: "Draft", attachments: [asset] },
  });
  expect(
    finalMessages.flatMap((m) => (Array.isArray(m.content) ? m.content : []))
  ).toContainEqual({
    type: "video",
    source: {
      type: "video_asset",
      assetId: asset.id,
      mimeType: asset.mimeType,
    },
  });
  expect((await measureDraft({ assetIds: [asset.id] })).count).toEqual(
    (await measureDraft()).count
  );
});

it("previews large audio and later media even when another attachment exceeds the read limit", async () => {
  const dir = path.join(root, "assets");
  await fs.mkdir(dir, { recursive: true });
  const large = path.join(dir, "large.png");
  await fs.writeFile(large, "");
  await fs.truncate(large, 65 * 1024 * 1024);
  const long = Buffer.alloc(10 * 1024 * 1024);
  await fs.writeFile(path.join(dir, "long.wav"), long);
  await fs.writeFile(path.join(dir, "short.wav"), "sample");
  const audio = {
    id: "short",
    name: "short.wav",
    type: "audio",
    mimeType: "audio/wav",
    path: "short.wav",
    size: 6,
  };
  const result = await preview({
    pendingInput: {
      text: "Keep this message",
      attachments: [
        {
          id: "large",
          name: "large.png",
          path: "large.png",
          type: "image",
          mimeType: "image/png",
        },
        {
          ...audio,
          id: "long",
          name: "long.wav",
          path: "long.wav",
          size: long.length,
        },
        audio,
      ],
    },
  });
  expect(result.attachmentWarnings).toEqual([
    expect.stringContaining("large.png"),
  ]);
  expect(result.statistics.isEstimated).toBe(true);
  const parts = result.finalMessages.flatMap((msg) =>
    Array.isArray(msg.content) ? msg.content : []
  );
  const firstAudio = parts.find((part) => part.type === "audio")?.source;
  expect(firstAudio?.type === "base64" && firstAudio.data).toHaveLength(
    Math.ceil(long.length / 3) * 4
  );
  expect(parts).toContainEqual(
    expect.objectContaining({
      type: "text",
      text: expect.stringContaining("Keep this message"),
    })
  );
  expect(parts).toContainEqual({
    type: "audio",
    source: {
      type: "base64",
      media_type: "audio/wav",
      data: Buffer.from("sample").toString("base64"),
    },
  });
});

it.each(["missing", "decoder"])(
  "returns an actionable attachment failure and persists its cause when %s fails",
  async (failure) => {
    const relative = "images/attachment.png";
    const attachment = {
      id: "diagnostic-image",
      name: "attachment.png",
      type: "image",
      mimeType: "image/png",
      path: relative,
    };
    if (failure === "decoder") {
      await fs.mkdir(path.join(root, "assets/images"), { recursive: true });
      await fs.writeFile(
        path.join(root, "assets", relative),
        new Uint8Array(pngFixture(1, 1, () => [17, 51, 102, 255]).buffer)
      );
    }
    const before = await runtime.backend!.sessions.get("session");
    const result = await call(
      "chat.previewContext",
      command({
        pendingInput: { text: "diagnostic request", attachments: [attachment] },
      })
    );
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "CONTEXT_DEPENDENCY_FAILED",
        message: expect.stringContaining("attachment.png"),
      },
    });
    const records = (
      await fs.readFile(path.join(root, "logs/chat-context.log"), "utf8")
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const record = records.find((record) => record.level === "error");
    expect(record).toMatchObject({
      sessionId: "session",
      agentId: "agent",
      profileId: "profile",
      modelId: "model",
      details: {
        assetId: attachment.id,
        sourcePath: relative,
        stage: failure === "missing" ? "读取" : "图片解码",
      },
      error: {
        cause: { message: expect.any(String), stack: expect.any(String) },
      },
    });
    if (failure === "missing") {
      expect(record.error.cause.message).toContain(
        path.join(root, "assets", relative)
      );
    } else {
      expect(record.error.cause.message).toContain("knowledge-addon.node");
      expect(record.error.cause.cause.message).toEqual(expect.any(String));
      expect(record.details.readBytes).toBeGreaterThan(0);
    }
    expect(await runtime.backend!.sessions.get("session")).toEqual(before);
  }
);

it("assembles saved history and Agent/persona macros with transient raw input, leaving storage untouched and secrets private", async () => {
  const before = await runtime.backend!.sessions.get("session");
  const result = await preview({
    pendingInput: { text: "{{char}} / {{user}} / {{modelName}}" },
    parameterOverrides: {
      temperature: 0.7,
      custom: { enabled: false, params: { replace: "new" } },
    },
  });
  expect(result.finalMessages?.map((m) => m.content)).toEqual([
    "Saved Agent greets Saved persona",
    "Saved history\n\n---\n\nSaved Agent / Saved persona / Saved model",
  ]);
  expect(result.parameters).toMatchObject({
    temperature: 0.7,
    custom: { enabled: false, params: { kept: "saved", replace: "new" } },
  });
  expect(result.hasPendingInputPreview).toBe(true);
  expect(result.statistics.totalTokenCount).toBeGreaterThan(0);
  expect(await runtime.backend!.sessions.get("session")).toEqual(before);
  expect(JSON.stringify(result)).not.toContain("fixture-secret-never-return");
  expect((await preview()).finalMessages?.map((m) => m.content)).toEqual([
    "Saved Agent greets Saved persona",
    "Saved history",
  ]);
});

it("assembles presets and saved history with the default settings file written by 0.7.1", async () => {
  await put("llm-chat/pipeline-settings.json", {
    version: "1.0.0",
    enabledProcessorIds: [],
    orderedProcessorIds: [],
  });
  for (const options of [{ purpose: "statistics" }, {}]) {
    const result = await preview(options);
    expect(result.finalMessages.map((m) => m.content)).toEqual([
      "Saved Agent greets Saved persona",
      "Saved history",
    ]);
    expect(result.statistics.totalTokenCount).toBeGreaterThan(0);
    expect(result.processorIds).toContain("primary:session-loader");
  }
});

it("previews imported Agents that used the legacy configuration editor without disabling other tools", async () => {
  const agents = runtime.backend!.agents;
  const agent = (await agents.get("agent"))!;
  await agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: agent.repositoryRevision!,
    agent: {
      ...agent,
      presetMessages: agent.presetMessages?.map((node) =>
        node.id === "preset"
          ? {
              ...node,
              content: textMessageParts(
                "Marker {{tools::missing-plugin}} {{tool_context::missing-plugin}}"
              ),
            }
          : node
      ),
      toolCallConfig: {
        ...agent.toolCallConfig!,
        enabled: true,
        defaultToolEnabled: false,
        toolToggles: {
          "missing-plugin": true,
          "llm-chat-agent-mgmt": true,
          [SKILL_AGENT_TOOL_ID]: true,
        },
      },
    },
  });
  expect((await agents.get("agent"))?.toolCallConfig?.toolToggles).toEqual({
    "missing-plugin": true,
    [SKILL_AGENT_TOOL_ID]: true,
  });
  for (const options of [{ purpose: "statistics" }, {}]) {
    const result = await preview(options);
    expect(result.statistics.totalTokenCount).toBeGreaterThan(0);
    const prompt = result.finalMessages.map((m) => m.content).join("\n");
    expect(prompt).toContain("Marker");
    expect(prompt).not.toContain("missing-plugin");
    expect(result.finalMessages.map((m) => m.content)).toContain(
      "Saved history"
    );
  }
});

async function installPreviewSkill() {
  const { registry, agents } = runtime.backend!;
  const folder = path.join(root, "skills/demo");
  const builtinRoot = path.join(root, "builtin");
  await fs.mkdir(folder, { recursive: true });
  await fs.mkdir(builtinRoot);
  await fs.writeFile(
    path.join(folder, "SKILL.md"),
    "---\nname: demo\ndescription: Example catalog entry\n---\nInstructions"
  );
  await registry.register(...createSkillTools(root, { builtinRoot }));
  const presets = (await agents.get("agent"))!.presetMessages!;
  return async (
    text: string,
    patch: Partial<ChatMessageNode> = {},
    read = true
  ) => {
    const agent = (await agents.get("agent"))!;
    agent.presetMessages = [
      { ...presets[0], ...patch, content: textMessageParts(text) },
      ...presets.slice(1),
    ];
    agent.toolCallConfig = {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      enabled: true,
      formatMode: "auto",
      toolToggles: { [SKILL_AGENT_TOOL_ID]: true },
      methodToggles: { [SKILL_AGENT_TOOL_ID + "_skill_get"]: read },
      skillAccess: { bindings: { demo: { enabled: true } } },
    };
    await agents.save({
      operationId: crypto.randomUUID(),
      expectedRevision: agent.repositoryRevision!,
      agent,
    });
    return preview();
  };
}

it("places the available skill catalog once and follows skill read access", async () => {
  const run = await installPreviewSkill();
  const check = async (text: string, read = true) =>
    (await run(text, {}, read)).finalMessages.map((m) => m.content).join("\n");
  const automatic = await check("Rules");
  expect(automatic.match(/Example catalog entry/g)).toHaveLength(1);
  expect(automatic.indexOf("Example catalog entry")).toBeLessThan(
    automatic.indexOf("Saved history")
  );
  const example = await check("Example: \\{{skill_list}}");
  expect(example).toContain("Example: {{skill_list}}");
  expect(example.match(/Example catalog entry/g)).toHaveLength(1);
  const explicit = await check("BEGIN {{skill_list}} END");
  expect(explicit.match(/Example catalog entry/g)).toHaveLength(1);
  expect(explicit).toMatch(/BEGIN [\s\S]*Example catalog entry END/);
  expect(await check("Rules", false)).not.toContain("Example catalog entry");
});

it("delivers tools and skills when a preset cannot be placed on this turn", async () => {
  const run = await installPreviewSkill();
  const text = "WRAPPER {{tool_prompt}} {{skill_list}}";
  const atAssistant = await run(text, {
    injectionStrategy: { type: "anchor", anchorTarget: "last_assistant" },
  });
  const worldbook = await run(text + " {{worldbook_entries}}", {
    type: "worldbook",
  });
  for (const result of [atAssistant, worldbook]) {
    const body = result.finalMessages.map((m) => m.content).join("\n");
    expect(body).not.toContain("WRAPPER");
    expect(body).toContain("<<<[TOOL_DEFINITION]>>>");
    expect(body.match(/Example catalog entry/g)).toHaveLength(1);
    expect(body.indexOf("Example catalog entry")).toBeLessThan(
      body.indexOf("Saved history")
    );
  }
});

it("keeps the skill catalog when native declarations suppress the tool source", async () => {
  const run = await installPreviewSkill();
  const config = await runtime.configuration!.load();
  config.profiles[0].models[0].capabilities = { toolUse: true };
  await runtime.configuration!.save(config.profiles, config.revision);
  for (const read of [true, false]) {
    const result = await run(
      "Text only {{tool_prompt}} {{skill_list}}",
      {
        type: "tool_instructions",
      },
      read
    );
    const body = result.finalMessages.map((m) => m.content).join("\n");
    if (read) expect(result.statistics.nativeToolTokenCount).toBeGreaterThan(0);
    expect(body).not.toContain("Text only");
    expect(body).not.toContain("<<<[TOOL_DEFINITION]>>>");
    expect(body.match(/Example catalog entry/g) ?? []).toHaveLength(
      read ? 1 : 0
    );
  }
});

it("counts context for a saved Agent with a legacy standalone skill binding", async () => {
  const agents = runtime.backend!.agents;
  const agent = (await agents.get("agent"))!;
  await agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: agent.repositoryRevision!,
    agent: {
      ...agent,
      toolCallConfig: {
        ...agent.toolCallConfig!,
        enabled: true,
        toolToggles: { [SKILL_AGENT_TOOL_ID]: true, "skill:old-demo": true },
        skillAccess: { bindings: {} },
      },
    },
  });
  const result = await preview({ purpose: "statistics" });
  expect(result.statistics.totalTokenCount).toBeGreaterThan(0);
});

it("rejects stale saved identities and renderer-prepared authority before assembling", async () => {
  for (const extra of [
    { expectedSessionRevision: 999 },
    { agent: { id: "agent", expectedRevision: 999 } },
    { messages: [{ role: "system", content: "forged" }] },
  ]) {
    const response = await call("chat.previewContext", command(extra));
    expect(response.ok).toBe(false);
    if (!response.ok)
      expect(response.error?.code).toMatch(
        /VERSION_CONFLICT|REVISION_CONFLICT|INVALID_ARGUMENTS/
      );
  }
});

it("keeps tool results in their original position in the analyzer and its history breakdown", async () => {
  const saved = (await runtime.backend!.sessions.get("session"))!;
  const { nodes } = saved.detail;
  nodes.user.childrenIds = ["result"];
  nodes.result = {
    id: "result",
    parentId: "user",
    childrenIds: ["answer"],
    role: "tool",
    content: textMessageParts("Search result"),
    status: "complete",
  };
  nodes.answer = {
    id: "answer",
    parentId: "result",
    childrenIds: [],
    role: "assistant",
    content: textMessageParts("After search"),
    status: "complete",
  };
  await runtime.backend!.sessions.save({
    operationId: crypto.randomUUID(),
    expectedRevision: saved.index.repositoryRevision!,
    session: { ...saved.index, ...saved.detail, activeLeafId: "answer" },
  });
  const agent = (await runtime.backend!.agents.get("agent"))!;
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: agent.repositoryRevision!,
    agent: {
      ...agent,
      toolCallConfig: {
        ...DEFAULT_TOOL_CALL_CONFIG,
        convertToolRoleToUser: false,
      },
    },
  });
  const data = await preview({ targetNodeId: "answer" });
  expect(data.finalMessages).toHaveLength(data.statistics.messageCount);
  expect(data.finalMessages.slice(-3)).toMatchObject([
    { role: "user" },
    { role: "tool", content: "Search result" },
    { role: "assistant" },
  ]);
  expect(
    data.chatHistory.find((message) => message.nodeId === "result")?.role
  ).toBe("tool");
});

it("uses the current agent model for draft analysis unless a temporary model is selected", async () => {
  const saved = (await runtime.backend!.sessions.get("session"))!;
  saved.detail.nodes.user.metadata = {
    profileId: "profile",
    modelId: "temporary",
  };
  await runtime.backend!.sessions.save({
    operationId: crypto.randomUUID(),
    expectedRevision: saved.index.repositoryRevision!,
    session: { ...saved.index, ...saved.detail },
  });
  const draft = await preview({ pendingInput: { text: "{{modelName}}" } });
  expect(draft.finalMessages?.slice(-1)[0]?.content).toBe(
    "Saved history\n\n---\n\nSaved model"
  );
  const temporary = await preview({
    pendingInput: {
      text: "{{modelName}}",
      temporaryModel: { profileId: "profile", modelId: "temporary" },
    },
  });
  expect(temporary.finalMessages?.slice(-1)[0]?.content).toBe(
    "Saved history\n\n---\n\nTemporary model"
  );
});

it("counts the next send with the selected model after the historical channel is removed", async () => {
  const saved = (await runtime.backend!.sessions.get("session"))!;
  saved.detail.nodes.user.metadata = {
    profileId: "retired-channel",
    modelId: "retired-model",
  };
  await runtime.backend!.sessions.save({
    operationId: crypto.randomUUID(),
    expectedRevision: saved.index.repositoryRevision!,
    session: { ...saved.index, ...saved.detail },
  });
  for (const [temporaryModel, name] of [
    [undefined, "Saved model"],
    [{ profileId: "profile", modelId: "temporary" }, "Temporary model"],
  ] as const) {
    const result = await preview({
      purpose: "statistics",
      pendingInput: { text: "{{modelName}}", temporaryModel },
    });
    expect(result.statistics.totalTokenCount).toBeGreaterThan(0);
    expect(result.finalMessages?.slice(-1)[0]?.content).toContain(name);
  }
});

it("loads saved worldbooks and respects the saved processor order on each preview", async () => {
  await put("llm-chat/chat-settings.json", { worldbookIds: ["book"] });
  await put("st-worldbook-manager/worldbooks-index.json", {
    worldbooks: [{ id: "book", name: "Saved lore" }],
  });
  await put("st-worldbook-manager/worldbooks/book.json", {
    entries: {
      "0": {
        uid: 0,
        key: ["Saved history"],
        keysecondary: [],
        content: "Saved worldbook fact",
        constant: false,
        selective: false,
        order: 100,
        position: 0,
        disable: false,
        probability: 100,
        depth: 0,
      },
    },
  });
  const legacyOrder = [
    "primary:session-loader",
    "primary:regex-processor",
    "primary:injection-assembler",
    "transcription-processor",
    "primary:worldbook-processor",
  ];
  await put("llm-chat/pipeline-settings.json", {
    version: "1.0.0",
    enabledProcessorIds: legacyOrder,
    orderedProcessorIds: legacyOrder,
  });
  expect(JSON.stringify((await preview()).finalMessages)).toContain(
    "Saved worldbook fact"
  );
  const agent = (await runtime.backend!.agents.get("agent"))!;
  const presets = agent.presetMessages!;
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: agent.repositoryRevision!,
    agent: {
      ...agent,
      presetMessages: [
        {
          ...presets[0],
          id: "worldbook",
          type: "worldbook",
          content: textMessageParts("{{worldbook_entries}}"),
        },
        ...presets,
      ],
    },
  });
  const explicit = await preview();
  expect(JSON.stringify(explicit.finalMessages)).toContain(
    "Saved worldbook fact"
  );
  expect(explicit.worldbookEntries).toMatchObject([
    { content: "Saved worldbook fact" },
  ]);
  expect(
    explicit.presetMessages.map((message) => message.content)
  ).not.toContain("Saved worldbook fact");
  const totals = explicit.statistics;
  expect(totals.worldbookTokenCount).toBeGreaterThan(0);
  expect(totals.totalTokenCount).toBe(
    totals.presetMessagesTokenCount! +
      totals.chatHistoryTokenCount! +
      totals.worldbookTokenCount! +
      (totals.postProcessingTokenCount ?? 0)
  );
  const worldbooks = new WorldbooksRepository(root);
  try {
    const saved = await worldbooks.read("book");
    saved.content.entries["0"].content = "Updated through the worldbook owner";
    await worldbooks.write({
      operationId: "preview-edit",
      changes: [
        {
          id: "book",
          expectedRevision: saved.revision,
          content: saved.content,
        },
      ],
    });
    expect(JSON.stringify((await preview()).finalMessages)).toContain(
      "Updated through the worldbook owner"
    );
  } finally {
    await worldbooks.shutdown();
  }
  const read = await call("chat.readPipelineSettings", null);
  expect(read.ok).toBe(true);
  const initial =
    read.result as import("../../shared/runtime/chat-pipeline-settings").ChatPipelineSettingsSnapshot;
  const scanner = "primary:worldbook-processor";
  const assembler = "primary:injection-assembler";
  const orderedProcessorIds = initial.settings.orderedProcessorIds.filter(
    (id) => id !== scanner
  );
  orderedProcessorIds.splice(
    orderedProcessorIds.indexOf(assembler) + 1,
    0,
    scanner
  );
  expect(
    await call("chat.savePipelineSettings", {
      operationId: crypto.randomUUID(),
      expectedRevision: initial.revision,
      settings: { ...initial.settings, orderedProcessorIds },
    })
  ).toMatchObject({ ok: true });
  const custom = await preview();
  expect(custom.processorIds).toEqual(
    orderedProcessorIds.filter((id) =>
      initial.settings.enabledProcessorIds.includes(id)
    )
  );
  expect(JSON.stringify(custom.finalMessages)).not.toContain(
    "Updated through the worldbook owner"
  );
  await put("llm-chat/pipeline-settings.json", {
    enabledProcessorIds: ["primary:session-loader"],
  });
  const onlyHistory = await preview();
  expect(onlyHistory.finalMessages?.map((m) => m.content)).toEqual([
    "Saved history",
  ]);
});

it("previews the pending turn without older history or legacy worldbook depth when chat history is disabled", async () => {
  await put("llm-chat/chat-settings.json", { worldbookIds: ["book"] });
  await put("st-worldbook-manager/worldbooks-index.json", {
    worldbooks: [{ id: "book", name: "Saved lore" }],
  });
  await put("st-worldbook-manager/worldbooks/book.json", {
    entries: {
      "0": {
        uid: 0,
        content: "Saved depth entry",
        constant: true,
        order: 100,
        position: STWorldbookPosition.Depth,
        depth: 0,
      },
    },
  });
  const pendingInput = { text: "Current question" };
  const enabled = await preview({ pendingInput });
  expect(JSON.stringify(enabled.finalMessages)).toContain("Saved history");
  expect(enabled.worldbookEntries?.map((entry) => entry.content)).toEqual([
    "Saved depth entry",
  ]);

  const agent = (await runtime.backend!.agents.get("agent"))!;
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: agent.repositoryRevision!,
    agent: {
      ...agent,
      presetMessages: agent.presetMessages!.map((message) =>
        message.type === "chat_history"
          ? { ...message, isEnabled: false }
          : message
      ),
    },
  });
  const disabled = await preview({ pendingInput });
  expect(disabled.finalMessages?.map((message) => message.content)).toEqual([
    "Saved Agent greets Saved persona",
    "Current question",
  ]);
  expect(disabled.worldbookEntries).toBeUndefined();
});

it.each([
  [
    "chat.previewContext",
    "chat.cancelContextPreview",
    "CONTEXT_PREVIEW_CANCELED",
  ],
  [
    "chat.measureInputTokens",
    "chat.cancelTokenMeasurement",
    "TOKEN_MEASUREMENT_CANCELLED",
  ],
])("handles same-batch cancellation of %s", async (method, cancel, code) => {
  const request =
    method === "chat.previewContext"
      ? command()
      : {
          requestId: crypto.randomUUID(),
          agent: { id: "agent" },
          text: "Draft",
          assetIds: [],
        };
  const pending = call(method, request);
  expect(await call(cancel, { requestId: request.requestId })).toMatchObject({
    ok: true,
    result: true,
  });
  expect(await pending).toMatchObject({ ok: false, error: { code } });
});

it("reports progress for the analyzer without broadcasting automatic token counts", async () => {
  const progress = vi.fn();
  runtime.chatContexts!.onProgress = progress;
  await preview({ purpose: "statistics" });
  expect(progress).not.toHaveBeenCalled();
  const requestId = crypto.randomUUID();
  await preview({ requestId });
  expect(
    new Set(progress.mock.calls.map(([event]) => event.message)).size
  ).toBeGreaterThan(1);
  for (const [event] of progress.mock.calls)
    expect(event).toEqual({ requestId, message: expect.any(String) });
});

it("cancels blocked asset metadata without waiting for the host, while retaining its request until host work drains", async () => {
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  lookup = async () => {
    started();
    await gate;
    return null;
  };
  try {
    const request = command({
      pendingInput: {
        text: "Attachment",
        attachments: [
          {
            id: "blocked",
            name: "file.txt",
            type: "document",
            mimeType: "text/plain",
            path: "file.txt",
          },
        ],
      },
    });
    const blocked = call("chat.previewContext", request);
    await waiting;
    expect(
      await call("chat.cancelContextPreview", { requestId: request.requestId })
    ).toMatchObject({ ok: true, result: true });
    expect(await blocked).toMatchObject({
      ok: false,
      error: { code: "CONTEXT_PREVIEW_CANCELED" },
    });
    expect(await call("chat.previewContext", request)).toMatchObject({
      ok: false,
      error: { code: "CONTEXT_PREVIEW_CONFLICT" },
    });
    expect((await preview()).statistics.totalTokenCount).toBeGreaterThan(0);
    const pending = call(
      "chat.previewContext",
      command({
        pendingInput: {
          attachments: [
            {
              id: "blocked",
              name: "file.txt",
              type: "document",
              mimeType: "text/plain",
              path: "file.txt",
            },
          ],
        },
      })
    );
    let closed = false;
    const closing = runtime.shutdown().then(() => {
      closed = true;
    });
    expect(await pending).toMatchObject({ ok: false });
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(false);
    release();
    await closing;
  } finally {
    release();
  }
});

it("decodes text and DOCX in the backend, and rejects unreadable required attachment content", async () => {
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>'
  );
  zip.file(
    "_rels/.rels",
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
  );
  zip.file(
    "word/document.xml",
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Office saved text</w:t></w:r></w:p></w:body></w:document>'
  );
  const document = await zip.generateAsync({ type: "base64" });
  const text = Buffer.concat([
    Buffer.from([255, 254]),
    Buffer.from("UTF16 attachment", "utf16le"),
  ]).toString("base64");
  const attachments = [
    {
      id: "text",
      name: "utf16.txt",
      type: "document",
      mimeType: "text/plain",
      path: "",
      inlineData: { base64: text, mimeType: "text/plain" },
    },
    {
      id: "docx",
      name: "fixture.docx",
      type: "document",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      path: "",
      inlineData: {
        base64: document,
        mimeType:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
    },
  ];
  const result = await preview({ pendingInput: { attachments } });
  expect(JSON.stringify(result.finalMessages)).toContain("UTF16 attachment");
  expect(JSON.stringify(result.finalMessages)).toContain("Office saved text");
  lookup = async (id) => {
    const asset = attachments.find((asset) => asset.id === id);
    return asset
      ? ({
          ...asset,
          size: 0,
          sourceModule: "llm-chat",
          createdAt: "",
          origins: [],
        } as Asset)
      : null;
  };
  expect(
    (await measureDraft({ assetIds: ["text", "docx"] })).count
  ).toBeGreaterThan((await measureDraft()).count);
  const missing = await call(
    "chat.previewContext",
    command({
      pendingInput: {
        attachments: [
          {
            id: "missing",
            name: "missing.txt",
            type: "document",
            mimeType: "text/plain",
            path: "missing.txt",
          },
        ],
      },
    })
  );
  expect(missing).toMatchObject({
    ok: false,
    error: { code: "CONTEXT_DEPENDENCY_FAILED" },
  });
  await put("llm-chat/chat-settings.json", { requestSettings: "invalid" });
  expect(await call("chat.previewContext", command())).toMatchObject({
    ok: false,
    error: { code: "CONTEXT_DEPENDENCY_FAILED" },
  });
});

it("uses persisted transcription metadata and text without starting a transcription job", async () => {
  // Disabling transcription below sends the actual PNG and requires the production codec.
  await runtime.shutdown();
  const nativeRoot = await installRasterRuntimeFixture();
  await installBundledTokenizerFixture(
    path.join(nativeRoot, "renderer/tokenizers")
  );
  runtime = createRuntime(nativeRoot);
  const filename = path.join(root, "assets/derived/result.txt");
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await fs.writeFile(filename, "Saved transcription content", "utf8");
  await fs.writeFile(
    path.join(root, "assets/reference.png"),
    new Uint8Array(pngFixture(1, 1, () => [17, 51, 102, 255]).buffer)
  );
  const asset = {
    id: "transcribed",
    type: "image",
    name: "image.png",
    path: "reference.png",
    mimeType: "image/png",
    size: 100,
    sourceModule: "llm-chat",
    createdAt: "",
    origins: [],
    importStatus: "complete",
    metadata: {
      derived: {
        transcription: { path: "derived/result.txt", updatedAt: "now" },
      },
    },
  } satisfies Asset;
  lookup = async () => asset;
  const pendingInput = { text: "Draft", attachments: [asset] };
  const owner = runtime.backend!;
  const stored = (await owner.sessions.get("session"))!;
  const saved = { ...stored.index, ...stored.detail };
  saved.nodes.user.attachments = [asset];
  await owner.sessions.save({
    operationId: crypto.randomUUID(),
    expectedRevision: stored.index.repositoryRevision!,
    session: saved,
  });
  const messages = (await preview({ pendingInput })).finalMessages;
  const modelText = JSON.stringify(messages.map(({ content }) => content));
  expect(modelText).toContain("Saved transcription content");
  // The usage example must survive transcription without consuming the real attachment.
  expect(modelText.match(/【file::[^】]+】/g)).toHaveLength(2);
  expect(modelText.match(/Saved transcription content/g)).toHaveLength(2);
  expect(modelText.match(/asset_id: transcribed/g)).toHaveLength(2);
  expect(
    (await owner.sessions.get("session"))!.detail.nodes.user.content
  ).toEqual(textMessageParts("Saved history"));
  await put("llm-chat/chat-settings.json", {
    transcription: { enabled: false },
  });
  const withoutTranscription = JSON.stringify(
    (await preview({ pendingInput })).finalMessages.map(
      ({ content }) => content
    )
  );
  expect(withoutTranscription.match(/asset_id: transcribed/g)).toHaveLength(2);
  expect(withoutTranscription).not.toContain("Saved transcription content");
  await put("llm-chat/chat-settings.json", {
    transcription: { enabled: true },
  });
  await fs.rm(filename);
  expect(
    await call(
      "chat.previewContext",
      command({ pendingInput: { attachments: [asset] } })
    )
  ).toMatchObject({ ok: false, error: { code: "CONTEXT_DEPENDENCY_FAILED" } });
});

const recallEntryId = "959555b4-8590-43a9-bd60-b0898a28995b";
function serveRecallEntry(read: () => string) {
  recall = async <T>(command: string, args?: Record<string, unknown>) => {
    if (command === "recall_load_base_meta")
      return { entries: [{ id: recallEntryId, enabled: true }] } as T;
    if (
      command === "recall_get_entries" &&
      Array.isArray(args?.ids) &&
      args.ids.includes(recallEntryId)
    )
      return [
        {
          id: recallEntryId,
          key: "Saved fact",
          content: read(),
          recallId: "allowed",
          recallName: "Saved library",
          enabled: true,
          tags: [],
          assets: [],
          priority: 100,
          createdAt: 1,
          updatedAt: 1,
        },
      ] as T;
    throw Error("unexpected command: " + command);
  };
}

it("keeps the Recall directory separate from placement and follows the feature switch", async () => {
  const { agents } = runtime.backend!;
  const check = async (enabled: boolean) => {
    const agent = (await agents.get("agent"))!;
    agent.presetMessages![0].content = textMessageParts(
      "Directory {{recall_list}}"
    );
    agent.recallConfig = {
      enabled,
      bindings: [
        {
          recallId: "allowed",
          recallName: "Saved library",
          enabled: true,
          when: "static",
          whenParams: ["all"],
        },
      ],
    };
    await agents.save({
      operationId: crypto.randomUUID(),
      expectedRevision: agent.repositoryRevision!,
      agent,
    });
    return (await preview()).finalMessages.map((m) => m.content).join("\n");
  };
  const disabled = await check(false);
  expect(disabled).not.toContain("Saved library");
  serveRecallEntry(() => "Remembered detail");
  const enabled = await check(true);
  expect(enabled).toContain("Saved library");
  expect(enabled.match(/Remembered detail/g)).toHaveLength(1);
});

it("omits paused Recall bindings and empty presets until a static scope is selected", async () => {
  const { agents } = runtime.backend!;
  const check = async (whenParams?: string[]) => {
    const agent = (await agents.get("agent"))!;
    agent.presetMessages![0].content = textMessageParts(
      "{{recall::collection=allowed}}"
    );
    agent.recallConfig = {
      enabled: true,
      bindings: [
        {
          recallId: "allowed",
          recallName: "Notes",
          enabled: true,
          when: "static",
          whenParams,
        },
        { recallId: "empty", recallName: "Tags", enabled: true, when: "gate" },
        {
          recallId: "miss",
          recallName: "Miss",
          enabled: true,
          when: "gate",
          whenParams: ["rust"],
        },
      ],
    };
    await agents.save({
      operationId: crypto.randomUUID(),
      expectedRevision: agent.repositoryRevision!,
      agent,
    });
    return (await preview()).finalMessages.map((m) => m.content);
  };
  expect(await check()).toEqual(["Saved history"]);
  serveRecallEntry(() => "Explicit selection");
  expect(await check([recallEntryId])).toEqual([
    expect.stringContaining("Explicit selection"),
    "Saved history",
  ]);
});

it("respects placed Recall overrides and keeps repeated expansions literal in the final request", async () => {
  const { agents } = runtime.backend!;
  const run = async (text: string, missing = false) => {
    const agent = (await agents.get("agent"))!;
    const preset = agent.presetMessages![0];
    preset.content = textMessageParts(text);
    preset.injectionStrategy = missing
      ? {
          type: "anchor",
          anchorTarget: "last_assistant",
          anchorPosition: "before",
        }
      : undefined;
    agent.recallConfig = {
      enabled: true,
      bindings: [
        {
          recallId: "allowed",
          recallName: "Notes",
          enabled: true,
          when: "static",
          whenParams: ["all"],
        },
        {
          recallId: "old",
          recallName: "Legacy",
          enabled: true,
          when: "static",
          whenParams: ["3"],
        },
      ],
    };
    await agents.save({
      operationId: crypto.randomUUID(),
      expectedRevision: agent.repositoryRevision!,
      agent,
    });
    return (await preview()).finalMessages.map((m) => m.content);
  };
  const gate = "{{recall::collection=allowed::when=gate}}";
  expect(await run(gate)).toEqual(["Saved history"]);
  expect(await run("left" + gate + "right")).toEqual([
    "leftright",
    "Saved history",
  ]);
  const example = "【recall::collection=allowed::when=static::entries=all】";
  const literal = "Note $$x^2$$ {score} $& {tags} " + example + " end";
  serveRecallEntry(() => literal);
  expect((await run(gate, true)).join("")).toContain(literal);
  expect(
    (await run("{{recall::collection=old::when=gate}}")).join("")
  ).toContain(literal);
  const halves = (await run("{{recall}} DIVIDE {{recall}}"))
    .join("")
    .split(" DIVIDE ");
  expect(halves).toEqual([
    expect.stringContaining(literal),
    expect.stringContaining(literal),
  ]);
  for (const half of halves) expect(half.match(/Note /g)).toHaveLength(1);
});

it("expands saved Recall bindings and macros through the current backend preview command", async () => {
  const owner = runtime.backend!;
  const saved = await owner.agents.get("agent");
  if (!saved) throw Error("missing fixture agent");
  await owner.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: saved.repositoryRevision!,
    agent: {
      ...saved,
      recallConfig: {
        enabled: true,
        bindings: [
          {
            recallId: "allowed",
            recallName: "Saved library",
            enabled: true,
            when: "static",
            whenParams: ["all"],
          },
        ],
      },
      presetMessages: (saved.presetMessages ?? []).map((message) =>
        message.id === "preset"
          ? {
              ...message,
              content: textMessageParts("{{recall_list}}\n{{recall}}"),
            }
          : message
      ),
    },
  });
  serveRecallEntry(() => "Accepted native recall");
  const before = await owner.sessions.get("session");
  const result = await preview();
  expect(JSON.stringify(result.finalMessages)).toContain(
    "Accepted native recall"
  );
  expect(JSON.stringify(result.finalMessages)).toContain("Saved library");
  expect(await owner.sessions.get("session")).toEqual(before);
  recall = async () => {
    throw Error("native read failed");
  };
  expect(
    await call(
      "chat.previewContext",
      command({ pendingInput: { text: "fresh query" } })
    )
  ).toMatchObject({
    ok: false,
    error: { code: "CONTEXT_DEPENDENCY_FAILED" },
  });
});

it("uses accepted Knowledge authorization and current native directory metadata, preserving unavailable/deleted statuses", async () => {
  const owner = runtime.backend!,
    agent = await owner.agents.get("agent");
  if (!agent) throw Error("missing agent");
  await owner.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: agent.repositoryRevision!,
    agent: {
      ...agent,
      knowledgeAccess: {
        enabled: true,
        allowedLibraryIds: ["allowed", "deleted"],
        allowSearchAll: true,
        allowDocumentRead: true,
        allowResearch: false,
      },
      presetMessages: [
        {
          id: "directory",
          parentId: null,
          childrenIds: [],
          role: "system",
          content: textMessageParts("{{knowledge_list}}"),
          status: "complete",
        },
        ...(agent.presetMessages ?? []),
      ],
    },
  });
  let name = "Current native library";
  listLibraries = async () =>
    [
      {
        id: "allowed",
        name,
        description: "Live description",
        documentCount: 3,
        activeEmbeddingSpaceId: "",
      },
      { id: "private", name: "Unrelated private library", documentCount: 9 },
    ] as import("../../shared/knowledge/types").KnowledgeLibrary[];
  const before = await owner.sessions.get("session");
  const first = JSON.stringify((await preview()).finalMessages);
  expect(first).toContain("Current native library");
  expect(first).toContain("状态=已删除");
  expect(first).not.toContain("Unrelated private library");
  name = "Renamed native library";
  expect(JSON.stringify((await preview()).finalMessages)).toContain(name);
  listLibraries = async () => {
    throw Error("repository offline");
  };
  expect(JSON.stringify((await preview()).finalMessages)).toContain(
    "状态=暂时不可用"
  );
  expect(await owner.sessions.get("session")).toEqual(before);
});

it("uses the shared production pipeline for tool history and fully materialized request attachments", async () => {
  const scope = await runtime.chatPipelines!.createScope({
    agent: { id: "agent" },
  });
  try {
    const context = await executionContext(scope);
    context.detail.nodes.user.childrenIds = ["tool"];
    context.detail.nodes.tool = {
      id: "tool",
      parentId: "user",
      childrenIds: [],
      role: "tool",
      content: textMessageParts("Tool result"),
      status: "complete",
      attachments: [
        {
          sourceModule: "llm-chat",
          size: 25,
          createdAt: "2026-11-07",
          origins: [],
          id: "inline",
          name: "context.txt",
          type: "document",
          path: "",
          mimeType: "text/plain",
          inlineData: {
            base64: Buffer.from("Actual request attachment").toString("base64"),
            mimeType: "text/plain",
          },
        },
      ],
    };
    context.detail.nodes.user.attachments =
      context.detail.nodes.tool.attachments;
    delete context.detail.nodes.tool.attachments;
    context.detail.activeLeafId = "tool";
    await scope.execute(context);
    expect(
      context.messages.some(
        (message) =>
          message.role === "tool" &&
          JSON.stringify(message.content).includes("Tool result")
      )
    ).toBe(true);
    expect(JSON.stringify(context.messages)).toContain(
      "Actual request attachment"
    );
    expect(
      context.messages.some((message) =>
        JSON.stringify(message.content).includes(
          "Saved Agent greets Saved persona"
        )
      )
    ).toBe(true);
    // Each invocation rebuilds request messages; mutable output is returned to the caller.
    context.detail.nodes.tool.content = textMessageParts("Next tool result");
    await scope.execute(context);
    expect(
      context.messages.some(
        (message) =>
          message.role === "tool" &&
          JSON.stringify(message.content).includes("Next tool result")
      )
    ).toBe(true);
    expect(
      (await runtime.backend!.sessions.get("session"))!.detail.nodes.tool
    ).toBeUndefined();
  } finally {
    await scope.dispose();
  }
});

it("cancels a blocked execution scope on disposal and keeps independent production scopes usable", async () => {
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  lookup = async () => {
    started();
    await gate;
    return null;
  };
  try {
    const scope = await runtime.chatPipelines!.createScope({
      agent: { id: "agent" },
    });
    const context = await executionContext(scope);
    context.detail.nodes.user.attachments = [
      {
        sourceModule: "llm-chat",
        size: 25,
        createdAt: "2026-11-07",
        origins: [],
        id: "blocked",
        name: "blocked.txt",
        type: "document",
        path: "blocked.txt",
        mimeType: "text/plain",
      },
    ];
    const executing = scope.execute(context);
    const observed = expect(executing).rejects.toMatchObject({
      name: "AbortError",
    });
    await waiting;
    let disposed = false;
    const disposal = scope.dispose().then(() => {
      disposed = true;
    });
    await observed;
    await new Promise((resolve) => setImmediate(resolve));
    expect(disposed).toBe(false);
    const independent = await runtime.chatPipelines!.createScope({
      agent: { id: "agent" },
    });
    try {
      const next = await executionContext(independent);
      await independent.execute(next);
      expect(JSON.stringify(next.messages)).toContain("Saved history");
    } finally {
      await independent.dispose();
    }
    release();
    await disposal;
  } finally {
    release();
  }
});

async function executionContext(
  scope: Awaited<
    ReturnType<
      NonNullable<BackgroundRuntimeServices["chatPipelines"]>["createScope"]
    >
  >
): Promise<import("../../shared/chat/pipeline/types").PipelineContext> {
  const saved = (await runtime.backend!.sessions.get("session"))!;
  return {
    messages: [],
    index: saved.index,
    detail: saved.detail,
    agentConfig: {
      ...scope.agent,
      toolCallConfig: {
        ...DEFAULT_TOOL_CALL_CONFIG,
        ...scope.agent.toolCallConfig,
        convertToolRoleToUser: false,
      },
    },
    userProfile: scope.userProfile,
    settings: scope.settings,
    capabilities: {},
    timestamp: Date.now(),
    logs: [],
    sharedData: new Map<string, unknown>([
      ["model", scope.profile.models[0]],
      ["profile", scope.profile],
      ["loadedWorldbooks", []],
      ["transcriptionConfig", scope.settings.transcription],
    ]),
  };
}
// Input measurements share the saved attachment/macro/tokenizer contracts, without assembling history.
async function measureDraft(extra: object = {}) {
  const response = await call(
    "chat.measureInputTokens",
    JSON.parse(
      JSON.stringify({
        requestId: crypto.randomUUID(),
        agent: { id: "agent" },
        sessionId: "session",
        text: "Draft",
        ...extra,
      })
    )
  );
  expect(response).toMatchObject({ ok: true });
  if (!response.ok) throw Error(response.error?.message);
  return response.result as { count: number; isEstimated: boolean };
}
it("measures transient input with saved Agent/persona macros, current asset text and virtual text while preserving saved state", async () => {
  const before = await runtime.backend!.sessions.get("session");
  const asset: Asset = {
    id: "draft-text",
    name: "draft.txt",
    type: "document",
    mimeType: "text/plain",
    path: "draft.txt",
    size: 30,
    sourceModule: "llm-chat",
    createdAt: "",
    origins: [],
    importStatus: "complete",
  };
  lookup = async (id) => (id === asset.id ? asset : null);
  await fs.mkdir(path.join(root, "assets"), { recursive: true });
  await fs.writeFile(
    path.join(root, "assets/draft.txt"),
    "Saved attachment text",
    "utf8"
  );
  const options = {
    assetIds: [asset.id],
    virtualAttachments: [
      { id: "virtual", kind: "text", title: "Extra", text: "Extra context" },
    ],
  };
  const actual = await measureDraft({
    ...options,
    text: "{{char}} / {{user}} / {{modelName}}",
  });
  expect(actual).toEqual(
    await measureDraft({
      ...options,
      text: "Saved Agent / Saved persona / Saved model",
      enableMacroParsing: false,
    })
  );
  expect(actual.count).toBeGreaterThan(
    (await measureDraft({ text: "Saved Agent / Saved persona / Saved model" }))
      .count
  );
  await fs.writeFile(
    path.join(root, "assets/draft.txt"),
    "Saved attachment text with a new substantial addition from the asset owner.",
    "utf8"
  );
  expect((await measureDraft(options)).count).toBeGreaterThan(
    (
      await measureDraft({
        text: "Draft",
        virtualAttachments: options.virtualAttachments,
      })
    ).count
  );
  expect(await runtime.backend!.sessions.get("session")).toEqual(before);
  expect(JSON.stringify(actual)).not.toContain("fixture-secret-never-return");
});
it("supports a temporary model without an Agent and resolves core macros from the saved global persona", async () => {
  expect(
    await measureDraft({
      agent: undefined,
      sessionId: undefined,
      modelId: "temporary",
      profileId: "profile",
      text: "{{user}}",
    })
  ).toEqual(
    await measureDraft({
      agent: undefined,
      sessionId: undefined,
      modelId: "temporary",
      profileId: "profile",
      text: "Saved persona",
      enableMacroParsing: false,
    })
  );
});
it("uses persisted transcription text and propagates removed assets or unreadable derived files", async () => {
  const asset: Asset = {
    id: "transcribed-draft",
    type: "image",
    name: "photo.png",
    path: "images/unread.png",
    mimeType: "image/png",
    size: 100,
    sourceModule: "llm-chat",
    createdAt: "",
    origins: [],
    importStatus: "complete",
    metadata: {
      derived: {
        transcription: { path: "derived/draft.txt", updatedAt: "now" },
      },
    },
  };
  lookup = async () => asset;
  const filename = path.join(root, "assets/derived/draft.txt");
  await fs.mkdir(path.dirname(filename), { recursive: true });
  await fs.writeFile(filename, "Saved transcription content", "utf8");
  const measured = await measureDraft({ assetIds: [asset.id] });
  expect(measured.count).toBeGreaterThan((await measureDraft()).count);
  await fs.rm(filename);
  expect(
    await call("chat.measureInputTokens", {
      requestId: "missing-derived",
      text: "Draft",
      agent: { id: "agent" },
      assetIds: [asset.id],
    })
  ).toMatchObject({ ok: false, error: { code: "CONTEXT_DEPENDENCY_FAILED" } });
  lookup = async () => null;
  expect(
    await call("chat.measureInputTokens", {
      requestId: "missing-asset",
      text: "Draft",
      agent: { id: "agent" },
      assetIds: [asset.id],
    })
  ).toMatchObject({ ok: false, error: { code: "CONTEXT_DEPENDENCY_FAILED" } });
});
it("cancels blocked input asset lookup promptly, rejects duplicate identities, and releases independent measurements and shutdown", async () => {
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  lookup = async () => {
    started();
    await gate;
    return null;
  };
  try {
    const command = {
      requestId: "blocked-input",
      agent: { id: "agent" },
      text: "Draft",
      assetIds: ["blocked"],
    };
    const pending = call("chat.measureInputTokens", command);
    await waiting;
    expect(await call("chat.measureInputTokens", command)).toMatchObject({
      ok: false,
      error: { code: "TOKEN_MEASUREMENT_CONFLICT" },
    });
    expect(
      await call("chat.cancelTokenMeasurement", {
        requestId: command.requestId,
      })
    ).toMatchObject({ ok: true, result: true });
    expect(await pending).toMatchObject({
      ok: false,
      error: { code: "TOKEN_MEASUREMENT_CANCELLED" },
    });
    expect(await call("chat.measureInputTokens", command)).toMatchObject({
      ok: false,
      error: { code: "TOKEN_MEASUREMENT_CONFLICT" },
    });
    expect((await measureDraft()).count).toBeGreaterThan(0);
    const shutdownPending = call("chat.measureInputTokens", {
      ...command,
      requestId: "shutdown-input",
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    let closed = false;
    const closing = runtime.shutdown().then(() => {
      closed = true;
    });
    expect(await shutdownPending).toMatchObject({
      ok: false,
      error: { code: "RUNTIME_STOPPED" },
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(false);
    release();
    await closing;
  } finally {
    release();
  }
});
it("rejects client-supplied local paths and approval flags before measuring, and reports saved model changes", async () => {
  expect(
    await call("chat.measureInputTokens", {
      requestId: "forged-media",
      text: "",
      agent: { id: "agent" },
      path: "C:/private.png",
      approvalGranted: true,
    })
  ).toMatchObject({ ok: false, error: { code: "INVALID_ARGUMENTS" } });
  expect(
    await call("chat.measureInputTokens", {
      requestId: "missing-model",
      text: "Draft",
      agent: { id: "agent" },
      modelId: "provider/missing:model",
    })
  ).toMatchObject({ ok: false, error: { code: "CONTEXT_DEPENDENCY_FAILED" } });
});
async function tokenSession(
  extra: (value: SessionDocument) => void = () => {}
) {
  const before = (await runtime.backend!.sessions.get("session"))!;
  const value = { ...before.index, ...before.detail } as SessionDocument;
  value.nodes.user.childrenIds = ["answer"];
  value.nodes.answer = {
    id: "answer",
    parentId: "user",
    childrenIds: [],
    role: "assistant",
    content: textMessageParts("Saved answer"),
    status: "complete",
    metadata: {
      modelId: "model",
      profileId: "profile",
      contentTokens: 901,
      usage: { promptTokens: 50, completionTokens: 12, totalTokens: 62 },
    },
  };
  value.activeLeafId = "answer";
  extra(value);
  await runtime.backend!.sessions.save({
    operationId: crypto.randomUUID(),
    expectedRevision: before.index.repositoryRevision!,
    session: value,
  });
  return (await runtime.backend!.sessions.get("session"))!;
}
function updateTokens(revision: number, extra: object = {}) {
  return call("chat.updateTokenMetadata", {
    requestId: crypto.randomUUID(),
    sessionId: "session",
    expectedSessionRevision: revision,
    ...extra,
  });
}
it("persists missing historical counts and explicit node recalculation while preserving existing usage, text and history across restart", async () => {
  const before = await tokenSession((value) => {
    value.nodes.user.content = textMessageParts("{{char}} stays literal");
  });
  const expected = await measureDraft({
    text: getMessageText(before.detail.nodes.user),
    modelId: "model",
    profileId: "profile",
    enableMacroParsing: false,
  });
  const result = await updateTokens(before.index.repositoryRevision!);
  expect(result).toMatchObject({
    ok: true,
    result: { updatedNodeIds: ["user"] },
  });
  const filled = (await runtime.backend!.sessions.get("session"))!;
  expect(filled.detail.nodes.user.metadata?.contentTokens).toBe(expected.count);
  expect(filled.detail.nodes.answer).toEqual(before.detail.nodes.answer);
  expect(filled.detail.history).toEqual(before.detail.history);
  expect(filled.detail.activeLeafId).toBe("answer");
  const recalculated = await updateTokens(filled.index.repositoryRevision!, {
    nodeId: "answer",
  });
  expect(recalculated).toMatchObject({
    ok: true,
    result: { updatedNodeIds: ["answer"] },
  });
  const saved = (await runtime.backend!.sessions.get("session"))!;
  expect(saved.detail.nodes.answer.metadata?.contentTokens).toBe(
    (await measureDraft({ text: "Saved answer" })).count
  );
  expect(saved.detail.nodes.answer.metadata?.usage).toEqual(
    before.detail.nodes.answer.metadata?.usage
  );
  await runtime.shutdown();
  const { SessionRepository } = await import("./repository");
  const reopened = new SessionRepository(root);
  try {
    expect(await reopened.get("session")).toEqual(saved);
  } finally {
    await reopened.close();
  }
});
it("counts attachment-only nodes from current asset contents and retains valid siblings when an old asset is missing", async () => {
  const asset: Asset = {
    id: "latest",
    name: "latest.txt",
    type: "document",
    mimeType: "text/plain",
    path: "latest.txt",
    size: 30,
    sourceModule: "llm-chat",
    createdAt: "",
    origins: [],
  };
  lookup = async (id) => (id === asset.id ? asset : null);
  await fs.mkdir(path.join(root, "assets"), { recursive: true });
  await fs.writeFile(
    path.join(root, "assets/latest.txt"),
    "Authoritative text from the asset library owner."
  );
  const before = await tokenSession((value) => {
    value.nodes.user.content = [];
    value.nodes.user.attachments = [{ ...asset, path: "stale-path.txt" }];
    value.nodes.answer.metadata = { modelId: "model", profileId: "profile" };
    value.nodes.answer.attachments = [{ ...asset, id: "removed" }];
  });
  const expected = await measureDraft({ text: "", assetIds: [asset.id] });
  expect(await updateTokens(before.index.repositoryRevision!)).toMatchObject({
    ok: true,
    result: { updatedNodeIds: ["user"] },
  });
  const saved = (await runtime.backend!.sessions.get("session"))!;
  expect(saved.detail.nodes.user.metadata?.contentTokens).toBe(expected.count);
  expect(saved.detail.nodes.answer.metadata?.contentTokens).toBeUndefined();
  expect(
    await updateTokens(saved.index.repositoryRevision!, { nodeId: "answer" })
  ).toMatchObject({ ok: false, error: { code: "CONTEXT_DEPENDENCY_FAILED" } });
  expect(await runtime.backend!.sessions.get("session")).toEqual(saved);
});
it("rejects stale metadata writes after a concurrent edit and leaves that edit authoritative", async () => {
  const asset: Asset = {
    id: "wait",
    name: "wait.txt",
    type: "document",
    mimeType: "text/plain",
    path: "wait.txt",
    size: 1,
    sourceModule: "llm-chat",
    createdAt: "",
    origins: [],
  };
  const before = await tokenSession((value) => {
    value.nodes.user.attachments = [asset];
  });
  let entered!: () => void, release!: (value: Asset | null) => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  lookup = () => {
    entered();
    return new Promise((resolve) => {
      release = resolve;
    });
  };
  const pending = updateTokens(before.index.repositoryRevision!, {
    nodeId: "user",
  });
  await started;
  const edited = { ...before.index, ...before.detail } as SessionDocument;
  edited.nodes.user.content = textMessageParts("Newer saved edit");
  await runtime.backend!.sessions.save({
    operationId: crypto.randomUUID(),
    expectedRevision: before.index.repositoryRevision!,
    session: edited,
  });
  // Missing-asset rejection happens first unless the original calculation can finish.
  await fs.mkdir(path.join(root, "assets"), { recursive: true });
  await fs.writeFile(path.join(root, "assets/wait.txt"), "x");
  release(asset);
  expect(await pending).toMatchObject({
    ok: false,
    error: { code: "SESSION_REVISION_CONFLICT" },
  });
  const saved = (await runtime.backend!.sessions.get("session"))!;
  expect(getMessageText(saved.detail.nodes.user)).toBe("Newer saved edit");
  expect(saved.detail.nodes.user.metadata?.contentTokens).toBeUndefined();
  expect(
    await updateTokens(before.index.repositoryRevision!, { nodeId: "user" })
  ).toMatchObject({ ok: false, error: { code: "SESSION_REVISION_CONFLICT" } });
});
it("cancels blocked metadata work without committing and accepts only saved identities and revision", async () => {
  const asset: Asset = {
    id: "blocked-count",
    name: "blocked.txt",
    type: "document",
    mimeType: "text/plain",
    path: "blocked.txt",
    size: 1,
    sourceModule: "llm-chat",
    createdAt: "",
    origins: [],
  };
  const before = await tokenSession((value) => {
    value.nodes.user.attachments = [asset];
  });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  lookup = async () => {
    entered();
    await gate;
    return null;
  };
  try {
    const pending = updateTokens(before.index.repositoryRevision!, {
      requestId: "cancel-metadata",
      nodeId: "user",
    });
    await started;
    expect(
      await call("chat.cancelTokenMeasurement", {
        requestId: "cancel-metadata",
      })
    ).toMatchObject({ ok: true, result: true });
    expect(await pending).toMatchObject({
      ok: false,
      error: { code: "TOKEN_MEASUREMENT_CANCELLED" },
    });
    expect(await runtime.backend!.sessions.get("session")).toEqual(before);
    expect(
      await updateTokens(before.index.repositoryRevision!, {
        nodeId: "missing",
      })
    ).toMatchObject({ ok: false, error: { code: "NODE_NOT_FOUND" } });
    expect(
      await updateTokens(before.index.repositoryRevision!, {
        nodeId: "constructor",
      })
    ).toMatchObject({ ok: false, error: { code: "NODE_NOT_FOUND" } });
    expect(
      await updateTokens(before.index.repositoryRevision!, {
        nodeId: "user",
        counts: { user: 1 },
        approvalGranted: true,
      })
    ).toMatchObject({ ok: false, error: { code: "INVALID_ARGUMENTS" } });
  } finally {
    release();
  }
});
it("applies public pipeline settings to subsequent previews, including saved order and explicit optional-processor selection", async () => {
  const read = await call("chat.readPipelineSettings", null);
  expect(read.ok).toBe(true);
  const initial =
    read.result as import("../../shared/runtime/chat-pipeline-settings").ChatPipelineSettingsSnapshot;
  const save = async (
    settings: typeof initial.settings,
    expectedRevision: string
  ) => {
    const result = await call("chat.savePipelineSettings", {
      operationId: crypto.randomUUID(),
      expectedRevision,
      settings,
    });
    expect(result.ok).toBe(true);
    return (result.result as { revision: string }).revision;
  };
  const selected = {
    ...initial.settings,
    enabledProcessorIds: [
      "primary:session-loader",
      "primary:injection-assembler",
      "async-task-processor",
      "primary:token-limiter",
    ],
  };
  const first = await save(selected, initial.revision);
  expect((await preview()).finalMessages?.map((m) => m.content)).toEqual([
    "Saved Agent greets Saved persona",
    "Saved history",
  ]);
  const ordered = {
    ...selected,
    orderedProcessorIds: [
      "primary:injection-assembler",
      ...selected.orderedProcessorIds.filter(
        (id) => id !== "primary:injection-assembler"
      ),
    ],
  };
  const second = await save(ordered, first);
  expect((await preview()).finalMessages?.map((m) => m.content)).toEqual([
    "Saved history",
  ]);
  await save(
    {
      ...ordered,
      enabledProcessorIds: ["async-task-processor", "primary:token-limiter"],
    },
    second
  );
  expect((await preview()).finalMessages).toEqual([]);
  expect(
    await call("chat.savePipelineSettings", {
      operationId: crypto.randomUUID(),
      expectedRevision: initial.revision,
      settings: initial.settings,
    })
  ).toMatchObject({ ok: false, error: { code: "PIPELINE_SETTINGS_CONFLICT" } });
  expect(
    await call("chat.readPipelineSettings", { processors: [] })
  ).toMatchObject({ ok: false, error: { code: "PIPELINE_SETTINGS_INVALID" } });
});

it("uses the same plugin catalogue and executable extension for preview and production scopes", async () => {
  await runtime.backend!.initialize();
  await runtime.backend!.pluginRuntime.contextReady();
  const seen: string[] = [];
  const settingsSpy = vi
    .spyOn(runtime.backend!.pluginRuntime, "chatSettingsCatalogue")
    .mockReturnValue([
      {
        pluginId: "plugin-settings",
        sections: [
          {
            title: "Settings",
            items: [
              {
                id: "enabled",
                label: "Enabled",
                component: "ElSwitch",
                modelPath: "enabled",
                defaultValue: true,
              },
            ],
          },
        ],
      },
    ]);
  const spy = vi
    .spyOn(runtime.backend!.pluginRuntime, "contextProcessors")
    .mockImplementation(() => [
      {
        id: "plugin:shared",
        name: "Shared plugin",
        description: "Shared pipeline extension",
        priority: 700,
        defaultEnabled: true,
        async execute(context) {
          context.signal?.throwIfAborted();
          expect(context.settings.plugins?.["plugin-settings"]?.enabled).toBe(
            true
          );
          seen.push(context.agentConfig.id);
          for (const message of context.messages)
            if (typeof message.content === "string")
              message.content += " / plugin-applied";
        },
      },
    ]);
  try {
    const directory = await call("chat.readPipelineSettings", null);
    expect(JSON.stringify(directory)).toContain("plugin:shared");
    expect(JSON.stringify((await preview()).finalMessages)).toContain(
      "plugin-applied"
    );
    const scope = await runtime.chatPipelines!.createScope({
      agent: { id: "agent" },
    });
    try {
      const context = await executionContext(scope);
      await scope.execute(context);
      expect(JSON.stringify(context.messages)).toContain("plugin-applied");
    } finally {
      await scope.dispose();
    }
    expect(seen).toEqual(["agent", "agent"]);
    await put("llm-chat/chat-settings.json", {
      plugins: { "plugin-settings": false },
    });
    const invalid = await call("chat.previewContext", command());
    expect(invalid).toMatchObject({
      ok: false,
      error: {
        code: "CONTEXT_DEPENDENCY_FAILED",
        message: expect.stringContaining("重新保存聊天设置"),
      },
    });
  } finally {
    spy.mockRestore();
    settingsSpy.mockRestore();
  }
});

it("hydrates a cold migrated tool result through the production preview pipeline without mutating saved messages", async () => {
  await runtime.shutdown();
  await put("tool-calling/async-tasks.json", {
    version: "1.0.0",
    tasks: {
      task_saved: {
        taskId: "task_saved",
        requestId: "legacy-request",
        toolId: "old-tool",
        methodName: "run",
        toolName: "Old tool",
        args: {},
        createdAt: 1,
        completedAt: 2,
        status: "completed",
        cancellable: true,
        result: "Migrated context result",
      },
    },
  });
  runtime = createRuntime();
  const saved = (await runtime.backend!.sessions.get("session"))!;
  saved.detail.nodes.user.role = "tool";
  saved.detail.nodes.user.content = textMessageParts(
    JSON.stringify({
      type: "async_task",
      taskId: "task_saved",
    })
  );
  await runtime.backend!.sessions.save({
    operationId: crypto.randomUUID(),
    expectedRevision: saved.index.repositoryRevision!,
    session: { ...saved.index, ...saved.detail },
  });
  const config = await call("chat.readPipelineSettings", null);
  const snapshot =
    config.result as import("../../shared/runtime/chat-pipeline-settings").ChatPipelineSettingsSnapshot;
  const settings = {
    ...snapshot.settings,
    enabledProcessorIds: [
      ...new Set([
        ...snapshot.settings.enabledProcessorIds,
        "async-task-processor",
      ]),
    ],
  };
  expect(
    await call("chat.savePipelineSettings", {
      operationId: crypto.randomUUID(),
      expectedRevision: snapshot.revision,
      settings,
    })
  ).toMatchObject({ ok: true });
  const result = await preview();
  expect(JSON.stringify(result.finalMessages)).toContain(
    "Migrated context result"
  );
  expect(
    getMessageText(
      (await runtime.backend!.sessions.get("session"))!.detail.nodes.user
    )
  ).toContain("task_saved");
  expect((await runtime.backend!.tools.history({})).tasks).toContainEqual(
    expect.objectContaining({ id: "task_saved", status: "completed" })
  );
});

const exportClient = () =>
  createBackendToolsClient({
    call: async (method, payload) => {
      const response = await call(method, payload);
      if (!response.ok)
        throw Object.assign(Error(response.error?.message), response.error);
      return response.result as never;
    },
  });
const exportCommand = async (
  options: BranchPreviewCommand["options"]
): Promise<BranchPreviewCommand> => ({
  requestId: crypto.randomUUID(),
  session: {
    id: "session",
    expectedRevision: (await runtime.backend!.sessions.get("session"))!.index
      .repositoryRevision!,
  },
  nodeId: "user",
  format: "json",
  options,
  exportedAt: "2026-11-11T00:00:00Z",
  timezone: "Asia/Shanghai",
  presetAgent: {
    id: "agent",
    expectedRevision: (await runtime.backend!.agents.get("agent"))!
      .repositoryRevision!,
  },
  contextAgent: {
    id: "agent",
    expectedRevision: (await runtime.backend!.agents.get("agent"))!
      .repositoryRevision!,
  },
});
const exportPreview = (input: BranchPreviewCommand) =>
  exportClient().query<BranchPreviewResult>(
    BRANCH_EXPORT_TOOL,
    "preview",
    input as unknown as ToolArguments
  );
// Protects production context/attachment ownership and frozen dynamic payloads, using saved repositories and real context services.
it("freezes real branch Payload at preview, reads saved presets, and saves byte-identical output without rerunning dynamic context", async () => {
  const input = await exportCommand({
      includePreset: true,
      useContextPipeline: true,
    }),
    shown = await exportPreview(input);
  expect(JSON.parse(shown.content)).toMatchObject({
    exportType: "real_payload",
    messages: [
      { content: "Saved Agent greets Saved persona" },
      { content: "Saved history" },
    ],
  });
  const direct = await exportPreview({
    ...input,
    requestId: crypto.randomUUID(),
    options: { includePreset: true },
  });
  expect(JSON.parse(direct.content).messages[0].content).toEqual(
    textMessageParts("{{char}} greets {{user}}")
  );
  const contextSpy = vi
    .spyOn(runtime.chatContexts!, "preview")
    .mockRejectedValue(new Error("Context must remain frozen during save"));
  const destination = path.join(
    path.dirname(root),
    path.basename(root) + "-branch.json"
  );
  try {
    const task = await exportClient().submit({
      operationId: crypto.randomUUID(),
      toolId: BRANCH_EXPORT_TOOL,
      method: "save",
      args: {
        previewId: shown.previewId,
        expectedDigest: shown.digest,
        destination,
      },
    });
    expect((await exportClient().waitForTask(task.id)).status).toBe(
      "completed"
    );
    expect(await fs.readFile(destination, "utf8")).toBe(shown.content);
    expect(contextSpy).not.toHaveBeenCalled();
    expect(shown.content).not.toContain("fixture-secret-never-return");
    const agent = await runtime.backend!.agents.get("agent");
    await runtime.backend!.agents.save({
      operationId: crypto.randomUUID(),
      expectedRevision: agent!.repositoryRevision!,
      agent: { ...agent!, name: "Updated Agent" },
    });
    const stale = await exportClient().submit({
      operationId: crypto.randomUUID(),
      toolId: BRANCH_EXPORT_TOOL,
      method: "save",
      args: {
        previewId: direct.previewId,
        expectedDigest: direct.digest,
        destination,
      },
    });
    expect((await exportClient().waitForTask(stale.id)).status).toBe(
      "completed"
    );
    expect(await fs.readFile(destination, "utf8")).toBe(direct.content);
  } finally {
    contextSpy.mockRestore();
    await fs.rm(destination, { force: true });
  }
});
it("reads branch attachments from saved assets, releases canceled previews only after physical reads finish, and reports missing material", async () => {
  await fs.mkdir(path.join(root, "assets"), { recursive: true });
  await fs.writeFile(
    path.join(root, "assets/material.txt"),
    "Saved attachment body"
  );
  lookup = async (id) =>
    id === "material"
      ? {
          id,
          name: "material.txt",
          path: "material.txt",
          type: "document",
          mimeType: "text/plain",
          size: 21,
          createdAt: "",
          sourceModule: "test",
          origins: [],
        }
      : null;
  const saved = (await runtime.backend!.sessions.get("session"))!;
  const doc = session();
  doc.nodes.user.content = textMessageParts("Body【file::material】");
  doc.nodes.user.attachments = [
    {
      id: "material",
      name: "public-name.txt",
      path: "../../private.txt",
      type: "document",
      mimeType: "text/plain",
    } as Asset,
  ];
  await runtime.backend!.sessions.save({
    operationId: crypto.randomUUID(),
    expectedRevision: saved.index.repositoryRevision!,
    session: doc,
  });
  const input = {
    ...(await exportCommand({ includeAttachments: true })),
    format: "markdown" as const,
  };
  const shown = await exportPreview(input);
  expect(shown.content).toContain("Saved attachment body");
  expect(shown.content).not.toContain("【file::material】");
  expect(shown.content).toContain("public-name.txt");
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r)),
    entered = vi.fn();
  const read = lookup;
  lookup = async (id) => {
    entered();
    await gate;
    return read(id);
  };
  const canceledInput = { ...input, requestId: crypto.randomUUID() };
  const pending = exportPreview(canceledInput);
  const rejected = expect(pending).rejects.toMatchObject({
    code: "BRANCH_EXPORT_CANCELED",
  });
  let settled = false;
  void pending.then(
    () => (settled = true),
    () => (settled = true)
  );
  try {
    await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
    await exportClient().query(BRANCH_EXPORT_TOOL, "release", {
      requestId: canceledInput.requestId,
    });
    await new Promise<void>((r) => setImmediate(r));
    expect(settled).toBe(false);
  } finally {
    release();
  }
  await rejected;
  lookup = async () => null;
  await expect(
    exportPreview({ ...input, requestId: crypto.randomUUID() })
  ).rejects.toMatchObject({ code: "ASSET_NOT_FOUND" });
});

it("previews an unsaved greeting and pending input without adding history", async () => {
  const draft = session();
  draft.id = "new-draft";
  draft.nodes.user.role = "assistant";
  draft.nodes.user.content = textMessageParts("Hello from the greeting");
  draft.nodes.user.metadata = { isGreeting: true, greetingLive: true };
  const response = await preview({
    sessionId: draft.id,
    draft,
    pendingInput: { text: "Unsaved question" },
  });
  const text = JSON.stringify(response.finalMessages);
  expect(text).toContain("Hello from the greeting");
  expect(text).toContain("Unsaved question");
  expect(await runtime.backend!.sessions.get(draft.id)).toBeNull();
  const rootOnly = {
    ...draft,
    nodes: { root: { ...draft.nodes.root, childrenIds: [] } },
    activeLeafId: "root",
  };
  expect(
    (
      await preview({
        sessionId: draft.id,
        targetNodeId: "root",
        draft: rootOnly,
        purpose: "statistics",
      })
    ).statistics.totalCharCount
  ).toBeGreaterThan(0);
  expect(await runtime.backend!.sessions.get(draft.id)).toBeNull();
});

it("keeps the visual guideline and history stable when the window palette changes", async () => {
  const agent = (await runtime.backend!.agents.get("agent"))!;
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: agent.repositoryRevision!,
    agent: {
      ...agent,
      presetMessages: [
        {
          id: "theme",
          parentId: null,
          childrenIds: [],
          status: "complete",
          role: "system",
          content: textMessageParts("{{visual_guideline}}"),
          isEnabled: true,
        },
      ],
    },
  });
  const themeVariables = {
    "--primary-color": "#123456",
    "--bg-color": "#fafafa",
  };
  const result = await preview({ purpose: "statistics", themeVariables });
  expect(result.statistics.totalTokenCount).toBeGreaterThan(0);
  const [full, other] = await Promise.all([
    preview({ themeVariables }),
    preview({ themeVariables: { "--primary-color": "#abcdef" } }),
  ]);
  const bodies = (data: ContextPreviewData) =>
    data.finalMessages.map(({ role, content }) => ({ role, content }));
  const stable = bodies(full).slice(0, -1);
  expect(stable).toEqual([
    { role: "system", content: expect.stringContaining("Saved Agent") },
    { role: "user", content: "Saved history" },
  ]);
  expect(bodies(other).slice(0, -1)).toEqual(stable);
  expect(bodies(await preview())).toEqual(stable);
  expect(bodies(result)).toEqual(bodies(full));
  expect(bodies(full).slice(-1)).toEqual([
    { role: "user", content: expect.stringContaining("#123456") },
  ]);
  expect(bodies(other).slice(-1)[0].content).toContain("#abcdef");
  const draft = session();
  draft.id = "continued-draft";
  draft.nodes.user.role = "assistant";
  draft.nodes.user.metadata = {
    isContinuation: true,
    continuationPrefix: "Saved history",
  };
  const continued = await preview({
    sessionId: draft.id,
    draft,
    themeVariables,
  });
  expect(bodies(continued).slice(-2)).toEqual([
    { role: "user", content: expect.stringContaining("#123456") },
    { role: "assistant", content: "Saved history" },
  ]);
  const measured = await call("chat.measureInputTokens", {
    requestId: crypto.randomUUID(),
    text: "{{cssvar::primary-color}}",
    themeVariables,
    profileId: "profile",
    modelId: "model",
    enableMacroParsing: true,
  });
  expect(measured).toMatchObject({
    ok: true,
    result: { count: expect.any(Number) },
  });
});

it("respects explicit visual theme placement and custom guideline macros", async () => {
  const agents = runtime.backend!.agents;
  const agent = (await agents.get("agent"))!;
  const [preset, history] = agent.presetMessages!;
  const guide = {
    ...preset,
    content: textMessageParts("{{visual_guideline}}"),
  };
  const themeVariables = { "--primary-color": "#123456" };
  const saved = await agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: agent.repositoryRevision!,
    agent: {
      ...agent,
      presetMessages: [
        guide,
        history,
        {
          ...preset,
          id: "palette",
          role: "user",
          content: textMessageParts("Palette: {{visual_theme}}"),
        },
      ],
    },
  });
  const explicit = await preview({ themeVariables });
  const body = explicit.finalMessages.map((m) => m.content).join("\n");
  expect(body.match(/#123456/g)).toHaveLength(1);
  expect(body).toMatch(/Saved history[\s\S]*Palette: .*#123456/);
  await agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: saved.revision,
    agent: {
      ...agent,
      visualGuideline: "Custom: {{cssvar::primary-color}}",
      presetMessages: [guide, history],
    },
  });
  expect(
    (await preview({ themeVariables })).finalMessages.map((m) => m.content)
  ).toEqual(["Custom: #123456", "Saved history"]);
});

it("counts native tool declarations in full and lightweight previews and preserves edited instructions", async () => {
  const owner = runtime.backend!;
  await owner.registry.register({
    id: "tool-preview-fixture",
    name: "Tool preview fixture",
    description: "Original module instructions",
    methods: [
      {
        metadata: {
          name: "read",
          agentCallable: true,
          returnType: "string",
          description: "Original read instructions",
          parameters: [
            { name: "path", type: "string", required: true },
            { name: "tags", type: "string[]", required: false },
            { name: "limit", type: "number", required: false, defaultValue: 0 },
          ],
        },
        invoke: () => "fixture",
      },
      {
        metadata: {
          name: "write",
          agentCallable: true,
          returnType: "string",
          description: "Write a file with the provided content",
          parameters: [
            { name: "path", type: "string", required: true },
            { name: "content", type: "string", required: true },
          ],
        },
        invoke: () => "written",
      },
    ],
  });
  const config = await runtime.configuration!.load();
  await runtime.configuration!.save(
    config.profiles.map((profile) => ({
      ...profile,
      models: profile.models.map((model) => ({
        ...model,
        capabilities: { toolUse: true },
      })),
    })),
    config.revision
  );
  const saved = (await owner.agents.get("agent"))!;
  const saveAgent = async (toolCallConfig: typeof saved.toolCallConfig) => {
    const current = (await owner.agents.get("agent"))!;
    await owner.agents.save({
      operationId: crypto.randomUUID(),
      expectedRevision: current.repositoryRevision!,
      agent: { ...current, toolCallConfig },
    });
  };
  const nativeConfig = {
    ...saved.toolCallConfig!,
    enabled: true,
    formatMode: "native" as const,
    defaultToolEnabled: false,
    toolToggles: { "tool-preview-fixture": true },
    overrides: {
      "tool-preview-fixture": {
        enabled: true,
        description: "Edited module instructions",
      },
      "tool-preview-fixture:read": {
        enabled: true,
        description: "Edited read instructions",
        example: 'read({"path":"example.txt"})',
      },
    },
  };
  await saveAgent(nativeConfig);
  const full = await preview();
  const light = await preview({ purpose: "statistics" });
  const environments = full.finalMessages.filter((message) =>
    String(message.content).includes('<context_provider id="aio-file-operator">')
  );
  expect(environments).toHaveLength(1);
  expect(environments[0].role).toBe("system");
  expect(full.finalMessages.indexOf(environments[0])).toBeLessThan(
    full.finalMessages.findIndex((message) => message.content === "Saved history")
  );
  expect(light.statistics).toEqual(full.statistics);
  expect(full.sessionDetail?.nodes.user).toBeDefined();
  expect(light.sessionDetail).toBeUndefined();
  expect(full.nativeToolDeclarations).toHaveLength(2);
  expect(light.nativeToolDetails).toBeUndefined();
  expect(full.nativeToolDetails).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        toolId: "tool-preview-fixture",
        toolName: "Tool preview fixture",
        methodName: "read",
      }),
      expect.objectContaining({
        toolId: "tool-preview-fixture",
        toolName: "Tool preview fixture",
        methodName: "write",
      }),
    ])
  );
  expect(full.nativeToolDetails?.map((item) => item.name)).toEqual(
    full.nativeToolDeclarations!.map((item) => item.function.name)
  );
  expect(
    full.nativeToolDetails!.every(
      (item) => Number.isInteger(item.tokenCount) && item.tokenCount > 0
    )
  ).toBe(true);
  expect(
    full.nativeToolDetails!.reduce((sum, item) => sum + item.tokenCount, 0)
  ).toBe(full.statistics.nativeToolTokenCount);
  expect(
    full.nativeToolDetails!.reduce((sum, item) => sum + item.charCount, 0)
  ).toBe(full.statistics.nativeToolCharCount);
  const description = full.nativeToolDeclarations![0].function.description!;
  expect(
    full.nativeToolDeclarations!.filter((item) =>
      item.function.description?.includes("Edited module instructions")
    )
  ).toHaveLength(1);
  expect(full.nativeToolDeclarations![0].function.parameters).toMatchObject({
    properties: {
      tags: { type: "array", items: { type: "string" } },
      limit: { type: "number", default: 0 },
    },
    required: ["path"],
  });
  expect(description).toContain("Edited read instructions");
  expect(description).toContain('read({"path":"example.txt"})');
  const nativeTokens = full.statistics.nativeToolTokenCount!;
  expect(nativeTokens).toBeGreaterThan(0);
  expect(light.statistics.inputBreakdown?.tools).toBeGreaterThanOrEqual(
    nativeTokens
  );
  expect(full.statistics.nativeToolCharCount).toBe(
    JSON.stringify(full.nativeToolDeclarations).length
  );
  await saveAgent({
    ...nativeConfig,
    methodToggles: {
      "tool-preview-fixture_read": false,
      "tool-preview-fixture_write": false,
    },
  });
  const empty = await preview();
  expect(empty.nativeToolDeclarations).toEqual([]);
  expect(full.finalMessages).toEqual(empty.finalMessages);
  expect(full.statistics.totalTokenCount).toBe(
    empty.statistics.totalTokenCount! + nativeTokens
  );
  expect(full.statistics.totalCharCount).toBe(
    empty.statistics.totalCharCount + full.statistics.nativeToolCharCount!
  );
  await saveAgent({
    ...nativeConfig,
    formatMode: "text",
  });
  const text = await preview();
  expect(text.statistics.nativeToolTokenCount).toBeUndefined();
  expect(
    text.finalMessages.some((message) =>
      JSON.stringify(message.content).includes("Edited read instructions")
    )
  ).toBe(true);
  expect(text.statistics.totalTokenCount).toBeGreaterThan(
    empty.statistics.totalTokenCount!
  );
});

it("delivers text tools once by default and honors the active preset and delivery mode", async () => {
  const { agents, registry } = runtime.backend!;
  await registry.register({
    id: "guide",
    name: "Guide",
    methods: [
      {
        metadata: {
          name: "read",
          agentCallable: true,
          returnType: "string",
          parameters: [],
        },
        invoke: () => "chapter",
      },
    ],
  });
  const presets = (await agents.get("agent"))!.presetMessages!;
  const check = async (
    patch: Partial<typeof DEFAULT_TOOL_CALL_CONFIG>,
    text = "Use guide.read"
  ) => {
    const agent = (await agents.get("agent"))!;
    agent.presetMessages = text
      ? [
          { ...presets[0], content: textMessageParts(text) },
          ...presets.slice(1),
        ]
      : [];
    agent.toolCallConfig = {
      ...structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      enabled: true,
      toolToggles: { guide: true },
      ...patch,
    };
    await agents.save({
      operationId: crypto.randomUUID(),
      expectedRevision: agent.repositoryRevision!,
      agent,
    });
    return preview();
  };
  const body = (result: ContextPreviewData) =>
    JSON.stringify(result.finalMessages.map((message) => message.content));
  const auto = { formatMode: "auto" as const };
  const guide = "tool_name:「始」guide「末」";
  const legacy = { ...auto, autoInjectIfMacroMissing: false };
  for (const result of [await check({}, ""), await check(legacy)]) {
    expect(body(result).match(/tool_name:「始」guide「末」/g)).toHaveLength(1);
    expect(body(result).indexOf(guide)).toBeLessThan(
      body(result).indexOf("Saved history")
    );
  }
  const withHistory = { branchHistory: true };
  const placed = body(await check(withHistory, "BEGIN {{tool_prompt}} END"));
  expect(placed.match(/tool_name:「始」guide「末」/g)).toHaveLength(1);
  expect(placed).toMatch(/BEGIN .*guide.*search_sessions.*read_session.*END/);
  expect(placed.match(/## 工具调用格式/g)).toHaveLength(1);
  const scoped = body(await check(withHistory, "{{tools::guide}}"));
  expect(scoped).toContain(guide);
  expect(scoped).not.toContain("search_sessions");
  const runtimeOnly = body(await check(withHistory, "{{tools::chat-runtime}}"));
  expect(runtimeOnly).toContain("search_sessions");
  expect(runtimeOnly).not.toContain(guide);
  const example =
    "<<<[TOOL_REQUEST]>>>\n" +
    guide +
    "\ncommand:「始」read「末」\n<<<[END_TOOL_REQUEST]>>>";
  expect(body(await check({}, example))).not.toContain(
    "<<<[TOOL_DEFINITION]>>>"
  );
  expect(body(await check({ toolToggles: {} }))).not.toContain(
    "<<<[TOOL_REQUEST]>>>"
  );
  expect(
    body(await check({ enabled: false }, "{{tools::guide}}"))
  ).not.toContain(guide);
  const config = await runtime.configuration!.load();
  config.profiles[0].models[0].capabilities = { toolUse: true };
  await runtime.configuration!.save(config.profiles, config.revision);
  const native = await check(auto);
  expect(native.statistics.nativeToolTokenCount).toBeGreaterThan(0);
  expect(body(native)).not.toContain(guide);
});

it("reports unavailable tool references in active presets", async () => {
  const { registry, agents } = runtime.backend!;
  const method = (name: string, bridgeNative?: null) => ({
    metadata: {
      name,
      parameters: [],
      agentCallable: true,
      returnType: "string",
      ...(bridgeNative === null ? { bridgeNative } : {}),
    },
    invoke: () => "fixture",
  });
  await registry.register({
    id: "vcp:DailyNote",
    name: "DailyNote",
    methods: [method("create"), method("update")],
  });
  await registry.register({
    id: "vcp:LightMemo",
    name: "LightMemo",
    methods: [method("SearchRAG", null)],
  });
  const llm = runtime.configuration!;
  const config = await llm.load();
  await llm.save(
    config.profiles.map((profile) => ({
      ...profile,
      models: profile.models.map((model) => ({
        ...model,
        capabilities: { toolUse: true },
      })),
    })),
    config.revision
  );
  const agent = (await agents.get("agent"))!;
  const [preset, history] = agent.presetMessages!;
  const toolConfig = {
    ...agent.toolCallConfig!,
    enabled: true,
    defaultToolEnabled: false,
    toolToggles: { "vcp:DailyNote": true, "vcp:LightMemo": true },
    methodToggles: { "vcp:DailyNote_update": false },
  };
  const presets = [
    {
      ...preset,
      name: "日记预设",
      content: textMessageParts(
        "使用 vcp:DailyNote.create 或 vcp:DailyNote.update，并用 vcp:LightMemo.SearchRAG 查找。"
      ),
    },
    {
      ...preset,
      id: "inactive-preset",
      content: textMessageParts("使用 vcp:DailyNote.update。"),
      isEnabled: false,
    },
    history,
  ];
  const save = async (formatMode: "native" | "text") => {
    const saved = (await agents.get("agent"))!;
    await agents.save({
      operationId: crypto.randomUUID(),
      expectedRevision: saved.repositoryRevision!,
      agent: {
        ...saved,
        presetMessages: presets,
        toolCallConfig: { ...toolConfig, formatMode },
      },
    });
  };
  await save("native");
  const native = await preview();
  expect(native.presetToolWarnings).toEqual([
    expect.objectContaining({
      id: preset.id,
      reference: "vcp:DailyNote.update",
      reason: "access",
    }),
    expect.objectContaining({
      id: preset.id,
      reference: "vcp:LightMemo.SearchRAG",
      reason: "schema",
    }),
  ]);
  expect((await preview({ purpose: "statistics" })).statistics).toEqual(
    native.statistics
  );

  await save("text");
  const text = await preview();
  expect(text.presetToolWarnings?.map(({ reference }) => reference)).toEqual([
    "vcp:DailyNote.update",
  ]);

  presets[0].content = textMessageParts(
    "使用 vcp:DailyNote.create。{{tools::vcp:LightMemo}}"
  );
  await save("text");
  const withoutDefinitions = await preview();
  expect(withoutDefinitions.presetToolWarnings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        reference: "vcp:DailyNote.create",
        reason: "prompt",
      }),
    ])
  );
});

it("shares a user turn across Recall and VCP for tool recovery, branches and interjections", async () => {
  const backend = runtime.backend!;
  const agent = (await backend.agents.get("agent"))!;
  let reads = 0;
  serveRecallEntry(() => `思绪 ${++reads}`);
  const memory = createVcpMemoryAnchor();
  const environment = createVcpEnvironmentAnchor();
  await backend.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: agent.repositoryRevision!,
    agent: {
      ...agent,
      recallConfig: {
        enabled: true,
        autoInjectPosition: "context_head",
        bindings: [
          {
            recallId: "allowed",
            recallName: "Saved library",
            enabled: true,
            when: "static",
            whenParams: ["all"],
          },
        ],
      },
      moduleConfig: {
        "vcp-connector": {
          memory: { enabled: true, directiveText: "《《测试日记本》》" },
          environment: { enabled: true, template: "{{VCPWeatherInfo}}" },
        },
      },
      presetSources: ["vcp-connector:memory", "vcp-connector:environment"],
      presetMessages: [...agent.presetMessages!, memory, environment],
    },
  });
  const bridgeInputs: unknown[][] = [];
  let calls = 0;
  let result: unknown;
  const original = backend.call.bind(backend);
  vi.spyOn(backend, "call").mockImplementation(async (method, payload) => {
    if (
      method === "tools.submit" &&
      (payload as { method: string }).method === "ResolveContext"
    ) {
      const { messages, environment } = (
        payload as {
          args: import("../vcp/context-processor").VcpContextRequest;
        }
      ).args;
      bridgeInputs.push(messages.map((message) => message.content));
      messages[environment![0]].content = `天气 ${++calls}`;
      const memo = messages.find((m) =>
        String(m.content).includes("《《测试日记本》》")
      )!;
      memo.content = `记忆 ${calls}`;
      result = { messages, environmentResolved: true };
      return { id: "bridge" };
    }
    if ((payload as { taskId?: string })?.taskId === "bridge")
      return { snapshot: { status: "completed", result } };
    return original(method, payload);
  });
  const send = async (mode: "reply" | "resume" | "interject" = "reply") => {
    const scope = await runtime.chatPipelines!.createScope({
      agent: { id: "agent" },
    });
    try {
      const context = await executionContext(scope);
      const { nodes } = context.detail;
      const path = [nodes.root, nodes.user];
      if (mode !== "reply") {
        nodes.result = {
          id: "result",
          role: "tool",
          parentId: "reply",
          childrenIds: [],
          content: textMessageParts("工具结果"),
          status: "complete",
        };
        nodes.reply.childrenIds = ["result"];
        path.push(nodes.reply, nodes.result);
        if (mode === "interject") {
          nodes.interjection = {
            ...nodes.user,
            id: "interjection",
            parentId: "result",
            childrenIds: [],
            content: textMessageParts("换个话题"),
          };
          nodes.result.childrenIds = ["interjection"];
          path.push(nodes.interjection);
        }
      }
      context.detail.activeLeafId = path[path.length - 1].id;
      context.sharedData.set("pathToUserNode", path);
      context.sharedData.set("requestAssistantNodeId", mode);
      context.sharedData.set("requestBudget", {
        requiredHistoryIds: new Set<string>(),
      });
      await scope.execute(context);
      const shares = context.sharedData.get("inputBreakdown");
      expect(shares.memory).toBeGreaterThan(0);
      expect(shares.recall).toBeGreaterThan(0);
      expect(shares.environment).toBeGreaterThan(0);
      expect(
        (Object.values(shares) as number[]).reduce((sum, n) => sum + n, 0)
      ).toBe(context.sharedData.get("assembledInputUsage").tokens);
      return context.messages;
    } finally {
      await scope.dispose();
    }
  };
  const first = await send();
  expect(bridgeInputs[0]).toEqual([
    "Saved history",
    "{{VCPWeatherInfo}}",
    expect.stringContaining("《《测试日记本》》"),
  ]);
  expect(first.find((m) => m.sourceId === memory.id)?.content).toBe("记忆 1");
  expect(first.find((m) => m.sourceId === "preset")?.content).toContain(
    "思绪 1"
  );
  const saved = (await backend.sessions.get("session"))!;
  saved.detail.nodes.user.childrenIds = ["reply"];
  saved.detail.nodes.reply = {
    id: "reply",
    parentId: "user",
    childrenIds: [],
    role: "assistant",
    content: textMessageParts("完成"),
    status: "complete",
  };
  saved.detail.activeLeafId = "reply";
  await backend.sessions.save({
    operationId: crypto.randomUUID(),
    expectedRevision: saved.index.repositoryRevision!,
    session: { ...saved.index, ...saved.detail },
  });
  const inspected = await preview({
    targetNodeId: "reply",
    pendingInput: { text: "" },
  });
  expect(
    inspected.finalMessages.find((m) => m.sourceId === memory.id)?.content
  ).toBe("记忆 1");
  expect(
    inspected.finalMessages.find((m) => m.sourceId === environment.id)?.content
  ).toBe("天气 1");
  expect(JSON.stringify(inspected.finalMessages)).toContain("完成");
  expect(JSON.stringify((await preview()).finalMessages)).toContain("记忆 1");
  const analyzeDraft = async (text: string) =>
    (await preview({ pendingInput: { text } })).finalMessages.find(
      (m) => m.sourceId === memory.id
    )?.content;
  expect(await analyzeDraft("草稿")).toBe("记忆 2");
  expect(await analyzeDraft("草稿")).toBe("记忆 2");
  expect(await analyzeDraft("改写")).toBe("记忆 3");
  const resumed = await send("resume");
  expect(resumed.map((m) => m.content)).toEqual([
    ...first.map((m) => m.content),
    "完成",
    "工具结果",
  ]);
  const interjection = await send("interject");
  expect(interjection.find((m) => m.sourceId === memory.id)?.content).toBe(
    "记忆 4"
  );
  expect(interjection.find((m) => m.sourceId === "preset")?.content).toContain(
    "思绪 4"
  );
  expect((await send()).map((m) => m.content)).toEqual(
    first.map((m) => m.content)
  );
  const edited = (await backend.sessions.get("session"))!;
  edited.detail.nodes.user.content = textMessageParts("修改过的问题");
  await backend.sessions.save({
    operationId: crypto.randomUUID(),
    expectedRevision: edited.index.repositoryRevision!,
    session: { ...edited.index, ...edited.detail },
  });
  expect(
    JSON.stringify((await preview({ targetNodeId: "reply" })).finalMessages)
  ).toContain("记忆 5");
  const updated = await send();
  expect(updated.find((m) => m.sourceId === memory.id)?.content).toBe("记忆 6");
  expect(updated.find((m) => m.sourceId === "preset")?.content).toContain(
    "思绪 6"
  );
});

it("keeps VCP environment templates literal and separate from local macros in statistics", async () => {
  const agent = (await runtime.backend!.agents.get("agent"))!;
  const environment = createVcpEnvironmentAnchor();
  await fs.mkdir(path.join(root, "vcp-connector"), { recursive: true });
  await fs.writeFile(
    path.join(root, "vcp-connector/config.json"),
    JSON.stringify({ wsUrl: "wss://assets.test/proxy/vcpinfo/VCP_Key=old?x=1" })
  );
  const template = "{{Date}} {{agent}} {{VCPWeatherInfo}}";
  const images =
    "{{vcp_image_base}}/images/{{vcp_emoticons_dir}}/ {{vcp_emoticons}}";
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: agent.repositoryRevision!,
    agent: {
      ...agent,
      moduleConfig: {
        "vcp-connector": {
          environment: { enabled: true, template: `${template} ${images}` },
        },
      },
      presetSources: ["vcp-connector:environment"],
      presetMessages: [...agent.presetMessages!, environment],
    },
  });
  const statistics = await preview({ purpose: "statistics" });
  expect(statistics.statistics.isEstimated).toBe(true);
  expect(statistics.finalMessages.slice(-2).map((m) => m.sourceId)).toEqual([
    "user",
    environment.id,
  ]);
  expect(
    statistics.finalMessages.find((m) => m.sourceId === environment.id)
  ).toMatchObject({
    role: "system",
    content: `${template} https://assets.test/proxy/images/Saved Agent表情包/ {{Saved Agent表情包}}`,
  });
});

it("generates module memory after history, estimates statistics and defers VCP routes with tools disabled", async () => {
  const agent = (await runtime.backend!.agents.get("agent"))!;
  const memory = createVcpMemoryAnchor();
  const afterMemory = {
    ...createVcpMemoryAnchor(),
    type: "message",
    role: "system" as const,
    content: textMessageParts("Use the recalled memories to answer."),
    injectionStrategy: {
      type: "anchor" as const,
      anchorTarget: memory.type,
      anchorPosition: "after" as const,
    },
  };
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: agent.repositoryRevision!,
    agent: {
      ...agent,
      moduleConfig: {
        "vcp-connector": {
          memory: {
            enabled: true,
            directiveText: "《《{{agent}}工作日记本::RiverMemo::Time》》",
          },
        },
      },
      presetSources: ["vcp-connector:memory"],
      presetMessages: [...agent.presetMessages!, memory, afterMemory],
    },
  });
  const statistics = await preview({ purpose: "statistics" });
  expect(statistics.statistics.isEstimated).toBe(true);
  expect(statistics.statistics.inputBreakdown?.memory).toBeUndefined();
  expect(
    statistics.finalMessages?.[statistics.finalMessages.length - 2]
  ).toMatchObject({
    role: "user",
    content:
      "[系统通知]\n《《Saved Agent工作日记本::RiverMemo::Time》》\n[系统通知结束]",
  });
  expect(
    statistics.finalMessages[statistics.finalMessages.length - 1]
  ).toMatchObject({
    sourceId: afterMemory.id,
    content: "Use the recalled memories to answer.",
  });
  const configuration = await runtime.configuration!.load();
  await runtime.configuration!.save(
    configuration.profiles.map((profile) => ({
      ...profile,
      type: "vcp" as const,
      toolHandling: {
        callConsumer: "aio" as const,
        upstreamProtocol: "none" as const,
      },
    })),
    configuration.revision
  );
  const upstream = await preview();
  expect(
    upstream.finalMessages?.[upstream.finalMessages.length - 2]
  ).toMatchObject({
    role: "user",
    content:
      "[系统通知]\n《《Saved Agent工作日记本::RiverMemo::Time》》\n[系统通知结束]",
  });
  expect(upstream.statistics.isEstimated).toBe(true);
  const saved = (await runtime.backend!.agents.get("agent"))!;
  const saveMemory = async (anchor: typeof memory, enabled = true) => {
    const latest = (await runtime.backend!.agents.get("agent"))!;
    await runtime.backend!.agents.save({
      operationId: crypto.randomUUID(),
      expectedRevision: latest.repositoryRevision!,
      agent: {
        ...latest,
        moduleConfig: {
          "vcp-connector": {
            memory: {
              enabled,
              directiveText: "《《{{agent}}工作日记本::RiverMemo::Time》》",
            },
          },
        },
        presetMessages: saved.presetMessages!.map((message) =>
          message.id === memory.id ? anchor : message
        ),
      },
    });
  };
  const conditional = {
    ...memory,
    roleSwitchMatch: { enabled: true, patterns: ["^model$"] },
    content: textMessageParts(
      "[系统通知]\nBefore {{vcp_memory}} After\n[系统通知结束]"
    ),
  };
  await saveMemory(conditional);
  const resolved = await preview({ purpose: "statistics" });
  expect(
    resolved.finalMessages.find((m) => m.sourceId === memory.id)
  ).toMatchObject({
    role: "system",
    content: "Before 《《Saved Agent工作日记本::RiverMemo::Time》》 After",
  });
  const alternate = await preview({
    purpose: "statistics",
    pendingInput: {
      text: "Another question",
      temporaryModel: { profileId: "profile", modelId: "temporary" },
    },
  });
  expect(
    alternate.finalMessages.find((m) => m.sourceId === memory.id)
  ).toMatchObject({
    role: "user",
    content:
      "[系统通知]\nBefore 《《Saved Agent工作日记本::RiverMemo::Time》》 After\n[系统通知结束]",
  });
  await saveMemory({
    ...memory,
    role: "system",
    injectionStrategy: { type: "depth", depth: 0 },
  });
  const depth = await preview({ purpose: "statistics" });
  expect(depth.finalMessages[depth.finalMessages.length - 2]).toMatchObject({
    role: "system",
    content:
      "[系统通知]\n《《Saved Agent工作日记本::RiverMemo::Time》》\n[系统通知结束]",
  });
  expect(depth.finalMessages[depth.finalMessages.length - 1]?.sourceId).toBe(
    afterMemory.id
  );
  for (const [anchor, enabled] of [
    [{ ...memory, isEnabled: false }, true],
    [
      {
        ...memory,
        modelMatch: {
          enabled: true,
          mode: "any" as const,
          patterns: [],
          profilePatterns: ["unmatched-channel"],
        },
      },
      true,
    ],
    [memory, false],
  ] as [typeof memory, boolean][]) {
    await saveMemory(anchor, enabled);
    const skipped = await preview({ purpose: "statistics" });
    expect(
      skipped.finalMessages.some(
        (message) => message.sourceId === afterMemory.id
      )
    ).toBe(false);
    expect(
      skipped.finalMessages.some((message) =>
        JSON.stringify(message.content).includes("工作日记本")
      )
    ).toBe(false);
  }
  await saveMemory(memory);
  const current = (await runtime.backend!.agents.get("agent"))!;
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: current.repositoryRevision!,
    agent: {
      ...current,
      presetMessages: current.presetMessages!.filter(
        (message) => message.id !== memory.id
      ),
    },
  });
  const deleted = await preview({ purpose: "statistics" });
  expect(
    deleted.finalMessages?.some(
      (message) =>
        typeof message.content === "string" &&
        message.content.includes("工作日记本")
    )
  ).toBe(false);
});

it("resolves old and relative message links only within the source session workspace", async () => {
  const api = runtime.backend!;
  const directory = (await api.call("sessions.workspace", {
    id: "session",
    create: true,
  })) as string;
  const source = path.join(directory, "图 1.png");
  await fs.writeFile(source, "demo");
  const inspect = (file: string, id = "session") =>
    api.call("sessions.workspaceFile", { id, file });
  expect(await inspect("图 1.png")).toEqual({ path: source, size: 4 });
  expect(await inspect(source)).toEqual(await inspect("图 1.png"));
  await expect(inspect(source, "other")).rejects.toMatchObject({
    code: "WORKSPACE_FILE_UNAVAILABLE",
  });
  const shared = (await api.call("sessions.workspace", {
    create: true,
  })) as string;
  await fs.writeFile(path.join(shared, "other.txt"), "other");
  await fs.symlink(shared, path.join(directory, "shortcut"), "junction");
  await expect(inspect("shortcut/other.txt")).rejects.toMatchObject({
    code: "WORKSPACE_FILE_UNAVAILABLE",
  });
});

it("expands workspace macros and file context to the same paths without creating directories", async () => {
  const agents = runtime.backend!.agents;
  const agent = (await agents.get("agent"))!;
  await agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: agent.repositoryRevision!,
    agent: {
      ...agent,
      presetMessages: agent.presetMessages?.map((node) =>
        node.id === "preset"
          ? {
              ...node,
              content: textMessageParts(
                "{{sessionWorkspace}}|{{globalWorkspace}}|{{tool_context::aio-file-operator}}"
              ),
            }
          : node
      ),
      toolCallConfig: {
        ...agent.toolCallConfig!,
        enabled: true,
        toolToggles: { "aio-file-operator": true },
      },
    },
  });
  const sessionDir = (await runtime.backend!.call("sessions.workspace", {
    id: "session",
  })) as string;
  const shared = (await runtime.backend!.call(
    "sessions.workspace",
    {}
  )) as string;
  expect(sessionDir).not.toBe(shared);
  for (const options of [{}, { purpose: "statistics" }]) {
    const prompt = (await preview(options)).finalMessages
      .map((m) => m.content)
      .join("\n");
    expect(prompt).toContain(`${sessionDir}|${shared}|`);
    expect(prompt.split(sessionDir).length).toBeGreaterThanOrEqual(3);
  }
  await expect(fs.stat(sessionDir)).rejects.toMatchObject({ code: "ENOENT" });
});
