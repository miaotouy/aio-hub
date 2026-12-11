// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { LlmTransport } from "@aiohub/llm-core";
import { CallLogService } from "./service";
import { ChannelModelServices } from "../../llm-apis/execution/modelServices";
import { createLlmTransport } from "../../llm-apis/transports/transport";
import { ensureResponseOk, LlmApiError } from "../../llm-apis/errors";
import type { LlmProfile } from "../../types/llm-profiles";
import type { CallLogDetail, CallRecord } from "../../shared/runtime/call-logs";

const secrets = "fixture-secret";
const primary: LlmProfile = {
  id: "a",
  name: "A",
  baseUrl: `https://a.example/v1?key=${secrets}`,
  enabled: true,
  type: "openai-compatible",
  apiKeys: [secrets],
  models: [{ id: "a-model", name: "A model" }],
};
const backup: LlmProfile = {
  ...primary,
  id: "b",
  name: "B",
  baseUrl: "https://b.example/v1",
  models: [{ id: "b-model", name: "B model" }],
};
const virtual: LlmProfile = {
  ...primary,
  id: "v",
  name: "Virtual",
  baseUrl: "",
  apiKeys: [],
  type: "virtual",
  virtualChannel: {
    mode: "failover",
    members: ["a", "b"],
    maxAttempts: 2,
    totalTimeoutMs: 5000,
  },
  models: [
    {
      id: "v-model",
      name: "Virtual model",
      virtualBindings: {
        chat: [primary, backup].map((profile) => ({
          profileId: profile.id,
          modelId: profile.models[0].id,
        })),
      },
    },
  ],
};
const headers = {
  appName: "fixture",
  appVersion: "1",
  userAgent: "fixture",
  secChUa: "",
  secChUaPlatform: "",
  acceptLanguage: "zh-CN",
};
const request = {
  profileId: "v",
  modelId: "v-model",
  requestId: "repeatable-request",
  messages: [{ role: "user" as const, content: secrets }],
  stream: true,
  onStream() {},
};
const usage = (input: number, output: number) => ({
  prompt_tokens: input,
  completion_tokens: output,
  total_tokens: input + output,
  prompt_tokens_details: { cached_tokens: 0 },
});
const frame = (value: object) => `data: ${JSON.stringify(value)}\n\n`;
const reply: LlmTransport["send"] = async (wire, { requestId, observer }) => {
  observer?.onRequest?.({ requestId, request: wire, startedAt: Date.now() });
  const isPrimary = new URL(wire.url).hostname === "a.example";
  const responseHeaders = {
    "x-request-id": "test-upstream",
    authorization: secrets,
  };
  observer?.onResponseStart?.({
    requestId,
    status: isPrimary ? 429 : 200,
    statusText: "",
    startedAt: Date.now(),
    headers: responseHeaders,
  });
  if (isPrimary) {
    observer?.onUsage?.({
      requestId,
      usage: {
        promptTokens: 10,
        completionTokens: 0,
        totalTokens: 0,
        providerUsageStatus: "partial",
        reportedUsageFields: { prompt_tokens: 10 },
      },
    });
    throw new LlmApiError(secrets, 429, "Rate limited", secrets);
  }
  async function* body() {
    let text: string;
    if (/embeddings\/?$/.test(new URL(wire.url).pathname)) {
      text = JSON.stringify({
        object: "list",
        model: "fixture-model",
        data: [{ object: "embedding", index: 0, embedding: [1, 2, 3] }],
        usage: { prompt_tokens: 0, total_tokens: 0 },
      });
    } else if (wire.url.includes("/models")) {
      text = JSON.stringify({ data: [{ id: "fixture-model" }] });
    } else if (!wire.streaming) {
      text = JSON.stringify({
        choices: [
          {
            message: { role: "assistant", content: "fixture body" },
            finish_reason: "stop",
          },
        ],
        usage: usage(20, 3),
      });
    } else {
      text =
        frame({ id: "response", choices: [], usage: usage(12, 0) }) +
        frame({
          id: "response",
          choices: [
            {
              index: 0,
              delta: { content: "fixture body" },
              finish_reason: "stop",
            },
          ],
        }) +
        frame({ id: "response", choices: [], usage: usage(20, 3) }) +
        "data: [DONE]\n\n";
    }
    const chunk = new TextEncoder().encode(text);
    observer?.onResponseChunk?.({ requestId, chunk, receivedAt: Date.now() });
    yield chunk;
  }
  return {
    headers: responseHeaders,
    status: 200,
    statusText: "",
    body: body(),
  };
};

