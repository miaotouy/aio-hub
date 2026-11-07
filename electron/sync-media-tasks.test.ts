// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createServer, type Server } from "node:http";
import { beforeEach, afterEach, expect, it } from "vitest";
import { BackgroundRuntimeServices } from "../src/background-runtime/services";
import { createNodeLlmTransport } from "../src/background-runtime/host/network/node-transport";
import { createBackgroundChannelClient } from "../src/services/background-channel-client";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../src/background-runtime/protocol";
import type { ChannelTaskSubmit } from "../src/background-runtime/channel-task-protocol";
import type { LlmProfile } from "../src/types/llm-profiles";
let root: string,
  origin: string,
  server: Server,
  runtime: BackgroundRuntimeServices;
const seen: Array<{
  path: string;

  headers: import("node:http").IncomingHttpHeaders;
  raw: Buffer;
  body?: any;
}> = [];
const headers = {
  appName: "fixture",
  appVersion: "1",
  userAgent: "fixture",
  secChUa: "",
  secChUaPlatform: "Windows",
  acceptLanguage: "zh-CN",
};
const profile = (
  id = "primary",
  type: LlmProfile["type"] = "openai"
): LlmProfile => ({
  id,
  name: id,
  type,
  baseUrl: origin + "/" + id,
  enabled: true,
  apiKeys: ["fixture-" + id],
  customHeaders: { "X-Fixture": "{{appName}}" },
  models: [
    { id: "image", name: "image", capabilities: { imageGeneration: true } },
    { id: "voice", name: "voice", capabilities: { audioGeneration: true } },
  ],
});
const save = async (profiles: LlmProfile[]) => {
  const old = await runtime.configuration!.load();
  return runtime.configuration!.save(profiles, old.revision);
};
const client = () =>
  createBackgroundChannelClient({
    getScope: () => ({ headers }),
    call: async <T>(method: string, payload: unknown): Promise<T> => {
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
    },
  });
beforeEach(async () => {
  seen.length = 0;
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-sync-media-tasks-"));
  await fs.mkdir(path.join(root, "app-settings"));
  await fs.writeFile(
    path.join(root, "app-settings/settings.json"),
    JSON.stringify({ proxy: { mode: "none" } })
  );
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.from(c));
    const raw = Buffer.concat(chunks);
    const body = req.headers["content-type"]?.includes("application/json")
      ? JSON.parse(raw.toString())
      : undefined;
    seen.push({ path: req.url!, headers: req.headers, raw, body });
    if (body?.prompt === "wait" || body?.input === "wait") return;
    if (
      req.url!.startsWith("/primary/") &&
      (body?.prompt === "fallback" || body?.input === "fallback")
    ) {
      res.writeHead(503).end("fixture unavailable");
      return;
    }
    if (req.url!.includes("audio/speech")) {
      res.setHeader("content-type", "audio/wav");
      res.end(Buffer.from([82, 73, 70, 70, 0, 255, 128, 1]));
      return;
    }
    res.setHeader("content-type", "application/json");
    if (req.url!.startsWith("/gemini/")) {
      res.end(
        JSON.stringify({
          candidates: [
            {
              content: {
                role: "model",
                parts: [
                  { inlineData: { data: "aW1hZ2U=", mimeType: "image/png" } },
                ],
              },
            },
          ],
        })
      );
      return;
    }
    res.end(
      JSON.stringify({
        data: [{ b64_json: "aW1hZ2U=", revised_prompt: "refined" }],
        images: [{ url: "https://fixture.invalid/image.png" }],
        seed: 42,
        timings: { total: 1 },
      })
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
    !path.basename(root).startsWith("aiohub-sync-media-tasks-")
  )
    throw Error("invalid cleanup root");
  await fs.rm(root, { recursive: true, force: true });
});

it.each(["openai", "openrouter", "gemini", "siliconflow", "xai"] as const)(
  "executes %s image generation with its provider wire contract",
  async (type) => {
    const id = type === "gemini" ? "gemini" : type;
    await save([profile(id, type)]);
    const response = await client().sendRequest({
      profileId: id,
      modelId: "image",
      prompt: "draw",
      n: 1,
      size: "1024x1024",
      quality: "hd",
      style: "vivid",
      seed: 42,
    });
    expect(response.images).toHaveLength(1);
    expect(response.channelExecution).toMatchObject({
      operation: "image",
      actual: { profileId: id, modelId: "image" },
    });
    expect(seen[0].headers["x-fixture"]).toBe("fixture");
    if (type === "gemini") {
      expect(seen[0].body.contents[0].parts).toContainEqual({ text: "draw" });
      expect(seen[0].headers["x-goog-api-key"]).toBe("fixture-gemini");
    } else {
      expect(seen[0].headers.authorization).toBe("Bearer fixture-" + id);
      expect(seen[0].body).toMatchObject({ model: "image", prompt: "draw" });
    }
    if (type === "xai") expect(seen[0].body).not.toHaveProperty("quality");
    if (type === "openrouter")
      expect(seen[0].path).toBe("/openrouter/v1/images");
  }
);

