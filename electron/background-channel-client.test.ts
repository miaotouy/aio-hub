// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { storeGeneratedMedia } from "../src/tools/media-generator/services/storeGeneratedMedia";
import { ChannelTaskRuntime } from "../src/background-runtime/channel-tasks";
import { createBackgroundChannelClient } from "../src/services/background-channel-client";
import type { BackgroundChannelClientPorts } from "../src/services/background-channel-client";
import type { ChannelTaskSubmit } from "../src/background-runtime/channel-task-protocol";
import type { ChannelModelServices } from "../src/llm-apis/execution/modelServices";
import type { LlmRequestOptions, LlmResponse } from "../src/llm-apis/types";
import { hashApiKey } from "../src/utils/llm-secret/apiKeyHash";
import { LlmApiError, LlmProxyError } from "../src/llm-apis/errors";
const runtimes: ChannelTaskRuntime[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
});
const secret = "fixture-explicit-key";
function fixture(
  limits: ConstructorParameters<typeof ChannelTaskRuntime>[1] = {},
  importGeneratedMedia?: ConstructorParameters<
    typeof ChannelTaskRuntime
  >[0]["importGeneratedMedia"]
) {
  let resolve!: (value: LlmResponse) => void, reject!: (error: unknown) => void;
  const output = new Promise<LlmResponse>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  const sendRequest = vi.fn((options: LlmRequestOptions) => {
    options.signal!.addEventListener(
      "abort",
      () => reject(options.signal!.reason),
      { once: true }
    );
    return output;
  });
  type Scope = Awaited<ReturnType<ChannelModelServices["createScope"]>>;
  const scope: Scope = {
    revision: "configuration:1",
    getProfiles: () => [
      {
        id: "p",
        name: "fixture",
        type: "openai-compatible",
        enabled: true,
        baseUrl: "https://fixture.invalid/v1",
        apiKeys: [secret],
        models: [{ id: "m", name: "fixture" }],
      },
    ],
    sendRequest,
    sendEmbedding: vi.fn(),
    dispose: vi.fn(async () => {}),
  };
  const runtime = new ChannelTaskRuntime(
    { createScope: async () => scope, importGeneratedMedia },
    limits
  );
  runtimes.push(runtime);
  const preferences: ChannelTaskSubmit["scope"] = {
    headers: {
      appName: "fixture",
      appVersion: "1",
      userAgent: "fixture",
      secChUa: "",
      secChUaPlatform: "Windows",
      acceptLanguage: "zh-CN",
    },
  };
  const options: LlmRequestOptions = {
    profileId: "p",
    modelId: "m",
    messages: [{ role: "user", content: "hello" }],
    stream: true,
    requestId: "business-request",
  };
  const calls: Array<{ method: string; payload: unknown }> = [];
  const call: BackgroundChannelClientPorts["call"] = async (
    method,
    payload
  ) => {
    calls.push({ method, payload });
    const value = (() => {
      switch (method) {
        case "channels.getTaskInfo":
          return runtime.info();
        case "channels.submit":
          return runtime.submit(payload);
        case "channels.read":
          return runtime.read(payload);
        case "channels.readDiagnostics":
          return runtime.readDiagnostics(payload);
        case "channels.cancel":
          return runtime.cancel(payload);
        case "channels.release":
          return runtime.release(payload);
        default:
          throw Error(method);
      }
    })();
    return value as never;
  };
  const ports: BackgroundChannelClientPorts = {
    call,
    getScope: () => preferences,
    delay: async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
    },
  };
  const ready = async () => {
    await vi.waitFor(() => expect(sendRequest).toHaveBeenCalledOnce());
    return sendRequest.mock.calls[0][0];
  };
  return {
    runtime,
    ports,
    options,
    calls,
    resolve,
    reject,
    ready,
    sendRequest,
  };
}