let tmp: string, root: string, logs: CallLogService;
const query = () => ({ from: Date.now() - 60_000, to: Date.now() + 1000 });
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "aio-call-log-"));
  root = path.join(tmp, "private");
  logs = new CallLogService(root);
});
afterEach(async () => {
  await logs.shutdown();
  await fs.rm(tmp, { recursive: true, force: true });
});
function models(callLogs = logs, transport = reply) {
  return new ChannelModelServices({
    callLogs,
    loadConfiguration: async () => ({
      revision: "fixture",
      profiles: [primary, backup, virtual],
    }),
    keys: {
      pickKey: async (p) => p.apiKeys[0],
      reportSuccess: async () => {},
      reportFailure: async () => {},
    },
    createTransport: () => ({ send: transport, dispose() {} }),
    diagnostics: {
      logger: { debug() {}, info() {}, warn() {} },
      errors: { error() {}, warn() {} },
    },
  });
}

it("groups fallbacks by invocation, retains failed-attempt usage, and aggregates the selected physical channel", async () => {
  let duringRetry: CallRecord | undefined;
  const service = models(logs, async (wire, options) => {
    if (options.requestId === `${request.requestId}:channel:2`) {
      [duringRetry] = (
        await logs.list({ filter: { ...query(), profileId: "a" } })
      ).rows;
    }
    return reply(wire, options);
  });
  const scope = await service.createScope({ headers });
  try {
    await Promise.all([
      scope.sendRequest(request, {
        toolId: "translator",
        purpose: "translate",
      }),
      scope.sendRequest(
        { ...request, profileId: "b", modelId: "b-model" },
        {
          toolId: "llm-chat",
          sessionId: "chat",
          nodeId: "node",
          purpose: "regen-title",
        }
      ),
    ]);
    const all = await logs.list({
      filter: { ...query(), requestId: request.requestId },
    });
    expect(duringRetry).toMatchObject({
      status: "running",
      attemptCount: 1,
      lastTarget: { profileId: "a" },
      usage: { input: 10, output: null, status: "partial" },
    });
    expect(all.rows).toHaveLength(2);
    expect(all.rows[0].callId).not.toBe(all.rows[1].callId);
    const filter = { ...query(), profileId: "a" };
    const filtered = await logs.list({ filter, upperId: all.upperId });
    expect(filtered.rows).toMatchObject([
      {
        status: "succeeded",
        attemptCount: 2,
        context: { toolId: "translator" },
        usage: { input: 30, output: 3, status: "partial" },
        resultUsage: { input: 20, output: 3 },
      },
    ]);
    const detail = await logs.get({ callId: filtered.rows[0].callId });
    expect(detail?.attempts).toMatchObject([
      {
        attemptIndex: 1,
        requestId: "repeatable-request:channel:1",
        status: "failed",
        retryAction: "retry",
        errorCode: "HTTP_429",
        endpointOrigin: "https://a.example",
        usage: { input: 10, output: null },
      },
      {
        attemptIndex: 2,
        status: "succeeded",
        httpStatus: 200,
        upstreamRequestId: "test-upstream",
        usage: { input: 20, output: 3, cacheRead: 0 },
      },
    ]);
    expect(JSON.stringify(detail)).not.toContain(secrets);
    expect(JSON.stringify(detail)).not.toContain("fixture body");
    const destination = path.join(tmp, "detail.json");
    for (const selection of [
      { callId: filtered.rows[0].callId },
      { filter, upperId: all.upperId },
    ]) {
      expect(
        await logs.export({ ...selection, format: "json", destination })
      ).toEqual({ count: 1 });
      expect(JSON.parse(await fs.readFile(destination, "utf8"))).toEqual([
        JSON.parse(JSON.stringify(detail)),
      ]);
    }
    expect(await logs.stats({ filter, upperId: all.upperId })).toMatchObject({
      counts: { succeeded: 1, failed: 0 },
      usage: { input: 10, output: null },
      completedHttpAttempts: 1,
      reportedAttempts: 0,
      channels: [{ id: "a", count: 1, failed: 1 }],
      cache: { comparable: 0, knownInput: 1 },
    });
    const rankingQuery = { filter: query(), upperId: all.upperId };
    expect(
      await logs.rankings({
        ...rankingQuery,
        dimension: "modelId",
        metric: "tokens",
      })
    ).toMatchObject({
      total: 56,
      rows: [
        { id: "v-model", value: 33 },
        { id: "b-model", value: 23 },
      ],
    });
    expect(
      await logs.rankings({
        ...rankingQuery,
        dimension: "profileId",
        metric: "count",
      })
    ).toMatchObject({
      total: 3,
      rows: [
        { id: "b", value: 2 },
        { id: "a", value: 1 },
      ],
    });
    expect(
      await logs.rankings({
        ...rankingQuery,
        dimension: "toolId",
        metric: "count",
      })
    ).toMatchObject({
      total: 2,
      rows: [
        { id: "llm-chat", value: 1 },
        { id: "translator", value: 1 },
      ],
    });
    expect(
      await logs.rankings({
        ...rankingQuery,
        filter,
        dimension: "toolId",
        metric: "tokens",
      })
    ).toMatchObject({
      total: 10,
      rows: [{ id: "translator", value: 10 }],
    });
    expect(await logs.facets({ filter, upperId: all.upperId })).toMatchObject({
      channels: [{ id: "a" }, { id: "b" }],
    });
  } finally {
    await service.shutdown();
  }
});

