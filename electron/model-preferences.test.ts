// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { NodeModelPreferences } from "../src/background-runtime/host/model-preferences";
import { ModelPreferencesError } from "../src/llm-apis/execution/modelPreferences";
import { BackgroundRuntimeServices } from "../src/background-runtime/services";
import { createNodeLlmTransport } from "../src/background-runtime/host/network/node-transport";
import type { ChannelTaskSubmit } from "../src/background-runtime/channel-task-protocol";

let root: string;
let runtime: BackgroundRuntimeServices | undefined;
const servers: Server[] = [];
const seen: string[] = [];
const headers = {
  appName: "fixture",
  appVersion: "1",
  userAgent: "fixture",
  secChUa: "",
  secChUaPlatform: "Windows",
  acceptLanguage: "zh-CN",
};
const write = async (relative: string, content: unknown) => {
  const target = path.join(root, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(
    target,
    typeof content === "string" ? content : JSON.stringify(content),
    "utf8"
  );
};
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-preferences-"));
  seen.length = 0;
});
afterEach(async () => {
  await runtime?.shutdown();
  runtime = undefined;
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        })
    )
  );
  // mkdtemp returns this test's absolute, dedicated directory.
  if (
    path.dirname(root) !== path.resolve(os.tmpdir()) ||
    !path.basename(root).startsWith("aiohub-preferences-")
  )
    throw Error("unexpected cleanup root");
  await fs.rm(root, { recursive: true, force: true });
});

it("reads saved policy projections and keeps previously returned preferences independent", async () => {
  const reader = new NodeModelPreferences(root);
  expect(await reader.load()).toEqual({
    proxy: { mode: "system" },
    vcpWsUrl: "",
  });
  await write(
    "app-settings/settings.json",
    "\uFEFF" + JSON.stringify({ proxy: { mode: "none" }, ignored: "private" })
  );
  await write("vcp-connector/config.json", {
    wsUrl: "ws://first.invalid:6005",
    vcpKey: "fixture-secret",
  });
  const first = await reader.load();
  expect(first).toEqual({
    proxy: { mode: "none" },
    vcpWsUrl: "ws://first.invalid:6005",
  });
  await write("app-settings/settings.json", {
    proxy: { mode: "custom", customUrl: "http://second.invalid:8080" },
  });
  await write("vcp-connector/config.json", {
    wsUrl: "ws://second.invalid:6005",
  });
  expect(await reader.load()).toEqual({
    proxy: { mode: "custom", customUrl: "http://second.invalid:8080" },
    vcpWsUrl: "ws://second.invalid:6005",
  });
  expect(first.proxy.mode).toBe("none");
  expect(first.vcpWsUrl).toBe("ws://first.invalid:6005");
});

it("recovers a concurrent in-place JSON write and honours cancellation while waiting", async () => {
  const reader = new NodeModelPreferences(root);
  await write("app-settings/settings.json", '{"proxy":');
  // Finish the legacy UI writer during the reader's short retry window.
  const finish = new Promise<void>((resolve, reject) =>
    setTimeout(() => {
      void write("app-settings/settings.json", {
        proxy: { mode: "none" },
      }).then(resolve, reject);
    }, 10)
  );
  expect((await reader.load()).proxy).toEqual({ mode: "none" });
  await finish;
  await write("app-settings/settings.json", '{"proxy":');
  const controller = new AbortController();
  const reading = reader.load(controller.signal);
  controller.abort(new DOMException("fixture cancellation", "AbortError"));
  await expect(reading).rejects.toMatchObject({ name: "AbortError" });
});

it("returns actionable, sanitized errors for malformed preferences", async () => {
  const reader = new NodeModelPreferences(root);
  for (const proxy of [
    null,
    [],
    { mode: null },
    { mode: { secret: "fixture-secret" } },
    { mode: "unknown" },
    { mode: "custom", customUrl: 42 },
  ]) {
    await write("app-settings/settings.json", { proxy });
    await expect(reader.load()).rejects.toMatchObject({
      code: "MODEL_PREFERENCES_INVALID",
      message: expect.stringContaining("代理配置"),
    });
  }
  await write("app-settings/settings.json", '{"secret":"fixture-secret",');
  const error = await reader.load().catch((error) => error);
  expect(error).toBeInstanceOf(ModelPreferencesError);
  expect(String(error)).not.toContain("fixture-secret");
  await write("app-settings/settings.json", {});
  await write("vcp-connector/config.json", {
    wsUrl: 42,
    vcpKey: "fixture-secret",
  });
  await expect(reader.load()).rejects.toMatchObject({
    code: "MODEL_PREFERENCES_INVALID",
    message: expect.stringContaining("VCP"),
  });
});

