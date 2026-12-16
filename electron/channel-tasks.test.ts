// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { ChannelTaskRuntime } from "../src/background-runtime/channel-tasks";
import { LlmApiError } from "../src/llm-apis/errors";
import type {
  ChannelTaskRef,
  ChannelTaskSubmit,
} from "../src/background-runtime/channel-task-protocol";
import type { LlmProfile } from "../src/types/llm-profiles";
import { ChannelModelServices } from "../src/llm-apis/execution/modelServices";
import type {
  LlmRequestOptions,
  LlmResponse,
  MediaProgressUpdate,
} from "../src/llm-apis/types";

type Scope = Awaited<ReturnType<ChannelModelServices["createScope"]>>;
const runtimes: ChannelTaskRuntime[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
  vi.useRealTimers();
});
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
function fixture(
  limits: ConstructorParameters<typeof ChannelTaskRuntime>[1] = {},
  now?: () => number
) {
  const output = deferred<LlmResponse>();
  let options: LlmRequestOptions | undefined;
  const sendRequest = vi.fn((input: LlmRequestOptions) => {
    options = input;
    return new Promise<LlmResponse>((resolve, reject) => {
      const abort = () =>
        reject(
          Object.assign(new DOMException("cancelled", "AbortError"), {
            channelExecution: {
              requested: { profileId: "p", modelId: "m" },
              actual: { profileId: "p", modelId: "m" },
              operation: "chat",
              attempts: [
                {
                  profileId: "p",
                  modelId: "m",
                  adapterId: "openai",
                  startedAt: Date.now(),
                  durationMs: 1,
                  status: "error",
                  error: "Bearer fixture-secret",
                },
              ],
            },
          })
        );
      if (input.signal?.aborted) abort();
      else input.signal?.addEventListener("abort", abort, { once: true });
      void output.promise.then((value) => {
        input.signal?.removeEventListener("abort", abort);
        resolve(value);
      });
    });
  });
  const scope: Scope = {
    revision: "config-1",
    getProfiles: () => [
      {
        id: "p",
        name: "fixture",
        type: "openai-compatible",
        enabled: true,
        baseUrl: "https://fixture.invalid/v1",
        apiKeys: [],
        models: [{ id: "m", name: "fixture" }],
      },
    ],
    sendRequest,
    sendEmbedding: vi.fn(async () => ({
      data: [],
      model: "m",
      usage: { promptTokens: 0, totalTokens: 0 },
      object: "list" as const,
    })),
    dispose: vi.fn(async () => {}),
  };
  const createScope = vi.fn(async () => scope);
  const runtime = new ChannelTaskRuntime({ createScope }, limits, now);
  runtimes.push(runtime);
  const input = (): ChannelTaskSubmit => ({
    ownerId: runtime.ownerId,
    requestId: `${now?.() ?? Date.now()}:${randomUUID()}`,
    scope: {
      headers: {
        appName: "fixture",
        appVersion: "1",
        userAgent: "fixture",
        secChUa: "",
        secChUaPlatform: "Windows",
        acceptLanguage: "zh-CN",
      },
    },
    request: {
      kind: "chat",
      options: {
        profileId: "p",
        modelId: "m",
        messages: [{ role: "user", content: "hello" }],
        stream: true,
      },
    },
  });
  return {
    runtime,
    input,
    scope,
    createScope,
    sendRequest,
    output,
    options: () => options!,
  };
}
async function terminal(runtime: ChannelTaskRuntime, ref: ChannelTaskRef) {
  await vi.waitFor(() =>
    expect(runtime.read(ref).task.status).not.toMatch(/preparing|running/)
  );
  return runtime.read(ref);
}