it("ranks only the selected snapshot and uses the full total for a capped leaderboard", async () => {
  const startedAt = Date.now();
  const filter = { from: startedAt, to: startedAt + 1, sourceKind: "business" };
  const add = (
    i: number,
    at = startedAt,
    sourceKind: "business" | "diagnostic" = "business"
  ) => {
    logs.start({
      id: 0,
      callId: `call-${i}`,
      context: { sourceKind },
      requested: {
        profileId: "fixture",
        modelId: `model-${String(i).padStart(2, "0")}`,
      },
      operation: "chat",
      startedAt: at,
      outputObserved: false,
      status: "running",
      attemptCount: 0,
    });
  };
  for (let i = 0; i < 21; i++) add(i);
  add(21, filter.to);
  add(22, startedAt, "diagnostic");
  const { upperId } = await logs.list({ filter });
  add(23);
  const result = await logs.rankings({
    filter,
    upperId,
    dimension: "modelId",
    metric: "count",
  });
  expect(result.total).toBe(21);
  expect(result.rows.map(({ id }) => id)).toEqual(
    Array.from({ length: 20 }, (_, i) => `model-${String(i).padStart(2, "0")}`)
  );
});

it("counts dispatched requests and keeps only safe upstream IDs on HTTP failure", async () => {
  let preparationFails = true;
  const queryKey = "fixture-query-credential";
  let upstreamId = "request-on-429";
  const transport = createLlmTransport({
    serializeJson: async (value) => {
      if (preparationFails) throw new Error("serialization failed");
      return JSON.stringify(value);
    },
    fetch: async () =>
      new Response("rate limited", {
        status: 429,
        headers: { "x-request-id": upstreamId },
      }),
    ensureResponseOk,
  });
  const service = models(logs, (wire, options) => {
    const url = new URL(wire.url);
    url.searchParams.set("access_token", queryKey);
    return transport.send({ ...wire, url: url.href }, options);
  });
  const scope = await service.createScope({ headers });
  const attempt = async (requestId: string) => {
    await expect(
      scope.sendRequest({
        ...request,
        requestId,
        profileId: "b",
        modelId: "b-model",
      })
    ).rejects.toThrow();
    const [row] = (await logs.list({ filter: { ...query(), requestId } })).rows;
    return (await logs.get({ callId: row.callId }))!.attempts[0];
  };
  try {
    expect(await attempt("before-fetch")).toMatchObject({
      httpRequestCount: 0,
    });
    preparationFails = false;
    expect(await attempt("upstream-error")).toMatchObject({
      httpRequestCount: 1,
      httpStatus: 429,
      upstreamRequestId: upstreamId,
    });
    upstreamId = queryKey;
    const echoed = await attempt("echoed-credential");
    expect(echoed.httpStatus).toBe(429);
    expect(echoed.upstreamRequestId).toBeUndefined();
    expect(await logs.stats({ filter: query() })).toMatchObject({
      completedHttpAttempts: 2,
    });
  } finally {
    await service.shutdown();
  }
});

