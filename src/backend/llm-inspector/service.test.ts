// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { InternalInspectorService } from "./service";
import { ChannelModelServices } from "../../llm-apis/execution/modelServices";
import { createLlmTransport } from "../../llm-apis/transports/transport";
import { ensureResponseOk } from "../../llm-apis/errors";
import type { LlmProfile } from "../../types/llm-profiles";
import type { LlmRequestOptions } from "../../llm-apis/types";

const secret = "fixture/private+key";
const profile: LlmProfile = {
  id: "p",
  name: "fixture",
  type: "openai-compatible",
  enabled: true,
  baseUrl: "https://fixture.invalid/v1",
  apiKeys: [secret],
  models: [{ id: "m", name: "fixture" }],
};
const headers = {
  appName: "fixture",
  appVersion: "1",
  userAgent: "fixture",
  secChUa: "",
  secChUaPlatform: "",
  acceptLanguage: "zh-CN",
};
const request: LlmRequestOptions = {
  profileId: "p",
  modelId: "m",
  messages: [{ role: "user", content: "hello" }],
};
const frame = (content: string) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`;
function setup(fetch: Parameters<typeof createLlmTransport>[0]["fetch"]) {
  const inspector = new InternalInspectorService();
  const models = new ChannelModelServices({
    inspector,
    loadConfiguration: async () => ({
      profiles: [profile],
      revision: "fixture",
    }),
    keys: { pickKey: () => secret, reportSuccess() {}, reportFailure() {} },
    createTransport: () => ({
      ...createLlmTransport({
        fetch,
        ensureResponseOk,
        serializeJson: async (value) => JSON.stringify(value),
      }),
      dispose() {},
    }),
    diagnostics: {
      logger: { debug() {}, info() {}, warn() {} },
      errors: { error() {}, warn() {} },
    },
  });
  return { inspector, models };
}

it("captures backend-origin streaming calls live, redacts split credentials, and keeps records for a later reader", async () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const { inspector, models } = setup(
    async () =>
      new Response(
        new ReadableStream({
          start(value) {
            controller = value;
          },
        }),
        { headers: { "content-type": "text/event-stream" } }
      )
  );
  const scope = await models.createScope({ headers });
  inspector.configure({ enabled: true });
  const snapshotComplete = vi.fn();
  const result = scope.sendRequest(
    {
      ...request,
      requestId: "backend-chat",
      stream: true,
      onStream() {},
      requestCapture: () => ({
        observer: {
          onRequest() {
            throw Error("snapshot observer failed");
          },
        },
        complete: snapshotComplete,
        error() {},
      }),
    },
    { toolId: "llm-chat", sessionId: "session", purpose: "chat" }
  );
  try {
    await vi.waitFor(() => expect(inspector.read().records).toHaveLength(1));
    const encoder = new TextEncoder();
    const text = frame(`answer ${secret} 中文`);
    const split = text.indexOf(secret) + 7;
    controller.enqueue(encoder.encode(text.slice(0, split)));
    controller.enqueue(encoder.encode(text.slice(split)));
    await vi.waitFor(() =>
      expect(inspector.read().records[0].stream?.active).toBe(true)
    );
    expect(inspector.read().records[0].record.response).toBeUndefined();
    controller.enqueue(encoder.encode("data: [DONE]\n\n"));
    controller.close();
    expect((await result).content).toContain(secret);
    expect(snapshotComplete).toHaveBeenCalledOnce();
    const firstWindow = inspector.read();
    const secondWindow = inspector.read();
    expect(secondWindow).toEqual(firstWindow);
    expect(firstWindow.records).toMatchObject([
      {
        record: {
          id: "backend-chat",
          source: "internal",
          request: { headers: { Authorization: "[REDACTED]" } },
          response: { status: 200 },
          inspectorMetadata: {
            toolName: "llm-chat",
            sessionId: "session",
            purpose: "chat",
            profileId: "p",
            modelId: "m",
          },
        },
        stream: { active: false },
      },
    ]);
    expect(firstWindow.records[0].record.response?.body).toContain(
      "[REDACTED]"
    );
    expect(JSON.stringify(firstWindow)).not.toContain(secret);
    expect(inspector.read(firstWindow.revision).records).toEqual([]);
  } finally {
    await models.shutdown();
  }
});

it("respects the shared toggle and records embeddings, model discovery and failed requests", async () => {
  const { inspector, models } = setup(async (url) => {
    if (url.endsWith("/models")) return Response.json({ data: [{ id: "m" }] });
    if (url.endsWith("/embeddings"))
      return Response.json({
        data: [{ index: 0, embedding: [1, 2] }],
        model: "m",
        usage: { prompt_tokens: 2, total_tokens: 2 },
      });
    throw new Error(`connection failed ${secret}`);
  });
  const scope = await models.createScope({ headers });
  try {
    await expect(scope.sendRequest(request)).rejects.toThrow(
      "connection failed"
    );
    expect(inspector.read().records).toEqual([]);
    inspector.configure({ enabled: true });
    await scope.sendEmbedding(
      "p",
      { modelId: "m", input: "hello" },
      { toolId: "knowledge-base", purpose: "embedding" }
    );
    await scope.sendModelList("p", {}, { toolId: "channel-manager" });
    await expect(
      scope.sendRequest({ ...request, requestId: "failed" })
    ).rejects.toThrow("connection failed");
    const records = inspector.read().records;
    expect(records).toHaveLength(3);
    expect(records[0].record.inspectorMetadata).toMatchObject({
      toolName: "knowledge-base",
      purpose: "embedding",
    });
    expect(records[0].record.response?.body).toContain('"embedding":[1,2]');
    expect(records[1].record.request.method).toBe("GET");
    expect(records[2].record.response).toMatchObject({
      status: 0,
      body: "[Error] connection failed [REDACTED]",
    });
    inspector.configure({ enabled: false });
    await scope.sendModelList("p", {});
    expect(inspector.read().records).toHaveLength(3);
  } finally {
    await models.shutdown();
  }
});

it("bounds retained records and shares deletion and clearing across readers", () => {
  const { inspector } = setup(async () => Response.json({}));
  inspector.configure({ enabled: true, maxRecords: 10 });
  for (let index = 0; index < 12; index++) {
    const capture = inspector.capture(
      { ...request, requestId: String(index) },
      [profile]
    )!({
      actualProfileId: "p",
      actualModelId: "m",
      providerType: profile.type,
    });
    capture.observer.onRequest!({
      requestId: String(index),
      startedAt: index,
      request: {
        url: profile.baseUrl,
        method: "POST",
        headers: {},
        streaming: true,
      },
    });
    if (index === 11) {
      inspector.clear();
      capture.observer.onResponseChunk!({
        requestId: "11",
        receivedAt: 12,
        chunk: new TextEncoder().encode("later"),
      });
      capture.complete({ content: "later" });
      expect(inspector.read().ids).toEqual([]);
    } else {
      capture.complete({ content: "done" });
      if (index === 10) {
        expect(inspector.read().ids).toEqual(
          Array.from({ length: 10 }, (_, i) => String(i + 1))
        );
        inspector.delete("10");
        expect(inspector.read().ids).not.toContain("10");
      }
    }
  }
});