it.each([
  "预扣额度失败，用户剩余额度不足",
  "upstream timeout while checking quota",
])(
  "returns the upstream rejection reason through task wrappers: %s",
  async (reason) => {
    const f = fixture();
    const profiles = f.scope.getProfiles();
    profiles[0].apiKeys = ["fixture-account-secret"];
    profiles[0].baseUrl += "?key=fixture-query-secret";
    f.scope.getProfiles = () => profiles;
    const failure = Object.assign(new Error("渠道执行失败"), {
      cause: new LlmApiError(
        "API request failed",
        403,
        "Forbidden",
        JSON.stringify({
          error: {
            message: `${reason}，key=fixture-account-secret，query=fixture-query-secret`,
          },
        })
      ),
    });
    f.sendRequest.mockRejectedValueOnce(failure);
    const input = f.input();
    f.runtime.submit(input);
    const result = await terminal(f.runtime, input);
    expect(result).toMatchObject({
      task: { status: "failed" },
      error: {
        status: 403,
        code: "CHANNEL_REQUEST_FAILED",
        message: `${reason}，key=[已隐藏]，query=[已隐藏]（HTTP 403）`,
      },
    });
  }
);

// Protects the public admission/replay contract: an uncertain RPC reply must not repeat an upstream request.
it("acknowledges without waiting for configuration and deduplicates canonical submissions", async () => {
  const f = fixture(),
    gate = deferred<Scope>();
  f.createScope.mockReturnValue(gate.promise);
  const input = f.input();
  expect(f.runtime.submit(input).status).toBe("preparing");
  expect(
    f.runtime.submit({
      ...input,
      scope: {
        ...input.scope,
        headers: Object.fromEntries(
          Object.entries(input.scope.headers).reverse()
        ),
      },
    }).requestId
  ).toBe(input.requestId);
  const changed = structuredClone(input);
  changed.request.options.modelId = "different";
  expect(() => f.runtime.submit(changed)).toThrow(
    expect.objectContaining({ code: "TASK_SUBMISSION_CONFLICT" })
  );
  input.request.options.modelId = "mutated-after-submit";
  gate.resolve(f.scope);
  await vi.waitFor(() => expect(f.sendRequest).toHaveBeenCalledOnce());
  expect(f.options().modelId).toBe("m");
  f.output.resolve({ content: "answer" });
  const done = await terminal(f.runtime, input);
  expect(done).toMatchObject({
    task: { status: "succeeded", configurationRevision: "config-1" },
    result: { content: "answer" },
  });
  expect(f.runtime.list()).toHaveLength(1);
  expect(f.scope.dispose).toHaveBeenCalledOnce();
});

// Protects reconnect/stream replay, bounded buffers and defensive projections independently of UI callback wiring.
it("replays cursors, replaces gaps with a snapshot and retains the final result for another client", async () => {
  const f = fixture({ maxEvents: 2 }),
    input = f.input();
  f.runtime.submit(input);
  await vi.waitFor(() => expect(f.sendRequest).toHaveBeenCalledOnce());
  f.options().onStream!("你");
  const first = f.runtime.read(input);
  expect(first.events).toMatchObject([
    { sequence: 1, type: "content", value: "你" },
  ]);
  f.options().onStream!("好");
  f.options().onReasoningStream!("思考");
  const resumed = f.runtime.read({ ...input, cursor: first.cursor });
  expect(resumed.events.map((item) => item.sequence)).toEqual([2, 3]);
  const reconnect = f.runtime.read(input);
  expect(reconnect).toMatchObject({
    resetRequired: true,
    events: [],
    cursor: 3,
    snapshot: { content: "你好", reasoningContent: "思考" },
  });
  reconnect.snapshot!.content = "mutated";
  expect(f.runtime.read(input).snapshot!.content).toBe("你好");
  expect(() => f.runtime.read({ ...input, cursor: 99 })).toThrow(
    expect.objectContaining({ code: "INVALID_REQUEST" })
  );
  f.output.resolve({ content: "你好", reasoningContent: "思考" });
  const done = await terminal(f.runtime, input);
  if (done.result && "content" in done.result)
    done.result.content = "client-mutated";
  expect(f.runtime.read(input).result).toMatchObject({ content: "你好" });
  expect(f.runtime.read({ ...input, cursor: 3 }).events).toEqual([]);
});

