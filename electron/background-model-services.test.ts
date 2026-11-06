// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BackgroundModelServices } from "./background-model-services";
import { BackgroundHostClient } from "./background-host-client";
import type { HostServiceRequest } from "./background-host-protocol";
import type { LlmProfile } from "../src/types/llm-profiles";
import type { LlmRequestOptions } from "../src/llm-apis/types";
import type { EmbeddingRequestOptions } from "../src/llm-apis/embedding-types";
const headers = {
  appName: "AIO Hub",
  appVersion: "fixture",
  userAgent: "Fixture/1",
  secChUa: "Fixture",
  secChUaPlatform: "Windows",
  acceptLanguage: "zh-CN",
};
const options = () => ({
  headers: { ...headers },
  proxy: { mode: "none" as const },
  vcpWsUrl: "",
});
const diagnostics = {
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
  errors: { error: vi.fn(), warn: vi.fn() },
};
let server: Server,
  origin: string,
  service: BackgroundModelServices,
  host: BackgroundHostClient;
let profiles: LlmProfile[],
  calls: HostServiceRequest[],
  seen: Array<{ url: string; body: any; headers: Record<string, unknown> }>;
let respond: (
  request: (typeof seen)[number],
  response: import("node:http").ServerResponse
) => void;
let loadGate: Promise<void> | undefined;
let selectedKey: string | undefined;
let requestObserved: (() => void) | undefined;
beforeEach(async () => {
  calls = [];
  seen = [];
  profiles = [];
  loadGate = undefined;
  selectedKey = undefined;
  requestObserved = undefined;
  respond = (request, response) => {
    response.setHeader("content-type", "application/json");
    let body: unknown;
    if (request.url.endsWith("/rerank"))
      body = {
        results: [
          { index: 1, relevance_score: 0.9 },
          { index: 0, relevance_score: 0.2 },
        ].slice(0, request.body.top_n ?? 2),
        usage: { total_tokens: 4 },
      };
    else if (request.url.includes("transcriptions"))
      body = {
        text: "fixture transcript",
        language: "zh",
        duration: 1.5,
        segments: [{ start: 0, end: 1.5, text: "fixture transcript" }],
      };
    else if (
      request.url.includes("embedContent") ||
      request.url.includes("batchEmbedContents")
    )
      body = { embedding: { values: [0.25, 0.75] } };
    else if (request.url.includes("/v2/embed"))
      body = { embeddings: { float: [[0.25, 0.75]] } };
    else if (request.url.includes(":predict"))
      body = { predictions: [{ embeddings: { values: [0.25, 0.75] } }] };
    else if (request.url.includes("embeddings"))
      body = {
        object: "list",
        data: [{ object: "embedding", index: 0, embedding: [0.25, 0.75] }],
        model: "embedding-fixture",
        usage: { prompt_tokens: 2, total_tokens: 2 },
      };
    else if (request.url.includes(":generateContent"))
      body = {
        candidates: [
          {
            content: { role: "model", parts: [{ text: "answer" }] },
            finishReason: "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: 3,
          candidatesTokenCount: 2,
          totalTokenCount: 5,
        },
      };
    else if (request.url.includes("responses"))
      body = {
        id: "resp",
        status: "completed",
        output: [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "answer" }],
          },
        ],
        usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 },
      };
    else if (
      request.url.includes("messages") ||
      request.url.includes("rawPredict")
    )
      body = {
        id: "msg",
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: "answer" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 3, output_tokens: 2 },
      };
    else if (request.url.includes("cohere"))
      body = {
        id: "cohere",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "answer" }],
        },
        finish_reason: "COMPLETE",
        usage: {
          billed_units: { input_tokens: 3, output_tokens: 2 },
          tokens: { input_tokens: 3, output_tokens: 2 },
        },
      };
    else
      body = {
        choices: [
          {
            message: { role: "assistant", content: "answer" },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      };
    response.end(JSON.stringify(body));
  };
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    const entry = {
      url: request.url!,
      body: request.headers["content-type"]?.startsWith("multipart/")
        ? body
        : body
          ? JSON.parse(body)
          : undefined,
      headers: request.headers,
    };
    seen.push(entry);
    requestObserved?.();
    respond(entry, response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  host = new BackgroundHostClient((request) => {
    calls.push(request);
    void (async () => {
      let result: unknown;
      if (request.method === "llm.configuration.load") {
        await loadGate;
        result = {
          profiles: structuredClone(profiles),
          revision: String(profiles.length),
        };
      } else if (request.method === "llm.keys.execute")
        result =
          request.params.method === "pick"
            ? { key: selectedKey ?? request.params.profile.apiKeys[0] }
            : {};
      else if (request.method === "llm.proxy.resolve") result = "DIRECT";
      else throw Error("Unexpected method");
      host.receive({ type: "host-response", id: request.id, ok: true, result });
    })().catch(() =>
      host.receive({
        type: "host-response",
        id: request.id,
        ok: false,
        error: { code: "FIXTURE", message: "Host failed" },
      })
    );
  });
  service = new BackgroundModelServices(host, diagnostics);
});
afterEach(async () => {
  await service.shutdown();
  host.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
function profile(type: LlmProfile["type"], modelId = "model"): LlmProfile {
  const value = {
    id: type,
    name: type,
    type,
    enabled: true,
    baseUrl: origin + "/" + type + "/v1",
    apiKeys: ["fixture-key"],
    models: [
      {
        id: modelId,
        name: modelId,
        capabilities: {
          chat: true,
          vision: true,
          toolUse: true,
          thinking: true,
        },
        parameterSupport: { reasoningEffort: true },
      },
    ],
    customHeaders: {
      "X-Fixture": "{{appName}}/{{appVersion}}/{{acceptLanguage}}",
    },
  } as LlmProfile;
  if (type === "azure")
    value.baseUrl = origin + "/azure/openai/deployments/deployment";
  if (type === "vertexai") {
    value.baseUrl = origin + "/vertexai";
    value.options = { projectId: "project", location: "location" };
  }
  return value;
}
async function request(
  type: LlmProfile["type"],
  model = "model",
  extra: Partial<LlmRequestOptions> = {}
) {
  profiles = [profile(type, model)];
  const scope = await service.createScope(options());
  return {
    scope,
    result: await scope.sendRequest({
      profileId: type,
      modelId: model,
      messages: [{ role: "user", content: "question" }],
      timeout: 2000,
      ...extra,
    }),
  };
}
it.each([
  ["openai-compatible", "gpt-fixture", "/chat/completions"],
  ["openai-responses", "gpt-fixture", "/responses"],
  ["gemini", "gemini-fixture", ":generateContent"],
  ["claude", "claude-fixture", "/messages"],
  ["cohere", "command-fixture", "/chat"],
  ["azure", "gpt-fixture", "api-version="],
  ["deepseek", "deepseek-fixture", "/chat/completions"],
  ["vertexai", "gemini-fixture", "publishers/google/"],
  ["vertexai", "claude-fixture", "publishers/anthropic/"],
] as const)(
  "executes %s / %s over real Node HTTP with shared mapping, headers and Main key operations",
  async (type, model, path) => {
    const { scope, result } = await request(type, model, {
      reasoningEffort: "medium",
    });
    expect(result.content).toBe("answer");
    expect(result.usage?.promptTokens).toBe(3);
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toContain(path);
    expect(seen[0].headers["x-fixture"]).toBe("AIO Hub/fixture/zh-CN");
    if (type === "azure") {
      expect(seen[0].headers["api-key"]).toBe("fixture-key");
      expect(seen[0].headers.authorization).toBeUndefined();
    } else if (type === "claude")
      expect(seen[0].headers["x-api-key"]).toBe("fixture-key");
    else if (type !== "gemini")
      expect(seen[0].headers.authorization).toBe("Bearer fixture-key");
    if (type === "deepseek") expect(seen[0].body.reasoning_effort).toBe("high");
    expect(
      calls.some(
        (call) =>
          call.method === "llm.keys.execute" && call.params.method === "success"
      )
    ).toBe(true);
    await scope.dispose();
  }
);
it.each([
  ["openai-compatible", "/embeddings"],
  ["gemini", "embedContent"],
  ["cohere", "/v2/embed"],
  ["vertexai", "publishers/google/"],
  ["azure", "api-version="],
  ["deepseek", "/embeddings"],
] as const)(
  "runs %s embeddings through the scope's Node transport",
  async (type, path) => {
    profiles = [profile(type)];
    const scope = await service.createScope(options());
    const request: EmbeddingRequestOptions = {
      modelId: "embedding-fixture",
      input: "background vector",
      requestId: "embedding-request",
    };
    const result = await scope.sendEmbedding(type, request);
    expect(result.data[0].embedding).toEqual([0.25, 0.75]);
    expect(seen[0].url).toContain(path);
    expect(seen[0].headers["x-fixture"]).toBe("AIO Hub/fixture/zh-CN");
    if (type === "azure") {
      expect(seen[0].headers["api-key"]).toBe("fixture-key");
      expect(seen[0].headers.authorization).toBeUndefined();
    } else if (type !== "gemini") {
      expect(seen[0].headers.authorization).toBe("Bearer fixture-key");
    }
    if (type === "openai-compatible")
      expect(seen[0].headers["x-request-id"]).toBe("embedding-request");
    await scope.dispose();
  }
);
it.each(["physical", "virtual"] as const)(
  "aborts an in-flight %s embedding request when its task scope is released",
  async (kind) => {
    const member = profile("openai-compatible", "embedding-fixture");
    member.models[0].capabilities!.embedding = true;
    const channel = embeddingChannel(member);
    profiles = kind === "virtual" ? [channel, member] : [member];
    respond = (_request, response) => {
      response.setHeader("content-type", "application/json");
      response.write('{"object":"list","data":');
    };
    const scope = await service.createScope(options());
    const pending = scope.sendEmbedding(
      kind === "virtual" ? channel.id : member.id,
      {
        modelId: kind === "virtual" ? "logical-embedding" : "embedding-fixture",
        input: "cancel me",
      }
    );
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AbortError",
    });
    const observed = Promise.withResolvers<void>();
    requestObserved = observed.resolve;
    if (seen.length) observed.resolve();
    await observed.promise;
    await scope.dispose();
    await rejected;
  }
);
it("pins task configuration and header inputs, exposes defensive profile projections and refreshes on a new scope", async () => {
  expect(calls).toEqual([]);
  profiles = [profile("openai-compatible")];
  const input = options();
  const scope = await service.createScope(input);
  input.headers.appVersion = "changed";
  profiles[0].baseUrl = origin + "/changed/v1";
  const projection = scope.getProfiles();
  projection[0].baseUrl = origin + "/bad";
  await scope.sendRequest({
    profileId: "openai-compatible",
    modelId: "model",
    messages: [{ role: "user", content: "one" }],
  });
  expect(seen[0].url).toContain("/openai-compatible/");
  expect(seen[0].headers["x-fixture"]).toContain("/fixture/");
  const next = await service.createScope(input);
  await next.sendRequest({
    profileId: "openai-compatible",
    modelId: "model",
    messages: [{ role: "user", content: "two" }],
  });
  expect(seen[1].url).toContain("/changed/");
  expect(seen[1].headers["x-fixture"]).toContain("/changed/");
});
it("streams text/reasoning updates through the shared OpenAI mapping and cancels request ownership on release", async () => {
  respond = (_request, response) => {
    response.setHeader("content-type", "text/event-stream");
    response.write(
      "data: " +
        JSON.stringify({
          choices: [
            {
              delta: { content: "part", reasoning_content: "thought" },
              finish_reason: null,
            },
          ],
        }) +
        "\n\n"
    );
  };
  profiles = [profile("openai-compatible")];
  const scope = await service.createScope(options());
  const streamed = Promise.withResolvers<void>();
  const reasoning: string[] = [];
  const pending = scope.sendRequest({
    profileId: "openai-compatible",
    modelId: "model",
    messages: [{ role: "user", content: "stream" }],
    stream: true,
    onStream: () => streamed.resolve(),
    onReasoningStream: (chunk) => reasoning.push(chunk),
  });
  const rejected = expect(pending).rejects.toMatchObject({
    name: "AbortError",
  });
  await streamed.promise;
  await scope.dispose();
  await rejected;
  expect(reasoning.join("")).toBe("thought");
  await expect(
    scope.sendRequest({ profileId: "openai-compatible", modelId: "model" })
  ).rejects.toMatchObject({ name: "AbortError" });
});
it("cancels scope preparation during shutdown and refuses later scopes", async () => {
  profiles = [profile("openai-compatible")];
  const gate = Promise.withResolvers<void>();
  loadGate = gate.promise;
  const pending = service.createScope(options());
  const rejected = expect(pending).rejects.toMatchObject({
    name: "AbortError",
  });
  await service.shutdown();
  await rejected;
  gate.resolve();
  await expect(service.createScope(options())).rejects.toThrow(
    "后台模型服务已关闭"
  );
});

