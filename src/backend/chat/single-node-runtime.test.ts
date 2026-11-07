// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeAll, beforeEach, afterEach, afterAll, it, expect } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SessionRepository } from "./repository";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { installBundledTokenizerFixture } from "../../../electron/fixtures/tokenizer-assets";
import {
  DEFAULT_AGENT_EXTENSION_CONFIG,
  DEFAULT_TOOL_CALL_CONFIG,
} from "../../shared/agents/types";
import type { SessionDocument } from "../../shared/runtime/sessions";
import type {
  LlmTransport,
  WireRequest,
  TransportOptions,
} from "@aiohub/llm-core";
import { deferred } from "../tools/__tests__/fixture";
import type { TranscriptionPublication } from "../../background-runtime/host/transcription-result";
import type { Asset } from "../../types/asset-management";
let frames: (options: TransportOptions) => AsyncIterable<string>;
let requests: WireRequest[];
let nonStreamReply: string;
let asrReply: (() => Promise<string>) | undefined;
const frame = (
  id: string,
  delta: object,
  finish_reason: string | null = null
) =>
  `data: ${JSON.stringify({ id, choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
const send: LlmTransport["send"] = async (request, options) => {
  requests.push(request);
  options.observer?.onRequest?.({
    requestId: options.requestId,
    request,
    startedAt: Date.now(),
  });
  const streaming =
    request.body?.kind === "json" &&
    (request.body.value as Record<string, unknown>).stream === true;
  const headers = {
    "content-type": streaming ? "text/event-stream" : "application/json",
  };
  const payload = streaming
    ? frames(options)
    : (async function* () {
        if (request.url.includes("/audio/transcriptions") && asrReply) {
          yield JSON.stringify({ text: await asrReply() });
          return;
        }
        yield JSON.stringify({
          choices: [
            {
              message: { role: "assistant", content: nonStreamReply },
              finish_reason: "stop",
            },
          ],
        });
      })();
  options.observer?.onResponseStart?.({
    requestId: options.requestId,
    status: 200,
    statusText: "OK",
    headers,
    startedAt: Date.now(),
  });
  return {
    status: 200,
    statusText: "OK",
    headers,
    body: (async function* () {
      try {
        for await (const value of payload) {
          const chunk = new TextEncoder().encode(value);
          options.observer?.onResponseChunk?.({
            requestId: options.requestId,
            chunk,
            receivedAt: Date.now(),
          });
          yield chunk;
        }
      } catch (error) {
        options.observer?.onError?.({
          requestId: options.requestId,
          error,
          occurredAt: Date.now(),
        });
        throw error;
      }
    })(),
  };
};
let runtimeRoot: string, root: string, runtime: BackgroundRuntimeServices;
let recall: import("../../background-runtime/host/context-recall").ContextRecallPort;
let listLibraries: () => Promise<
  import("../../tools/knowledge-base/types").KnowledgeLibrary[]
>;
let lookup: (id: string) => Promise<Asset | null>;
let publish: (reference: TranscriptionPublication) => Promise<Asset>;
const cleanup = async (directory: string) => {
  const relative = path.relative(os.tmpdir(), directory);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative))
    await fs.rm(directory, { recursive: true, force: true });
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
      content: "",
      role: "system",
      status: "complete",
    },
    user: {
      id: "user",
      parentId: "root",
      childrenIds: [],
      content: "Saved history",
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
beforeEach(async () => {
  requests = [];
  nonStreamReply = "Maintenance response";
  frames = async function* () {
    yield frame("chatcmpl-answer", { content: "answer" });
    yield "data: [DONE]\n\n";
  };
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-context-preview-"));
  lookup = async () => null;
  asrReply = undefined;
  publish = async () => {
    throw Error("Unexpected transcription publication");
  };
  listLibraries = async () => [];
  recall = async () => {
    throw Error("unexpected Recall call");
  };
  runtime = new BackgroundRuntimeServices(
    root,
    undefined,
    { createTransport: () => ({ send, dispose() {} }) },
    {
      runtimeRoot,
      listKnowledgeLibraries: () => listLibraries(),
      recall: (command, args, signal) => recall(command, args, signal),
      getAssetRoot: async () => path.join(root, "assets"),
      getAssetById: (id) => lookup(id),
      publishTranscriptionResult: (reference) => publish(reference),
      getLocalSecurity: async () => ({
        allowedDirectories: [],
        blackListRules: [],
        sandboxMode: "whitelist",
        maxFileSize: 1024 * 1024,
      }),
    }
  );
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
          content: "{{char}} greets {{user}}",
          status: "complete",
        },
        {
          id: "history",
          parentId: null,
          childrenIds: [],
          role: "system",
          content: "",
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

async function scope(split = false) {
  const backend = runtime.backend!;
  const pipeline = await runtime.chatPipelines!.createScope({
    agent: { id: "agent" },
  });
  pipeline.settings.requestSettings.maxRetries = 0;
  pipeline.settings.requestSettings.incrementalSaveInterval = 0;
  pipeline.settings.uiPreferences.isStreaming = true;
  pipeline.settings.uiPreferences.splitVcpResponses = true;
  const current = (await backend.sessions.get("session"))!;
  const receipt = await backend.chatSessions.accept(
    {
      operationId: crypto.randomUUID(),
      sessionId: "session",
      targetNodeId: "user",
      expectedSessionRevision: current.index.repositoryRevision!,
      mode: "reply",
      agent: { id: "agent" },
    },
    async (draft) => {
      draft.nodes.user.childrenIds.push("answer");
      draft.nodes.answer = {
        id: "answer",
        parentId: "user",
        childrenIds: [],
        role: "assistant",
        content: "",
        status: "generating",
        metadata: {
          modelId: "model",
          profileId: "profile",
          requestStartTime: Date.now(),
        },
      };
      return {
        session: draft,
        assistantNodeId: "answer",
        binding: {
          agentId: "agent",
          agentRevision: pipeline.agent.repositoryRevision!,
          profileId: "profile",
          modelId: "model",
        },
      };
    }
  );
  const owner = backend.chatSessions.getScope(receipt.id)!;
  await owner.start();
  const executor = runtime.chatSingleNodes!.createScope(owner, {
    pipeline,
  });
  const execute = () =>
    executor.execute({
      session: owner.session,
      assistantNode: owner.session.nodes.answer,
      currentPathToUserNode: [owner.session.nodes.user],
      abortController: owner.abortController,
      agentConfig: {
        profileId: "spoof",
        modelId: "spoof",
        parameters: { temperature: 2 },
      },
      executionAgent: pipeline.agent,
      effectiveUserProfile: null,
      splitVcpResponses: split,
    });
  return { owner, executor, execute, pipeline };
}
it("executes the production saved pipeline and model stream, persisting offsets before incremental checkpoints and draining diagnostics", async () => {
  frames = async function* () {
    yield frame("chatcmpl-answer", { reasoning_content: "thinking" });
    yield frame("chatcmpl-answer", { content: "first " });
    await new Promise((resolve) => setTimeout(resolve, 35));
    yield frame("chatcmpl-answer", { content: "second" }, "stop");
    yield "data: [DONE]\n\n";
  };
  const { owner, executor, execute } = await scope();
  await execute();
  await executor.drainMaintenance();
  await owner.finish("completed");
  const saved = (await runtime.backend!.sessions.get("session"))!;
  expect(saved.detail.nodes.answer).toMatchObject({
    content: "first second",
    status: "complete",
    metadata: { reasoningContent: "thinking" },
  });
  expect(requests).toHaveLength(1);
  const body = requests[0].body as {
    kind: "json";
    value: Record<string, unknown>;
  };
  expect(body.value).toMatchObject({ model: "model", temperature: 0.4 });
  expect(JSON.stringify(body.value)).toContain("Saved Agent");
  const snapshots = await runtime.backend!.sessions.readSnapshots("session");
  expect(snapshots?.attempts).toHaveLength(1);
  expect(snapshots?.attempts[0]).toMatchObject({
    status: "completed",
    estimatedUsage: { isLocalEstimated: true },
  });
  expect(JSON.stringify(snapshots)).not.toContain(
    "fixture-secret-never-return"
  );
});
it("publishes generated titles through the generation owner without overwriting them at completion", async () => {
  const { owner, executor, pipeline } = await scope();
  pipeline.settings.topicNaming.modelIdentifier = "profile:model";
  nonStreamReply = '{"title":"Saved execution title"}';
  expect(await executor.generateTopic()).toBe("Saved execution title");
  expect(owner.session.name).toBe("Saved execution title");
  await owner.finish("completed");
  expect((await runtime.backend!.sessions.get("session"))!.index.name).toBe(
    "Saved execution title"
  );
});

it("persists assistant-role compression summaries without claiming historical nodes as streamed outputs", async () => {
  const backend = runtime.backend!;
  const saved = (await backend.sessions.get("session"))!;
  const doc = { ...saved.index, ...saved.detail };
  doc.nodes.root.childrenIds = ["u0"];
  doc.nodes.u0 = {
    id: "u0",
    parentId: "root",
    childrenIds: ["a0"],
    role: "user",
    content: "Earlier question",
    status: "complete",
  };
  doc.nodes.a0 = {
    id: "a0",
    parentId: "u0",
    childrenIds: ["user"],
    role: "assistant",
    content: "Earlier answer",
    status: "complete",
  };
  doc.nodes.user.parentId = "a0";
  await backend.sessions.save({
    operationId: crypto.randomUUID(),
    expectedRevision: saved.index.repositoryRevision!,
    session: doc,
  });
  const agent = (await backend.agents.get("agent"))!;
  agent.parameters!.contextCompression = {
    enabled: true,
    triggerMode: "count",
    countUnit: "user-turn",
    countThreshold: 1,
    minHistoryCount: 1,
    protectRecentCount: 1,
    compressCount: 1,
    summaryRole: "assistant",
    summaryPrompt: "SUMMARY {context}",
  };
  await backend.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: agent.repositoryRevision!,
    agent,
  });
  const { owner, executor, execute } = await scope();
  owner.session.activeLeafId = "answer";
  nonStreamReply = "Earlier summary";
  frames = async function* () {
    yield frame(
      "chatcmpl-response",
      { content: requests.length === 1 ? "Current reply" : "Earlier summary" },
      "stop"
    );
    yield "data: [DONE]\n\n";
  };
  await execute();
  await executor.drainMaintenance();
  const summary = Object.values(owner.session.nodes).find(
    (node) => node.metadata?.isCompressionNode
  );
  expect(summary).toMatchObject({
    content: "Earlier summary",
    role: "assistant",
    parentId: "a0",
    childrenIds: ["user"],
  });
  expect(owner.snapshot.nodeIds).toEqual(["answer"]);
  await owner.finish("completed");
  const final = (await backend.sessions.get("session"))!.detail;
  expect(final.nodes[summary!.id].content).toBe("Earlier summary");
  expect(final.nodes.user.parentId).toBe(summary!.id);
  expect(final.nodes.answer.content).toBe("Current reply");
});

it("registers all upstream VCP tool and assistant segments before their stream offsets and finalization", async () => {
  frames = async function* () {
    yield frame("chatcmpl-initial", { content: "before" });
    yield frame("chatcmpl-vcp-1", { content: "tool result" });
    yield frame("chatcmpl-after", { content: "after" }, "stop");
    yield "data: [DONE]\n\n";
  };
  const { owner, execute } = await scope(true);
  await execute();
  await owner.finish("completed");
  const saved = (await runtime.backend!.sessions.get("session"))!;
  const output = Object.values(saved.detail.nodes).filter(
    (node) => node.role === "assistant" || node.role === "tool"
  );
  expect(output.map((node) => [node.role, node.content])).toEqual([
    ["assistant", "before"],
    ["tool", "tool result"],
    ["assistant", "after"],
  ]);
  const run = await runtime.backend!.sessions.generations.get(owner.receipt.id);
  expect(run.nodeIds).toHaveLength(3);
  expect(run.status).toBe("completed");
});
it.each(["cancel", "shutdown"] as const)(
  "flushes pending frame tails before %s and waits for the active request to unwind",
  async (action) => {
    const delivered = deferred();
    frames = async function* (options) {
      yield frame("chatcmpl-answer", {
        content: "partial 😀",
        reasoning_content: "reason",
      });
      delivered.resolve();
      await new Promise<void>((resolve) => {
        options.signal!.addEventListener("abort", () => resolve(), {
          once: true,
        });
        if (options.signal!.aborted) resolve();
      });
      options.signal!.throwIfAborted();
    };
    const { owner, execute } = await scope();
    const running = execute();
    const settled = running.catch((error) => error);
    await delivered.promise;
    if (action === "cancel") await owner.cancel();
    else await runtime.shutdown();
    await settled;
    const repository =
      action === "cancel"
        ? runtime.backend!.sessions
        : new SessionRepository(root);
    try {
      const saved = (await repository.get("session"))!;
      expect(saved.detail.nodes.answer).toMatchObject({
        content: "partial 😀",
        status: "error",
        metadata: { reasoningContent: "reason" },
      });
      expect((await repository.generations.get(owner.receipt.id)).status).toBe(
        action === "cancel" ? "cancelled" : "interrupted"
      );
      expect(
        (await repository.readSnapshots("session"))?.attempts[0].status
      ).toBe("aborted");
    } finally {
      if (action === "shutdown") await repository.close();
    }
  }
);

it("runs the complete production model/tool/model loop with durable task ownership and saved context", async () => {
  const backend = runtime.backend!;
  const agent = (await backend.agents.get("agent"))!;
  agent.toolCallConfig = {
    ...agent.toolCallConfig!,
    enabled: true,
    defaultToolEnabled: true,
    defaultAutoApprove: true,
  };
  await backend.agents.save({
    agent,
    expectedRevision: agent.repositoryRevision!,
    operationId: crypto.randomUUID(),
  });
  await backend.registry.register({
    id: "generation-echo",
    name: "Echo",
    methods: [
      {
        metadata: {
          name: "echo",
          displayName: "Echo",
          returnType: "string",
          agentCallable: true,
          parameters: [{ name: "text", type: "string", required: true }],
        },
        invoke: (args) => String(args.text),
      },
    ],
  });
  let round = 0;
  frames = async function* () {
    const content =
      ++round === 1
        ? "<<<[TOOL_REQUEST]>>>\ntool_name:「始」generation-echo「末」,\ncommand:「始」echo「末」,\ntext:「始」from tool「末」\n<<<[END_TOOL_REQUEST]>>>"
        : "final answer";
    yield frame("chatcmpl-round-" + round, { content }, "stop");
    yield "data: [DONE]\n\n";
  };
  const { owner, executor, pipeline } = await scope();
  const result = await executor.orchestrate(
    {
      session: owner.session,
      assistantNode: owner.session.nodes.answer,
      pathToUserNode: [owner.session.nodes.user],
      agentConfig: { profileId: "profile", modelId: "model", parameters: {} },
      executionAgent: pipeline.agent,
      effectiveUserProfile: null,
      abortControllers: new Map(),
      generatingNodes: new Set(),
      consumeTextCallsLocally: true,
    },
    async () => "approved"
  );
  expect(result).toMatchObject({ status: "complete", iterations: 2 });
  const saved = (await backend.sessions.get("session"))!;
  expect(saved.detail.nodes[result.nodeId].content).toBe("final answer");
  const tasks = await backend.tools.list();
  expect(tasks).toHaveLength(1);
  expect(tasks[0]).toMatchObject({
    status: "completed",
    owner: { generationId: owner.receipt.id, sessionId: "session" },
  });
  expect(JSON.stringify(requests[1].body)).toContain("from tool");
  expect(
    (await backend.sessions.generations.get(owner.receipt.id)).status
  ).toBe("completed");
  expect(
    (await backend.sessions.readSnapshots("session"))?.attempts
  ).toHaveLength(2);
});
it("waits for asset-owned production STT and refreshes cached metadata and transcript bytes before sending", async () => {
  const saved = await runtime.configuration!.load();
  const profiles = saved.profiles;
  profiles[0].models.push({
    ...profiles[0].models[0],
    id: "asr",
    capabilities: { asr: true },
  });
  await runtime.configuration!.save(profiles, saved.revision);
  const id = "audio",
    relative = "audio/2026/audio.wav",
    resultPath = "derived/audio/2026/audio/transcription.md";
  const assetsRoot = path.join(root, "assets");
  await fs.mkdir(path.dirname(path.join(assetsRoot, relative)), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(assetsRoot, relative),
    new Uint8Array([1, 2, 3])
  );
  await fs.mkdir(path.dirname(path.join(assetsRoot, resultPath)), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(assetsRoot, resultPath),
    "stale cached transcript"
  );
  let current = {
    id,
    type: "audio",
    name: "speech.wav",
    mimeType: "audio/wav",
    path: relative,
    sourceModule: "fixture",
    createdAt: "2026-11-08",
    origins: [],
    size: 3,
    metadata: {
      derived: {
        transcription: {
          path: resultPath,
          provider: "manual",
          updatedAt: "2020-01-01T00:00:00Z",
        },
      },
    },
  } as Asset;
  const stale = structuredClone(current);
  lookup = async (assetId) =>
    assetId === id ? structuredClone(current) : null;
  publish = async ({ assetId: _id, ...reference }) => {
    current = {
      ...current,
      metadata: { derived: { transcription: reference } },
    };
    return structuredClone(current);
  };
  const { owner, executor, pipeline, execute } = await scope();
  pipeline.settings.transcription.audio.modelIdentifier = "profile:asr";
  await pipeline.attachments.getAssetById(id);
  expect(
    await pipeline.attachments.transcription.getTranscriptionText(stale)
  ).toBe("stale cached transcript");
  owner.session.nodes.user.attachments = [stale];
  const entered = deferred<void>(),
    release = deferred<void>();
  asrReply = async () => {
    entered.resolve();
    await release.promise;
    return "fresh recognized speech";
  };
  const receipt = await runtime.chatTranscriptionTasks!.admit({
    operationId: "manual-stt",
    assetId: id,
    overrideConfig: {
      audio: {
        ...pipeline.settings.transcription.audio,
        modelIdentifier: "profile:asr",
        customPrompt: "",
        temperature: 0.2,
      },
    },
  });
  await entered.promise;
  const sending = execute();
  await new Promise((done) => setTimeout(done, 20));
  expect(
    requests.filter((request) => request.url.includes("/chat/completions"))
  ).toHaveLength(0);
  release.resolve();
  await sending;
  expect((await runtime.chatTranscriptionTasks!.get(receipt.id))?.status).toBe(
    "completed"
  );
  expect(
    requests.filter((request) => request.url.includes("/audio/transcriptions"))
  ).toHaveLength(1);
  const body = JSON.stringify(
    requests.find((request) => request.url.includes("/chat/completions"))?.body
  );
  expect(body).toContain("fresh recognized speech");
  expect(body).not.toContain("stale cached transcript");
  expect(body).not.toContain("input_audio");
  expect(await pipeline.attachments.getAssetById(id)).toMatchObject({
    metadata: { derived: { transcription: { provider: "profile:asr" } } },
  });
  await executor.dispose();
});
it("stops before model submission when asset metadata cannot be refreshed", async () => {
  const { owner, execute, executor } = await scope();
  owner.session.nodes.user.attachments = [
    {
      id: "unavailable",
      type: "audio",
      name: "speech.wav",
      mimeType: "audio/wav",
      path: "audio/2026/speech.wav",
    } as Asset,
  ];
  lookup = async () => {
    throw Error("catalog offline");
  };
  await expect(execute()).rejects.toThrow("附件转写准备失败");
  expect(requests).toHaveLength(0);
  await executor.dispose();
});