async function proxy(name: string) {
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) {
      /* drain request */
    }
    seen.push(`${name}:${request.url}`);
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        choices: [
          {
            message: { role: "assistant", content: name },
            finish_reason: "stop",
          },
        ],
      })
    );
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
}
async function setupRuntime() {
  runtime = new BackgroundRuntimeServices(root, undefined, {
    createTransport: (scope) =>
      createNodeLlmTransport({
        getProxy: () => scope.proxy,
        resolveProxy: async () => "DIRECT",
      }),
  });
  const initial = await runtime.configuration!.load();
  await runtime.configuration!.save(
    [
      {
        id: "p",
        name: "fixture",
        type: "openai-compatible",
        enabled: true,
        baseUrl: "http://fixture.invalid/v1",
        apiKeys: ["fixture-key"],
        models: [{ id: "m", name: "fixture" }],
      },
    ],
    initial.revision
  );
  return runtime;
}
const request = {
  profileId: "p",
  modelId: "m",
  messages: [{ role: "user" as const, content: "hello" }],
};
it("pins persisted network policy per scope and ignores caller policy", async () => {
  const firstProxy = await proxy("first"),
    secondProxy = await proxy("second");
  await write("app-settings/settings.json", {
    proxy: { mode: "custom", customUrl: firstProxy },
  });
  const service = await setupRuntime();
  const first = await service.models!.createScope({
    headers,
    proxy: { mode: "custom", customUrl: "http://caller.invalid:1" },
  });
  await write("app-settings/settings.json", {
    proxy: { mode: "custom", customUrl: secondProxy },
  });
  const second = await service.models!.createScope({ headers });
  expect((await first.sendRequest(request)).content).toBe("first");
  expect((await second.sendRequest(request)).content).toBe("second");
  expect(seen).toEqual([
    "first:http://fixture.invalid/v1/chat/completions",
    "second:http://fixture.invalid/v1/chat/completions",
  ]);
});

it("fails tasks before the upstream on invalid saved policy and resumes after saving a repair", async () => {
  const savedProxy = await proxy("repaired");
  await write("app-settings/settings.json", { proxy: null });
  const service = await setupRuntime();
  const tasks = service.tasks!;
  const submit = (): ChannelTaskSubmit => ({
    ownerId: tasks.ownerId,
    requestId: `${Date.now()}:${randomUUID()}`,
    scope: { headers },
    request: { kind: "chat", options: request },
  });
  const broken = submit();
  tasks.submit(broken);
  await expect.poll(() => tasks.read(broken).task.status).toBe("failed");
  expect(tasks.read(broken).error).toMatchObject({
    code: "MODEL_PREFERENCES_INVALID",
    message: expect.stringContaining("代理配置"),
  });
  expect(seen).toEqual([]);
  await write("app-settings/settings.json", {
    proxy: { mode: "custom", customUrl: savedProxy },
  });
  const repaired = submit();
  tasks.submit(repaired);
  await expect.poll(() => tasks.read(repaired).task.status).toBe("succeeded");
  expect(tasks.read(repaired).result).toMatchObject({ content: "repaired" });
  expect(seen).toHaveLength(1);
});

it("keeps VCP tool-consumer compatibility fixed for an existing scope", async () => {
  const savedProxy = await proxy("vcp-snapshot");
  await write("app-settings/settings.json", {
    proxy: { mode: "custom", customUrl: savedProxy },
  });
  const service = await setupRuntime();
  const current = await service.configuration!.load();
  await service.configuration!.save(
    [
      ...current.profiles,
      {
        id: "logical",
        name: "logical",
        type: "virtual",
        baseUrl: "",
        apiKeys: [],
        enabled: true,
        virtualChannel: {
          mode: "failover",
          members: ["p"],
          maxAttempts: 1,
          totalTimeoutMs: 5000,
        },
        models: [
          {
            id: "logical-model",
            name: "logical",
            virtualBindings: { chat: [{ profileId: "p", modelId: "m" }] },
          },
        ],
      },
    ],
    current.revision
  );
  const first = await service.models!.createScope({ headers });
  await write("vcp-connector/config.json", {
    wsUrl: "ws://fixture.invalid",
    vcpKey: "fixture-secret",
  });
  const second = await service.models!.createScope({ headers });
  const logicalRequest = {
    ...request,
    profileId: "logical",
    modelId: "logical-model",
  };
  expect((await first.sendRequest(logicalRequest)).content).toBe(
    "vcp-snapshot"
  );
  await expect(second.sendRequest(logicalRequest)).rejects.toThrow(
    "工具处理方式不同"
  );
  expect(seen).toHaveLength(1);
});

it("reads proxy policy independently from unrelated VCP configuration", async () => {
  await write("app-settings/settings.json", { proxy: { mode: "none" } });
  await write("vcp-connector/config.json", "{invalid");
  const reader = new NodeModelPreferences(root);
  expect(await reader.loadProxy()).toEqual({ mode: "none" });
  await expect(reader.load()).rejects.toThrow("VCP");
});