it("keeps partial output and fails a VCP incomplete frame even when DONE is in the same read", async () => {
  const response =
    frame({ choices: [{ delta: { reasoning_content: "working" } }] }) +
    frame({ choices: [{ delta: { content: "partial" } }] }) +
    frame({
      vcp_incomplete: true,
      choices: [{ delta: { content: "[stall]" }, finish_reason: "stop" }],
    }) +
    "data: [DONE]\n\n";
  const wire = createLlmTransport({
    serializeJson: async (v) => JSON.stringify(v),
    fetch: async () =>
      new Response(response, {
        headers: { "content-type": "text/event-stream" },
      }),
    ensureResponseOk,
  });
  const service = models(logs, (request, options) =>
    wire.send(request, options)
  );
  const text: string[] = [],
    reasoning: string[] = [];
  try {
    const scope = await service.createScope({ headers });
    await expect(
      scope.sendRequest({
        ...request,
        profileId: "b",
        modelId: "b-model",
        onStream: (delta) => text.push(delta),
        onReasoningStream: (delta) => reasoning.push(delta),
      })
    ).rejects.toThrow("上游响应未完成");
    expect(text.join("")).toBe("partial[stall]");
    expect(reasoning.join("")).toBe("working");
    const [row] = (await logs.list({ filter: query() })).rows;
    expect(row).toMatchObject({
      status: "failed",
      errorCode: "UPSTREAM_INCOMPLETE",
      outputObserved: true,
    });
    expect((await logs.get({ callId: row.callId }))?.attempts).toMatchObject([
      {
        status: "failed",
        httpStatus: 200,
        errorCode: "UPSTREAM_INCOMPLETE",
        httpRequestCount: 1,
      },
    ]);
  } finally {
    await service.shutdown();
  }
});

it("preserves HTTP success and wire progress when a partial SSE response resets", async () => {
  const chunk = new TextEncoder().encode(": heartbeat\n\n");
  let sent = false;
  const transport = createLlmTransport({
    serializeJson: async (value) => JSON.stringify(value),
    fetch: async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            if (sent)
              controller.error(
                Object.assign(new Error(secrets), { code: "ECONNRESET" })
              );
            else {
              sent = true;
              controller.enqueue(chunk);
            }
          },
        }),
        {
          headers: {
            "content-type": "text/event-stream",
            "x-request-id": "broken-stream",
          },
        }
      ),
    ensureResponseOk,
  });
  const service = models(logs, (wire, options) =>
    transport.send(wire, options)
  );
  try {
    const scope = await service.createScope({ headers });
    await expect(
      scope.sendRequest({ ...request, profileId: "b", modelId: "b-model" })
    ).rejects.toThrow();
    const [row] = (await logs.list({ filter: query() })).rows;
    const detail = await logs.get({ callId: row.callId });
    expect(detail?.attempts).toMatchObject([
      {
        status: "failed",
        httpStatus: 200,
        upstreamRequestId: "broken-stream",
        errorCode: "NETWORK",
        streamReadFailure: {
          receivedBytes: chunk.byteLength,
          code: "ECONNRESET",
          silentMs: expect.any(Number),
        },
      },
    ]);
    expect(JSON.stringify(detail)).not.toContain(secrets);
  } finally {
    await service.shutdown();
  }
});

it("records diagnostic discovery and distinguishes upstream zero from missing Embedding output", async () => {
  const service = models();
  const scope = await service.createScope({ headers });
  try {
    await scope.sendEmbedding(
      "b",
      { modelId: "b-model", input: "fixture" },
      { toolId: "knowledge-base" }
    );
    const probe = await service.createProbeScope({ headers }, backup);
    await probe.sendModelList("b", { requestId: "discovery" });
    const business = await logs.list({
      filter: { ...query(), sourceKind: "business" },
    });
    expect(
      await logs.rankings({
        filter: query(),
        dimension: "toolId",
        metric: "tokens",
      })
    ).toEqual({
      total: 0,
      rows: [{ id: "knowledge-base", label: null, value: 0 }],
    });
    expect(business.rows).toMatchObject([
      {
        operation: "embedding",
        context: { toolId: "knowledge-base" },
        usage: { input: 0, output: null, total: 0 },
      },
    ]);
    const diagnostic = await logs.list({
      filter: { ...query(), sourceKind: "diagnostic" },
    });
    expect(diagnostic.rows).toMatchObject([
      {
        operation: "models",
        requested: { profileId: "b" },
        status: "succeeded",
        usage: { status: "missing" },
      },
    ]);
    expect(diagnostic.rows[0].requested.modelId).toBeUndefined();
  } finally {
    await service.shutdown();
  }
});