it("uploads a large reference and mask in bounded input chunks before issuing a multipart image edit", async () => {
  await save([profile()]);
  const reference = Buffer.alloc(1200_000);
  for (let i = 0; i < reference.length; i++) reference[i] = i % 251;
  const mask = Buffer.from([0, 255, 128, 66]);
  const submissions: ChannelTaskSubmit[] = [];
  let writes = 0;
  const c = createBackgroundChannelClient({
    getScope: () => ({ headers }),
    call: async <T>(method: string, payload: any) => {
      if (method === "channels.submit") submissions.push(payload);
      if (method === "channels.writeInput") {
        writes++;
        expect(JSON.stringify(payload).length).toBeLessThan(270000);
      }
      const r = await runtime.dispatch(
        {
          protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
          id: crypto.randomUUID(),
          method,
          payload,
        },
        {}
      );
      if (!r.ok) throw Object.assign(Error(r.error!.message), r.error);
      return r.result as T;
    },
  });
  const response = await c.sendRequest({
    profileId: "primary",
    modelId: "image",
    prompt: "edit",
    inputAttachments: [new Blob([reference], { type: "image/png" }) as never],
    mask: `data:image/png;base64,${mask.toString("base64")}`,
  });
  expect(response.images![0].b64_json).toBe("aW1hZ2U=");
  expect(writes).toBeGreaterThan(2);
  expect(submissions[0]).toMatchObject({
    inputId: expect.any(String),
    request: {
      kind: "chat",
      options: { profileId: "primary", modelId: "image" },
    },
  });
  expect(JSON.stringify(submissions[0]).length).toBeLessThan(2000);
  expect(seen[0].path).toContain("images/edits");
  expect(seen[0].headers["content-type"]).toContain("multipart/form-data");
  expect(seen[0].raw.includes(reference)).toBe(true);
  expect(seen[0].raw.includes(mask)).toBe(true);
});

it.each(["image", "audio"] as const)(
  "reuses the same %s business input across virtual primary failover",
  async (operation) => {
    const modelId = operation === "image" ? "image" : "voice";
    const primary = profile(),
      backup = profile("backup");
    const logical: LlmProfile = {
      id: "logical",
      name: "logical",
      type: "virtual",
      enabled: true,
      baseUrl: "",
      apiKeys: [],
      virtualChannel: {
        mode: "failover",
        members: ["primary", "backup"],
        maxAttempts: 2,
        totalTimeoutMs: 3000,
      },
      models: [
        {
          id: "logical-model",
          name: "logical",
          capabilities:
            operation === "image"
              ? { imageGeneration: true }
              : { audioGeneration: true },
          virtualBindings: {
            [operation]: [
              { profileId: "primary", modelId },
              { profileId: "backup", modelId },
            ],
          },
        },
      ],
    };
    await save([primary, backup, logical]);
    const result = await client().sendRequest({
      profileId: "logical",
      modelId: "logical-model",
      prompt: "fallback",
      audioConfig: { responseFormat: "wav", voice: "alloy" },
    });
    expect(result.channelExecution).toMatchObject({
      operation,
      actual: { profileId: "backup", modelId },
      attempts: [{ status: "error" }, { status: "success" }],
    });
    expect(seen).toHaveLength(2);
    expect(seen[1].headers.authorization).toBe("Bearer fixture-backup");
    if (operation === "audio") {
      expect(result.audios![0].b64_json).toBeInstanceOf(ArrayBuffer);
      expect(new Uint8Array(result.audios![0].b64_json as ArrayBuffer)).toEqual(
        new Uint8Array([82, 73, 70, 70, 0, 255, 128, 1])
      );
      expect(result.audios![0].format).toBe("wav");
    } else expect(result.images![0].b64_json).toBe("aW1hZ2U=");
  }
);

it("runs a disabled media probe draft without changing saved configuration and honors cancellation/timeout", async () => {
  await save([profile()]);
  const saved = await runtime.configuration!.load();
  const draft = { ...profile("draft"), enabled: false };
  expect(
    (
      await client().sendProbeRequest(draft, {
        profileId: "draft",
        modelId: "image",
        prompt: "draft",
      })
    ).images
  ).toHaveLength(1);
  expect(await runtime.configuration!.load()).toEqual(saved);
  const controller = new AbortController();
  const pending = client().sendRequest({
    profileId: "primary",
    modelId: "image",
    prompt: "wait",
    signal: controller.signal,
  });
  const checked = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  for (let n = 0; n < 100 && !seen.some((v) => v.body?.prompt === "wait"); n++)
    await new Promise((r) => setTimeout(r, 5));
  controller.abort();
  await checked;
  await expect(
    client().sendRequest({
      profileId: "primary",
      modelId: "voice",
      prompt: "wait",
      timeout: 80,
    })
  ).rejects.toMatchObject({ name: "TimeoutError" });
});
