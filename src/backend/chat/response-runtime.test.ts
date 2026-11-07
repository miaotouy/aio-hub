// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { ChatResponseRuntime } from "./response-runtime";
import { DEFAULT_SETTINGS } from "../../tools/llm-chat/config/defaultSettings";
import type { ChatSessionDetail } from "../../tools/llm-chat/types";
import type { Asset } from "../../types/asset-management";
import type { ChatStreamDelta } from "../../tools/llm-chat/core/execution/responseHandler";
import type { GeneratedAssetRequest } from "../../background-runtime/host/generated-assets";
const runtimes: ChatResponseRuntime[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
  vi.useRealTimers();
});
const asset = (name = "image.png"): Asset =>
  ({
    id: "asset",
    name,
    path: "image/2026/image.png",
    type: "image",
    mimeType: "image/png",
  }) as Asset;
const session = () =>
  ({
    id: "session",
    nodes: {
      answer: {
        id: "answer",
        role: "assistant",
        content: "",
        status: "pending",
        metadata: { modelId: "model", requestStartTime: Date.now() },
      },
    },
  }) as unknown as ChatSessionDetail;
function setup(
  importGeneratedAsset: (
    request: GeneratedAssetRequest
  ) => Promise<Asset> = async () => asset(),
  incremental = false
) {
  const runtime = new ChatResponseRuntime({ importGeneratedAsset });
  runtimes.push(runtime);
  const deltas: ChatStreamDelta[] = [];
  const persistSession = vi.fn(async () => {});
  const scope = runtime.createScope({
    getRequestSettings: () => ({
      ...DEFAULT_SETTINGS.requestSettings,
      enableIncrementalSave: incremental,
      incrementalSaveInterval: 250,
    }),
    calculateTokens: async (text) => ({
      count: text.length,
      isEstimated: true,
      tokenizerName: "fixture",
    }),
    publishDelta: (delta) => deltas.push(delta),
    persistSession,
  });
  return { runtime, scope, deltas, persistSession };
}
it("closes interleaved reasoning and content before a pending frame, publishing each offset once", async () => {
  vi.useFakeTimers();
  const { scope, deltas } = setup();
  const detail = session();
  scope.handleStreamUpdate(detail, "answer", "thought", true);
  scope.handleStreamUpdate(detail, "answer", "hello");
  scope.handleStreamUpdate(detail, "answer", " again", true);
  scope.handleStreamUpdate(detail, "answer", " world");
  scope.completeStreamSegment(detail, "answer");
  const response = {
    content: "hello world",
    reasoningContent: "thought again",
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
  };
  await scope.validateAndFixUsage(response, "model", [
    { role: "user", content: "question" },
  ]);
  await scope.finalizeNode(detail, "answer", response, "agent");
  const before = structuredClone(detail);
  const published = structuredClone(deltas);
  await vi.runAllTimersAsync();
  expect(detail).toEqual(before);
  expect(deltas).toEqual(published);
  expect(deltas.filter((delta) => !delta.isReasoning)).toEqual([
    expect.objectContaining({ delta: "hello world", offset: 0 }),
  ]);
  expect(
    deltas
      .filter((delta) => delta.isReasoning)
      .map((delta) => [delta.delta, delta.offset])
  ).toEqual([
    ["thought", 0],
    [" again", 7],
  ]);
  expect(detail.nodes.answer).toMatchObject({
    content: "hello world",
    status: "complete",
    metadata: {
      reasoningContent: "thought again",
      reasoningActive: false,
      providerUsage: { totalTokens: 0 },
      usage: {
        completionTokens: 25,
        promptTokens: 8,
        totalTokens: 33,
        isLocalEstimated: true,
      },
    },
  });
  expect(detail.agentUsage).toEqual({ agent: 1 });
});
it("imports inline and separate response images with generated provenance and bounded bytes", async () => {
  const requests: GeneratedAssetRequest[] = [];
  const { scope } = setup(async (request) => {
    requests.push(request);
    return { ...asset(request.originalName), id: `asset-${requests.length}` };
  });
  const detail = session();
  const large = Buffer.alloc(110 * 1024, 33);
  await scope.finalizeNode(
    detail,
    "answer",
    {
      content: `small ![s](data:image/png;base64,YQ==)\n![large](data:image/png;base64,${large.toString("base64")})`,
      images: [{ b64_json: "Yg==", revisedPrompt: "blue image" }],
    },
    "agent"
  );
  expect(requests).toHaveLength(2);
  expect(Buffer.from(requests[0].base64, "base64")).toEqual(large);
  expect(requests.map((request) => request.source)).toEqual([
    "generated-by:model",
    "blue image",
  ]);
  expect(detail.nodes.answer.content).toContain(
    "![s](data:image/png;base64,YQ==)"
  );
  expect(detail.nodes.answer.content).toContain(
    "![large](appdata://image/2026/image.png)"
  );
  expect(detail.nodes.answer.attachments?.map((item) => item.id)).toEqual([
    "asset-1",
    "asset-2",
  ]);
});
it("drains an admitted image write during disposal and prevents late session mutation", async () => {
  let release!: (value: Asset) => void;
  let admitted!: () => void;
  const started = new Promise<void>((resolve) => {
    admitted = resolve;
  });
  const { runtime, scope } = setup(() => {
    admitted();
    return new Promise((resolve) => {
      release = resolve;
    });
  });
  const detail = session();
  scope.handleStreamUpdate(detail, "answer", "partial");
  const finalizing = scope.finalizeNode(
    detail,
    "answer",
    { content: "final", images: [{ b64_json: "YQ==" }] },
    "agent"
  );
  const rejected = expect(finalizing).rejects.toMatchObject({
    name: "AbortError",
  });
  await started;
  let stopped = false;
  const shutdown = runtime.shutdown().then(() => {
    stopped = true;
  });
  await Promise.resolve();
  expect(stopped).toBe(false);
  const before = structuredClone(detail);
  release(asset());
  await rejected;
  await shutdown;
  expect(detail).toEqual(before);
  expect(detail.agentUsage).toBeUndefined();
});
it("retains partial output on cancel and keeps a second response scope independent", async () => {
  vi.useFakeTimers();
  const { runtime, scope, deltas } = setup();
  const first = session();
  scope.handleStreamUpdate(first, "answer", "partial");
  scope.handleStreamUpdate(first, "answer", "reason", true);
  scope.handleNodeError(
    first,
    "answer",
    new DOMException("Canceled", "AbortError"),
    "生成"
  );
  await scope.dispose();
  const before = structuredClone(first);
  const count = deltas.length;
  scope.handleStreamUpdate(first, "answer", "late");
  await vi.runAllTimersAsync();
  expect(first).toEqual(before);
  expect(deltas).toHaveLength(count);
  expect(first.nodes.answer).toMatchObject({
    status: "error",
    content: "partial",
    metadata: { error: "已取消", reasoningContent: "reason" },
  });
  const next = runtime.createScope({
    getRequestSettings: () => DEFAULT_SETTINGS.requestSettings,
    calculateTokens: async () => ({
      count: 1,
      isEstimated: true,
      tokenizerName: "fixture",
    }),
    persistSession: async () => {},
    publishDelta: () => {},
  });
  const second = session();
  await next.finalizeNode(
    second,
    "answer",
    { content: "independent" },
    "agent"
  );
  expect(second.nodes.answer.content).toBe("independent");
});
it("flush drains admitted saves after a persistence failure and returns the failure to the generation owner", async () => {
  vi.useFakeTimers();
  const { scope, persistSession } = setup(undefined, true);
  const detail = session();
  let reject!: (error: Error) => void;
  let finish!: () => void;
  persistSession
    .mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, failed) => {
          reject = failed;
        })
    )
    .mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
  scope.handleStreamUpdate(detail, "answer", "persisted prefix");
  await vi.advanceTimersByTimeAsync(250);
  scope.handleStreamUpdate(detail, "answer", " more");
  await vi.advanceTimersByTimeAsync(250);
  expect(persistSession).toHaveBeenCalledTimes(2);
  const failure = new Error("accepted session conflict");
  let drained = false;
  const flushing = scope.flush().finally(() => {
    drained = true;
  });
  const rejected = expect(flushing).rejects.toBe(failure);
  reject(failure);
  await Promise.resolve();
  await Promise.resolve();
  expect(drained).toBe(false);
  finish();
  await rejected;
});

it("flushes checkpoints mid-continuation while retaining overlap detection and live response state", () => {
  const { scope, deltas } = setup();
  const detail = session();
  detail.nodes.answer.content = "prefix ";
  detail.nodes.answer.status = "generating";
  detail.nodes.answer.metadata = {
    isContinuation: true,
    continuationPrefix: "prefix ",
    continuationDeduplicate: true,
  };
  scope.handleStreamUpdate(detail, "answer", "pre", false);
  scope.flushStreamBuffers(detail, "answer");
  scope.handleStreamUpdate(detail, "answer", "fix tail", false);
  scope.flushStreamBuffers(detail, "answer");
  expect(detail.nodes.answer.status).toBe("generating");
  scope.completeStreamSegment(detail, "answer");
  expect(detail.nodes.answer.content).toBe("prefix tail");
  expect(deltas.filter((delta) => !delta.isReasoning)).toEqual([
    expect.objectContaining({ delta: "tail", offset: 7 }),
  ]);
});