it("returns original HTTP image addresses in a failed import receipt", async () => {
  const fixtureUrl = "https://cdn.fixture.invalid/image.webp?token=one%2Ftwo";
  const f = fixture({}, (output, options, response, signal) =>
    storeGeneratedMedia(
      {
        output,
        prompt: options.prompt ?? "",
        modelId: options.modelId,
        profileId: options.profileId,
        params: {},
      },
      response,
      {
        download: async () => {
          throw Error("unavailable");
        },
        importBytes: async () => {
          throw Error("unavailable");
        },
        writeDerived: vi.fn(),
        logger: { warn: vi.fn() },
      },
      signal
    )
  );
  const client = createBackgroundChannelClient({
    ...f.ports,
    call: async (method, payload) => {
      const value = await f.ports.call(method, payload);
      return method === "channels.read"
        ? JSON.parse(JSON.stringify(value))
        : value;
    },
  });
  const generation = client.sendRequest(
    { ...f.options, stream: false },
    { type: "image", taskId: "failed-import" }
  );
  const failed = expect(generation).rejects.toMatchObject({
    code: "MEDIA_IMPORT_FAILED",
    mediaAssetRetry: { images: [{ url: fixtureUrl, mimeType: "image/webp" }] },
  });
  await f.ready();
  f.resolve({
    content: "",
    images: [
      { url: fixtureUrl, mimeType: "image/webp" },
      { b64_json: "AQID" },
      { url: "file:///private.png" },
    ],
  });
  await failed;
});

// A lost acknowledgement must reconcile the same accepted task, with credentials represented only by saved-key references.
it("reconciles uncertain submit once and resolves a saved explicit key inside the owner", async () => {
  const f = fixture(),
    call = f.ports.call;
  f.ports.call = async (method, payload) => {
    const result = await call(method, payload);
    if (method === "channels.submit") throw Error("ack lost");
    return result;
  };
  const pending = createBackgroundChannelClient(f.ports).sendRequest({
    ...f.options,
    apiKey: secret,
  });
  const upstream = await f.ready();
  expect(upstream.apiKey).toBe(secret);
  expect(upstream.requestId).toBe("business-request");
  f.resolve({ content: "answer" });
  await expect(pending).resolves.toMatchObject({ content: "answer" });
  expect(
    f.calls.filter((item) => item.method === "channels.submit")
  ).toHaveLength(1);
  expect(
    f.calls.find((item) => item.method === "channels.submit")!.payload
  ).toMatchObject({ keyId: hashApiKey(secret) });
  expect(JSON.stringify(f.calls)).not.toContain(secret);
});

it("rejects stale explicit key references before sending upstream", async () => {
  const f = fixture();
  await expect(
    createBackgroundChannelClient(f.ports).sendRequest({
      ...f.options,
      apiKey: "removed-key",
    })
  ).rejects.toMatchObject({ code: "TASK_KEY_REFERENCE_INVALID" });
  expect(f.sendRequest).not.toHaveBeenCalled();
});

// Responses from VCP can have several response IDs; reconnect must fill the exact segment suffix, once.
it("fills stream cursor gaps preserving response boundaries and avoids replaying delivered text", async () => {
  const f = fixture({ maxEvents: 1 }),
    text: string[] = [],
    frames: unknown[] = [];
  let resumed = false;
  f.ports.delay = async () => {
    if (resumed) return;
    resumed = true;
    const upstream = await f.ready();
    upstream.onStream!("B");
    upstream.onResponseChunk!({
      responseId: "one",
      content: "B",
      finishReason: "stop",
    });
    upstream.onStream!("C");
    upstream.onResponseChunk!({
      responseId: "two",
      content: "C",
      finishReason: "stop",
    });
    f.resolve({ content: "ABC" });
  };
  const call = f.ports.call;
  let started = false;
  f.ports.call = async (method, payload) => {
    if (method === "channels.read" && !started) {
      started = true;
      const upstream = await f.ready();
      upstream.onStream!("A");
      upstream.onResponseChunk!({ responseId: "one", content: "A" });
    }
    return call(method, payload);
  };
  await expect(
    createBackgroundChannelClient(f.ports).sendRequest({
      ...f.options,
      onStream: (value) => text.push(value),
      onResponseChunk: (value) => frames.push(value),
    })
  ).resolves.toMatchObject({ content: "ABC" });
  expect(text.join("")).toBe("ABC");
  expect(frames).toEqual([
    expect.objectContaining({ responseId: "one", content: "A" }),
    expect.objectContaining({
      responseId: "one",
      content: "B",
      finishReason: "stop",
    }),
    expect.objectContaining({
      responseId: "two",
      content: "C",
      finishReason: "stop",
    }),
  ]);
});