// Protects cancellation before/after dispatch, deadlines, and credential-safe attempt attribution.
it("cancels running work and distinguishes a deadline while retaining sanitized attempt records", async () => {
  const f = fixture(),
    input = f.input();
  f.runtime.submit(input);
  await vi.waitFor(() => expect(f.sendRequest).toHaveBeenCalledOnce());
  f.options().onStream!("partial");
  expect(() => f.runtime.release(input)).toThrow(
    expect.objectContaining({ code: "TASK_STILL_RUNNING" })
  );
  f.runtime.cancel(input);
  f.runtime.cancel(input);
  const cancelled = await terminal(f.runtime, input);
  expect(cancelled).toMatchObject({
    task: { status: "cancelled" },
    error: {
      code: "TASK_CANCELLED",
      channelExecution: {
        attempts: [{ status: "error", error: "上游请求失败" }],
      },
    },
  });
  expect(JSON.stringify(cancelled)).not.toContain("fixture-secret");
  f.runtime.cancel(input);
  expect(f.runtime.read(input)).toEqual(cancelled);
  const timed = fixture(),
    timeoutInput = timed.input();
  timeoutInput.request.options.timeout = 15;
  timed.runtime.submit(timeoutInput);
  expect(await terminal(timed.runtime, timeoutInput)).toMatchObject({
    task: { status: "failed" },
    error: { code: "TASK_TIMEOUT" },
  });
});

it("shares the media slot through import and cancels queued work before provider dispatch", async () => {
  const f = fixture();
  const firstImport = deferred<void>();
  const generated = { assetIds: ["stored"], assets: [] };
  const importGeneratedMedia = vi.fn(async (output: { taskId: string }) => {
    if (output.taskId === "workbench") await firstImport.promise;
    return generated;
  });
  const runtime = new ChannelTaskRuntime(
    {
      createScope: f.createScope,
      importGeneratedMedia,
      loadMediaConcurrency: async () => 1,
    },
    { maxActive: 1 }
  );
  runtimes.push(runtime);
  const workbench = (taskId: string) => ({
    ...f.input(),
    ownerId: runtime.ownerId,
    request: {
      kind: "chat" as const,
      options: {
        profileId: "p",
        modelId: "m",
        prompt: taskId,
        mediaOperation: "image" as const,
      },
    },
    mediaOutput: { taskId, type: "image" as const },
  });
  const first = workbench("workbench");
  const cancelled = workbench("cancelled");
  const ordinary = { ...f.input(), ownerId: runtime.ownerId };
  const progress = vi.fn<(value: MediaProgressUpdate) => void>();
  f.output.resolve({ content: "answer" });
  runtime.submit(first);
  const agent = runtime
    .runMedia(
      { ...first.request.options, prompt: "agent", timeout: 100 },
      { taskId: "agent", type: "image" },
      first.scope,
      new AbortController().signal,
      progress
    )
    .then(
      (result) => ({ result }),
      (error) => ({ error })
    );
  try {
    runtime.submit(cancelled);
    runtime.submit(ordinary);
    await vi.waitFor(() => {
      expect(importGeneratedMedia).toHaveBeenCalledOnce();
      expect(progress).toHaveBeenCalledWith(
        expect.objectContaining({ status: "queued" })
      );
      expect(runtime.read(cancelled).events).toContainEqual(
        expect.objectContaining({
          type: "media-progress",
          value: expect.objectContaining({ status: "queued" }),
        })
      );
    });
    runtime.cancel(cancelled);
    expect((await terminal(runtime, cancelled)).task.status).toBe("cancelled");
    expect((await terminal(runtime, ordinary)).task.status).toBe("succeeded");
    // The Agent's channel timeout must not run while the workbench is importing.
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(
      f.sendRequest.mock.calls
        .map(([options]) => options.prompt)
        .filter(Boolean)
    ).toEqual(["workbench"]);
  } finally {
    firstImport.resolve();
    expect(await agent).toEqual({ result: generated });
  }
  expect((await terminal(runtime, first)).task.status).toBe("succeeded");
  expect(
    f.sendRequest.mock.calls.map(([options]) => options.prompt).filter(Boolean)
  ).toEqual(["workbench", "agent"]);
});

