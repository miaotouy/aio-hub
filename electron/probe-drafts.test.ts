// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createServer, type Server } from "node:http";
import { beforeEach, afterEach, expect, it } from "vitest";
import { ChannelProbeDrafts } from "../src/background-runtime/probe-drafts";
import { BackgroundRuntimeServices } from "../src/background-runtime/services";
import { createNodeLlmTransport } from "../src/background-runtime/host/network/node-transport";
import { createBackgroundChannelClient } from "../src/services/background-channel-client";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../src/background-runtime/protocol";
import type { ChannelTaskSubmit } from "../src/background-runtime/channel-task-protocol";
import type { LlmProfile } from "../src/types/llm-profiles";
let root: string,
  server: Server,
  origin: string,
  runtime: BackgroundRuntimeServices;
const seen: Array<{
  url: string;
  authorization?: string;
  body: Record<string, unknown>;
}> = [];
const calls: Array<{ method: string; payload: unknown }> = [];
const headers = {
  appName: "fixture",
  appVersion: "1",
  userAgent: "fixture",
  secChUa: "",
  secChUaPlatform: "Windows",
  acceptLanguage: "zh-CN",
};
const profile = (): LlmProfile => ({
  id: "draft",
  name: "fixture",
  type: "openai-compatible",
  baseUrl: origin,
  enabled: false,
  apiKeys: ["unsaved-fixture-key"],
  models: [
    {
      id: "m",
      name: "m",
      capabilities: { chat: true, embedding: true, rerank: true },
    },
  ],
  customEndpoints: {
    chatCompletions: "/draft-chat",
    embeddings: "/draft-embed",
    rerank: "/draft-rank",
  },
});
const call = async <T>(method: string, payload: unknown): Promise<T> => {
  calls.push({ method, payload });
  const response = await runtime.dispatch(
    {
      protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
      id: crypto.randomUUID(),
      method,
      payload,
    },
    {}
  );
  if (!response.ok)
    throw Object.assign(new Error(response.error!.message), response.error);
  return response.result as T;
};
beforeEach(async () => {
  seen.length = calls.length = 0;
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-probe-drafts-"));
  await fs.mkdir(path.join(root, "app-settings"));
  await fs.writeFile(
    path.join(root, "app-settings/settings.json"),
    JSON.stringify({ proxy: { mode: "none" } })
  );
  server = createServer(async (request, response) => {
    let data = "";
    for await (const chunk of request) data += chunk;
    const body = JSON.parse(data);
    seen.push({
      url: request.url!,
      authorization: request.headers.authorization,
      body,
    });
    if (body.messages?.[0]?.content === "wait") return;
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify(
        request.url === "/draft-embed"
          ? {
              object: "list",
              model: "m",
              data: [{ index: 0, object: "embedding", embedding: [0.1, 0.2] }],
              usage: { prompt_tokens: 2, total_tokens: 2 },
            }
          : request.url === "/draft-rank"
            ? {
                results: [
                  { index: 1, relevance_score: 0.9 },
                  { index: 0, relevance_score: 0.2 },
                ],
                usage: { total_tokens: 2 },
              }
            : {
                choices: [
                  {
                    message: { role: "assistant", content: "draft answer" },
                    finish_reason: "stop",
                  },
                ],
                usage: { total_tokens: 2 },
              }
      )
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  runtime = new BackgroundRuntimeServices(root, undefined, {
    createTransport: (scope) =>
      createNodeLlmTransport({
        getProxy: () => scope.proxy,
        resolveProxy: async () => "DIRECT",
      }),
  });
});
afterEach(async () => {
  await runtime.shutdown();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (
    path.dirname(root) !== path.resolve(os.tmpdir()) ||
    !path.basename(root).startsWith("aiohub-probe-drafts-")
  )
    throw Error("invalid cleanup root");
  await fs.rm(root, { recursive: true, force: true });
});

it.each(["chat", "embedding", "rerank"] as const)(
  "executes an unsaved disabled %s draft without changing saved configuration or key health",
  async (capability) => {
    const initial = await runtime.configuration!.load();
    await runtime.configuration!.save(
      [
        {
          ...profile(),
          baseUrl: "http://saved.invalid",
          apiKeys: ["saved-fixture-key"],
        },
      ],
      initial.revision
    );
    const saved = await runtime.configuration!.load(),
      keys = await runtime.keys!.run({ method: "load" });
    const draft = profile();
    if (capability === "chat") draft.apiKeys = ["profile-default-key"];
    const client = createBackgroundChannelClient({
      call: async (method, payload) => {
        const result = await call(method, payload);
        // The sensitive ingress already copied the draft before the editor changes again.
        if (method === "configuration.prepareProbe") {
          draft.apiKeys[0] = "changed-after-prepare";
          draft.baseUrl = "http://changed.invalid";
        }
        return result as never;
      },
      getScope: () => ({ headers }),
    });
    let firstByte = false;
    const observer = {
      onResponseStart: () => {
        firstByte = true;
      },
    };
    const response =
      capability === "embedding"
        ? await client.sendProbeEmbedding(draft, {
            modelId: "m",
            input: "hello",
            transportObserver: observer,
          })
        : await client.sendProbeRequest(draft, {
            profileId: "draft",
            modelId: "m",
            apiKey: capability === "chat" ? "unsaved-fixture-key" : undefined,
            messages:
              capability === "chat"
                ? [{ role: "user", content: "hello" }]
                : undefined,
            ...(capability === "rerank"
              ? { rerankQuery: "question", rerankDocuments: ["one", "two"] }
              : {}),
            transportObserver: observer,
          });
    expect(firstByte).toBe(true);
    if ("data" in response)
      expect(response.data[0].embedding).toEqual([0.1, 0.2]);
    else if (capability === "rerank")
      expect(response.rerank?.results.map((item) => item.index)).toEqual([
        1, 0,
      ]);
    else expect(response.content).toBe("draft answer");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      url:
        capability === "embedding"
          ? "/draft-embed"
          : capability === "rerank"
            ? "/draft-rank"
            : "/draft-chat",
      authorization: "Bearer unsaved-fixture-key",
    });
    expect(await runtime.configuration!.load()).toEqual(saved);
    expect(
      (await runtime.keys!.run({ method: "load" })).snapshot.storage
    ).toEqual(keys.snapshot.storage);
    const submission = calls.find((c) => c.method === "channels.submit")!
      .payload as ChannelTaskSubmit;
    expect(submission.probeId).toBeTruthy();
    expect(JSON.stringify(submission)).not.toContain("unsaved-fixture-key");
    // Retrying the accepted submission must use its original receipt without consuming another draft or sending HTTP again.
    expect(runtime.tasks!.submit(submission).status).toBe("released");
    expect(seen).toHaveLength(1);
  }
);