it("fails over Responses members through the original virtual-channel scheduler", async () => {
  const first = profile("openai-responses", "gpt-fixture"),
    second = {
      ...profile("openai-responses", "gpt-backup"),
      id: "backup",
      baseUrl: origin + "/backup/v1",
    };
  const virtual = {
    id: "virtual",
    name: "Virtual",
    type: "virtual",
    enabled: true,
    baseUrl: "",
    apiKeys: [],
    virtualChannel: {
      mode: "failover",
      members: [first.id, second.id],
      maxAttempts: 2,
      totalTimeoutMs: 3000,
    },
    models: [
      {
        id: "logical",
        name: "Logical",
        virtualBindings: {
          chat: [first, second].map((p) => ({
            profileId: p.id,
            modelId: p.models[0].id,
          })),
        },
      },
    ],
  } as LlmProfile;
  profiles = [virtual, first, second];
  const original = respond;
  respond = (request, response) => {
    if (request.url.startsWith("/openai-responses/")) {
      response.writeHead(503);
      response.end("busy");
    } else original(request, response);
  };
  const scope = await service.createScope(options());
  const result = await scope.sendRequest({
    profileId: "virtual",
    modelId: "logical",
    messages: [{ role: "user", content: "fallback" }],
  });
  expect(result.content).toBe("answer");
  expect(seen.map((item) => item.url)).toEqual([
    expect.stringContaining("/responses"),
    expect.stringContaining("/backup/v1/responses"),
  ]);
});

