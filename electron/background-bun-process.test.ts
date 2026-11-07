// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { once } from "node:events";
import { expect, it, vi } from "vitest";
import { spawnBackgroundBun } from "./background-bun-process";
import { BackgroundRuntime } from "./background-runtime";
import { createBackgroundHostServices } from "./background-host-services";
import { createBackgroundChannelClient } from "../src/services/background-channel-client";
import type { NativeWorker } from "./native-plugins";
import type { LlmProfile } from "../src/types/llm-profiles";
import type {
  ChannelTaskInfo,
  ChannelTaskRead,
  ChannelTaskSubmit,
} from "../src/background-runtime/channel-task-protocol";

// Public lifecycle across an actual private pipe: ready, model events/cancel,
// crash classification, restart with durable configuration and graceful exit.
it("runs shared model tasks and restarts through packaged-style Bun resources", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-bun-process-"));
  const directory = path.join(root, "background-runtime");
  const workers: NativeWorker[] = [];
  const exits: (number | null)[] = [];
  const wireMethods: string[] = [];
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
    const input = JSON.parse(raw);
    if (req.url?.endsWith("/embeddings")) {
      requests.push("embedding");
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(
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
      models: [{ id: "m", name: "m" }],
    };
    await call("configuration.save", {
      profiles: [profile],
      expectedRevision: configuration.revision,
    });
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
    const exited = once(workers[0], "exit");
    workers[0].kill();
    await exited;
    const recovered = await call<{ engine: string; pid: number }>(
      "runtime.getInfo",
      null
    );
    expect(recovered.engine).toBe("bun");
    expect(recovered.pid).not.toBe(info.pid);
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
    const secondExit = once(workers[1], "exit");
    workers[1].kill();
    await secondExit;
    await call("runtime.getInfo", null);
    expect(await call("channels.list", null)).toEqual([]);
    expect(requests.filter((message) => message === "crash")).toHaveLength(1);
    expect(requests.filter((message) => message === "unconsumed")).toHaveLength(
      1
    );
    expect(wireMethods).toEqual([
      "host.initialize",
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
