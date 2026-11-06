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
}> = [];
const headers = {
  appName: "fixture",
  appVersion: "1",
  userAgent: "fixture",
  secChUa: "",
  secChUaPlatform: "Windows",
  acceptLanguage: "zh-CN",
};
const profile = (id = "draft"): LlmProfile => ({
  id,
  name: id,
  type: "new-api",
  baseUrl: origin,
  enabled: false,
  apiKeys: ["fixture-discovery-key"],
  models: [],
  customEndpoints: { models: "/catalog" },
  customHeaders: { "X-Fixture": "{{appName}}" },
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
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-model-list-tasks-"));
  await fs.mkdir(path.join(root, "app-settings"));
  await fs.writeFile(
    path.join(root, "app-settings/settings.json"),
    JSON.stringify({ proxy: { mode: "none" } })
  );
  server = createServer(async (req, res) => {
    seen.push({ path: req.url!, headers: req.headers });
    if (req.url!.includes("wait")) return;
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "public, max-age=120");
    res.setHeader("cf-cache-status", "HIT");
    res.setHeader("x-secret", "fixture-discovery-key");
    res.end(
      JSON.stringify({
        data: [
          {
            id: "discovered",
            object: "model",
            supported_endpoint_types: ["openrouter-decisions"],
          },
        ],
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
    !path.basename(root).startsWith("aiohub-model-list-tasks-")
  )
    throw Error("invalid cleanup root");
  await fs.rm(root, { recursive: true, force: true });
});

it("executes an empty disabled draft with its key, endpoint, templates and redacted diagnostics", async () => {
  await save([
    {
      ...profile(),
      enabled: true,
      apiKeys: ["fixture-saved-key"],
      customEndpoints: { models: "/saved" },
    },
  ]);
  const saved = await runtime.configuration!.load();
  const submitted: ChannelTaskSubmit[] = [];
  let requestEvent: unknown;
  let responseHeaders: unknown;
  const c = createBackgroundChannelClient({
    getScope: () => ({ headers }),
    call: async <T>(method: string, payload: unknown) => {
      if (method === "channels.submit")
        submitted.push(payload as ChannelTaskSubmit);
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
  const result = await c.sendProbeModelList(profile(), {
    requestId: "discovery",
    transportObserver: {
      onRequest: (e) => {
        requestEvent = e;
      },
      onResponseStart: (e) => {
        responseHeaders = e.headers;
      },
    },
  });
  expect(result).toMatchObject({
    models: [
      { id: "discovered", supportedEndpointTypes: ["openrouter-decisions"] },
    ],
    raw: { data: [{ id: "discovered" }] },
  });
  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatchObject({
    path: "/v1/catalog",
    headers: {
      authorization: "Bearer fixture-discovery-key",
      "x-fixture": "fixture",
    },
  });
  expect(JSON.stringify(submitted)).not.toContain("fixture-discovery-key");
  expect(submitted[0]).toMatchObject({
    request: {
      kind: "models",
      profileId: "draft",
      options: { requestId: "discovery" },
    },
    probeId: expect.any(String),
  });
  expect(requestEvent).toBeDefined();
  expect(responseHeaders).toMatchObject({
    "cache-control": "public, max-age=120",
    "cf-cache-status": "HIT",
    "x-secret": "[REDACTED]",
  });
  expect(JSON.stringify(requestEvent)).not.toContain("fixture-discovery-key");
  expect(await runtime.configuration!.load()).toEqual(saved);
});

it("retains provider-specific OpenRouter discovery query and Ollama path", async () => {
  const router = { ...profile(), type: "openrouter" as const };
  await client().sendProbeModelList(router);
  expect(seen[0].path).toBe("/v1/catalog?output_modalities=all");
  await client().sendProbeModelList({
    ...profile(),
    type: "ollama",
    customEndpoints: undefined,
  });
  expect(seen[1].path).toBe("/api/tags");
});

it("cancels and times out model discovery through the task controller", async () => {
  const controller = new AbortController();
  const c = client();
  const pending = c.sendProbeModelList(
    { ...profile(), customEndpoints: { models: "/wait" } },
    { signal: controller.signal }
  );
  const checked = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  for (let i = 0; i < 100 && !seen.length; i++)
    await new Promise((r) => setTimeout(r, 5));
  expect(seen).toHaveLength(1);
  controller.abort();
  await checked;
  await expect(
    c.sendProbeModelList(
      { ...profile(), customEndpoints: { models: "/wait" } },
      { timeout: 80 }
    )
  ).rejects.toMatchObject({ name: "TimeoutError" });
});

it("rejects caller-supplied discovery transport options before scope allocation", async () => {
  const response = await runtime.dispatch(
    {
      protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
      id: crypto.randomUUID(),
      method: "channels.getTaskInfo",
      payload: null,
    },
    {}
  );
  const info = response.result as { ownerId: string; serverTime: number };
  for (const extra of [
    { apiKey: "injected" },
    { endpoint: "/injected" },
    { modelId: "ignored" },
  ]) {
    const r = await runtime.dispatch(
      {
        protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
        id: crypto.randomUUID(),
        method: "channels.submit",
        payload: {
          ownerId: info.ownerId,
          requestId: `${info.serverTime}:${crypto.randomUUID()}`,
          scope: { headers },
          request: { kind: "models", profileId: "draft", options: extra },
        },
      },
      {}
    );
    expect(r).toMatchObject({ ok: false, error: { code: "INVALID_REQUEST" } });
  }
  expect(seen).toHaveLength(0);
});