function embeddingChannel(member: LlmProfile): LlmProfile {
  return {
    id: "virtual-embedding",
    name: "Embedding channel",
    type: "virtual",
    enabled: true,
    baseUrl: "",
    apiKeys: [],
    virtualChannel: {
      mode: "failover",
      members: [member.id],
      maxAttempts: 1,
      totalTimeoutMs: 3000,
    },
    models: [
      {
        id: "logical-embedding",
        name: "Logical embedding",
        virtualBindings: {
          embedding: [{ profileId: member.id, modelId: member.models[0].id }],
        },
      },
    ],
  } as LlmProfile;
}

it("routes a virtual embedding binding with Main-selected credentials and member protocol overrides", async () => {
  const member = profile("openai-compatible", "physical-vector");
  member.models[0].capabilities!.embedding = true;
  member.models[0].routing = {
    bindings: {
      embedding: {
        adapterId: "gemini-generate-content",
        source: "manual",
      },
    },
  };
  member.apiKeys = ["unused-key", "selected-key"];
  selectedKey = "selected-key";
  const virtual = embeddingChannel(member);
  profiles = [virtual, member];
  const scope = await service.createScope(options());
  const result = await scope.sendEmbedding(virtual.id, {
    modelId: "logical-embedding",
    input: "virtual vector",
    requestId: "logical-request",
    forceProxy: true,
  });
  expect(result.data[0].embedding).toEqual([0.25, 0.75]);
  expect(result.channelExecution).toMatchObject({
    requested: { profileId: virtual.id, modelId: "logical-embedding" },
    actual: { profileId: member.id, modelId: "physical-vector" },
    operation: "embedding",
    attempts: [{ status: "success" }],
  });
  expect(seen).toHaveLength(1);
  expect(seen[0].url).toContain("physical-vector:embedContent");
  expect(seen[0].headers["x-goog-api-key"]).toBe("selected-key");
  expect(seen[0].body).toMatchObject({
    content: { parts: [{ text: "virtual vector" }] },
  });
  expect(
    calls
      .filter((call) => call.method === "llm.keys.execute")
      .map((call) => call.params)
  ).toMatchObject([
    { method: "pick", profile: { id: member.id } },
    { method: "success", profileId: member.id, key: "selected-key" },
  ]);
});

