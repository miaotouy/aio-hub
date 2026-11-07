// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { ChannelTaskRuntime } from "../src/background-runtime/channel-tasks";
import { createBackgroundChannelClient } from "../src/services/background-channel-client";
import type { ChannelTaskSubmit } from "../src/background-runtime/channel-task-protocol";
import type { ChannelModelServices } from "../src/llm-apis/execution/modelServices";
const runtimes: ChannelTaskRuntime[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
});
function fixture(
  limits: ConstructorParameters<typeof ChannelTaskRuntime>[1] = {},
  now = () => Date.now()
) {
  const send = vi.fn(async () => ({ content: "done" }));
  const scope: Awaited<ReturnType<ChannelModelServices["createScope"]>> = {
    revision: "fixture",
    getProfiles: () => [
      {
        id: "p",
        name: "p",
        type: "openai",
        enabled: true,
        baseUrl: "https://fixture.invalid",
        apiKeys: [],
        models: [{ id: "m", name: "m" }],
      },
    ],
    sendRequest: send,
    sendEmbedding: vi.fn(),
    sendModelList: vi.fn(),
    dispose: async () => {},
  };
  const createScope = vi.fn(async () => scope);
  const runtime = new ChannelTaskRuntime({ createScope }, limits, now);
  runtimes.push(runtime);
  const headers = {
    appName: "fixture",
    appVersion: "1",
    userAgent: "fixture",
    secChUa: "",
    secChUaPlatform: "Windows",
    acceptLanguage: "zh-CN",
  };
  const input = (): ChannelTaskSubmit => ({
    ownerId: runtime.ownerId,
    requestId: `${now()}:${crypto.randomUUID()}`,
    scope: { headers },
    request: { kind: "chat", options: { profileId: "p", modelId: "m" } },
  });
  const call = async <T>(method: string, payload: any): Promise<T> => {
    let result;
    switch (method) {
      case "channels.getTaskInfo":
        result = runtime.info();
        break;
      case "channels.prepareInput":
        result = runtime.prepareInput(payload);
        break;
      case "channels.writeInput":
        result = runtime.writeInput(payload);
        break;
      case "channels.releaseInput":
        result = runtime.releaseInput(payload);
        break;
      case "channels.submit":
        result = runtime.submit(payload);
        break;
      case "channels.read":
        result = runtime.read(payload);
        break;
      case "channels.release":
        result = runtime.release(payload);
        break;
      default:
        throw Error(method);
    }
    return result as T;
  };
  return { runtime, input, call, headers, send, createScope };
}
it("reconciles lost chunk and submit acknowledgements without changing UTF-8 input or repeating upstream", async () => {
  const f = fixture();
  const prompt = "参考画面🙂".repeat(60000);
  let chunkLost = false,
    submitLost = false;
  const submissions: ChannelTaskSubmit[] = [];
  const c = createBackgroundChannelClient({
    getScope: () => ({ headers: f.headers }),
    call: async <T>(method: string, payload: any) => {
      const result = await f.call<T>(method, payload);
      if (method === "channels.writeInput" && !chunkLost) {
        chunkLost = true;
        throw Error("chunk ack lost");
      }
      if (method === "channels.submit") {
        submissions.push(structuredClone(payload));
        if (!submitLost) {
          submitLost = true;
          throw Error("submit ack lost");
        }
      }
      return result;
    },
  });
  expect(
    await c.sendRequest({ profileId: "p", modelId: "m", prompt })
  ).toMatchObject({ content: "done" });
  expect(f.send).toHaveBeenCalledOnce();
  expect(f.send.mock.calls[0][0]).toMatchObject({
    profileId: "p",
    modelId: "m",
    prompt,
  });
  expect(submissions[0]).toMatchObject({
    inputId: expect.any(String),
    request: { options: { profileId: "p", modelId: "m" } },
  });
  expect(JSON.stringify(submissions[0])).not.toContain(prompt.slice(0, 100));
  expect(chunkLost && submitLost).toBe(true);
});

