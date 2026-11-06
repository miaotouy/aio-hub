// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { expect, it } from "vitest";
const sse = (content: string) =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`;
it.each(["node", "rust"])(
  "runs shared channel models with the %s network adapter in Bun",
  async (mode) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "aiohub-model-network-")
    );
    const seen: { target: string; capability: boolean; template: boolean }[] =
      [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString("utf8");
      const request = req.headers["content-type"]?.startsWith("multipart/")
        ? raw
        : JSON.parse(raw);
      const proxied = req.url?.startsWith("/proxy/");
      const target = proxied
        ? String(req.headers["x-aio-target-url"])
        : req.url!;
      const capability =
        !proxied ||
        (req.headers["x-proxy-token"] === "fixture-capability" &&
          req.headers.origin === "tauri://localhost" &&
          req.headers["x-aio-proxy-mode"] === "none");
      seen.push({
        target,
        capability,
        template: req.headers["x-fixture"] === "FixtureApp",
      });
      if (!capability) {
        res.writeHead(403);
        res.end("fixture capability denied");
        return;
      }
      const member = target.includes("/backup/") ? "backup" : "primary";
      if (req.headers.authorization !== `Bearer fixture-${member}`) {
        res.writeHead(401);
        res.end("fixture auth mismatch");
        return;
      }
      if (target.endsWith("/interrupt")) {
        res.writeHead(204);
        res.end();
        return;
      }
      if (target.endsWith("/audio/transcriptions")) {
        const file =
          typeof request === "string"
            ? undefined
            : request.parts?.find((part: any) => part.name === "file");
        const audio =
          typeof request === "string"
            ? request
            : file?.body?.kind === "file-ref"
              ? await fs.readFile(file.body.ref.path, "utf8")
              : "";
        if (
          !audio.includes("RIFF fixture audio") ||
          (file && path.dirname(file.body.ref.path) !== root)
        ) {
          res.writeHead(400).end("fixture audio mismatch");
          return;
        }
        const failover =
          typeof request === "string"
            ? request.includes("fallback-stt")
            : request.parts.some(
                (part: any) =>
                  part.name === "prompt" && part.body.value === "fallback-stt"
              );
        if (failover && member === "primary") {
          res.writeHead(503).end("fixture unavailable");
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            text: "fixture transcript",
            language: "zh",
            duration: 2,
          })
        );
        return;
      }
      if (target.endsWith("/rerank")) {
        if (request.query === "failover" && member === "primary") {
          res.writeHead(503).end("fixture unavailable");
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            results: [
              { index: 1, relevance_score: 0.9 },
              { index: 0, relevance_score: 0.2 },
            ].slice(0, request.top_n),
            usage: { total_tokens: 4 },
          })
        );
        return;
      }
      if (target.endsWith("/embeddings")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: [{ object: "embedding", index: 0, embedding: [0.25, 0.75] }],
            model: "primary-model",
            usage: { prompt_tokens: 1, total_tokens: 1 },
          })
        );
        return;
      }
      const action = request.messages.at(-1).content;
      if (action === "timeout") return;
      if (action === "all-fail") {
        res.writeHead(503);
        res.end("Bearer fixture-primary");
        return;
      }
      if (action === "proxy-error") {
        res.writeHead(502, { "x-aio-proxy-origin": "aiohub" });
        res.end("fixture connection failed");
        return;
      }
      if (action === "cancel") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(sse("partial"));
        return;
      }
      if (action === "stream") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(sse("你好") + "data: [DONE]\n\n");
        return;
      }
      if (action === "failover" && member === "primary") {
        res.writeHead(503);
        res.end("fixture unavailable");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [
            { message: { content: "recovered" }, finish_reason: "stop" },
          ],
        })
      );
    });
    let child: ReturnType<typeof spawn> | undefined;
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      child = spawn(
        "bun",
        [
          path.resolve("electron/fixtures/background-network-bun.ts"),
          root,
          origin,
          mode,
        ],
        { stdio: ["ignore", "pipe", "pipe"] }
      );
      let stdout = "",
        stderr = "";
      child.stdout!.setEncoding("utf8");
      child.stderr!.setEncoding("utf8");
      child.stdout!.on("data", (c) => (stdout += c));
      child.stderr!.on("data", (c) => (stderr += c));
      const code = await new Promise<number | null>((resolve, reject) => {
        child!.once("exit", resolve);
        child!.once("error", reject);
      });
      expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
      expect(JSON.parse(stdout)).toMatchObject({
        engine: "bun",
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
      });
      expect(seen.filter((r) => !r.target.endsWith("/interrupt"))).toHaveLength(
        22
      );
      expect(seen.every((r) => r.capability)).toBe(true);
      expect(
        seen
          .filter((r) => !r.target.endsWith("/interrupt"))
          .every((r) => r.template)
      ).toBe(true);
    } finally {
      if (child?.exitCode === null) child.kill();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      const absolute = path.resolve(root);
      if (
        path.dirname(absolute) !== path.resolve(os.tmpdir()) ||
        !path.basename(absolute).startsWith("aiohub-model-network-")
      )
        throw Error("unsafe fixture cleanup");
      await fs.rm(absolute, { recursive: true, force: true });
    }
  },
  15000
);
it("initializes Bun network capability only from its private host frame and keeps it off RPC responses", async () => {
  const token = "fixture-private-capability";
  const child = spawn(
    "bun",
    [path.resolve("src/background-runtime/worker.ts")],
    {
      env: {
        PATH: process.env.PATH ?? process.env.Path ?? "",
        SystemRoot: process.env.SystemRoot ?? "",
        AIO_BACKGROUND_INITIALIZE: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
    }
  );
  let stdout = "",
    stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (c) => (stdout += c));
  child.stderr.on("data", (c) => (stderr += c));
  try {
    const exited = new Promise<number | null>((resolve, reject) => {
      child.once("exit", resolve);
      child.once("error", reject);
    });
    const init = {
      type: "host-initialize",
      protocolVersion: 1,
      network: { port: 9, token },
    };
    child.stdin.end(
      [
        {
          id: "before-init",
          protocolVersion: 1,
          method: "runtime.ping",
          payload: null,
        },
        init,
        {
          ...init,
          network: { port: 10, token: "fixture-replacement-capability" },
        },
        {
          id: "info",
          protocolVersion: 1,
          method: "runtime.getInfo",
          payload: null,
        },
      ]
        .map((v) => JSON.stringify(v))
        .join("\n") + "\n"
    );
    expect({ code: await exited, stderr }).toEqual({ code: 0, stderr: "" });
    const frames = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(frames.map((f) => f.type)).toEqual([
      "protocol-error",
      "ready",
      "protocol-error",
      "response",
    ]);
    expect(frames.at(-1)).toMatchObject({
      response: { id: "info", ok: true, result: { engine: "bun" } },
    });
    expect(stdout).not.toContain(token);
    expect(stdout).not.toContain("fixture-replacement-capability");
  } finally {
    if (child.exitCode === null) child.kill();
  }
}, 15000);