it.each(["disabled", "multiple-targets"] as const)(
  "rejects %s embedding bindings before selecting a key or sending HTTP",
  async (invalid) => {
    const member = profile("openai-compatible", "physical-vector");
    member.models[0].capabilities!.embedding = true;
    const virtual = embeddingChannel(member);
    profiles = [virtual, member];
    if (invalid === "disabled") member.enabled = false;
    else {
      const backup = { ...member, id: "backup" };
      profiles.push(backup);
      virtual.virtualChannel!.members.push(backup.id);
      virtual.models[0].virtualBindings!.embedding!.push({
        profileId: backup.id,
        modelId: "physical-vector",
      });
    }
    const scope = await service.createScope(options());
    await expect(
      scope.sendEmbedding(virtual.id, {
        modelId: "logical-embedding",
        input: "invalid",
      })
    ).rejects.toMatchObject({ name: "ChannelConfigurationError" });
    expect(seen).toHaveLength(0);
    expect(
      calls.filter((call) => call.method === "llm.keys.execute")
    ).toHaveLength(0);
  }
);

it("reports virtual embedding authentication failures against the selected physical member", async () => {
  const member = profile("openai-compatible", "physical-vector");
  member.models[0].capabilities!.embedding = true;
  const virtual = embeddingChannel(member);
  profiles = [virtual, member];
  respond = (_request, response) => {
    response.writeHead(401, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: "invalid key" } }));
  };
  const scope = await service.createScope(options());
  await expect(
    scope.sendEmbedding(virtual.id, {
      modelId: "logical-embedding",
      input: "failure",
    })
  ).rejects.toMatchObject({ name: "ChannelExecutionError" });
  expect(seen).toHaveLength(1);
  expect(
    calls
      .filter((call) => call.method === "llm.keys.execute")
      .map((call) => call.params)
  ).toMatchObject([
    { method: "pick", profile: { id: member.id } },
    {
      method: "failure",
      profileId: member.id,
      key: "fixture-key",
      error: { status: 401 },
    },
  ]);
});

it.each(["binding", "discovered", "aggregate"] as const)(
  "resolves %s physical embedding routes before choosing a Node adapter",
  async (route) => {
    const member = profile(
      route === "aggregate" ? "siliconflow" : "openai-compatible",
      "physical-vector"
    );
    member.models[0].routing =
      route === "binding"
        ? {
            bindings: {
              embedding: {
                adapterId: "gemini-generate-content",
                source: "manual",
              },
            },
          }
        : route === "discovered"
          ? { supportedEndpointTypes: ["gemini"] }
          : undefined;
    profiles = [member];
    const scope = await service.createScope(options());
    const result = await scope.sendEmbedding(member.id, {
      modelId: "physical-vector",
      input: "route",
    });
    expect(result.data[0].embedding).toEqual([0.25, 0.75]);
    expect(seen[0].url).toContain(
      route === "aggregate" ? "/embeddings" : "physical-vector:embedContent"
    );
  }
);

