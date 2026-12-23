// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import path from "node:path";
import type { DeepSeekSearchOptions } from "../../llm-apis/adapters/deepseek/tool-protocol";
import { expect, it, vi } from "vitest";
import {
  createDeepSeekToolExecutor,
  type DeepSeekToolPorts,
} from "../../llm-apis/execution/deepseekToolExecutor";
import { LlmApiError, LlmProxyError } from "../../llm-apis/errors";
import { BackendDistilleryCloud } from "./cloud";
import { createDefaultWebDistilleryConfig } from "../../shared/web-distillery/settings";
import type { LlmProfile } from "../../types/llm-profiles";
import type {
  WireRequest,
  TransportOptions,
  WireResponse,
} from "@aiohub/llm-core";
import type { ChannelModelServices } from "../../llm-apis/execution/modelServices";

const signal = () => new AbortController().signal;
const profile = (id = "fixture-channel"): LlmProfile => ({
  id,
  name: id,
  type: "deepseek",
  enabled: true,
  baseUrl: "https://fixture.test/service/beta",
  apiKeys: ["stored-fixture-key"],
  models: [],
  networkStrategy: "proxy",
  relaxIdCerts: false,
  http1Only: true,
});
const response = (value: unknown, status = 200): WireResponse => ({
  status,
  statusText: "fixture",
  headers: {},
  body: (async function* () {
    yield new TextEncoder().encode(JSON.stringify(value));
  })(),
});
function ports() {
  return {
    profiles: [{ ...profile("disabled"), enabled: false }, profile()],
    keys: {
      pickKey: vi.fn(async () => "selected-fixture-key"),
      reportSuccess: vi.fn(),
      reportFailure: vi.fn(),
    },
    resolveCustomHeaders: vi.fn(() => ({ "X-Fixture": "resolved" })),
    transport: {
      send: vi.fn(async (_request: WireRequest, _options: TransportOptions) =>
        response({ content: "# 正文", title: "标题" })
      ),
    },
  } satisfies DeepSeekToolPorts;
}
it("uses one saved physical channel, selected key and network/header snapshot for raw provider JSON", async () => {
  const p = ports(),
    executor = createDeepSeekToolExecutor(p);
  expect(
    await executor.fetch({
      url: "https://example.test/路径?file=local-file://literal",
      signal: signal(),
    })
  ).toEqual({ content: "# 正文", title: "标题" });
  expect(p.transport.send).toHaveBeenCalledTimes(1);
  const [request, options] = p.transport.send.mock.calls[0];
  expect(request).toMatchObject({
    url: "https://fixture.test/service/v1/tools/fetch",
    body: { kind: "text" },
    headers: {
      Authorization: "Bearer selected-fixture-key",
      "X-Fixture": "resolved",
    },
  });
  expect(JSON.parse((request.body as { value: string }).value)).toEqual({
    url: new URL("https://example.test/路径?file=local-file://literal").href,
  });
  expect(options.network).toEqual({
    strategy: "proxy",
    relaxInvalidCerts: false,
    http1Only: true,
  });
  expect(p.keys.reportSuccess).toHaveBeenCalledWith(
    "fixture-channel",
    "selected-fixture-key"
  );
  await expect(
    createDeepSeekToolExecutor(p, "disabled").fetch({
      url: "https://example.test",
    })
  ).rejects.toMatchObject({ code: "MISSING_PROFILE" });
  await expect(
    executor.search({ query: "x".repeat(10_001) })
  ).rejects.toMatchObject({ code: "INVALID_QUERY" });
  expect(p.transport.send).toHaveBeenCalledTimes(1);
});
it("preserves account-limit policy without retry and distinguishes native proxy failures from provider authentication", async () => {
  const p = ports(),
    executor = createDeepSeekToolExecutor(p);
  for (const status of [429, 401]) {
    p.transport.send.mockRejectedValueOnce(
      new LlmApiError("provider fixture", status, "fixture")
    );
    await expect(executor.search({ query: "查询" })).rejects.toMatchObject({
      status,
    });
    expect(p.keys.reportFailure).toHaveBeenLastCalledWith(
      "fixture-channel",
      "selected-fixture-key",
      expect.objectContaining({ status }),
      {
        allowAutoDisable: status === 401,
        countTowardThreshold: status === 401,
        forceBroken: status === 401,
        treatRateLimitAsImmediateBreak: false,
      }
    );
  }
  const proxy = new LlmProxyError("proxy fixture", 401, "fixture");
  p.transport.send.mockRejectedValueOnce(proxy);
  await expect(executor.fetch({ url: "https://example.test" })).rejects.toBe(
    proxy
  );
  expect(p.keys.reportFailure).toHaveBeenCalledTimes(2);
  expect(p.transport.send).toHaveBeenCalledTimes(3);
});
it("cancels while awaiting key ownership and closes oversized response iterators", async () => {
  const p = ports();
  let release!: (key: string) => void;
  p.keys.pickKey.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      })
  );
  const controller = new AbortController();
  const pending = createDeepSeekToolExecutor(p).fetch({
    url: "https://example.test",
    signal: controller.signal,
  });
  await vi.waitFor(() => expect(p.keys.pickKey).toHaveBeenCalledTimes(1));
  controller.abort(new DOMException("fixture stopped", "AbortError"));
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  release("late-fixture-key");
  expect(p.transport.send).not.toHaveBeenCalled();
  let released = false;
  p.transport.send.mockResolvedValueOnce({
    ...response({}),
    body: (async function* () {
      try {
        yield new Uint8Array(8 * 1024 ** 2 + 1);
      } finally {
        released = true;
      }
    })(),
  });
  await expect(
    createDeepSeekToolExecutor(p).search({ query: "查询" })
  ).rejects.toMatchObject({ code: "RESPONSE_LIMIT" });
  expect(released).toBe(true);
  expect(p.keys.reportSuccess).not.toHaveBeenCalled();
});
it("freezes Jina inputs and saved defaults per operation and keeps cloud quality/HTML semantics", async () => {
  const config = createDefaultWebDistilleryConfig();
  config.defaultCleanMode = true;
  config.jina.apiKey = "jina-fixture-key";
  config.jina.engine = "readerlm-v2";
  config.jina.targetSelector = "article";
  const fetchRaw = vi.fn(async () => ({
    url: "https://r.jina.ai/https://example.test/",
    html: "# 标题\n[链接](https://example.test/ref)",
    statusCode: 200,
    isChallengePage: false,
    contentLength: 42,
    responseHeaders: {},
  }));
  const cloud = new BackendDistilleryCloud({
    readConfig: async () => config,
    models: () => undefined,
    fetchRaw,
  });
  const input = { url: "https://example.test", withGeneratedAlt: false };
  const pending = cloud.fetchJina(input, signal());
  input.url = "https://changed.test";
  const page = await pending;
  expect(fetchRaw).toHaveBeenCalledWith(
    expect.objectContaining({
      url: "https://r.jina.ai/https://example.test/",
      headers: expect.objectContaining({
        Authorization: "Bearer jina-fixture-key",
        "X-Target-Selector": "article",
        "X-Engine": "readerlm-v2",
      }),
    }),
    expect.any(AbortSignal)
  );
  expect(page).toMatchObject({
    url: "https://example.test/",
    title: "标题",
    content: "# 标题\n链接",
    mode: "jina",
    quality: null,
  });
  expect(page.domSnapshot).toBeUndefined();
  const raw = {
    url: input.url,
    html: "rate limited",
    statusCode: 429,
    isChallengePage: false,
    contentLength: 12,
    responseHeaders: {},
  };
  fetchRaw.mockResolvedValueOnce(raw);
  await expect(
    cloud.fetchJina({ url: "https://example.test" }, signal())
  ).rejects.toMatchObject({
    code: "HTTP_ERROR",
    status: 429,
    retryable: true,
  });
  fetchRaw.mockResolvedValueOnce({ ...raw, html: "  ", statusCode: 200 });
  await expect(
    cloud.fetchJina({ url: "https://example.test" }, signal())
  ).rejects.toMatchObject({ code: "EMPTY_CONTENT" });
  await cloud.shutdown();
});
it("uses saved DeepSeek binding and releases each channel scope on success, error and shutdown", async () => {
  const config = createDefaultWebDistilleryConfig();
  config.deepseek.profileId = "bound-fixture";
  config.defaultCleanMode = true;
  const dispose = vi.fn(async () => {});
  let held: AbortSignal | undefined;
  const fetchDeepSeek = vi.fn(
    async (
      _id: string | undefined,
      _request: { url: string; timeout?: number; signal?: AbortSignal }
    ) => ({
      title: "fixture",
      content: "[正文](https://example.test/ref)",
    })
  );
  const searchDeepSeek = vi.fn(
    async (_id: string | undefined, request: DeepSeekSearchOptions) => {
      held = request.signal;
      return await new Promise<{ results: [] }>((_resolve, reject) =>
        held!.addEventListener("abort", () => reject(held!.reason), {
          once: true,
        })
      );
    }
  );
  const createScope = vi.fn(async () => ({
    fetchDeepSeek,
    searchDeepSeek,
    dispose,
  }));
  const readConfig = vi.fn(async () => config);
  const cloud = new BackendDistilleryCloud({
    readConfig,
    models: () => ({ createScope }) as unknown as ChannelModelServices,
  });
  expect(
    await cloud.fetchDeepSeek({ url: "https://example.test" }, signal(), config)
  ).toMatchObject({
    content: "正文",
    mode: "deepseek",
    format: "markdown",
    quality: null,
  });
  expect(fetchDeepSeek).toHaveBeenCalledWith(
    "bound-fixture",
    expect.objectContaining({ timeout: 15000 })
  );
  expect(readConfig).not.toHaveBeenCalled();
  fetchDeepSeek.mockRejectedValueOnce(new Error("provider failure"));
  await expect(
    cloud.fetchDeepSeek({ url: "https://example.test" }, signal())
  ).rejects.toThrow("provider failure");
  const pending = cloud.searchDeepSeek({ query: "查询" }, signal());
  const rejected = expect(pending).rejects.toMatchObject({
    code: "DISTILLERY_CLOSED",
  });
  await vi.waitFor(() => expect(held).toBeDefined());
  await cloud.shutdown();
  await rejected;
  expect(held!.aborted).toBe(true);
  expect(dispose).toHaveBeenCalledTimes(3);
  await expect(
    cloud.fetchDeepSeek({ url: "https://example.test" }, signal())
  ).rejects.toMatchObject({ code: "DISTILLERY_CLOSED" });
});

