// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { once } from "node:events";
import { expect, it } from "vitest";
import { spawnBackgroundBun } from "./background-bun-process";
import { BackgroundRuntime } from "./background-runtime";
import { createBackgroundHostServices } from "./background-host-services";
import { createBackgroundChannelClient } from "../src/services/background-channel-client";
import type { NativeWorker } from "./native-plugins";
import type { LlmProfile } from "../src/types/llm-profiles";

// Public lifecycle across an actual private pipe: ready, model events/cancel,
// crash classification, restart with durable configuration and graceful exit.
it("runs shared model tasks and restarts through packaged-style Bun resources", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-bun-process-"));
  const directory = path.join(root, "background-runtime");
  const workers: NativeWorker[] = [];
  const exits: (number | null)[] = [];
  const wireMethods: string[] = [];
  let authorized = true;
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
    const held = input.messages[0].content === "cancel";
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
    expect(wireMethods).toEqual(["host.initialize", "host.initialize"]);
    expect(authorized).toBe(true);
    await runtime.shutdown();
    expect(exits).toHaveLength(2);
    expect(exits[1]).toBe(0);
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