it("cancels virtual embeddings while Main key selection is pending and ignores a late key", async () => {
  const member = profile("openai-compatible", "physical-vector");
  member.models[0].capabilities!.embedding = true;
  const virtual = embeddingChannel(member);
  profiles = [virtual, member];
  const key = Promise.withResolvers<string>();
  const selecting = Promise.withResolvers<void>();
  vi.spyOn(host.keys, "pickKey").mockImplementation(() => {
    selecting.resolve();
    return key.promise;
  });
  const scope = await service.createScope(options());
  const pending = scope.sendEmbedding(virtual.id, {
    modelId: "logical-embedding",
    input: "late key",
  });
  const rejected = expect(pending).rejects.toMatchObject({
    name: "AbortError",
  });
  await selecting.promise;
  await scope.dispose();
  await rejected;
  key.resolve("late-key");
  await key.promise;
  expect(seen).toHaveLength(0);
});

// Cancellation must leave the selected embedding credential healthy while preserving the attempt record.
it("cancels a physical embedding after dispatch without penalizing its selected key", async () => {
  const member = profile("openai-compatible", "physical-vector");
  member.models[0].capabilities!.embedding = true;
  profiles = [member];
  selectedKey = "selected-embedding-key";
  const observed = Promise.withResolvers<void>();
  requestObserved = observed.resolve;
  respond = () => {};
  const onChannelExecution = vi.fn();
  const scope = await service.createScope({ ...options(), onChannelExecution });
  const abort = new AbortController();
  const pending = scope.sendEmbedding(member.id, {
    modelId: "physical-vector",
    input: "cancel",
    signal: abort.signal,
  });
  const rejected = expect(pending).rejects.toMatchObject({
    name: "AbortError",
  });
  await observed.promise;
  abort.abort(new DOMException("fixture cancellation", "AbortError"));
  await rejected;
  await scope.dispose();
  expect(seen[0].headers.authorization).toBe("Bearer selected-embedding-key");
  expect(
    calls
      .filter((call) => call.method === "llm.keys.execute")
      .map((call) => call.params.method)
  ).toEqual(["pick"]);
  expect(onChannelExecution).toHaveBeenCalledWith(
    expect.objectContaining({
      attempts: [
        expect.objectContaining({ profileId: member.id, status: "error" }),
      ],
    })
  );
});

// Dynamic dimension probes stay on the saved physical channel and still use its authoritative key and execution record.
it("executes unlisted physical embedding probes through the owner without changing saved models", async () => {
  const member = profile("openai-compatible", "saved-model");
  profiles = [member];
  selectedKey = "owner-selected-key";
  const request = vi.fn(),
    responseStart = vi.fn(),
    chunk = vi.fn(),
    complete = vi.fn(),
    failed = vi.fn(),
    execution = vi.fn(),
    capture = vi.fn(() => ({
      observer: {
        onRequest: request,
        onResponseStart: responseStart,
        onResponseChunk: chunk,
      },
      complete,
      error: failed,
    }));
  const scope = await service.createScope({
    ...options(),
    onChannelExecution: execution,
    onEmbeddingCapture: capture,
  });
  const direct = vi.fn();
  const result = await scope.sendEmbedding(member.id, {
    modelId: "unlisted-vector",
    input: "dimension probe",
    requestId: "probe-business-id",
    transportObserver: { onRequest: direct },
  });
  expect(result.channelExecution).toMatchObject({
    requested: { profileId: member.id, modelId: "unlisted-vector" },
    actual: { profileId: member.id, modelId: "unlisted-vector" },
    attempts: [{ status: "success" }],
  });
  expect(seen[0].body.model).toBe("unlisted-vector");
  expect(seen[0].headers.authorization).toBe("Bearer owner-selected-key");
  expect(scope.getProfiles()[0].models.map((model) => model.id)).toEqual([
    "saved-model",
  ]);
  expect(capture).toHaveBeenCalledWith(
    expect.objectContaining({
      actualProfileId: member.id,
      actualModelId: "unlisted-vector",
    })
  );
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({ requestId: "probe-business-id" })
  );
  expect(responseStart).toHaveBeenCalledOnce();
  expect(chunk).toHaveBeenCalled();
  expect(direct).toHaveBeenCalledOnce();
  expect(complete).toHaveBeenCalledWith(
    expect.objectContaining({
      data: [{ object: "embedding", index: 0, embedding: [0.25, 0.75] }],
    })
  );
  expect(failed).not.toHaveBeenCalled();
  expect(execution).toHaveBeenCalled();
});

