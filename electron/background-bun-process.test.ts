// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import { installBundledTokenizerFixture } from "./fixtures/tokenizer-assets";
import {
  DEFAULT_TOOL_CALL_CONFIG,
  DEFAULT_AGENT_EXTENSION_CONFIG,
} from "../src/shared/agents/types";
import type {
  AssetSettingsSnapshot,
  DocumentConversionConfig,
  AssetManagerViewConfig,
} from "../src/shared/runtime/asset-manager-settings";
import type { ApprovalSettingsSnapshot } from "../src/shared/runtime/approval-settings";
import type { TranscriptionSettingsSnapshot } from "../src/shared/transcription/settings";
import { getMessageText } from "../src/shared/chat/content";
import type { ContextPreviewData } from "../src/shared/chat/context";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { once } from "node:events";
import { gzipSync } from "node:zlib";
import { createBackgroundHttpClient } from "../src/services/background-http-client";
import { expect, it, vi } from "vitest";
import { createFrameReader } from "../src/background-runtime/frame-reader";
import { spawnBackgroundBun } from "./background-bun-process";
import { BackgroundRuntime } from "./background-runtime";
import { createBackgroundHostServices } from "./background-host-services";
import { createBackgroundChannelClient } from "../src/services/background-channel-client";
import type { UtilityWorker as NativeWorker } from "./utility-worker";
import type { LlmProfile } from "../src/types/llm-profiles";
import type {
  ChannelTaskInfo,
  ChannelTaskRead,
  ChannelTaskSubmit,
} from "../src/background-runtime/channel-task-protocol";

it("preserves split UTF-8 and applies the pipe byte limit per line", () => {
  const lines: string[] = [];
  const tooLarge = vi.fn();
  const read = createFrameReader((line) => lines.push(line), tooLarge, 6);
  const input = Buffer.from("你好\n\nabc\n世界\n");
  read(input.subarray(0, 2));
  read(input.subarray(2, 6));
  read(input.subarray(6));
  expect(lines).toEqual(["你好", "abc", "世界"]);
  expect(tooLarge).not.toHaveBeenCalled();
  read(Buffer.from("你好"));
  read(Buffer.from("!"));
  expect(tooLarge).toHaveBeenCalledOnce();
});