it("recovers text-only provider snapshots when a consumer also supplies onResponseChunk", async () => {
  const f = fixture({ maxEvents: 1 }),
    stream = vi.fn(),
    frame = vi.fn();
  const call = f.ports.call;
  f.ports.call = async (method, payload) => {
    if (method === "channels.read") {
      const upstream = await f.ready();
      if (!stream.mock.calls.length) {
        upstream.onStream!("A");
        upstream.onStream!("B");
        f.resolve({ content: "AB" });
      }
    }
    return call(method, payload);
  };
  await expect(
    createBackgroundChannelClient(f.ports).sendRequest({
      ...f.options,
      onStream: stream,
      onResponseChunk: frame,
    })
  ).resolves.toMatchObject({ content: "AB" });
  expect(stream.mock.calls.flat().join("")).toBe("AB");
  expect(frame).not.toHaveBeenCalled();
});

// A disconnected renderer must leave the accepted request alive and surface its exact reference for later lookup.
it("preserves accepted task identity across read failure and owner replacement without resubmission", async () => {
  for (const error of [
    Error("bridge disconnected"),
    Object.assign(Error("owner replaced"), { code: "TASK_OWNER_CHANGED" }),
  ]) {
    const f = fixture(),
      call = f.ports.call;
    f.ports.call = async (method, payload) => {
      if (method === "channels.read") throw error;
      return call(method, payload);
    };
    const pending = createBackgroundChannelClient(f.ports).sendRequest(
      f.options
    );
    await expect(pending).rejects.toMatchObject({
      taskRef: expect.objectContaining({ ownerId: f.runtime.ownerId }),
    });
    await f.ready();
    expect(
      f.calls.filter((item) => item.method === "channels.submit")
    ).toHaveLength(1);
    expect(f.calls.some((item) => /cancel|release/.test(item.method))).toBe(
      false
    );
    expect(f.runtime.list()[0].status).toBe("running");
    f.resolve({ content: "still runs" });
  }
});

it("confirms explicit cancellation in the owner and preserves actionable error classifications", async () => {
  const f = fixture(),
    controller = new AbortController();
  const pending = createBackgroundChannelClient(f.ports).sendRequest({
    ...f.options,
    signal: controller.signal,
  });
  const upstream = await f.ready();
  controller.abort();
  await expect(pending).rejects.toMatchObject({
    name: "AbortError",
    code: "TASK_CANCELLED",
  });
  expect(upstream.signal!.aborted).toBe(true);
  for (const failure of [
    new LlmApiError("rejected", 429, ""),
    new LlmProxyError("proxy", 502, ""),
  ]) {
    const next = fixture();
    const result = createBackgroundChannelClient(next.ports).sendRequest(
      next.options
    );
    await next.ready();
    next.reject(failure);
    await expect(result).rejects.toBeInstanceOf(failure.constructor);
    await expect(result).rejects.toMatchObject({ status: failure.status });
  }
});