it("isolates embedding diagnostic exceptions and preserves explicit virtual model bindings", async () => {
  const member = profile("openai-compatible", "physical-vector"),
    virtual = embeddingChannel(member);
  member.models[0].capabilities!.embedding = true;
  profiles = [virtual, member];
  const scope = await service.createScope({
    ...options(),
    onChannelExecution: vi.fn(),
    onEmbeddingCapture: () => {
      throw Error("trace failed");
    },
  });
  await expect(
    scope.sendEmbedding(member.id, {
      modelId: "unlisted-vector",
      input: "works",
      transportObserver: {
        onResponseStart: () => {
          throw Error("observer failed");
        },
      },
    })
  ).resolves.toMatchObject({ data: [{ embedding: [0.25, 0.75] }] });
  await expect(
    scope.sendEmbedding(virtual.id, {
      modelId: "unlisted-logical",
      input: "invalid",
    })
  ).rejects.toThrow();
  expect(seen).toHaveLength(1);
});

// Public rerank calls must issue a real non-chat request and return scored document indices using the owner's credentials.
it.each(["openai", "cohere"] as const)(
  "executes %s rerank through shared routing, diagnostics and key ownership",
  async (type) => {
    const member = profile(type, "ranker");
    member.models[0].capabilities!.rerank = true;
    profiles = [member];
    selectedKey = "owner-rerank-key";
    const complete = vi.fn(),
      captured = vi.fn(),
      execution = vi.fn();
    const scope = await service.createScope({
      ...options(),
      onChannelExecution: execution,
    });
    const result = await scope.sendRequest({
      profileId: member.id,
      modelId: "ranker",
      rerankQuery: "question",
      rerankDocuments: [{ text: "first" }, { text: "second" }],
      rerankTopN: 1,
      requestId: "rerank-business-id",
      requestCapture: () => ({
        observer: { onRequest: captured },
        complete,
        error: vi.fn(),
      }),
    });
    expect(result.rerank).toMatchObject({
      results: [{ index: 1, relevanceScore: 0.9 }],
    });
    expect(result.usage?.totalTokens).toBe(4);
    expect(result.channelExecution).toMatchObject({
      operation: "rerank",
      attempts: [{ adapterId: "jina-rerank", status: "success" }],
    });
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe(
      type === "cohere" ? "/cohere/v2/rerank" : "/openai/v1/rerank"
    );
    expect(seen[0].headers.authorization).toBe("Bearer owner-rerank-key");
    expect(seen[0].body).toEqual({
      model: "ranker",
      query: "question",
      documents: ["first", "second"],
      top_n: 1,
    });
    expect(captured).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "rerank-business-id" })
    );
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({ rerank: result.rerank })
    );
    expect(
      calls
        .filter((call) => call.method === "llm.keys.execute")
        .map((call) => call.params.method)
    ).toEqual(["pick", "success"]);
  }
);

it("fails malformed rerank requests/results instead of returning a synthetic success or dispatching chat", async () => {
  const member = profile("openai", "ranker");
  member.models[0].capabilities!.rerank = true;
  profiles = [member];
  const scope = await service.createScope(options());
  await expect(
    scope.sendRequest({
      profileId: member.id,
      modelId: "ranker",
      rerankQuery: "question",
      rerankDocuments: [],
    })
  ).rejects.toThrow("文档");
  expect(seen).toHaveLength(0);
  respond = (_, response) =>
    response.end(
      JSON.stringify({ results: [{ index: 5, relevance_score: 0.9 }] })
    );
  await expect(
    scope.sendRequest({
      profileId: member.id,
      modelId: "ranker",
      rerankQuery: "question",
      rerankDocuments: ["only"],
    })
  ).rejects.toThrow("无效的排序");
  expect(seen).toHaveLength(1);
  expect(seen[0].url).toContain("/rerank");
});

it("falls back a virtual rerank in configured order and attributes the actual result", async () => {
  const first = profile("openai-compatible", "ranker");
  first.models[0].capabilities!.rerank = true;
  const backup = {
    ...structuredClone(first),
    id: "backup",
    baseUrl: origin + "/backup/v1",
    apiKeys: ["backup-key"],
  };
  const logical: LlmProfile = {
    id: "logical-rank",
    name: "logical",
    enabled: true,
    type: "virtual",
    baseUrl: "",
    apiKeys: [],
    virtualChannel: {
      mode: "failover",
      members: [first.id, backup.id],
      maxAttempts: 2,
      totalTimeoutMs: 3000,
    },
    models: [
      {
        id: "logical-ranker",
        name: "logical",
        capabilities: { rerank: true },
        virtualBindings: {
          rerank: [first, backup].map((member) => ({
            profileId: member.id,
            modelId: "ranker",
          })),
        },
      },
    ],
  };
  profiles = [logical, first, backup];
  respond = (request, response) => {
    if (request.url.startsWith("/openai-compatible/"))
      response.writeHead(503).end("fixture unavailable");
    else
      response.end(
        JSON.stringify({ results: [{ index: 1, relevance_score: 0.95 }] })
      );
  };
  const scope = await service.createScope({
    ...options(),
    onChannelExecution: vi.fn(),
  });
  const result = await scope.sendRequest({
    profileId: logical.id,
    modelId: "logical-ranker",
    rerankQuery: "question",
    rerankDocuments: ["first", "second"],
  });
  expect(result.rerank?.results).toMatchObject([
    { index: 1, relevanceScore: 0.95 },
  ]);
  expect(result.channelExecution).toMatchObject({
    operation: "rerank",
    actual: { profileId: backup.id },
    attempts: [
      { profileId: first.id, status: "error" },
      { profileId: backup.id, status: "success" },
    ],
  });
  expect(seen.map((request) => request.body.query)).toEqual([
    "question",
    "question",
  ]);
  expect(seen[1].headers.authorization).toBe("Bearer backup-key");
});