it("delivers a worker-resolved reference image above the inline RPC limit, bounded by the media input budget", async () => {
  const f = fixture();
  const generated = { assetIds: ["edited"], assets: [] };
  const runtime = new ChannelTaskRuntime(
    { createScope: f.createScope, importGeneratedMedia: async () => generated },
    { requestBytes: 1024, inputBytes: 8192 }
  );
  runtimes.push(runtime);
  const options = {
    profileId: "p",
    modelId: "m",
    mediaOperation: "image" as const,
    prompt: "edit",
    inputAttachments: [
      {
        type: "image" as const,
        b64: "data:image/png;base64," + "AAAA".repeat(512),
      },
    ],
  };
  const submit = {
    ...f.input(),
    ownerId: runtime.ownerId,
    request: { kind: "chat", options },
    mediaOutput: { taskId: "image", type: "image" as const },
  };
  expect(() => runtime.submit(submit)).toThrow(
    expect.objectContaining({ code: "TASK_REQUEST_TOO_LARGE" })
  );
  const run = (input: typeof options) =>
    runtime.runMedia(
      input,
      submit.mediaOutput,
      submit.scope,
      new AbortController().signal,
      () => {}
    );
  await expect(
    run({
      ...options,
      inputAttachments: [
        { ...options.inputAttachments[0], b64: "A".repeat(8192) },
      ],
    })
  ).rejects.toMatchObject({ code: "TASK_REQUEST_TOO_LARGE" });
  f.output.resolve({ content: "edited" });
  await expect(run(options)).resolves.toEqual(generated);
  expect(f.sendRequest).toHaveBeenCalledOnce();
  expect(f.options()).toMatchObject({
    inputAttachments: options.inputAttachments,
  });
});

function checkedModelFixture() {
  const f = fixture();
  const members: LlmProfile[] = ["primary", "backup"].map((id) => ({
    ...f.scope.getProfiles()[0],
    id,
    name: id,
    baseUrl: "https://" + id + ".invalid/v1",
    apiKeys: ["fixture-key"],
    models: [
      { id: id + "-model", name: id, capabilities: { imageGeneration: true } },
    ],
  }));
  const virtual: LlmProfile = {
    ...f.scope.getProfiles()[0],
    id: "virtual",
    type: "virtual",
    virtualChannel: {
      mode: "failover",
      members: members.map((p) => p.id),
      maxAttempts: 2,
      totalTimeoutMs: 5000,
    },
    models: [
      {
        id: "virtual-model",
        name: "logical",
        virtualBindings: {
          image: members.map((p) => ({
            profileId: p.id,
            modelId: p.models[0].id,
          })),
        },
      },
    ],
  };
  const events: string[] = [];
  const reportFailure = vi.fn();
  const models = new ChannelModelServices({
    loadConfiguration: async () => ({
      revision: "fixture",
      profiles: [virtual, ...members],
    }),
    keys: { pickKey: (p) => p.apiKeys[0], reportSuccess() {}, reportFailure },
    createTransport: () => ({
      async send(request) {
        events.push("send:" + new URL(request.url).hostname);
        throw new LlmApiError("unavailable", 503, "Service Unavailable");
      },
      dispose() {},
    }),
    diagnostics: {
      logger: { debug() {}, info() {}, warn() {} },
      errors: { error() {}, warn() {} },
    },
  });
  return { models, events, reportFailure, scope: f.input().scope };
}

it("checks each actual media recipient before dispatch, including failover", async () => {
  const { models, events, reportFailure, scope } = checkedModelFixture();
  const runtime = new ChannelTaskRuntime({
    createScope: (options) => models.createScope(options),
    importGeneratedMedia: vi.fn(),
  });
  runtimes.push(runtime);
  const run = (profileId: string) =>
    runtime.runMedia(
      {
        profileId,
        modelId: profileId + "-model",
        mediaOperation: "image",
        prompt: "edit",
        inputAttachments: [
          { type: "image", b64: "data:image/png;base64,AAAA" },
        ],
      },
      { taskId: "edit", type: "image" },
      scope,
      new AbortController().signal,
      () => {},
      async (profile, modelId) => {
        events.push("check:" + profile.id + ":" + modelId);
        if (profile.id === "backup") throw new Error("参考图未授权给此渠道");
      }
    );
  try {
    await expect(run("backup")).rejects.toThrow("参考图未授权给此渠道");
    expect(events).toEqual(["check:backup:backup-model"]);
    expect(reportFailure).not.toHaveBeenCalled();
    events.length = 0;
    await expect(run("virtual")).rejects.toThrow("参考图未授权给此渠道");
    expect(events).toEqual([
      "check:primary:primary-model",
      "send:primary.invalid",
      "check:backup:backup-model",
    ]);
    expect(reportFailure).toHaveBeenCalledOnce();
  } finally {
    await models.shutdown();
  }
});

