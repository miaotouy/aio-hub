// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { CallObservation } from "../callObservation";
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