// Protects the dedicated STT public contract and successful key/capture lifecycle previously bypassed by early return.
it("executes transcription multipart via the shared owner with an explicit model endpoint and structured result", async () => {
  const member = profile("audiocpp", "asr");
  member.models[0].capabilities = { asr: true };
  member.models[0].routing = {
    bindings: {
      transcription: {
        adapterId: "openai-audio-transcriptions",
        endpoint: "/custom/transcriptions",
        source: "manual",
      },
    },
  };
  profiles = [member];
  selectedKey = "owner-stt-key";
  const complete = vi.fn(),
    captured = vi.fn(),
    execution = vi.fn();
  const scope = await service.createScope({
    ...options(),
    onChannelExecution: execution,
  });
  const result = await scope.sendRequest({
    profileId: member.id,
    modelId: "asr",
    transcriptionInput: {
      audio: {
        kind: "base64",
        data: "data:audio/wav;base64,UklGRg==",
        mediaType: "audio/wav",
        filename: "clip.wav",
      },
      language: "zh",
      prompt: "terms",
    },
    requestId: "stt-business",
    requestCapture: () => ({
      observer: { onRequest: captured },
      complete,
      error: vi.fn(),
    }),
  });
  expect(result).toMatchObject({
    content: "fixture transcript",
    transcription: {
      text: "fixture transcript",
      language: "zh",
      duration: 1.5,
      segments: [{ text: "fixture transcript" }],
    },
    channelExecution: {
      operation: "transcription",
      attempts: [
        { adapterId: "openai-audio-transcriptions", status: "success" },
      ],
    },
  });
  expect(seen).toHaveLength(1);
  expect(seen[0].url).toBe("/audiocpp/v1/custom/transcriptions");
  expect(seen[0].headers.authorization).toBe("Bearer owner-stt-key");
  for (const field of [
    'name="model"',
    "asr",
    'name="file"; filename="clip.wav"',
    "RIFF",
    'name="language"',
    "zh",
    'name="prompt"',
    "terms",
  ])
    expect(seen[0].body).toContain(field);
  expect(captured).toHaveBeenCalledWith(
    expect.objectContaining({ requestId: "stt-business" })
  );
  expect(complete).toHaveBeenCalledWith(
    expect.objectContaining({ transcription: result.transcription })
  );
  expect(
    calls
      .filter((c) => c.method === "llm.keys.execute")
      .map((c) => c.params.method)
  ).toEqual(["pick", "success"]);
});
it("replays the same audio and hints on virtual transcription failover and attributes both physical keys", async () => {
  const primary = profile("openai-compatible", "asr");
  primary.models[0].capabilities = { asr: true };
  const backup = {
    ...structuredClone(primary),
    id: "backup",
    baseUrl: origin + "/backup/v1",
    apiKeys: ["backup-stt-key"],
  };
  const logical: LlmProfile = {
    id: "logical-stt",
    name: "logical",
    type: "virtual",
    baseUrl: "",
    apiKeys: [],
    enabled: true,
    virtualChannel: {
      mode: "failover",
      members: [primary.id, backup.id],
      maxAttempts: 2,
      totalTimeoutMs: 3000,
    },
    models: [
      {
        id: "logical-asr",
        name: "asr",
        capabilities: { asr: true },
        virtualBindings: {
          transcription: [primary, backup].map((p) => ({
            profileId: p.id,
            modelId: "asr",
          })),
        },
      },
    ],
  };
  profiles = [logical, primary, backup];
  const original = respond;
  respond = (req, res) => {
    if (!req.url.includes("backup")) {
      res.writeHead(503).end("fixture unavailable");
      return;
    }
    original(req, res);
  };
  const scope = await service.createScope({
    ...options(),
    onChannelExecution: vi.fn(),
  });
  const result = await scope.sendRequest({
    profileId: logical.id,
    modelId: "logical-asr",
    transcriptionInput: {
      audio: {
        kind: "bytes",
        data: new TextEncoder().encode("RIFF"),
        filename: "clip.wav",
      },
      language: "zh",
      prompt: "same hint",
    },
  });
  expect(result.content).toBe("fixture transcript");
  expect(result.channelExecution).toMatchObject({
    operation: "transcription",
    actual: { profileId: "backup", modelId: "asr" },
    attempts: [
      { profileId: primary.id, status: "error" },
      { profileId: "backup", status: "success" },
    ],
  });
  expect(seen).toHaveLength(2);
  for (const req of seen) {
    expect(req.url.endsWith("/audio/transcriptions")).toBe(true);
    for (const value of ["RIFF", "same hint", "zh"])
      expect(req.body).toContain(value);
  }
  expect(seen.map((req) => req.headers.authorization)).toEqual([
    "Bearer fixture-key",
    "Bearer backup-stt-key",
  ]);
  expect(
    calls
      .filter((c) => c.method === "llm.keys.execute")
      .map((c) => c.params.method)
  ).toEqual(["pick", "failure", "pick", "success"]);
});