// Snapshot capture completion must observe response nodes created by stream callbacks, even when the trace read runs ahead.
it("watermarks diagnostics behind model events and completes capture after streamed response delivery", async () => {
  const f = fixture(),
    order: string[] = [],
    complete = vi.fn(() => order.push("complete")),
    raw = vi.fn();
  const call = f.ports.call;
  let capture: ReturnType<NonNullable<LlmRequestOptions["requestCapture"]>>;
  let sent = false;
  f.ports.call = async (method, payload) => {
    const result = await call(method, payload);
    if (method === "channels.read" && !sent) {
      sent = true;
      const upstream = await f.ready();
      capture = upstream.requestCapture!({
        actualProfileId: "p",
        actualModelId: "m",
        providerType: "openai-compatible",
        adapterId: "openai",
      });
      capture.observer!.onRequest!({
        requestId: "wire",
        startedAt: 1,
        request: {
          method: "POST",
          url: "https://fixture.invalid",
          headers: {},
          streaming: true,
          body: { kind: "json", value: { model: "m" } },
        },
      });
      upstream.onStream!("A");
      upstream.onResponseChunk!({ responseId: "one", content: "A" });
      capture.observer!.onResponseChunk!({
        requestId: "wire",
        receivedAt: 2,
        chunk: new TextEncoder().encode(`data: ${secret}\n`),
      });
      capture.complete({ content: "A" });
      f.resolve({ content: "A" });
    }
    return result;
  };
  await expect(
    createBackgroundChannelClient(f.ports).sendRequest({
      ...f.options,
      onResponseChunk: () => order.push("frame"),
      requestCapture: () => ({
        observer: { onResponseChunk: raw },
        complete,
        error: vi.fn(),
      }),
    })
  ).resolves.toMatchObject({ content: "A" });
  expect(order).toEqual(["frame", "complete"]);
  expect(complete).toHaveBeenCalledOnce();
  expect(
    raw.mock.calls
      .map(([event]) => new TextDecoder().decode(event.chunk))
      .join("")
  ).toBe("data: [REDACTED]\n");
});

it("keeps chat successful when diagnostic readers and callbacks fail", async () => {
  const f = fixture(),
    call = f.ports.call,
    warning = vi.fn();
  f.ports.warn = warning;
  f.ports.call = async (method, payload) => {
    if (method === "channels.readDiagnostics") throw Error("trace unavailable");
    return call(method, payload);
  };
  const pending = createBackgroundChannelClient(f.ports).sendRequest({
    ...f.options,
    requestCapture: () => {
      throw Error("capture failed");
    },
  });
  await f.ready();
  f.resolve({ content: "answer" });
  await expect(pending).resolves.toMatchObject({ content: "answer" });
  expect(warning).toHaveBeenCalled();
});

// A request that never reached the owner can retry only its original body and id.
it("retries the original submission after a confirmed missing task", async () => {
  const f = fixture(),
    call = f.ports.call,
    attempts: unknown[] = [];
  f.ports.call = async (method, payload) => {
    if (method === "channels.submit") {
      attempts.push(payload);
      if (attempts.length === 1) throw Error("not delivered");
    }
    return call(method, payload);
  };
  const pending = createBackgroundChannelClient(f.ports).sendRequest(f.options);
  await f.ready();
  f.resolve({ content: "once" });
  await expect(pending).resolves.toMatchObject({ content: "once" });
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
});

it("flushes completed captures before closing a truncated trace and isolates callback failures", async () => {
  const f = fixture(),
    call = f.ports.call,
    order: string[] = [],
    warning = vi.fn();
  f.ports.warn = warning;
  const pending = createBackgroundChannelClient({
    ...f.ports,
    call: async (method, payload) => {
      const result = await call(method, payload);
      return method === "channels.readDiagnostics"
        ? ({
            ...(result as object),
            truncated: !!(
              result as { events: Array<{ type: string }> }
            ).events.some((event) => event.type === "capture-complete"),
          } as never)
        : result;
    },
  }).sendRequest({
    ...f.options,
    onResponseChunk: () => order.push("frame"),
    requestCapture: () => ({
      observer: {
        onResponseChunk: () => {
          throw Error("observer failed");
        },
      },
      complete: () => {
        order.push("complete");
        throw Error("completion failed");
      },
      error: () => order.push("error"),
    }),
  });
  const upstream = await f.ready();
  const capture = upstream.requestCapture!({
    actualProfileId: "p",
    actualModelId: "m",
    providerType: "openai-compatible",
    adapterId: "openai",
  });
  upstream.onResponseChunk!({ responseId: "one", content: "A" });
  capture.observer!.onResponseChunk!({
    requestId: "wire",
    receivedAt: 2,
    chunk: new TextEncoder().encode("data: A\n"),
  });
  capture.complete({ content: "A" });
  f.resolve({ content: "A" });
  await expect(pending).resolves.toMatchObject({ content: "A" });
  expect(order).toEqual(["frame", "complete"]);
  expect(warning).toHaveBeenCalled();
});