it("owns cancellation and timeout for draft tasks", async () => {
  const client = createBackgroundChannelClient({
    call,
    getScope: () => ({ headers }),
  });
  const controller = new AbortController();
  const waiting = client.sendProbeRequest(profile(), {
    profileId: "draft",
    modelId: "m",
    messages: [{ role: "user", content: "wait" }],
    signal: controller.signal,
  });
  const rejected = expect(waiting).rejects.toMatchObject({
    name: "AbortError",
  });
  await expect.poll(() => seen.length).toBe(1);
  controller.abort();
  await rejected;
  await expect(
    client.sendProbeRequest(profile(), {
      profileId: "draft",
      modelId: "m",
      messages: [{ role: "user", content: "wait" }],
      timeout: 50,
    })
  ).rejects.toMatchObject({ code: "TASK_TIMEOUT" });
  expect(seen).toHaveLength(2);
  expect(
    calls.filter((call) => call.method === "channels.cancel")
  ).toHaveLength(1);
});

it("expires and consumes temporary references and bounds the pending credential pool", () => {
  let now = 0;
  const drafts = new ChannelProbeDrafts(() => now);
  const first = drafts.prepare(profile());
  now = first.expiresAt;
  expect(() => drafts.take(first.probeId)).toThrow(
    expect.objectContaining({ code: "PROBE_DRAFT_EXPIRED" })
  );
  const once = drafts.prepare(profile());
  expect(drafts.take(once.probeId).apiKeys).toEqual(["unsaved-fixture-key"]);
  expect(() => drafts.take(once.probeId)).toThrow(
    expect.objectContaining({ code: "PROBE_DRAFT_EXPIRED" })
  );
  for (let n = 0; n < 32; n++) drafts.prepare(profile());
  expect(() => drafts.prepare(profile())).toThrow(
    expect.objectContaining({ code: "TASK_CAPACITY_REACHED" })
  );
  drafts.clear();
  expect(drafts.prepare(profile()).probeId).toBeTruthy();
});

it("rejects an unknown draft reference before executing a matching saved channel", async () => {
  const initial = await runtime.configuration!.load();
  await runtime.configuration!.save(
    [{ ...profile(), enabled: true }],
    initial.revision
  );
  const tasks = runtime.tasks!;
  const submission: ChannelTaskSubmit = {
    ownerId: tasks.ownerId,
    requestId: `${Date.now()}:${crypto.randomUUID()}`,
    probeId: crypto.randomUUID(),
    scope: { headers },
    request: {
      kind: "chat",
      options: {
        profileId: "draft",
        modelId: "m",
        messages: [{ role: "user", content: "hello" }],
      },
    },
  };
  tasks.submit(submission);
  await expect.poll(() => tasks.read(submission).task.status).toBe("failed");
  expect(tasks.read(submission).error).toMatchObject({
    code: "PROBE_DRAFT_EXPIRED",
  });
  expect(seen).toEqual([]);
});