it("keeps admitted calls through a capture toggle and finds interrupted history after reopening", async () => {
  const record = (fields: Partial<CallRecord> = {}): CallRecord => ({
    id: 0,
    callId: crypto.randomUUID(),
    startedAt: Date.now(),
    status: "running",
    operation: "chat",
    attemptCount: 0,
    outputObserved: false,
    requested: { profileId: "a" },
    context: { sourceKind: "business" },
    ...fields,
  });
  const admitted = record();
  const running = record();
  logs.start(admitted);
  logs.start(running);
  await logs.updateSettings({ enabled: false, retentionDays: 7 });
  logs.start(record());
  logs.save({ ...admitted, status: "succeeded" });
  expect((await logs.list({ filter: query() })).rows).toHaveLength(2);
  expect(await logs.clear({ range: query() })).toEqual({ deleted: 1 });
  await logs.shutdown();
  logs = new CallLogService(root);
  expect(await logs.getSettings()).toEqual({
    settings: { enabled: false, retentionDays: 7 },
    saveWarning: false,
  });
  expect((await logs.list({ filter: query() })).rows).toMatchObject([
    { callId: running.callId, status: "interrupted" },
  ]);
  expect(
    (await logs.get({ callId: running.callId }))?.call.finishedAt
  ).toBeUndefined();
});

it("keeps model execution available when log storage cannot be opened", async () => {
  const failedRoot = path.join(tmp, "file-instead-of-directory");
  await fs.writeFile(failedRoot, "unrelated");
  const failedLogs = new CallLogService(failedRoot);
  const service = models(failedLogs);
  const scope = await service.createScope({ headers });
  try {
    await expect(
      scope.sendRequest({ ...request, profileId: "b", modelId: "b-model" })
    ).resolves.toMatchObject({ content: "fixture body" });
    expect(await failedLogs.getSettings()).toMatchObject({ saveWarning: true });
  } finally {
    await service.shutdown();
    await failedLogs.shutdown();
  }
});

it("exports the fixed query over multiple batches and treats spreadsheet formulas as text", async () => {
  const startedAt = Date.now();
  const add = async (label: string) => {
    const record: CallRecord = {
      id: 0,
      callId: crypto.randomUUID(),
      startedAt,
      status: "running",
      operation: "chat",
      attemptCount: 0,
      outputObserved: false,
      requested: { profileId: "a", profileName: label },
      context: { sourceKind: "business" },
    };
    logs.start(record);
    logs.save({ ...record, status: "succeeded" });
  };
  for (let i = 0; i < 401; i++) await add(i === 5 ? "=SUM(1,2)" : `row-${i}`);
  const filter = query();
  const first = await logs.list({ filter });
  expect(first.rows).toHaveLength(50);
  await add("inserted-after-snapshot");
  const next = await logs.list({
    filter,
    upperId: first.upperId,
    cursor: first.next,
  });
  expect(next.rows[0].id).toBe(first.rows[49].id - 1);
  const destination = path.join(tmp, "export.csv");
  expect(
    await logs.export({ destination, filter, upperId: first.upperId })
  ).toEqual({ count: 401 });
  const output = await fs.readFile(destination, "utf8");
  expect(output.split("\r\n").filter(Boolean)).toHaveLength(402);
  expect(output).toContain(`"'=SUM(1,2)"`);
  expect(output).not.toContain("inserted-after-snapshot");
  const json = path.join(tmp, "details.json");
  expect(
    await logs.export({
      destination: json,
      format: "json",
      filter,
      upperId: first.upperId,
    })
  ).toEqual({ count: 401 });
  const details = JSON.parse(await fs.readFile(json, "utf8"));
  expect(details.map((d: CallLogDetail) => d.call.id)).toEqual(
    Array.from({ length: 401 }, (_, i) => first.upperId - i)
  );
}, 30_000);