// Unified embeddings now share middleware dispatch, key success and request-capture lifecycle with Chat.
it.each(["openai-compatible", "gemini"] as const)(
  "executes unified %s embeddings with owner keys and diagnostics",
  async (type) => {
    const member = profile(type, "embedder");
    member.models[0].capabilities = { embedding: true };
    profiles = [member];
    selectedKey = "owner-embedding-key";
    const scope = await service.createScope({
      ...options(),
      onChannelExecution: vi.fn(),
    });
    const complete = vi.fn(),
      requestSeen = vi.fn();
    const result = await scope.sendRequest({
      profileId: member.id,
      modelId: "embedder",
      embeddingInput: "fixture text",
      requestId: "unified-embedding",
      requestCapture: () => ({
        observer: { onRequest: requestSeen },
        complete,
        error: vi.fn(),
      }),
    });
    expect(result).toMatchObject({
      content: "[Embedding] 已成功生成向量，维度: 2",
      usage: { completionTokens: 0 },
      channelExecution: {
        operation: "embedding",
        actual: { profileId: member.id },
      },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toMatch(
      type === "gemini" ? /embedContent/ : /embeddings/
    );
    expect(JSON.stringify(seen[0].body)).toContain("fixture text");
    if (type === "gemini")
      expect(seen[0].headers["x-goog-api-key"]).toBe("owner-embedding-key");
    else
      expect(seen[0].headers.authorization).toBe("Bearer owner-embedding-key");
    expect(requestSeen).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({ content: result.content })
    );
    expect(calls).toContainEqual(
      expect.objectContaining({
        method: "llm.keys.execute",
        params: expect.objectContaining({
          method: "success",
          profileId: member.id,
        }),
      })
    );
  }
);
it("routes unified virtual embeddings through their bound member and rejects incompatible multi-target requests", async () => {
  const member = profile("openai-compatible", "physical-vector");
  member.models[0].capabilities!.embedding = true;
  const logical = embeddingChannel(member);
  profiles = [logical, member];
  const scope = await service.createScope({
    ...options(),
    onChannelExecution: vi.fn(),
  });
  const request = {
    profileId: logical.id,
    modelId: "logical-embedding",
    embeddingInput: ["first", "second"],
  };
  const result = await scope.sendRequest(request);
  expect(result.channelExecution).toMatchObject({
    operation: "embedding",
    requested: { profileId: logical.id },
    actual: { profileId: member.id },
    attempts: [{ profileId: member.id, status: "success" }],
  });
  expect(seen.map((value) => value.body.input)).toEqual([["first", "second"]]);
  const backup = { ...structuredClone(member), id: "backup" };
  logical.virtualChannel!.members.push(backup.id);
  logical.models[0].virtualBindings!.embedding!.push({
    profileId: backup.id,
    modelId: "physical-vector",
  });
  profiles.push(backup);
  const next = await service.createScope({
    ...options(),
    onChannelExecution: vi.fn(),
  });
  await expect(next.sendRequest(request)).rejects.toMatchObject({
    name: "ChannelConfigurationError",
  });
  expect(seen).toHaveLength(1);
});
it("cancels a unified embedding after dispatch without reporting key failure", async () => {
  profiles = [profile("openai-compatible", "embedder")];
  profiles[0].models[0].capabilities = { embedding: true };
  respond = (_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.write('{"data":[');
  };
  const scope = await service.createScope({
    ...options(),
    onChannelExecution: vi.fn(),
  });
  const abort = new AbortController();
  let observed!: () => void;
  const started = new Promise<void>((resolve) => {
    observed = resolve;
  });
  requestObserved = observed;
  const pending = scope.sendRequest({
    profileId: profiles[0].id,
    modelId: "embedder",
    embeddingInput: "cancel",
    signal: abort.signal,
  });
  const rejected = expect(pending).rejects.toMatchObject({
    name: "AbortError",
  });
  await started;
  abort.abort(new DOMException("fixture cancellation", "AbortError"));
  await rejected;
  expect(seen).toHaveLength(1);
  expect(
    calls.filter(
      (call) =>
        call.method === "llm.keys.execute" && call.params.method === "failure"
    )
  ).toEqual([]);
});
