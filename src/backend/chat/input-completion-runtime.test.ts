// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { WireRequest, TransportOptions } from "@aiohub/llm-core";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  DEFAULT_AGENT_EXTENSION_CONFIG,
} from "../../shared/agents/types";
let root: string,
  runtime: BackgroundRuntimeServices,
  requests: WireRequest[],
  signal: AbortSignal | undefined;
let reply: (options: TransportOptions) => Promise<string>;
let dispose = vi.fn<() => void>();
const command = (extra: object = {}) => ({
  requestId: crypto.randomUUID(),
  text: "A saved draft",
  agent: { id: "agent" },
  ...extra,
});
const call = (method: string, payload: unknown) =>
  runtime.dispatch(
    {
      protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
      id: crypto.randomUUID(),
      method,
      payload,
    },
    {}
  );
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-input-completion-"));
  requests = [];
  signal = undefined;
  reply = async () => " completed";
  dispose = vi.fn<() => void>();
  runtime = new BackgroundRuntimeServices(root, undefined, {
    createTransport: () => ({
      dispose,
      send: async (request, options) => {
        requests.push(request);
        signal = options.signal;
        const text = await reply(options);
        return {
          status: 200,
          statusText: "OK",
          headers: { "content-type": "application/json" },
          body: (async function* () {
            yield new TextEncoder().encode(
              JSON.stringify({
                choices: [
                  {
                    message: {
                      role: "assistant",
                      content: JSON.stringify({ completion: text }),
                    },
                    finish_reason: "stop",
                  },
                ],
              })
            );
          })(),
        };
      },
    }),
  });
  await runtime.backend!.agents.save({
    operationId: crypto.randomUUID(),
    expectedRevision: null,
    agent: {
      id: "agent",
      name: "Saved agent",
      profileId: "profile",
      modelId: "model",
      createdAt: "2026-11-08",
      parameters: {},
      presetMessages: [],
      greetings: [],
      toolCallConfig: structuredClone(DEFAULT_TOOL_CALL_CONFIG),
      extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
    },
  });
  const config = await runtime.configuration!.load();
  await runtime.configuration!.save(
    [
      {
        id: "profile",
        name: "Saved channel",
        enabled: true,
        type: "new-api",
        baseUrl: "https://fixture.invalid",
        apiKeys: ["fixture-secret"],
        models: [
          { id: "model", name: "Saved model", capabilities: {} },
          { id: "temporary", name: "Temporary", capabilities: {} },
        ],
      },
    ],
    config.revision
  );
});
afterEach(async () => {
  await runtime.shutdown();
  const relative = path.relative(os.tmpdir(), root);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
    throw Error("Unsafe temp directory");
  await fs.rm(root, { recursive: true, force: true });
});
it("resolves a saved Agent model and accepts a partial temporary model override", async () => {
  const saved = await call("chat.completeInput", command());
  expect(saved).toMatchObject({ ok: true, result: " completed" });
  expect(requests[0].body).toMatchObject({
    kind: "json",
    value: {
      model: "model",
      temperature: 0.3,
      max_tokens: 200,
      messages: [
        { role: "system", content: expect.stringContaining("Complete") },
        { role: "user", content: "A saved draft" },
      ],
    },
  });
  expect(
    await call(
      "chat.completeInput",
      command({ modelOverride: { modelId: "temporary" } })
    )
  ).toMatchObject({ ok: true, result: " completed" });
  expect(requests[1].body).toMatchObject({
    kind: "json",
    value: { model: "temporary" },
  });
  expect(dispose).toHaveBeenCalledTimes(2);
});
it("supports a fully explicit model without an Agent and rejects stale or malformed identity", async () => {
  expect(
    await call(
      "chat.completeInput",
      command({
        agent: undefined,
        modelOverride: { profileId: "profile", modelId: "temporary" },
      })
    )
  ).toMatchObject({ ok: true, result: " completed" });
  expect(
    await call(
      "chat.completeInput",
      command({ agent: { id: "agent", expectedRevision: 99 } })
    )
  ).toMatchObject({ ok: false, error: { code: "AGENT_VERSION_CONFLICT" } });
  expect(
    await call(
      "chat.completeInput",
      command({ agent: { id: "agent", modelId: "injected" } })
    )
  ).toMatchObject({ ok: false, error: { code: "INVALID_AGENT_REFERENCE" } });
  expect(
    await call(
      "chat.completeInput",
      command({ agent: undefined, modelOverride: { profileId: "profile" } })
    )
  ).toMatchObject({ ok: false, error: { code: "INVALID_INPUT_COMPLETION" } });
  expect(requests).toHaveLength(1);
});
it("cancels a pending model scope, rejects overlapping request identity and releases it for another request", async () => {
  reply = (options) =>
    new Promise((_resolve, reject) =>
      options.signal!.addEventListener(
        "abort",
        () => reject(options.signal!.reason),
        { once: true }
      )
    );
  const input = command(),
    pending = call("chat.completeInput", input);
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  expect(await call("chat.completeInput", input)).toMatchObject({
    ok: false,
    error: { code: "INPUT_COMPLETION_CONFLICT" },
  });
  expect(
    await call("chat.cancelInputCompletion", { requestId: input.requestId })
  ).toMatchObject({ ok: true, result: true });
  expect(await pending).toMatchObject({
    ok: false,
    error: { code: "INPUT_COMPLETION_CANCELED" },
  });
  expect(signal?.aborted).toBe(true);
  expect(dispose).toHaveBeenCalledOnce();
  expect(
    await call("chat.cancelInputCompletion", { requestId: input.requestId })
  ).toMatchObject({ ok: true, result: false });
  reply = async () => " retry";
  expect(await call("chat.completeInput", input)).toMatchObject({
    ok: true,
    result: " retry",
  });
});
it("settles pending completion on shutdown and hides model transport errors from the RPC", async () => {
  reply = async () => {
    throw Error("fixture-secret transport error");
  };
  const failed = await call("chat.completeInput", command());
  expect(failed).toMatchObject({
    ok: false,
    error: { code: "INPUT_COMPLETION_FAILED" },
  });
  expect(JSON.stringify(failed)).not.toContain("fixture-secret");
  reply = (options) =>
    new Promise((_resolve, reject) =>
      options.signal!.addEventListener(
        "abort",
        () => reject(options.signal!.reason),
        { once: true }
      )
    );
  const pending = call("chat.completeInput", command());
  await vi.waitFor(() => expect(requests).toHaveLength(2));
  await runtime.shutdown();
  expect(await pending).toMatchObject({
    ok: false,
    error: { code: "INPUT_COMPLETION_CANCELED" },
  });
  expect(dispose).toHaveBeenCalledTimes(2);
});