// Public lifecycle across an actual private pipe: ready, model events/cancel,
// crash classification, restart with durable configuration and graceful exit.
it("runs shared model tasks and restarts through packaged-style Bun resources", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-bun-process-"));
  const directory = path.join(root, "background-runtime");
  const workers: NativeWorker[] = [];
  const exits: (number | null)[] = [];
  const wireMethods: string[] = [];
  const transcriptionSettingsChanged = vi.fn();
  const toolSettingsChanged = vi.fn();
  const assetSettingsChanged = vi.fn();
  let authorized = true;
  const requests: string[] = [];
  let runtime: BackgroundRuntime | undefined;
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    authorized &&= req.headers.authorization === "Bearer fixture-key";
    if (!authorized) {
      res.writeHead(401).end();
      return;
    }
    if (req.url?.endsWith("/raw")) {
      const bytes = Buffer.from(raw);
      res.writeHead(201, {
        "content-type": "application/json",
        "content-encoding": "gzip",
      });
      res.end(
        gzipSync(
          JSON.stringify({
            bytes: bytes.length,
            first: bytes[0],
            last: bytes.at(-1),
          })
        )
      );
      return;
    }
    if (req.url?.endsWith("/raw-error")) {
      res.writeHead(429).end("fixture upstream quota");
      return;
    }
    if (req.url?.endsWith("/wait-headers")) return;
    const input = JSON.parse(raw);
    if (req.url?.endsWith("/embeddings")) {
      requests.push("embedding");
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          object: "list",
          data: [{ object: "embedding", index: 0, embedding: [0.25, 0.75] }],
          model: input.model,
          usage: { prompt_tokens: 2, total_tokens: 2 },
        })
      );
      return;
    }
    requests.push(input.messages[0].content);
    const held = ["cancel", "crash"].includes(input.messages[0].content);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(
      "data: " +
        JSON.stringify({
          choices: [{ index: 0, delta: { content: "from-bun" } }],
        }) +
        "\n\n"
    );
    if (!held) res.end("data: [DONE]\n\n");
  });
  try {
    await fs.mkdir(directory);
    const run = promisify(execFile);
    const { stdout } = await run("bun", ["--print", "process.execPath"], {
      windowsHide: true,
    });
    await fs.copyFile(
      stdout.trim(),
      path.join(directory, process.platform === "win32" ? "bun.exe" : "bun")
    );
    if (process.platform !== "win32")
      await fs.chmod(path.join(directory, "bun"), 0o755);
    await run(
      "bun",
      [
        "build",
        "src/background-runtime/worker.ts",
        "--target=bun",
        "--format=cjs",
        "--outfile",
        path.join(directory, "worker.cjs"),
      ],
      { windowsHide: true, timeout: 30_000 }
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin =
      "http://127.0.0.1:" + (server.address() as { port: number }).port;
    const services = createBackgroundHostServices({
      environment: { root, runtimeRoot: root },
      resolveProxy: async () =>
        "PROXY 127.0.0.1:" + (server.address() as { port: number }).port,
      configuration: {
        load: async () => {
          throw new Error("unexpected credential read");
        },
      },
      keys: {
        run: async () => {
          throw new Error("unexpected host key operation");
        },
      },
    });
    runtime = new BackgroundRuntime({
      onTranscriptionSettingsChanged: transcriptionSettingsChanged,
      onAssetSettingsChanged: assetSettingsChanged,
      onToolSettingsChanged: toolSettingsChanged,
      services: (request) => {
        wireMethods.push(request.method);
        return services(request);
      },
      spawnWorker: () => {
        const worker = spawnBackgroundBun(directory);
        workers.push(worker);
        worker.on("exit", (code) => exits.push(code));
        return worker;
      },
      shutdownTimeoutMs: 2000,
    });
    const call = <T>(method: string, payload: unknown) =>
      runtime!.call(1, method, payload) as Promise<T>;
    const info = await call<{ engine: string; pid: number }>(
      "runtime.getInfo",
      null
    );
    expect(info.engine).toBe("bun");
    const settings = await call<TranscriptionSettingsSnapshot>(
      "transcriptionSettings.read",
      null
    );
    const settingsCommand = {
      operationId: crypto.randomUUID(),
      expectedRevision: settings.revision,
      config: { ...settings.config, timeout: 240 },
    };
    const settingsReceipt = await call(
      "transcriptionSettings.save",
      settingsCommand
    );
    await vi.waitFor(() =>
      expect(transcriptionSettingsChanged).toHaveBeenCalledTimes(1)
    );
    const approval = await call<ApprovalSettingsSnapshot>(
      "approvalSettings.read",
      null
    );
    const approvalCommand = {
      operationId: crypto.randomUUID(),
      expectedRevision: approval.revision,
      config: {
        ...approval.config,
        engine: "llm",
        model: "review-model",
        llmInstructions: "saved review rule",
      },
    };
    const approvalReceipt = await call(
      "approvalSettings.save",
      approvalCommand
    );
    await vi.waitFor(() =>
      expect(toolSettingsChanged).toHaveBeenCalledTimes(1)
    );
    const description = await call<{
      config: { prompt: string };
      revision: string;
    }>("assetDescriptionSettings.read", null);
    const descriptionCommand = {
      operationId: crypto.randomUUID(),
      expectedRevision: description.revision,
      config: { prompt: "saved description prompt" },
    };
    const descriptionReceipt = await call(
      "assetDescriptionSettings.save",
      descriptionCommand
    );
    const assetView = await call<AssetSettingsSnapshot<AssetManagerViewConfig>>(
      "assetSettings.readView",
      null
    );
    const conversion = await call<
      AssetSettingsSnapshot<DocumentConversionConfig>
    >("assetSettings.read", null);
    const assetViewCommand = {
      operationId: crypto.randomUUID(),
      expectedRevision: assetView.revision,
      config: { ...assetView.config, viewMode: "list" },
    };
    const conversionCommand = {
      operationId: crypto.randomUUID(),
      expectedRevision: conversion.revision,
      config: { ...conversion.config, timeoutSeconds: 350 },
    };
    const assetViewReceipt = await call(
      "assetSettings.saveView",
      assetViewCommand
    );
    const conversionReceipt = await call(
      "assetSettings.save",
      conversionCommand
    );
    await vi.waitFor(() =>
      expect(assetSettingsChanged).toHaveBeenCalledTimes(2)
    );
    const fetch = createBackgroundHttpClient(call);
    const llm = {
      bodyKind: "raw",
      expandJson: false,
      proxy: { mode: "system" },
      relaxIdCerts: false,
    } as const;
    // Above the pipe's frame limit: exercise bounded uploads, OS discovery,
    // compressed responses and fetch metadata through the actual Bun entry.
    const bytes = new Uint8Array(9 * 1024 * 1024).fill(65);
    const raw = await fetch(
      "http://provider.invalid/raw",
      {
        method: "POST",
        headers: { authorization: "Bearer fixture-key" },
        body: bytes,
      },
      llm
    );
    expect(raw.status).toBe(201);
    expect(raw.url).toBe("http://provider.invalid/raw");
    expect(await raw.json()).toEqual({
      bytes: bytes.length,
      first: 65,
      last: 65,
    });
    const rejected = await fetch(
      origin + "/raw-error",
      {
        headers: { authorization: "Bearer fixture-key" },
      },
      llm
    );
    expect(rejected.status).toBe(429);
    expect(await rejected.text()).toBe("fixture upstream quota");
    await expect(
      fetch(
        origin + "/raw",
        {
          method: "POST",
          body: JSON.stringify({
            kind: "local-file-ref",
            path: path.join(root, "missing.bin"),
          }),
        },
        { ...llm, bodyKind: "file-ref" }
      )
    ).rejects.toMatchObject({ code: "NETWORK_FAILED" });
    const waiting = new AbortController();
    const stalled = fetch(
      origin + "/wait-headers",
      {
        headers: { authorization: "Bearer fixture-key" },
        signal: waiting.signal,
      },
      llm
    );
    setTimeout(() => waiting.abort(new DOMException("stop", "AbortError")), 80);
    await expect(stalled).rejects.toMatchObject({ name: "AbortError" });

    await expect(call("host.initialize", null)).rejects.toMatchObject({
      code: "METHOD_NOT_IMPLEMENTED",
    });
    const configuration = await call<{ revision: string }>(
      "configuration.load",
      null
    );
    const profile: LlmProfile = {
      id: "fixture",
      name: "fixture",
      type: "openai-compatible",
      enabled: true,
      baseUrl: origin + "/v1",
      apiKeys: ["fixture-key"],
      models: [{ id: "m", name: "m", tokenizerProfileId: "gpt4o" }],
    };
    await call("configuration.save", {
      profiles: [profile],
      expectedRevision: configuration.revision,
    });
    // Full saved trees and preview projections cross the former 8 MiB pipe limit.
    await installBundledTokenizerFixture(
      path.join(root, "renderer/tokenizers")
    );
    await call("agents.save", {
      operationId: crypto.randomUUID(),
      expectedRevision: null,
      agent: {
        id: "preview-agent",
        name: "Saved Agent",
        createdAt: "2026-11-07",
        profileId: "fixture",
        modelId: "m",
        parameters: {},
        presetMessages: [
          {
            id: "history",
            parentId: null,
            childrenIds: [],
            content: "",
            role: "system",
            type: "chat_history",
            status: "complete",
          },
        ],
        greetings: [],
        toolCallConfig: structuredClone(DEFAULT_TOOL_CALL_CONFIG),
        extensionConfig: structuredClone(DEFAULT_AGENT_EXTENSION_CONFIG),
      },
    });
    const largeSize = 9 * 1024 * 1024;
    await call("sessions.save", {
      operationId: crypto.randomUUID(),
      expectedRevision: null,
      session: {
        id: "preview-session",
        name: "Large saved session",
        createdAt: "2026-11-07",
        updatedAt: "2026-11-07",
        messageCount: 2,
        rootNodeId: "root",
        activeLeafId: "user",
        history: [],
        historyIndex: -1,
        nodes: {
          root: {
            id: "root",
            parentId: null,
            childrenIds: ["user", "other"],
            content: "",
            role: "system",
            status: "complete",
          },
          user: {
            id: "user",
            parentId: "root",
            childrenIds: [],
            content: "Saved selected branch",
            role: "user",
            status: "complete",
          },
          other: {
            id: "other",
            parentId: "root",
            childrenIds: [],
            content: "x".repeat(largeSize),
            role: "assistant",
            status: "complete",
          },
        },
      },
    });
    const projection = await call<ContextPreviewData>("chat.previewContext", {
      requestId: crypto.randomUUID(),
      sessionId: "preview-session",
      targetNodeId: "user",
      agent: { id: "preview-agent" },
    });
    expect(getMessageText(projection.sessionDetail!.nodes.other).length).toBe(
      largeSize
    );
    expect(projection.finalMessages?.map((message) => message.content)).toEqual(
      ["Saved selected branch"]
    );
    expect((await call<{ pid: number }>("runtime.getInfo", null)).pid).toBe(
      info.pid
    );
    await fs.mkdir(path.join(root, "app-settings"));
    await fs.writeFile(
      path.join(root, "app-settings/settings.json"),
      JSON.stringify({ proxy: { mode: "none" } }),
      "utf8"
    );
    const client = createBackgroundChannelClient({
      call,
      getScope: () => ({
        headers: {
          appName: "FixtureApp",
          appVersion: "fixture",
          userAgent: "fixture",
          secChUa: "fixture",
          secChUaPlatform: "fixture",
          acceptLanguage: "en",
        },
      }),
    });
    const chunks: string[] = [];
    const result = await client.sendRequest({
      profileId: "fixture",
      modelId: "m",
      messages: [{ role: "user", content: "ok" }],
      stream: true,
      onStream: (chunk) => chunks.push(chunk),
      timeout: 3000,
    });
    expect(result.content).toBe("from-bun");
    expect(chunks.join("")).toBe("from-bun");
    await expect(
      client.sendRequest({
        profileId: "fixture",
        modelId: "m",
        embeddingInput: ["first", "second"],
        timeout: 3000,
      })
    ).resolves.toMatchObject({
      content: "[Embedding] 已成功生成向量，维度: 2",
      usage: { promptTokens: 2, totalTokens: 2 },
      channelExecution: { operation: "embedding" },
    });
    expect(requests.filter((value) => value === "embedding")).toHaveLength(1);
    const abort = new AbortController();
    await expect(
      client.sendRequest({
        profileId: "fixture",
        modelId: "m",
        messages: [{ role: "user", content: "cancel" }],
        stream: true,
        signal: abort.signal,
        onStream: () => abort.abort(),
        timeout: 3000,
      })
    ).rejects.toMatchObject({ name: "AbortError" });
    const taskInfo = await call<ChannelTaskInfo>("channels.getTaskInfo", null);
    const submit = async (message: string) => {
      const input: ChannelTaskSubmit = {
        ownerId: taskInfo.ownerId,
        requestId: Date.now() + ":" + crypto.randomUUID(),
        scope: {
          headers: {
            appName: "fixture",
            appVersion: "1",
            userAgent: "fixture",
            secChUa: "",
            secChUaPlatform: "Windows",
            acceptLanguage: "en",
          },
        },
        request: {
          kind: "chat",
          options: {
            profileId: "fixture",
            modelId: "m",
            messages: [{ role: "user", content: message }],
            stream: true,
            timeout: 30_000,
          },
        },
      };
      await call("channels.submit", input);
      return input;
    };
    const completed = await submit("unconsumed");
    await vi.waitFor(async () =>
      expect(
        (await call<ChannelTaskRead>("channels.read", completed)).task.status
      ).toBe("succeeded")
    );
    const interrupted = await submit("crash");
    let cursor = 0;
    await vi.waitFor(async () => {
      const state = await call<ChannelTaskRead>("channels.read", interrupted);
      expect(state.events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "content", value: "from-bun" }),
        ])
      );
      cursor = state.cursor;
    });
    // Retry receipts are process-local; durable settings are checked after restart.
    expect(await call("transcriptionSettings.save", settingsCommand)).toEqual(
      settingsReceipt
    );
    expect(await call("assetSettings.save", conversionCommand)).toEqual(
      conversionReceipt
    );
    expect(await call("assetSettings.saveView", assetViewCommand)).toEqual(
      assetViewReceipt
    );
    expect(
      await call("assetDescriptionSettings.save", descriptionCommand)
    ).toEqual(descriptionReceipt);
    expect(await call("approvalSettings.save", approvalCommand)).toEqual(
      approvalReceipt
    );
    const exited = once(workers[0], "exit");
    workers[0].kill();
    await exited;
    const recovered = await call<{ engine: string; pid: number }>(
      "runtime.getInfo",
      null
    );
    expect(recovered.engine).toBe("bun");
    expect(recovered.pid).not.toBe(info.pid);
    const callLogFilter = {
      from: taskInfo.serverTime - 1000,
      to: Date.now() + 1,
      sourceKind: "business",
    };
    const history = await call<
      import("../src/shared/runtime/call-logs").CallLogPage
    >("callLogs.list", { filter: callLogFilter });
    expect(
      await call("callLogs.rankings", {
        filter: { ...callLogFilter, requestId: completed.requestId },
        upperId: history.upperId,
        dimension: "modelId",
        metric: "count",
      })
    ).toEqual({ total: 1, rows: [{ id: "m", label: "m", value: 1 }] });
    expect(history.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requestId: completed.requestId,
          status: "succeeded",
          attemptCount: 1,
        }),
        expect.objectContaining({
          requestId: interrupted.requestId,
          status: "interrupted",
        }),
      ])
    );

    expect(await call("transcriptionSettings.read", null)).toMatchObject({
      config: { timeout: 240 },
    });
    expect(await call("assetSettings.read", null)).toMatchObject({
      config: { timeoutSeconds: 350 },
    });
    expect(await call("assetSettings.readView", null)).toMatchObject({
      config: { viewMode: "list" },
    });
    expect(await call("approvalSettings.read", null)).toMatchObject({
      config: {
        engine: "llm",
        model: "review-model",
        llmInstructions: "saved review rule",
      },
    });
    expect(await call("assetDescriptionSettings.read", null)).toMatchObject({
      config: { prompt: "saved description prompt" },
    });
    expect(await call("configuration.load", null)).toMatchObject({
      profiles: [
        expect.objectContaining({ id: "fixture", apiKeys: ["fixture-key"] }),
      ],
    });
    expect(
      await call("channels.read", { ...interrupted, cursor })
    ).toMatchObject({
      task: { status: "interrupted", resultAvailable: false },
      error: { code: "TASK_INTERRUPTED" },
      cursor,
      events: [],
      resetRequired: false,
    });
    expect(await call("channels.read", completed)).toMatchObject({
      task: { status: "succeeded", resultAvailable: false },
      error: { code: "TASK_RESULT_UNAVAILABLE" },
    });
    expect(await call("channels.list", null)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requestId: interrupted.requestId,
          status: "interrupted",
        }),
        expect.objectContaining({
          requestId: completed.requestId,
          status: "succeeded",
        }),
      ])
    );
    await expect(call("channels.submit", interrupted)).rejects.toMatchObject({
      code: "TASK_OWNER_CHANGED",
    });
    await call("channels.release", interrupted);
    await call("channels.release", completed);
    const restarted = await runtime.restart();
    expect(restarted.ready).toBe(true);
    const afterRestart = await call<{ pid: number }>("runtime.getInfo", null);
    expect(afterRestart.pid).not.toBe(recovered.pid);
    expect(await call("transcriptionSettings.read", null)).toMatchObject({
      config: { timeout: 240 },
    });

    expect(await call("channels.list", null)).toEqual([]);
    expect(requests.filter((message) => message === "crash")).toHaveLength(1);
    expect(requests.filter((message) => message === "unconsumed")).toHaveLength(
      1
    );
    expect(wireMethods).toEqual([
      "host.initialize",
      "llm.proxy.resolve",
      "host.initialize",
      "host.initialize",
    ]);
    expect(authorized).toBe(true);
    await runtime.shutdown();
    expect(exits).toHaveLength(3);
    expect(exits[2]).toBe(0);
  } finally {
    await runtime?.shutdown();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const absolute = path.resolve(root);
    if (
      path.dirname(absolute) !== path.resolve(os.tmpdir()) ||
      !path.basename(absolute).startsWith("aio-bun-process-")
    )
      throw new Error("Unexpected cleanup path");
    await fs.rm(absolute, { recursive: true, force: true });
  }
}, 60_000);