it("uses native tool arguments as first output and attributes a failover only to the physical attempts", async () => {
  let clock = 1000;
  const mockClock = vi
    .spyOn(performance, "now")
    .mockImplementation(() => clock);
  const transport: LlmTransport["send"] = async (wire, options) => {
    if (new URL(wire.url).hostname === "a.example") {
      clock += 100;
      return reply(wire, options);
    }
    options.observer?.onRequest?.({
      requestId: options.requestId,
      request: wire,
      startedAt: Date.now(),
    });
    async function* body() {
      const bytes = (delta: object) =>
        new TextEncoder().encode(frame({ choices: [{ delta }] }));
      clock += 100;
      yield bytes({
        role: "assistant",
        tool_calls: [{ index: 0, id: "call_only" }],
      });
      clock += 1900;
      yield bytes({
        tool_calls: [
          { index: 0, function: { name: "lookup", arguments: "{}" } },
        ],
      });
      clock += 4000;
      yield new TextEncoder().encode(
        frame({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }) +
          frame({
            choices: [],
            usage: {
              ...usage(12, 3200),
              completion_tokens_details: { reasoning_tokens: 3000 },
            },
          }) +
          "data: [DONE]\n\n"
      );
    }
    return { headers: {}, status: 200, statusText: "", body: body() };
  };
  const service = models(logs, transport);
  try {
    const scope = await service.createScope({ headers });
    const task = {
      id: "turn",
      moduleId: "llm-chat",
      agentId: "agent",
      agentName: "Assistant",
      startedAt: Date.now(),
      status: "running" as const,
    };
    logs.startSpeedTask(task);
    await scope.sendRequest(request, {
      toolId: "llm-chat",
      agentName: "Assistant",
      purpose: "chat",
      taskId: task.id,
      speedTask: { id: task.id, origin: clock },
    });
    logs.finishSpeedTask({ ...task, durationMs: 6100, status: "succeeded" });
    logs.finishSpeedTask({ ...task, durationMs: 0, status: "cancelled" });
    const range = query();
    const overview = await logs.speedOverview({ range });
    expect(overview).toMatchObject({
      models: [
        {
          name: "B model",
          samples: 1,
          firstOutput: { median: 2000 },
          generation: { median: 50, samples: 1 },
          requestRate: { median: 3200 / 6, samples: 1 },
          duration: { median: 6000 },
        },
      ],
      sources: [{ tasks: 1, duration: { median: 6100 }, calls: { median: 2 } }],
    });
    const timeline = await logs.speedDetail({
      range,
      selection: { kind: "task", id: task.id },
    });
    expect(timeline).toMatchObject({
      task: { status: "succeeded" },
      calls: [
        { attempt: { status: "failed", target: { profileId: "a" } } },
        {
          attempt: {
            status: "succeeded",
            target: { profileId: "b" },
            usage: { output: 3200, reasoning: 3000, cacheRead: 0 },
          },
        },
      ],
    });
    await logs.clear({ range });
    expect(await logs.speedOverview({ range })).toEqual({
      models: [],
      sources: [],
    });
  } finally {
    mockClock.mockRestore();
    await service.shutdown();
  }
});

it("includes non-streaming request rates in model and channel summaries", async () => {
  let clock = 1000;
  const mockClock = vi
    .spyOn(performance, "now")
    .mockImplementation(() => clock);
  const service = models(logs, async (wire, options) => {
    options.observer?.onRequest?.({
      requestId: options.requestId,
      request: wire,
      startedAt: Date.now(),
    });
    clock += 2000;
    async function* body() {
      yield new TextEncoder().encode(
        JSON.stringify({
          choices: [
            {
              message: { role: "assistant", content: "answer" },
              finish_reason: "stop",
            },
          ],
          usage: usage(10, 100),
        })
      );
    }
    return { headers: {}, status: 200, statusText: "OK", body: body() };
  });
  try {
    const scope = await service.createScope({ headers });
    const task = {
      id: "non-stream",
      moduleId: "llm-chat",
      startedAt: Date.now(),
      status: "running" as const,
    };
    logs.startSpeedTask(task);
    await scope.sendRequest(
      {
        ...request,
        profileId: "b",
        modelId: "b-model",
        stream: false,
        onStream: undefined,
      },
      {
        toolId: "llm-chat",
        taskId: task.id,
        speedTask: { id: task.id, origin: clock },
      }
    );
    const expected = {
      samples: 1,
      firstOutput: { median: null, samples: 0 },
      generation: { median: null, samples: 0 },
      requestRate: { median: 50, samples: 1 },
      duration: { median: 2000, samples: 1 },
    };
    expect(await logs.speedOverview({ range: query() })).toMatchObject({
      models: [{ ...expected, channels: [expected] }],
    });
  } finally {
    mockClock.mockRestore();
    await service.shutdown();
  }
});
