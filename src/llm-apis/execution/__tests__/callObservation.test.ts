// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { CallObservation } from "../callObservation";
import { LlmApiError } from "../../errors";
import type { CallRecord } from "../../../shared/runtime/call-logs";

it("records nested transport failure codes and keeps received-byte evidence", async () => {
  const save = vi.fn();
  const target = { profileId: "test", modelId: "model" };
  const observation = new CallObservation({ start: () => true, save }, {
    id: 1,
    callId: "test",
    context: { sourceKind: "business" },
    requested: target,
    operation: "chat",
    startedAt: Date.now(),
    outputObserved: false,
    status: "running",
    attemptCount: 0,
  } satisfies CallRecord);
  const failure = Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("socket closed"), { code: "ECONNRESET" }),
  });
  await expect(
    observation.attempt(target, "request", undefined, async ({ observer }) => {
      observer.onRequest?.({
        requestId: "request",
        startedAt: 10,
        request: {
          method: "POST",
          url: "https://example.test/v1/chat/completions",
          headers: {},
          streaming: true,
        },
      });
      observer.onResponseStart?.({
        requestId: "request",
        status: 200,
        statusText: "OK",
        headers: {},
        startedAt: 20,
      });
      observer.onResponseChunk?.({
        requestId: "request",
        chunk: new Uint8Array(15),
        receivedAt: 30,
      });
      observer.onError?.({
        requestId: "request",
        error: failure,
        occurredAt: 60,
      });
      throw failure;
    })
  ).rejects.toBe(failure);
  observation.finish(undefined, undefined, failure);
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ status: "failed", errorCode: "NETWORK" }),
    expect.objectContaining({
      errorCode: "NETWORK",
      streamReadFailure: {
        receivedBytes: 15,
        silentMs: 30,
        code: "ECONNRESET",
      },
    })
  );
});

it("retains the upstream HTTP reason in the call and attempt without copying the response envelope", async () => {
  const save = vi.fn();
  const target = { profileId: "test", modelId: "model" };
  const observation = new CallObservation(
    { start: () => true, save },
    {
      id: 1,
      callId: "http-rejection",
      context: { sourceKind: "business" },
      requested: target,
      operation: "image",
      startedAt: Date.now(),
      outputObserved: false,
      status: "running",
      attemptCount: 0,
    }
  );
  const failure = Object.assign(new Error("渠道执行失败"), {
    cause: new LlmApiError(
      "API request failed",
      403,
      "Forbidden",
      JSON.stringify({
        error: { message: "预扣额度失败，余额不足，账户 credential-secret" },
        request: { prompt: "private prompt" },
      })
    ),
  });
  await expect(
    observation.attempt(target, "request", undefined, async ({ observer }) => {
      observer.onRequest?.({
        requestId: "request",
        startedAt: 10,
        request: {
          method: "POST",
          url: "https://example.test/v1/images",
          headers: { Authorization: "Bearer credential-secret" },
          streaming: false,
        },
      });
      throw failure;
    })
  ).rejects.toBe(failure);
  observation.finish(undefined, undefined, failure);
  const message = "预扣额度失败，余额不足，账户 [已隐藏]（HTTP 403）";
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ errorCode: "HTTP_403", errorMessage: message }),
    expect.objectContaining({ errorCode: "HTTP_403", errorMessage: message })
  );
  expect(JSON.stringify(save.mock.calls)).not.toContain("private prompt");
});