it("keeps a pending model check local to its scope and cancels before embedding dispatch", async () => {
  const { models, events, scope } = checkedModelFixture();
  const started = deferred<void>();
  const approval = deferred<void>();
  const guarded = await models.createScope({
    ...scope,
    beforeModelRequest: async () => {
      started.resolve();
      await approval.promise;
    },
  });
  try {
    const controller = new AbortController();
    const request = { modelId: "primary-model", input: "fixture" };
    const pending = guarded.sendEmbedding("primary", {
      ...request,
      signal: controller.signal,
    });
    await started.promise;
    const other = await models.createScope(scope);
    await expect(other.sendEmbedding("primary", request)).rejects.toThrow(
      "unavailable"
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    approval.resolve();
    await guarded.dispose();
    expect(events).toEqual(["send:primary.invalid"]);
  } finally {
    approval.resolve();
    await models.shutdown();
  }
});

it("cancels the channel run owned by a synchronous media tool", async () => {
  const f = fixture();
  const importGeneratedMedia = vi.fn();
  const runtime = new ChannelTaskRuntime({
    createScope: f.createScope,
    importGeneratedMedia,
  });
  runtimes.push(runtime);
  const caller = new AbortController();
  const run = runtime.runMedia(
    { profileId: "p", modelId: "m", prompt: "draw", mediaOperation: "image" },
    { taskId: "tool-image", type: "image" },
    f.input().scope,
    caller.signal,
    () => {}
  );
  await vi.waitFor(() => expect(f.sendRequest).toHaveBeenCalledOnce());
  caller.abort(new DOMException("Tool stopped", "AbortError"));
  await expect(run).rejects.toMatchObject({
    name: "AbortError",
    message: "Tool stopped",
  });
  expect(f.options().signal?.aborted).toBe(true);
  expect(f.scope.dispose).toHaveBeenCalledOnce();
  expect(importGeneratedMedia).not.toHaveBeenCalled();
});

// Protects cancellation in the configuration wait and prevents orphaned late-created scopes.
it("cancels a preparing task and disposes a scope delivered after cancellation", async () => {
  const f = fixture(),
    gate = deferred<Scope>();
  f.createScope.mockReturnValue(gate.promise);
  const input = f.input();
  f.runtime.submit(input);
  f.runtime.cancel(input);
  expect(await terminal(f.runtime, input)).toMatchObject({
    task: { status: "cancelled" },
  });
  gate.resolve(f.scope);
  await vi.waitFor(() => expect(f.scope.dispose).toHaveBeenCalledOnce());
  expect(f.sendRequest).not.toHaveBeenCalled();
});

// Protects memory/admission bounds and fences retries across retention expiry and Worker replacement.
it("bounds admission, releases results, expires old IDs and fences a new Worker", async () => {
  let clock = 1_800_000_000_000;
  const f = fixture(
      { maxTasks: 1, maxActive: 1, retentionMs: 100 },
      () => clock
    ),
    input = f.input();
  f.runtime.submit(input);
  expect(() => f.runtime.submit(f.input())).toThrow(
    expect.objectContaining({ code: "TASK_CAPACITY_REACHED" })
  );
  f.output.resolve({ content: "answer" });
  await terminal(f.runtime, input);
  expect(f.runtime.release(input).status).toBe("released");
  expect(f.runtime.read(input).result).toBeUndefined();
  expect(f.runtime.submit(input).status).toBe("released");
  const another = f.input();
  f.runtime.submit(another);
  await terminal(f.runtime, another);
  clock += 60_001;
  expect(f.runtime.list()).toHaveLength(0);
  expect(() => f.runtime.submit(input)).toThrow(
    expect.objectContaining({ code: "TASK_SUBMISSION_EXPIRED" })
  );
  const newer = fixture({}, () => clock);
  expect(() => newer.runtime.submit(input)).toThrow(
    expect.objectContaining({ code: "TASK_OWNER_CHANGED" })
  );
  expect(() => newer.runtime.read(input)).toThrow(
    expect.objectContaining({ code: "TASK_OWNER_CHANGED" })
  );
});

// Protects resource failure classification and keeps unbounded response objects out of the task cache.
it("stops oversized stream snapshots and final results with a bounded, actionable error", async () => {
  const f = fixture({ snapshotBytes: 60 }),
    input = f.input();
  f.runtime.submit(input);
  await vi.waitFor(() => expect(f.sendRequest).toHaveBeenCalledOnce());
  f.options().onStream!("很长的内容".repeat(30));
  expect(await terminal(f.runtime, input)).toMatchObject({
    task: { status: "failed" },
    error: { code: "TASK_OUTPUT_TOO_LARGE" },
  });
  const result = fixture({ resultBytes: 20 }),
    resultInput = result.input();
  result.runtime.submit(resultInput);
  result.output.resolve({ content: "x".repeat(100) });
  expect(await terminal(result.runtime, resultInput)).toMatchObject({
    result: undefined,
    error: { code: "TASK_OUTPUT_TOO_LARGE" },
  });
  const binary = fixture(),
    binaryInput = binary.input();
  binary.runtime.submit(binaryInput);
  binary.output.resolve({
    content: "",
    toolCalls: new ArrayBuffer(64) as never,
  });
  expect(await terminal(binary.runtime, binaryInput)).toMatchObject({
    result: undefined,
    error: { code: "TASK_RESPONSE_UNSUPPORTED" },
  });
});

// Protects explicit capability separation and graceful shutdown of accepted requests.
it("rejects credential/callback payloads and drains accepted requests on shutdown", async () => {
  const f = fixture(),
    input = f.input();
  expect(() =>
    f.runtime.submit({
      ...input,
      request: {
        ...input.request,
        options: { ...input.request.options, apiKey: "fixture-secret" },
      },
    })
  ).toThrow(expect.objectContaining({ code: "INVALID_REQUEST" }));
  expect(() =>
    f.runtime.submit({
      ...input,
      request: {
        ...input.request,
        options: { ...input.request.options, onStream: () => {} },
      },
    })
  ).toThrow(expect.objectContaining({ code: "INVALID_REQUEST" }));
  for (const invalid of [
    { ...input, scope: { ...input.scope, beforeModelRequest: true } },
    {
      ...input,
      request: {
        ...input.request,
        options: { ...input.request.options, beforeModelRequest: true },
      },
    },
  ]) {
    expect(() => f.runtime.submit(invalid)).toThrow(
      expect.objectContaining({ code: "INVALID_REQUEST" })
    );
  }
  f.runtime.submit(input);
  await vi.waitFor(() => expect(f.sendRequest).toHaveBeenCalledOnce());
  await f.runtime.shutdown();
  expect(f.runtime.read(input).task.status).toBe("cancelled");
  expect(() => f.runtime.submit(f.input())).toThrow(
    expect.objectContaining({ code: "RUNTIME_STOPPED" })
  );
  expect(f.scope.dispose).toHaveBeenCalledOnce();
});

// Protects configured logical bindings: stale client selections must fail before dispatch/key selection.
it("rejects stale profile/model bindings from the authoritative scope before model execution", async () => {
  const f = fixture();
  for (const field of ["profileId", "modelId"] as const) {
    const input = f.input();
    if (input.request.kind !== "chat") throw Error("fixture request kind");
    input.request.options[field] = "stale-binding";
    f.runtime.submit(input);
    expect(await terminal(f.runtime, input)).toMatchObject({
      task: { status: "failed" },
      error: { code: "CHANNEL_BINDING_INVALID" },
    });
  }
  expect(f.sendRequest).not.toHaveBeenCalled();
});

// Protects the public DTO boundary: malformed rerank input cannot allocate a model scope.
it("validates rerank input at admission and accepts requests without chat messages", async () => {
  const f = fixture();
  const input = f.input();
  input.request = {
    kind: "chat",
    options: {
      profileId: "p",
      modelId: "m",
      rerankQuery: "question",
      rerankDocuments: ["first", { text: "second" }],
      rerankTopN: 1,
    },
  };
  for (const patch of [
    { rerankQuery: " " },
    { rerankDocuments: [] },
    { rerankDocuments: [null] },
    { rerankTopN: 3 },
  ]) {
    expect(() =>
      f.runtime.submit({
        ...input,
        request: {
          ...input.request,
          options: { ...input.request.options, ...patch },
        },
      })
    ).toThrow(expect.objectContaining({ code: "INVALID_REQUEST" }));
  }
  expect(f.createScope).not.toHaveBeenCalled();
  f.runtime.submit(input);
  await vi.waitFor(() => expect(f.sendRequest).toHaveBeenCalledOnce());
  expect(f.options()).toMatchObject(input.request.options);
  f.output.resolve({
    content: "ranked",
    rerank: { results: [{ index: 1, relevanceScore: 0.9 }] },
  });
  expect((await terminal(f.runtime, input)).result).toMatchObject({
    rerank: { results: [{ index: 1, relevanceScore: 0.9 }] },
  });
});

// Malformed audio must fail before configuration/key allocation at the public task boundary.
it("rejects malformed transcription audio before allocating a model scope", () => {
  const f = fixture();
  for (const audio of [
    { kind: "bytes", data: { 0: 82 } },
    { kind: "base64", data: "" },
    { kind: "local-file", path: 12 },
    { kind: "url", url: "https://fixture.invalid/audio" },
  ]) {
    const input = f.input();
    input.request = {
      kind: "chat",
      options: { profileId: "p", modelId: "m", transcriptionInput: { audio } },
    } as never;
    expect(() => f.runtime.submit(input)).toThrow(
      expect.objectContaining({ code: "INVALID_REQUEST" })
    );
  }
  expect(f.createScope).not.toHaveBeenCalled();
});
// The task boundary accepts presentation context, never caller-selected network policy.
it("rejects renderer network policy before allocating a task scope", () => {
  const f = fixture();
  for (const policy of [
    { proxy: { mode: "none" } },
    { vcpWsUrl: "ws://caller.invalid" },
  ]) {
    const input = f.input();
    expect(() =>
      f.runtime.submit({
        ...input,
        scope: { ...input.scope, ...policy },
      } as ChannelTaskSubmit)
    ).toThrow(expect.objectContaining({ code: "INVALID_REQUEST" }));
  }
  expect(f.createScope).not.toHaveBeenCalled();
});

// Unified embeddings must cross the same task boundary; malformed or mixed-purpose DTOs fail before scope/key allocation.
it("admits message-free unified embeddings and rejects malformed or conflicting input", async () => {
  const f = fixture(),
    input = f.input();
  input.request = {
    kind: "chat",
    options: {
      profileId: "p",
      modelId: "m",
      embeddingInput: ["first", "second"],
    },
  };
  for (const patch of [
    { embeddingInput: [] },
    { embeddingInput: [1] },
    { embeddingInput: null },
    { rerankQuery: "mixed", rerankDocuments: ["doc"] },
    { decisionInput: { state: "mixed", questions: {} } },
  ]) {
    expect(() =>
      f.runtime.submit({
        ...input,
        request: {
          kind: "chat",
          options: { ...input.request.options, ...patch },
        },
      })
    ).toThrow(expect.objectContaining({ code: "INVALID_REQUEST" }));
  }
  expect(f.createScope).not.toHaveBeenCalled();
  f.runtime.submit(input);
  await vi.waitFor(() => expect(f.sendRequest).toHaveBeenCalledOnce());
  expect(f.options()).toMatchObject(input.request.options);
  f.output.resolve({
    content: "[Embedding] 已成功生成向量，维度: 2",
    usage: { promptTokens: 2, completionTokens: 0, totalTokens: 2 },
  });
  expect((await terminal(f.runtime, input)).result?.usage).toMatchObject({
    totalTokens: 2,
  });
});
