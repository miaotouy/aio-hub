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
import type { LlmResponse } from "../src/llm-apis/types";
const runtimes: ChannelTaskRuntime[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
});
function fixture(
  results: LlmResponse[],
  limits: ConstructorParameters<typeof ChannelTaskRuntime>[1] = {},
  now = () => Date.now()
) {
  const send = vi.fn(async () => results.shift()!);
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