it("preserves key unavailability reasons wrapped in channel execution errors", async () => {
  const f = fixture();
  const pending = createBackgroundChannelClient(f.ports).sendRequest(f.options);
  await f.ready();
  f.reject(
    Object.assign(Error("channel failed"), {
      name: "ChannelExecutionError",
      cause: Object.assign(Error("keys unavailable"), {
        name: "ApiKeyUnavailableError",
        reason: "all-enabled-circuit-broken",
        profileId: "p",
        retryAt: 1234,
      }),
    })
  );
  await expect(pending).rejects.toMatchObject({
    reason: "all-enabled-circuit-broken",
    profileId: "p",
    retryAt: 1234,
  });
});

// Inspector records hold diagnostic metadata by reference; decoded tool results must update existing reactive records.
it("updates Inspector tool metadata reactively and gives replayed stream chunks unique identities", async () => {
  const { reactive, watchSyncEffect } = await import("vue");
  const f = fixture(),
    timestamps: number[] = [];
  let requestMetadata: unknown;
  let decoded = 0,
    stop = () => {};
  f.ports.inspector = {
    enabled: () => true,
    makeToolDiagnostics: (value) => reactive(value),
    hooks: {
      onRequest: (event) => {
        requestMetadata = event.metadata;
        stop = watchSyncEffect(() => {
          decoded =
            event.metadata?.toolDiagnostics?.decodedToolCalls?.length ?? 0;
        });
      },
      onStream: (event) => timestamps.push(event.timestamp),
    },
  };
  f.options.inspectorContext = {
    purpose: "system-probe",
    probeKind: "inference",
  };
  const pending = createBackgroundChannelClient(f.ports).sendRequest(f.options);
  const upstream = await f.ready();
  const capture = upstream.requestCapture!({
    actualProfileId: "p",
    actualModelId: "m",
    providerType: "openai-compatible",
    adapterId: "openai-chat-completions",
    channelType: "aggregate-compatible",
    executionOperation: "chat",
    routeSource: "manual",
  });
  capture.observer!.onRequest!({
    requestId: "wire",
    startedAt: 1,
    request: {
      method: "POST",
      url: "https://fixture.invalid",
      headers: {},
      streaming: true,
    },
  });
  for (const content of ["A".repeat(100), "B".repeat(100)])
    capture.observer!.onResponseChunk!({
      requestId: "wire",
      receivedAt: 2,
      chunk: new TextEncoder().encode(content),
    });
  const response: LlmResponse = {
    content: "",
    toolCalls: [
      {
        id: "call-one",
        type: "function",
        function: { name: "lookup", arguments: "{}" },
      },
    ],
  };
  capture.complete(response);
  f.resolve(response);
  await pending;
  expect(requestMetadata).toMatchObject({
    purpose: "system-probe",
    probeKind: "inference",
    effectiveAdapterId: "openai-chat-completions",
    channelType: "aggregate-compatible",
    executionOperation: "chat",
    routeSource: "manual",
  });
  expect(decoded).toBe(1);
  expect(timestamps.length).toBeGreaterThanOrEqual(3);
  expect(new Set(timestamps).size).toBe(timestamps.length);
  stop();
});

it("delivers binary message content intact to the model owner", async () => {
  const f = fixture();
  const bytes = new Uint8Array([0, 1, 2, 255]);
  const pending = createBackgroundChannelClient(f.ports).sendRequest({
    ...f.options,
    messages: [
      {
        role: "user",
        content: [
          { type: "image", imageBase64: bytes.buffer },
          {
            type: "tool_result",
            toolResultId: "fixture",
            toolResultContent: [
              {
                type: "audio",
                source: {
                  type: "base64",
                  media_type: "audio/wav",
                  data: bytes.subarray(1, 3),
                },
              },
            ],
          },
        ],
      },
    ],
  });
  expect((await f.ready()).messages?.[0].content).toMatchObject([
    { imageBase64: "AAEC/w==" },
    {
      toolResultContent: [
        { source: { media_type: "audio/wav", data: "AQI=" } },
      ],
    },
  ]);
  f.resolve({ content: "ok" });
  await pending;
});

