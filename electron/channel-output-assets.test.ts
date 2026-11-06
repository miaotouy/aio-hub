// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { ChannelTaskRuntime } from "../src/background-runtime/channel-tasks";
import { createBackgroundChannelClient } from "../src/services/background-channel-client";
import { receiveChannelOutputs } from "../src/services/channel-output-receiver";
import type {
  ChannelTaskRef,
  ChannelTaskSubmit,
  ChannelTaskRead,
} from "../src/background-runtime/channel-task-protocol";
import type { ChannelOutputChunk } from "../src/background-runtime/channel-output-protocol";
import type { ChannelModelServices } from "../src/llm-apis/execution/modelServices";
import type { LlmRequestOptions, LlmResponse } from "../src/llm-apis/types";
const runtimes: ChannelTaskRuntime[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
});
function fixture(
  results: (
    LlmResponse | ((options: LlmRequestOptions) => Promise<LlmResponse>)
  )[],
  limits: ConstructorParameters<typeof ChannelTaskRuntime>[1] = {},
  now = () => Date.now()
) {
  const send = vi.fn(async (options: LlmRequestOptions) => {
    const next = results.shift()!;
    return typeof next === "function" ? next(options) : next;
  });
  const scope: Awaited<ReturnType<ChannelModelServices["createScope"]>> = {
    revision: "fixture",
    getProfiles: () => [
      {
        id: "p",
        name: "fixture",
        type: "openai",
        enabled: true,
        baseUrl: "https://fixture.invalid",
        apiKeys: [],
        models: [{ id: "m", name: "m" }],
      },
    ],
    sendRequest: send,
    sendModelList: vi.fn(),
    sendEmbedding: vi.fn(),
    dispose: async () => {},
  };
  const runtime = new ChannelTaskRuntime(
    { createScope: async () => scope },
    limits,
    now
  );
  runtimes.push(runtime);
  const headers = {
    appName: "fixture",
    appVersion: "1",
    userAgent: "fixture",
    secChUa: "",
    secChUaPlatform: "Windows",
    acceptLanguage: "en",
  };
  const options = {
    profileId: "p",
    modelId: "m",
    messages: [{ role: "user" as const, content: "fixture" }],
  };
  const input = (): ChannelTaskSubmit => ({
    ownerId: runtime.ownerId,
    requestId: `${now()}:${crypto.randomUUID()}`,
    scope: { headers },
    request: { kind: "chat", options },
  });
  const calls: { method: string; payload: any; result: any }[] = [];
  const call = async <T>(method: string, payload: any): Promise<T> => {
    const result = (() => {
      switch (method) {
        case "channels.getTaskInfo":
          return runtime.info();
        case "channels.submit":
          return runtime.submit(payload);
        case "channels.read":
          return runtime.read(payload);
        case "channels.readOutput":
          return runtime.readOutput(payload);
        case "channels.release":
          return runtime.release(payload);
        case "channels.cancel":
          return runtime.cancel(payload);
        default:
          throw Error(method);
      }
    })();
    calls.push({ method, payload, result });
    return result as T;
  };
  const client = () =>
    createBackgroundChannelClient({
      call,
      getScope: () => ({ headers }),
      delay: async () => {
        await new Promise((resolve) => setTimeout(resolve, 1));
      },
    });
  const finish = async (ref: ChannelTaskRef): Promise<ChannelTaskRead> => {
    await vi.waitFor(() =>
      expect(runtime.read(ref).task.status).not.toMatch(/preparing|running/)
    );
    return runtime.read(ref);
  };
  return {
    runtime,
    input,
    send,
    options,
    calls,
    client,
    call,
    finish,
    headers,
  };
}