it("executes the production Bun channel scope and loopback transport, then drains a hanging response", () => {
  const bun = execFileSync("bun", ["-p", "process.execPath"], {
    encoding: "utf8",
    windowsHide: true,
  }).trim();
  const output = execFileSync(
    bun,
    [path.resolve("src/backend/web-distillery/fixtures/cloud-probe.ts")],
    { encoding: "utf8", windowsHide: true, timeout: 15000 }
  );
  expect(JSON.parse(output.trim())).toEqual({
    snapshot: true,
    rawQuery: true,
    backendCloud: true,
    shutdownDrained: true,
    disposed: 3,
  });
}, 20000);

it("keeps a cancelled cloud leaf outside restore until its physical fetch completes", async () => {
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>((done) => {
    entered = done;
  });
  const finish = new Promise<void>((done) => {
    release = done;
  });
  const cloud = new BackendDistilleryCloud({
    readConfig: async () => createDefaultWebDistilleryConfig(),
    models: () => undefined,
    fetchRaw: async () => {
      entered();
      await finish;
      return {
        url: "https://example.test/",
        html: "body",
        statusCode: 200,
        contentLength: 4,
        isChallengePage: false,
        responseHeaders: {},
      };
    },
  });
  const controller = new AbortController(),
    pending = cloud.fetchJina(
      { url: "https://example.test/" },
      controller.signal
    );
  const checked = expect(pending).rejects.toThrow("cancelled");
  try {
    await ready;
    controller.abort(Error("cancelled"));
    await expect(
      cloud.withRepositoryRestore(async () => {})
    ).rejects.toMatchObject({ code: "REPOSITORY_DISTILLERY_ACTIVE" });
  } finally {
    release();
  }
  await checked;
  await cloud.withRepositoryRestore(async () => {
    await expect(
      cloud.fetchJina({ url: "https://example.test/" }, signal())
    ).rejects.toMatchObject({ code: "REPOSITORY_RESTORING" });
  });
  await cloud.shutdown();
});
