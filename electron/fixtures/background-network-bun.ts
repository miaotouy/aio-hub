// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import os from "node:os";
import { BackgroundRuntimeServices } from "../../src/background-runtime/services";
import { createNodeLlmTransport } from "../../src/background-runtime/host/network/node-transport";
import { createRustProxyLlmTransport } from "../../src/background-runtime/host/network/rust-proxy-transport";
import type { LlmProfile } from "../../src/types/llm-profiles";
import {
  isAbortError,
  isTimeoutError,
  LlmProxyError,
} from "../../src/llm-apis/errors";
const [rootInput, origin, mode] = process.argv.slice(2),
  root = path.resolve(rootInput);
if (
  path.dirname(root) !== path.resolve(os.tmpdir()) ||
  !path.basename(root).startsWith("aiohub-model-network-") ||
  !["node", "rust"].includes(mode)
)
  throw Error("invalid fixture root or transport");
const runtime = new BackgroundRuntimeServices(root, undefined, {
  createTransport: (scope) =>
    mode === "node"
      ? createNodeLlmTransport({
          getProxy: () => scope.proxy,
          resolveProxy: async () => {
            throw Error("unexpected proxy resolution for fixture");
          },
        })
      : createRustProxyLlmTransport(
          { port: Number(new URL(origin).port), token: "fixture-capability" },
          scope.proxy
        ),
});
const ensure = (ok: unknown, message: string) => {
  if (!ok) throw Error(message);
};
try {
  const initial = await runtime.configuration!.load();
  const profiles: LlmProfile[] = ["primary", "backup"].map((id) => ({
    id,
    name: id,
    type: "openai-compatible",
    enabled: true,
    baseUrl:
      mode === "node"
        ? `${origin}/${id}/v1`
        : `https://fixture.invalid/${id}/v1`,
    apiKeys: [`fixture-${id}`],
    customHeaders: { "X-Fixture": "{{appName}}" },
    models: [{ id: `${id}-model`, name: id, capabilities: { toolUse: true } }],
  }));
  const virtual: LlmProfile = {
    id: "logical",
    name: "logical",
    type: "virtual",
    baseUrl: "",
    apiKeys: [],
    enabled: true,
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
        virtualBindings: {
          chat: profiles.map((p) => ({
            profileId: p.id,
            modelId: p.models[0].id,
          })),
        },
      },
    ],
  };
  await runtime.configuration!.save([virtual, ...profiles], initial.revision);
  const scope = await runtime.models!.createScope({
    proxy: { mode: "none" },
    vcpWsUrl: "",
    headers: {
      appName: "FixtureApp",
      appVersion: "fixture",
      userAgent: "Fixture/1",
      secChUa: "",
      secChUaPlatform: "Windows",
      acceptLanguage: "zh-CN",
    },
  });
  let streamed = "";
  const response = await scope.sendRequest({
    profileId: "primary",
    modelId: "primary-model",
    messages: [{ role: "user", content: "stream" }],
    stream: true,
    onStream: (chunk) => {
      streamed += chunk;
    },
  });
  ensure(
    response.content === "你好" && streamed === "你好",
    "stream mapping failed"
  );
  const recovered = await scope.sendRequest({
    profileId: "logical",
    modelId: "logical-model",
    messages: [{ role: "user", content: "failover" }],
  });
  ensure(
    recovered.content === "recovered" &&
      recovered.channelExecution?.attempts.length === 2 &&
      recovered.channelExecution.actual.profileId === "backup",
    "shared failover failed"
  );
  const controller = new AbortController();
  let partial = "";
  const aborted = await scope
    .sendRequest({
      profileId: "primary",
      modelId: "primary-model",
      messages: [{ role: "user", content: "cancel" }],
      stream: true,
      signal: controller.signal,
      onStream: (chunk) => {
        partial += chunk;
        controller.abort();
      },
    })
    .then(
      () => null,
      (e) => e
    );
  ensure(
    partial === "partial" && isAbortError(aborted, controller.signal),
    "stream cancellation failed"
  );
  const timeout = await scope
    .sendRequest({
      profileId: "primary",
      modelId: "primary-model",
      messages: [{ role: "user", content: "timeout" }],
      timeout: 100,
    })
    .then(
      () => null,
      (e) => e
    );
  ensure(isTimeoutError(timeout), "timeout classification failed");
  const failure = await scope
    .sendRequest({
      profileId: "primary",
      modelId: "primary-model",
      messages: [{ role: "user", content: "proxy-error" }],
    })
    .then(
      () => null,
      (e) => e
    );
  ensure(
    failure instanceof LlmProxyError && failure.proxyGenerated,
    "proxy error classification failed"
  );
  await scope.dispose();
  console.log(
    JSON.stringify({
      engine: "bun",
      bunVersion: Bun.version,
      mode,
      streamed: true,
      fallback: true,
      cancelled: true,
      timedOut: true,
      proxyErrorClassified: true,
    })
  );
} finally {
  await runtime.shutdown();
}