it("delivers large images, exact replay payloads and shared binary audio through bounded reads", async () => {
  const image = "aW1hZ2U=".repeat(700_000);
  const audio = Uint8Array.from({ length: 300_000 }, (_, i) => i % 256).buffer;
  const response: LlmResponse = {
    content: "complete",
    channelExecution: {
      requested: { profileId: "p", modelId: "m" },
      actual: { profileId: "p", modelId: "m" },
      operation: "chat",
      attempts: [
        {
          profileId: "p",
          modelId: "m",
          adapterId: "openai",
          startedAt: 1,
          durationMs: 1,
          status: "error",
          error: "Bearer fixture-secret",
        },
      ],
    },
    images: [{ b64_json: image, revisedPrompt: "fixture" }],
    audios: [{ b64_json: audio, format: "wav" }],
    audioData: audio,
    audio: { id: "audio", data: audio, transcript: "fixture", expiresAt: 100 },
    reasoningArtifacts: [
      {
        provider: "openai-responses",
        kind: "response.output_item",
        replayPolicy: "always",
        payload: { item: { type: "image_generation_call", result: image } },
      },
    ],
  };
  const f = fixture([response]);
  const result = await f.client().sendRequest(f.options);
  expect(result).toEqual({
    ...response,
    channelExecution: {
      ...response.channelExecution,
      configurationRevision: "fixture",
      attempts: [
        { ...response.channelExecution!.attempts[0], error: "上游请求失败" },
      ],
    },
  });
  expect(response.channelExecution!.attempts[0].error).toBe(
    "Bearer fixture-secret"
  );
  expect(result.audioData).toBe(result.audios![0].b64_json);
  expect(result.audio!.data).toBe(result.audioData);
  const reads = f.calls.filter((call) => call.method === "channels.read");
  expect(reads.some((call) => call.result.result?.outputEnvelopeRef)).toBe(
    true
  );
  expect(
    reads.every((call) => JSON.stringify(call.result).length < 4 * 1024 * 1024)
  ).toBe(true);
  const chunks = f.calls.filter(
    (call) => call.method === "channels.readOutput"
  );
  expect(chunks.length).toBeGreaterThan(2);
  expect(
    chunks.every((call) => JSON.stringify(call.result).length < 270_000)
  ).toBe(true);
  expect(response.images![0].b64_json).toBe(image);
  await vi.waitFor(() =>
    expect(
      f.calls.filter((call) => call.method === "channels.release")
    ).toHaveLength(1)
  );
  const first = chunks[0];
  expect(() => f.runtime.readOutput(first.payload)).toThrow(/已释放/);
});

it("isolates output references by owner and task, and returns capacity on release and expiry", async () => {
  let clock = Date.now();
  const response = () => ({
    content: "",
    audios: [{ b64_json: new ArrayBuffer(8) }],
  });
  const f = fixture(
    [response(), response(), response(), response(), response()],
    { outputBytes: 8, outputTotalBytes: 16, retentionMs: 1 },
    () => clock
  );
  const first = f.input(),
    second = f.input(),
    denied = f.input();
  f.runtime.submit(first);
  const a = await f.finish(first);
  f.runtime.submit(second);
  const b = await f.finish(second);
  const assetId = (a.result as LlmResponse).audios![0].outputRef!.id;
  expect(() => f.runtime.readOutput({ ...second, assetId, offset: 0 })).toThrow(
    /不存在/
  );
  expect(() =>
    f.runtime.readOutput({
      ...first,
      ownerId: crypto.randomUUID(),
      assetId,
      offset: 0,
    })
  ).toThrow(/后台已重启/);
  expect(() => f.runtime.readOutput({ ...first, assetId, offset: 9 })).toThrow(
    /位置/
  );
  f.runtime.submit(denied);
  expect(await f.finish(denied)).toMatchObject({
    task: { status: "failed" },
    error: { code: "TASK_MEDIA_CAPACITY_REACHED" },
  });
  f.runtime.release(first);
  const afterRelease = f.input();
  f.runtime.submit(afterRelease);
  expect(await f.finish(afterRelease)).toMatchObject({
    task: { status: "succeeded" },
  });
  clock += 60_002;
  const afterExpiry = f.input();
  f.runtime.submit(afterExpiry);
  expect(await f.finish(afterExpiry)).toMatchObject({
    task: { status: "succeeded" },
  });
  expect(() =>
    f.runtime.readOutput({
      ...second,
      assetId: (b.result as LlmResponse).audios![0].outputRef!.id,
      offset: 0,
    })
  ).toThrow(/已过期/);
});