it("rejects incomplete, mismatched and credential-bearing prepared input before allocating a scope", () => {
  const f = fixture(),
    input = f.input();
  const payload = Buffer.from(
    JSON.stringify({ profileId: "p", modelId: "m", apiKey: "forbidden" })
  );
  const prepared = f.runtime.prepareInput({
    ...input,
    byteLength: payload.length,
  });
  const part = payload.subarray(0, 10);
  f.runtime.writeInput({
    ...input,
    inputId: prepared.inputId,
    offset: 0,
    base64: part.toString("base64"),
  });
  expect(
    f.runtime.writeInput({
      ...input,
      inputId: prepared.inputId,
      offset: 0,
      base64: part.toString("base64"),
    })
  ).toEqual({ nextOffset: 10 });
  expect(() =>
    f.runtime.writeInput({
      ...input,
      inputId: prepared.inputId,
      offset: 0,
      base64: Buffer.alloc(10, 65).toString("base64"),
    })
  ).toThrow(/已变化/);
  expect(() =>
    f.runtime.submit({ ...input, inputId: prepared.inputId })
  ).toThrow(/尚未传输完成/);
  expect(() =>
    f.runtime.submit({ ...f.input(), inputId: prepared.inputId })
  ).toThrow(/不匹配/);
  f.runtime.writeInput({
    ...input,
    inputId: prepared.inputId,
    offset: 10,
    base64: payload.subarray(10).toString("base64"),
  });
  expect(() =>
    f.runtime.submit({ ...input, inputId: prepared.inputId })
  ).toThrow(/格式无效/);
  expect(() =>
    f.runtime.submit({ ...input, inputId: prepared.inputId })
  ).toThrow(/已过期/);
  expect(f.createScope).not.toHaveBeenCalled();
});

it("reserves bounded pending capacity and returns it on explicit release and expiry", () => {
  let clock = Date.now();
  const f = fixture({ inputBytes: 64, inputTotalBytes: 96 }, () => clock),
    ref = f.input();
  const first = f.runtime.prepareInput({ ...ref, byteLength: 64 });
  expect(() =>
    f.runtime.prepareInput({ ...f.input(), byteLength: 64 })
  ).toThrow(/容量已达上限/);
  expect(() =>
    f.runtime.releaseInput({ ...f.input(), inputId: first.inputId })
  ).toThrow(/不匹配/);
  f.runtime.releaseInput({ ...ref, inputId: first.inputId });
  const next = f.input();
  f.runtime.prepareInput({ ...next, byteLength: 64 });
  clock += 60001;
  expect(
    f.runtime.prepareInput({ ...f.input(), byteLength: 64 })
  ).toMatchObject({ inputId: expect.any(String) });
  expect(f.createScope).not.toHaveBeenCalled();
});

it("cancels a pending upload, releases its reserved bytes and never submits a paid request", async () => {
  const f = fixture({ inputBytes: 1024 * 1024, inputTotalBytes: 1024 * 1024 }),
    controller = new AbortController();
  let released = false;
  const c = createBackgroundChannelClient({
    getScope: () => ({ headers: f.headers }),
    call: async <T>(method: string, payload: any) => {
      const result = await f.call<T>(method, payload);
      if (method === "channels.writeInput") controller.abort();
      if (method === "channels.releaseInput") released = true;
      return result;
    },
  });
  await expect(
    c.sendRequest({
      profileId: "p",
      modelId: "m",
      prompt: "图".repeat(200000),
      signal: controller.signal,
    })
  ).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(released).toBe(true));
  expect(f.createScope).not.toHaveBeenCalled();
  expect(
    f.runtime.prepareInput({ ...f.input(), byteLength: 1024 * 1024 })
  ).toMatchObject({ inputId: expect.any(String) });
});
