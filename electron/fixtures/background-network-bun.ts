// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import { BackgroundRuntimeServices } from "../../src/background-runtime/services";
import { createNodeLlmTransport } from "../../src/background-runtime/host/network/node-transport";
import { createRustProxyLlmTransport } from "../../src/background-runtime/host/network/rust-proxy-transport";
import { createBackgroundChannelClient } from "../../src/services/background-channel-client";
import { randomUUID } from "node:crypto";
import type {
  ChannelTaskSubmit,
  ChannelTaskRead,
  ChannelTaskMetadata,
} from "../../src/background-runtime/channel-task-protocol";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../src/background-runtime/protocol";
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
  await fs.mkdir(path.join(root, "app-settings"), { recursive: true });
  await fs.writeFile(
    path.join(root, "app-settings/settings.json"),
    JSON.stringify({ proxy: { mode: "none" } })
  );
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
    models: [
      {
        id: `${id}-model`,
        name: id,
        capabilities: { toolUse: true, rerank: true, asr: true },
      },
    ],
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
          transcription: profiles.map((p) => ({
            profileId: p.id,
            modelId: p.models[0].id,
          })),
          rerank: profiles.map((p) => ({
            profileId: p.id,
            modelId: p.models[0].id,
          })),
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
  // Exercise the production RPC task owner over both host-selected transports.
  await runtime.keys!.run({ method: "reset", profileId: "primary" });
  const call = async <T>(method: string, payload: unknown): Promise<T> => {
    const reply = await runtime.dispatch(
      {
        protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
        id: randomUUID(),
        method,
        payload,
      },
      {}
    );
    if (!reply.ok)
      throw Object.assign(Error(reply.error!.message), reply.error);
    return reply.result as T;
  };
  const info = await call<{ ownerId: string; serverTime: number }>(
    "channels.getTaskInfo",
    null
  );
  const submit = (action: string, logical = false): ChannelTaskSubmit => ({
    ownerId: info.ownerId,
    requestId: `${Date.now()}:${randomUUID()}`,
    scope: {
      headers: {
        appName: "FixtureApp",
        appVersion: "fixture",
        userAgent: "fixture",
        secChUa: "",
        secChUaPlatform: "Windows",
        acceptLanguage: "zh-CN",
      },
    },
    request: {
      kind: "chat",
      options: {
        profileId: logical ? "logical" : "primary",
        modelId: logical ? "logical-model" : "primary-model",
        messages: [{ role: "user", content: action }],
        stream: ["stream", "cancel"].includes(action),
      },
    },
  });
  const readUntil = async (
    input: ChannelTaskSubmit,
    predicate: (value: ChannelTaskRead) => boolean
  ) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const value = await call<ChannelTaskRead>("channels.read", input);
      if (predicate(value)) return value;
      await Bun.sleep(5);
    }
    throw Error("task read timed out");
  };
  const terminal = (input: ChannelTaskSubmit) =>
    readUntil(
      input,
      (value) => !["preparing", "running"].includes(value.task.status)
    );
  const streamedTask = submit("stream");
  streamedTask.captureDiagnostics = true;
  streamedTask.request.options.requestId = "fixture-business-request";
  const receipts = await Promise.all([
    call<ChannelTaskMetadata>("channels.submit", streamedTask),
    call<ChannelTaskMetadata>("channels.submit", streamedTask),
  ]);
  ensure(
    receipts.every((receipt) => receipt.requestId === streamedTask.requestId),
    "task deduplication failed"
  );
  const streamedResult = await terminal(streamedTask);
  ensure(
    streamedResult.task.status === "succeeded" &&
      streamedResult.result &&
      "content" in streamedResult.result &&
      streamedResult.result.content === "你好" &&
      streamedResult.result.channelExecution?.attempts.length === 1 &&
      streamedResult.events
        .filter((event) => event.type === "content")
        .map((event) => event.value)
        .join("") === "你好",
    "task streaming failed"
  );
  const trace = await call<
    import("../../src/background-runtime/channel-diagnostic-protocol").ChannelDiagnosticRead
  >("channels.readDiagnostics", streamedTask);
  const wireRequest = trace.events.find((event) => event.type === "request");
  const wireText = trace.events
    .flatMap((event) =>
      event.type === "chunk"
        ? [Buffer.from(event.event.base64, "base64").toString("utf8")]
        : []
    )
    .join("");
  ensure(
    wireRequest?.event.requestId === "fixture-business-request",
    "diagnostics lost caller request id"
  );
  ensure(
    wireText.includes("你好") &&
      !JSON.stringify(trace).includes("fixture-primary"),
    "diagnostics lost wire body or exposed credentials"
  );
  ensure(
    streamedResult.diagnosticCursor === trace.cursor &&
      trace.events.some((event) => event.type === "capture-complete"),
    "diagnostic watermark or completion missing"
  );
  const fallbackTask = submit("failover", true);
  await call("channels.submit", fallbackTask);
  const fallbackResult = await terminal(fallbackTask);
  ensure(
    fallbackResult.task.status === "succeeded" &&
      fallbackResult.result?.channelExecution?.attempts.length === 2 &&
      fallbackResult.result.channelExecution.actual.profileId === "backup",
    "task failover failed"
  );
  const cancelTask = submit("cancel");
  await call("channels.submit", cancelTask);
  await readUntil(cancelTask, (value) =>
    value.events.some(
      (event) => event.type === "content" && event.value === "partial"
    )
  );
  await call("channels.cancel", cancelTask);
  const cancelledTask = await terminal(cancelTask);
  ensure(
    cancelledTask.task.status === "cancelled" &&
      cancelledTask.error?.code === "TASK_CANCELLED" &&
      cancelledTask.error.channelExecution?.attempts.length === 1,
    "task cancellation failed"
  );
  const virtualCancel = submit("cancel", true);
  await call("channels.submit", virtualCancel);
  await readUntil(virtualCancel, (value) =>
    value.events.some((event) => event.type === "content")
  );
  await call("channels.cancel", virtualCancel);
  const virtualCancelled = await terminal(virtualCancel);
  ensure(
    virtualCancelled.error?.channelExecution?.attempts.length === 1 &&
      virtualCancelled.error.channelExecution.attempts[0].decision?.reason ===
        "output_started",
    "virtual cancellation lost attempt attribution"
  );
  const failedTask = submit("all-fail", true);
  await call("channels.submit", failedTask);
  const failed = await terminal(failedTask);
  ensure(
    failed.task.status === "failed" &&
      failed.error?.channelExecution?.attempts.length === 2 &&
      !JSON.stringify(failed).includes("fixture-primary"),
    "failed task lost or exposed attempt attribution"
  );
  const embeddingTask: ChannelTaskSubmit = {
    ...submit("unused"),
    request: {
      kind: "embedding",
      profileId: "primary",
      options: { modelId: "primary-model", input: "fixture input" },
    },
  };
  await call("channels.submit", embeddingTask);
  const embeddingResult = await terminal(embeddingTask);
  ensure(
    embeddingResult.task.status === "succeeded" &&
      embeddingResult.result &&
      "data" in embeddingResult.result &&
      embeddingResult.result.data[0].embedding[0] === 0.25 &&
      embeddingResult.result.channelExecution?.attempts.length === 1,
    "task embedding failed"
  );
  const records = await call<ChannelTaskMetadata[]>("channels.list", null);
  ensure(
    records.length === 6 &&
      records.every((record) => record.ownerId === info.ownerId),
    "task reconnect listing failed"
  );
  await call("channels.release", streamedTask);
  ensure(
    (await call<ChannelTaskRead>("channels.read", streamedTask)).task.status ===
      "released",
    "task release failed"
  );
  const observerEvents: string[] = [];
  const embeddingClient = createBackgroundChannelClient({
    call,
    getScope: () => submit("unused").scope,
  });
  const clientResult = await embeddingClient.sendEmbedding("primary", {
    modelId: "unlisted-embedding",
    input: "dimension probe",
    requestId: "embedding-business-id",
    transportObserver: {
      onRequest: (event) => {
        ensure(
          event.requestId === "embedding-business-id",
          "embedding caller request id lost"
        );
        ensure(
          !JSON.stringify(event).includes("fixture-primary"),
          "embedding trace exposed key"
        );
        observerEvents.push("request");
      },
      onResponseStart: () => observerEvents.push("response"),
      onResponseChunk: () => observerEvents.push("chunk"),
    },
  });
  ensure(
    clientResult.data[0].embedding[0] === 0.25 &&
      clientResult.channelExecution?.actual.modelId === "unlisted-embedding",
    "embedding facade lost result or dynamic route"
  );
  ensure(
    observerEvents.includes("request") &&
      observerEvents.includes("response") &&
      observerEvents.includes("chunk"),
    "embedding facade lost transport diagnostics"
  );
  let rerankCaptured = false;
  const ranked = await embeddingClient.sendRequest({
    profileId: "primary",
    modelId: "primary-model",
    apiKey: "fixture-primary",
    rerankQuery: "rank",
    rerankDocuments: ["first", "second"],
    rerankTopN: 1,
    requestId: "rerank-business-id",
    requestCapture: () => ({
      observer: {
        onRequest: (event) =>
          ensure(
            event.requestId === "rerank-business-id" &&
              !JSON.stringify(event).includes("fixture-primary"),
            "rerank trace lost id or exposed key"
          ),
      },
      complete: (response) => {
        rerankCaptured = response.rerank?.results[0].index === 1;
      },
      error: () => {},
    }),
  });
  ensure(
    ranked.rerank?.results[0].index === 1 &&
      ranked.channelExecution?.operation === "rerank" &&
      rerankCaptured,
    "physical rerank client failed"
  );
  const rankedFallback = await embeddingClient.sendRequest({
    profileId: "logical",
    modelId: "logical-model",
    rerankQuery: "failover",
    rerankDocuments: ["first", "second"],
  });
  ensure(
    rankedFallback.rerank?.results[0].index === 1 &&
      rankedFallback.channelExecution?.actual.profileId === "backup" &&
      rankedFallback.channelExecution.attempts.length === 2,
    "virtual rerank client failed"
  );
  const audioPath = path.join(root, "audio.wav");
  await fs.writeFile(audioPath, "RIFF fixture audio".repeat(128 * 1024));
  const transcribed = await embeddingClient.sendRequest({
    profileId: "primary",
    modelId: "primary-model",
    transcriptionInput: {
      audio: {
        kind: "local-file",
        path: audioPath,
        mediaType: "audio/wav",
        filename: "clip.wav",
      },
      language: "zh",
    },
    requestId: "transcription-business-id",
    requestCapture: () => ({
      observer: {
        onRequest: (event) =>
          ensure(
            event.requestId === "transcription-business-id" &&
              !JSON.stringify(event).includes("fixture-primary"),
            "transcription diagnostic mismatch"
          ),
      },
      complete: (response) =>
        ensure(
          response.transcription?.text === "fixture transcript",
          "transcription capture result mismatch"
        ),
      error: () => {},
    }),
  });
  ensure(
    transcribed.content === "fixture transcript" &&
      transcribed.transcription?.duration === 2 &&
      transcribed.channelExecution?.operation === "transcription",
    "local file transcription client failed"
  );
  const byteTranscript = await embeddingClient.sendRequest({
    profileId: "primary",
    modelId: "primary-model",
    transcriptionInput: {
      audio: {
        kind: "bytes",
        data: new TextEncoder().encode("RIFF fixture audio"),
        filename: "bytes.wav",
      },
    },
  });
  ensure(
    byteTranscript.content === "fixture transcript",
    "byte audio normalization failed"
  );
  const recoveredTranscript = await embeddingClient.sendRequest({
    profileId: "logical",
    modelId: "logical-model",
    transcriptionInput: {
      audio: { kind: "local-file", path: audioPath, filename: "clip.wav" },
      prompt: "fallback-stt",
    },
  });
  ensure(
    recoveredTranscript.content === "fixture transcript" &&
      recoveredTranscript.channelExecution?.actual.profileId === "backup" &&
      recoveredTranscript.channelExecution.attempts.length === 2,
    "virtual transcription client failed"
  );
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
      channelTasks: true,
      embeddingClient: true,
      rerankClient: true,
      transcriptionClient: true,
    })
  );
} finally {
  await runtime.shutdown();
}