it("reports a structured startup failure when bundled Bun is unavailable", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-bun-missing-"));
  const runtime = new BackgroundRuntime({
    spawnWorker: () => spawnBackgroundBun(path.join(root, "missing")),
  });
  try {
    await expect(runtime.start()).rejects.toMatchObject({
      code: "RUNTIME_FAILED",
    });
  } finally {
    await runtime.shutdown();
    if (
      path.dirname(root) !== os.tmpdir() ||
      !path.basename(root).startsWith("aio-bun-missing-")
    )
      throw new Error("Unexpected cleanup path");
    await fs.rm(root, { recursive: true, force: true });
  }
});

// Caller cancellation must settle even when an IPC reply and its cleanup are
// stalled; the owner operation retains its handlers and can drain later.
it("detaches a cancelled fetch from stalled host RPC and cleanup", async () => {
  let pollStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    pollStarted = resolve;
  });
  const call = async <T>(method: string): Promise<T> => {
    if (method === "network.start") return { started: true } as T;
    if (method === "network.poll") pollStarted();
    return new Promise<T>(() => {});
  };
  const abort = new AbortController();
  const operation = createBackgroundHttpClient(call)(
    "http://provider.invalid",
    { signal: abort.signal },
    {
      bodyKind: "raw",
      expandJson: false,
      relaxIdCerts: false,
      proxy: { mode: "none" },
    }
  );
  await started;
  const reason = new DOMException("stop waiting", "AbortError");
  abort.abort(reason);
  await expect(operation).rejects.toBe(reason);
});