// Typed audio bytes must cross JSON RPC intact; task result consumption remains identical to Chat.
it("normalizes binary transcription audio for task admission and preserves structured transcripts", async () => {
  const f = fixture();
  const pending = createBackgroundChannelClient(f.ports).sendRequest({
    profileId: "p",
    modelId: "m",
    transcriptionInput: {
      audio: {
        kind: "bytes",
        data: new Uint8Array([0, 255, 128, 82, 73, 70, 70]),
        filename: "audio.wav",
      },
      language: "zh",
    },
  });
  const upstream = await f.ready();
  expect(upstream.transcriptionInput).toMatchObject({
    audio: { kind: "base64", data: "AP+AUklGRg==", filename: "audio.wav" },
    language: "zh",
  });
  f.resolve({
    content: "transcript",
    transcription: {
      text: "transcript",
      segments: [{ start: 0, end: 1, text: "transcript" }],
    },
  });
  await expect(pending).resolves.toMatchObject({
    transcription: { text: "transcript", segments: [{ end: 1 }] },
  });
  expect(f.runtime.list()).toEqual([]);
});

// Recovery leaves displayed output and the original durable record available for reconciliation.
it("keeps partial output and the original task when a restarted owner reports interruption", async () => {
  const f = fixture(),
    chunks: string[] = [];
  let delivered = false;
  const call = f.ports.call;
  const pending = createBackgroundChannelClient({
    ...f.ports,
    call: async (method, payload) => {
      const result = await call(method, payload);
      if (method === "channels.read") {
        const state =
          result as import("../src/background-runtime/channel-task-protocol").ChannelTaskRead;
        if (delivered)
          return {
            ...state,
            task: {
              ...state.task,
              status: "interrupted",
              resultAvailable: false,
            },
            resetRequired: false,
            events: [],
            cursor: (payload as { cursor: number }).cursor,
            error: {
              code: "TASK_INTERRUPTED",
              message: "后台执行已中断",
              retryable: false,
            },
          } as never;
        if (state.events.some((event) => event.type === "content"))
          delivered = true;
      }
      return result;
    },
  }).sendRequest({ ...f.options, onStream: (chunk) => chunks.push(chunk) });
  const upstream = await f.ready();
  upstream.onStream!("partial");
  await expect(pending).rejects.toMatchObject({
    code: "TASK_INTERRUPTED",
    retryable: false,
    taskRef: { ownerId: f.runtime.ownerId },
  });
  expect(chunks).toEqual(["partial"]);
  expect(
    f.calls.filter((value) => value.method === "channels.submit")
  ).toHaveLength(1);
  expect(
    f.calls.filter((value) => value.method === "channels.release")
  ).toHaveLength(0);
});
it("warns about a terminal record failure while returning the successful model result", async () => {
  const f = fixture(),
    warn = vi.fn(),
    call = f.ports.call;
  const pending = createBackgroundChannelClient({
    ...f.ports,
    warn,
    call: async (method, payload) => {
      const result = await call(method, payload);
      if (
        method === "channels.read" &&
        (result as { task: { status: string } }).task.status === "succeeded"
      )
        return {
          ...(result as object),
          recordWarning: {
            code: "TASK_RECORD_STORAGE_FAILED",
            message: "任务记录暂未保存",
            retryable: false,
          },
        } as never;
      return result;
    },
  }).sendRequest(f.options);
  await f.ready();
  f.resolve({ content: "saved in caller" });
  await expect(pending).resolves.toMatchObject({ content: "saved in caller" });
  expect(warn).toHaveBeenCalledWith(
    expect.objectContaining({ code: "TASK_RECORD_STORAGE_FAILED" })
  );
});