it("returns projected capacity when a large media envelope exceeds the byte budget", async () => {
  const f = fixture(
    [
      { content: "x".repeat(1000), audios: [{ b64_json: new ArrayBuffer(8) }] },
      { content: "ok", audios: [{ b64_json: new ArrayBuffer(8) }] },
    ],
    { resultBytes: 400, outputBytes: 8, outputTotalBytes: 8 }
  );
  const bad = f.input();
  f.runtime.submit(bad);
  expect(await f.finish(bad)).toMatchObject({
    error: { code: "TASK_MEDIA_CAPACITY_REACHED" },
  });
  const next = f.input();
  f.runtime.submit(next);
  expect(await f.finish(next)).toMatchObject({ task: { status: "succeeded" } });
});

it("retains the successful original task after an interrupted transfer without resending upstream", async () => {
  const image = "Zml4dHVyZQ==".repeat(20_000);
  const f = fixture([{ content: "complete", images: [{ b64_json: image }] }]);
  let failed = false;
  const client = createBackgroundChannelClient({
    getScope: () => ({ headers: f.headers }),
    call: async <T>(method: string, payload: unknown) => {
      if (method === "channels.readOutput" && !failed) {
        failed = true;
        throw Error("connection lost");
      }
      return f.call<T>(method, payload);
    },
  });
  const error = await client.sendRequest(f.options).then(
    () => {
      throw Error("transfer unexpectedly succeeded");
    },
    (error) => error as Error & { taskRef: ChannelTaskRef }
  );
  expect(error.message).toBe("connection lost");
  expect(f.calls.some((call) => call.method === "channels.release")).toBe(
    false
  );
  const state = f.runtime.read(error.taskRef);
  expect(state.task.status).toBe("succeeded");
  const recovered = await receiveChannelOutputs(
    state.result!,
    async (assetId, offset) =>
      f.runtime.readOutput({ ...error.taskRef, assetId, offset })
  );
  expect((recovered as LlmResponse).images![0].b64_json).toBe(image);
  expect(f.send).toHaveBeenCalledOnce();
  f.runtime.release(error.taskRef);
});

