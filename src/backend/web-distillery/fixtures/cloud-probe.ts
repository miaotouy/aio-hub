// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { ChannelModelServices } from "../../../llm-apis/execution/modelServices";
import { createNodeLlmTransport } from "../../../background-runtime/host/network/node-transport";
import { BackendDistilleryCloud } from "../cloud";
import { createDefaultWebDistilleryConfig } from "../../../shared/web-distillery/settings";
import type { LlmProfile } from "../../../types/llm-profiles";
import { version } from "../../../../package.json";

const requests: Array<{
  path: string;
  auth: string | null;
  header: string | null;
  body: Record<string, unknown>;
}> = [];
let hangStarted!: () => void, hangClosed!: () => void;
const started = new Promise<void>((resolve) => {
  hangStarted = resolve;
});
const closed = new Promise<void>((resolve) => {
  hangClosed = resolve;
});
const server = createServer(async (request, reply) => {
  const path = new URL(request.url!, "http://localhost").pathname;
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<
    string,
    unknown
  >;
  requests.push({
    path,
    body,
    auth: request.headers.authorization ?? null,
    header:
      typeof request.headers["x-fixture"] === "string"
        ? request.headers["x-fixture"]
        : null,
  });
  reply.setHeader("Content-Type", "application/json");
  if (body.query === "hang-fixture") {
    reply.once("close", hangClosed);
    reply.write('{"results":[');
    hangStarted();
    return;
  }
  reply.end(
    JSON.stringify(
      path.endsWith("/search")
        ? {
            results: [
              {
                title: "fixture result",
                url: "https://example.test/source",
                summary: "saved-summary",
                content: "",
                authority: 2,
              },
            ],
          }
        : { title: "fixture page", content: "[正文](https://example.test/ref)" }
    )
  );
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as AddressInfo).port;
let profiles: LlmProfile[] = [
  {
    id: "fixture",
    name: "fixture",
    type: "deepseek",
    enabled: true,
    baseUrl: `http://127.0.0.1:${port}/beta`,
    apiKeys: ["snapshot-key"],
    customHeaders: { "X-Fixture": "{{appVersion}}" },
    models: [],
  },
];
let disposed = 0;
const models = new ChannelModelServices({
  loadConfiguration: async () => ({ profiles, revision: "fixture-snapshot" }),
  loadPreferences: async () => ({ proxy: { mode: "none" }, vcpWsUrl: "" }),
  keys: {
    pickKey: (p) => p.apiKeys[0],
    reportSuccess() {},
    reportFailure() {},
  },
  createTransport: ({ proxy }) => {
    const transport = createNodeLlmTransport({
      getProxy: () => proxy,
      resolveProxy: async () => "DIRECT",
    });
    return {
      ...transport,
      dispose() {
        disposed++;
        transport.dispose();
      },
    };
  },
  diagnostics: {
    logger: { info() {}, warn() {}, debug() {} },
    errors: { warn() {}, error() {} },
  },
});
const config = createDefaultWebDistilleryConfig();
config.defaultCleanMode = true;
config.deepseek.profileId = "fixture";
const cloud = new BackendDistilleryCloud({
  readConfig: async () => config,
  models: () => models,
});
try {
  const saved = await models.createScope({
    headers: {
      appName: "fixture",
      appVersion: "frozen",
      userAgent: "fixture",
      secChUa: "fixture",
      secChUaPlatform: "fixture",
      acceptLanguage: "zh-CN",
    },
  });
  profiles = [{ ...profiles[0], apiKeys: ["changed-key"] }];
  const search = await saved.searchDeepSeek(undefined, {
    query: "data:image/png;base64,local-file://never-read-fixture.png",
  });
  assert.equal(search.results[0].summary, "saved-summary");
  assert.equal(requests[0].auth, "Bearer snapshot-key");
  assert.equal(requests[0].header, "frozen");
  assert.equal(
    requests[0].body.query,
    "data:image/png;base64,local-file://never-read-fixture.png"
  );
  assert.equal(requests[0].path, "/v1/tools/search");
  await saved.dispose();
  await assert.rejects(
    saved.fetchDeepSeek(undefined, { url: "https://example.test" }),
    { name: "AbortError" }
  );
  const page = await cloud.fetchDeepSeek(
    { url: "https://example.test" },
    new AbortController().signal
  );
  assert.equal(page.content, "正文");
  assert.equal(page.quality, null);
  assert.equal(requests[1].auth, "Bearer changed-key");
  assert.equal(requests[1].header, version);
  const pending = cloud.searchDeepSeek(
    { query: "hang-fixture" },
    new AbortController().signal
  );
  const observed = pending.then(
    () => {
      throw Error("hanging fixture unexpectedly completed");
    },
    (error) => {
      assert.equal(error.code, "DISTILLERY_CLOSED");
    }
  );
  await started;
  await cloud.shutdown();
  await observed;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      closed,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(Error("response socket was not reclaimed")),
          3000
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  assert.equal(disposed, 3);
  console.log(
    JSON.stringify({
      snapshot: true,
      rawQuery: true,
      backendCloud: true,
      shutdownDrained: true,
      disposed,
    })
  );
} finally {
  await cloud.shutdown();
  await models.shutdown();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