it("rejects non-advancing chunks and cancellation during output delivery", async () => {
  const response: LlmResponse = {
    content: "",
    images: [
      {
        outputRef: {
          id: crypto.randomUUID(),
          encoding: "binary",
          byteLength: 4,
        },
      },
    ],
  };
  await expect(
    receiveChannelOutputs(response, async () => ({
      base64: "",
      offset: 0,
      nextOffset: 0,
      totalBytes: 4,
    }))
  ).rejects.toThrow(/分块无效/);
  const controller = new AbortController();
  const read = vi.fn(async (): Promise<ChannelOutputChunk> => {
    controller.abort();
    return { base64: "AQIDBA==", offset: 0, nextOffset: 4, totalBytes: 4 };
  });
  await expect(
    receiveChannelOutputs(response, read, controller.signal)
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(read).toHaveBeenCalledOnce();
});

it("retains leased previews across replacement and terminal projection, with compact gap recovery", async () => {
  let stream!: LlmRequestOptions;
  let complete!: (response: LlmResponse) => void;
  const f = fixture(
    [
      async (options) => {
        stream = options;
        return new Promise((resolve) => {
          complete = resolve;
        });
      },
    ],
    { outputBytes: 8, outputTotalBytes: 8 }
  );
  const input = f.input();
  f.runtime.submit(input);
  await vi.waitFor(() => expect(stream).toBeDefined());
  const first = "YQ==".repeat(300_000),
    second = "Yg==".repeat(300_000);
  stream.onStream!("before");
  stream.onPartialImage!(first, 0);
  const initial = f.runtime.read(input);
  const old = initial.events.find((event) => event.type === "partial-image")!;
  if (old.type !== "partial-image") throw Error("preview missing");
  expect(old.value.base64).toBeUndefined();
  stream.onStream!("after");
  stream.onPartialImage!(second, 1);
  const refreshed = f.runtime.read(input);
  expect(refreshed).toMatchObject({
    task: { status: "running" },
    resetRequired: true,
    snapshot: { content: "beforeafter", partialImage: { index: 1 } },
  });
  expect(JSON.stringify(refreshed).length).toBeLessThan(2000);
  expect(
    f.runtime.read({ ...input, cursor: initial.cursor }).resetRequired
  ).toBe(false);
  const { receiveChannelPartialImage } =
    await import("../src/services/channel-output-receiver");
  expect(
    await receiveChannelPartialImage(old.value, async (assetId, offset) =>
      f.runtime.readOutput({ ...input, assetId, offset })
    )
  ).toBe(first);
  complete({ content: "done", audios: [{ b64_json: new ArrayBuffer(8) }] });
  const done = await f.finish(input);
  expect(done.task.status).toBe("succeeded");
  expect(
    await receiveChannelPartialImage(
      refreshed.snapshot!.partialImage!,
      async (assetId, offset) =>
        f.runtime.readOutput({ ...input, assetId, offset })
    )
  ).toBe(second);
  expect(
    (await receiveChannelOutputs(done.result!, async (assetId, offset) =>
      f.runtime.readOutput({ ...input, assetId, offset })
    )) as LlmResponse
  ).toMatchObject({ content: "done" });
  const other = f.input();
  expect(() =>
    f.runtime.readOutput({
      ...other,
      assetId: old.value.outputRef!.id,
      offset: 0,
    })
  ).toThrow(/不存在/);
  expect(() =>
    f.runtime.readOutput({
      ...input,
      ownerId: crypto.randomUUID(),
      assetId: old.value.outputRef!.id,
      offset: 0,
    })
  ).toThrow(/后台已重启/);
  f.runtime.release(input);
  expect(() =>
    f.runtime.readOutput({
      ...input,
      assetId: old.value.outputRef!.id,
      offset: 0,
    })
  ).toThrow(/已释放/);
});

it("skips previews under reader pressure, reclaims expired leases and keeps generation successful", async () => {
  let clock = Date.now(),
    stream!: LlmRequestOptions;
  let complete!: (response: LlmResponse) => void;
  const image = "YQ==".repeat(20_000);
  const f = fixture(
    [
      async (options) => {
        stream = options;
        return new Promise((resolve) => {
          complete = resolve;
        });
      },
    ],
    { previewBytes: image.length, previewTotalBytes: image.length },
    () => clock
  );
  const input = f.input();
  f.runtime.submit(input);
  await vi.waitFor(() => expect(stream).toBeDefined());
  stream.onPartialImage!(image, 0);
  const first = f.runtime.read(input);
  const event = first.events[0];
  if (event.type !== "partial-image") throw Error("preview missing");
  stream.onPartialImage!(image, 1);
  expect(f.runtime.read(input).cursor).toBe(first.cursor);
  clock += 30_001;
  stream.onPartialImage!(image, 2);
  expect(f.runtime.read(input)).toMatchObject({
    resetRequired: true,
    snapshot: { partialImage: { index: 2 } },
  });
  expect(() =>
    f.runtime.readOutput({
      ...input,
      assetId: event.value.outputRef!.id,
      offset: 0,
    })
  ).toThrow(/尚未就绪/);
  // Oversized optional previews retain the usable current image.
  stream.onPartialImage!(image.repeat(2), 3);
  complete({ content: "successful final generation" });
  expect(await f.finish(input)).toMatchObject({
    task: { status: "succeeded" },
    snapshot: { partialImage: { index: 2 } },
  });
});

it("reclaims unread replacement previews and expires cancelled task previews", async () => {
  let clock = Date.now(),
    stream!: LlmRequestOptions;
  const image = "YQ==".repeat(20_000);
  const f = fixture(
    [
      async (options) => {
        stream = options;
        return new Promise((_resolve, reject) =>
          options.signal!.addEventListener(
            "abort",
            () => reject(options.signal!.reason),
            { once: true }
          )
        );
      },
      { content: "next" },
    ],
    {
      previewBytes: image.length,
      previewTotalBytes: image.length,
      retentionMs: 1,
    },
    () => clock
  );
  const input = f.input();
  f.runtime.submit(input);
  await vi.waitFor(() => expect(stream).toBeDefined());
  for (let index = 0; index < 12; index++) stream.onPartialImage!(image, index);
  const before = f.runtime.read(input);
  expect(before).toMatchObject({
    resetRequired: true,
    snapshot: { partialImage: { index: 11 } },
  });
  f.runtime.cancel(input);
  expect(await f.finish(input)).toMatchObject({
    task: { status: "cancelled" },
  });
  const assetId = before.snapshot!.partialImage!.outputRef!.id;
  expect(
    f.runtime.readOutput({ ...input, assetId, offset: 0 }).nextOffset
  ).toBe(image.length);
  clock += 60_002;
  const next = f.input();
  f.runtime.submit(next);
  expect(await f.finish(next)).toMatchObject({ task: { status: "succeeded" } });
  expect(() => f.runtime.readOutput({ ...input, assetId, offset: 0 })).toThrow(
    /已过期/
  );
});

it("awaits chunked preview callbacks before task release and keeps the public callback contract", async () => {
  const first = "YQ==".repeat(300_000),
    latest = "Yg==".repeat(300_000);
  const f = fixture([
    async (options) => {
      options.onStream!("kept");
      options.onPartialImage!(first, 0);
      options.onPartialImage!(latest, 1);
      return { content: "done" };
    },
  ]);
  const onPartialImage = vi.fn((base64: string, index: number) => {
    expect(base64).toBe(latest);
    expect(index).toBe(1);
    expect(f.calls.some((call) => call.method === "channels.release")).toBe(
      false
    );
  });
  expect(
    await f.client().sendRequest({ ...f.options, onPartialImage })
  ).toMatchObject({ content: "done" });
  expect(onPartialImage).toHaveBeenCalledOnce();
  const reads = f.calls.filter((call) => call.method === "channels.readOutput");
  expect(reads.length).toBeGreaterThan(1);
  expect(
    reads.every((call) => JSON.stringify(call.result).length < 270_000)
  ).toBe(true);
  expect(f.send).toHaveBeenCalledOnce();
  await vi.waitFor(() =>
    expect(f.calls.some((call) => call.method === "channels.release")).toBe(
      true
    )
  );
});

it("continues the accepted generation after a preview transfer failure", async () => {
  const f = fixture([
    async (options) => {
      options.onPartialImage!("YQ==".repeat(20_000), 0);
      return { content: "done" };
    },
  ]);
  const warn = vi.fn(),
    onPartialImage = vi.fn();
  const client = createBackgroundChannelClient({
    getScope: () => ({ headers: f.headers }),
    warn,
    call: async <T>(method: string, payload: unknown): Promise<T> => {
      if (method === "channels.readOutput")
        throw Error("preview connection lost");
      return f.call<T>(method, payload);
    },
  });
  expect(
    await client.sendRequest({ ...f.options, onPartialImage })
  ).toMatchObject({ content: "done" });
  expect(onPartialImage).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledOnce();
  expect(f.send).toHaveBeenCalledOnce();
});

it("bounds shared preview capacity and renews a replaced preview lease during chunk delivery", async () => {
  const { ChannelPreviewAssets } =
    await import("../src/background-runtime/channel-preview-assets");
  let clock = 1;
  const image = "YQ==".repeat(100_000),
    assets = new ChannelPreviewAssets(
      image.length * 2,
      image.length * 2,
      () => clock
    );
  const first = assets.project("a", image, 0)!;
  assets.lease("a", first);
  assets.project("a", image, 1);
  expect(assets.project("b", image, 0)).toBeUndefined();
  clock += 29_000;
  const start = assets.read("a", first.outputRef!.id, 0)!;
  expect(start.nextOffset).toBeLessThan(image.length);
  expect(assets.read("b", first.outputRef!.id, 0)).toBeUndefined();
  clock += 2_000;
  expect(
    assets.read("a", first.outputRef!.id, start.nextOffset)?.totalBytes
  ).toBe(image.length);
  expect(assets.project("b", image, 0)).toBeUndefined();
  clock += 30_001;
  const second = assets.project("b", image, 0)!;
  expect(second.outputRef).toBeDefined();
  expect(assets.read("a", first.outputRef!.id, 0)).toBeUndefined();
  assets.release("a");
  expect(assets.project("c", image, 0)?.outputRef).toBeDefined();
  assets.clear();
  expect(assets.read("b", second.outputRef!.id, 0)).toBeUndefined();
  expect(assets.project("d", image.repeat(2), 0)?.outputRef).toBeDefined();
});

it("cancels during preview delivery without publishing a partial transfer or resending generation", async () => {
  const controller = new AbortController();
  const f = fixture([
    async (options) => {
      options.onPartialImage!("YQ==".repeat(100_000), 0);
      return new Promise((_resolve, reject) =>
        options.signal!.addEventListener(
          "abort",
          () => reject(options.signal!.reason),
          { once: true }
        )
      );
    },
  ]);
  const onPartialImage = vi.fn(),
    warn = vi.fn();
  const client = createBackgroundChannelClient({
    getScope: () => ({ headers: f.headers }),
    warn,
    delay: async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
    },
    call: async <T>(method: string, payload: unknown): Promise<T> => {
      const result = await f.call<T>(method, payload);
      if (method === "channels.readOutput") controller.abort();
      return result;
    },
  });
  await expect(
    client.sendRequest({
      ...f.options,
      signal: controller.signal,
      onPartialImage,
    })
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(onPartialImage).not.toHaveBeenCalled();
  expect(warn).not.toHaveBeenCalled();
  expect(f.send).toHaveBeenCalledOnce();
  expect(
    f.calls.filter((call) => call.method === "channels.readOutput")
  ).toHaveLength(1);
  await vi.waitFor(() =>
    expect(f.calls.some((call) => call.method === "channels.release")).toBe(
      true
    )
  );
});

it("keeps the previous preview when the control snapshot cannot admit its replacement", async () => {
  let stream!: LlmRequestOptions;
  let complete!: (response: LlmResponse) => void;
  const f = fixture(
    [
      async (options) => {
        stream = options;
        return new Promise((resolve) => {
          complete = resolve;
        });
      },
    ],
    { snapshotBytes: 140, eventBytes: 256 }
  );
  const input = f.input();
  f.runtime.submit(input);
  await vi.waitFor(() => expect(stream).toBeDefined());
  stream.onPartialImage!("YQ==", 0);
  const before = f.runtime.read(input);
  stream.onPartialImage!("YQ==".repeat(100_000), 1);
  expect(f.runtime.read(input)).toMatchObject({
    cursor: before.cursor,
    task: { status: "running" },
  });
  complete({ content: "done" });
  expect(await f.finish(input)).toMatchObject({
    task: { status: "succeeded" },
  });
});
