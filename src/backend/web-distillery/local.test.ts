// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createServer, type ServerResponse } from "node:http";
import { execFileSync } from "node:child_process";
import { beforeAll, afterAll, expect, it } from "vitest";
import { runCapturedProcess } from "../../background-runtime/host/process-runner";
let root: string, bun: string, base: string;
let hung = false,
  disconnected = false;
const headers: Record<string, string | string[] | undefined>[] = [];
const waiting: ServerResponse[] = [];
const server = createServer((req, res) => {
  const route = new URL(req.url!, "http://localhost").pathname;
  if (route === "/article") {
    headers.push(req.headers);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(
      `<title>Shared article</title><article><h1>Body heading</h1><p>${"后台保留正文和结构。".repeat(160)}</p></article>`
    );
  } else if (route === "/gbk") {
    res.setHeader("Content-Type", "text/html; charset=gbk");
    res.end(Buffer.from([0xd6, 0xd0, 0xce, 0xc4]));
  } else if (route === "/challenge") {
    res.writeHead(403);
    res.end("captcha");
  } else if (route === "/error") {
    res.writeHead(500);
    res.end("failure");
  } else if (route === "/disconnect") req.socket.destroy();
  else if (route === "/proxy-target")
    res.end(
      `<html><head><title>Proxy</title></head><body><article>Cookie:${req.headers.cookie}</article></body></html>`
    );
  else if (route === "/hang") {
    hung = true;
    res.writeHead(200);
    res.write("unfinished");
    res.on("close", () => {
      disconnected = true;
    });
    for (const item of waiting.splice(0)) item.end("ready");
  } else if (route === "/ready") {
    if (hung) res.end("ready");
    else waiting.push(res);
  } else {
    res.writeHead(404);
    res.end();
  }
});
beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-distillery-native-"));
  bun = execFileSync("bun", ["-p", "process.execPath"], {
    encoding: "utf8",
    windowsHide: true,
  }).trim();
  execFileSync(
    "cargo",
    [
      "build",
      "--release",
      "--locked",
      "--manifest-path",
      "native/knowledge-addon/Cargo.toml",
    ],
    { windowsHide: true, stdio: "pipe" }
  );
  const target = process.env.CARGO_TARGET_DIR
    ? path.resolve(process.env.CARGO_TARGET_DIR)
    : path.resolve("native/knowledge-addon/target");
  const binary =
    process.platform === "win32"
      ? "aiohub_knowledge_addon.dll"
      : process.platform === "darwin"
        ? "libaiohub_knowledge_addon.dylib"
        : "libaiohub_knowledge_addon.so";
  await fs.mkdir(path.join(root, "native-runtime"));
  await fs.copyFile(
    path.join(target, "release", binary),
    path.join(root, "native-runtime/knowledge-addon.node")
  );
  await fs.mkdir(path.join(root, "app-settings"));
  await fs.writeFile(
    path.join(root, "app-settings/settings.json"),
    JSON.stringify({ proxy: { mode: "none" } })
  );
  const builder = pathToFileURL(
    path.resolve("scripts/prepare-distillery-runtime.ts")
  ).href;
  const probe = path.resolve(
    "src/backend/web-distillery/fixtures/native-probe.ts"
  );
  execFileSync(
    bun,
    [
      "-e",
      `const {prepareDistilleryRuntime}=await import(${JSON.stringify(builder)});await prepareDistilleryRuntime(${JSON.stringify(root)});const r=await Bun.build({entrypoints:[${JSON.stringify(probe)}],outdir:${JSON.stringify(root)},naming:"probe.cjs",target:"bun",format:"cjs"});if(!r.success)throw new AggregateError(r.logs);`,
    ],
    { cwd: root, windowsHide: true }
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}, 180000);
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 6,
    retryDelay: 100,
  });
});
async function probe(scenario: string) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    if (
      value !== undefined &&
      /^(systemroot|windir|temp|tmp|tmpdir|lang|lc_all)$/i.test(key)
    )
      env[key] = value;
  const reply = await runCapturedProcess(
    bun,
    [path.join(root, "probe.cjs"), root, base, scenario],
    {
      timeoutMs: 25000,
      cwd: root,
      inheritEnv: false,
      env,
      ownedProcessTree: true,
      maxOutputBytes: 1024 ** 2,
    }
  );
  expect(reply.exitCode, reply.stderr).toBe(0);
  return JSON.parse(reply.stdout);
}
it("fetches and extracts with the shipped Bun/native/parser composition and safe error routing", async () => {
  const result = await probe("http");
  expect(result.article).toMatchObject({
    title: "Shared article",
    format: "markdown",
    mode: "fast",
  });
  expect(result.article.content).toContain("# Body heading");
  expect(result.article.content).toContain("后台保留正文和结构。");
  expect(result.article.domSnapshot).toContain("<article>");
  expect(headers[0]).toMatchObject({
    cookie: "session=article",
    "x-article": "saved",
  });
  expect(result.gbk.html).toBe("中文");
  expect(result.errors["/challenge"]).toMatchObject({
    code: "BROWSER_REQUIRED",
  });
  expect(result.errors["/error"]).toMatchObject({
    code: "HTTP_ERROR",
    status: 500,
  });
  expect(result.errors["/disconnect?private-query=secret"]).toMatchObject({
    code: "NATIVE_REQUEST_FAILED",
  });
  expect(
    JSON.stringify(result.errors["/disconnect?private-query=secret"])
  ).not.toContain("private-query");
}, 30000);
it("isolates concurrent proxy identities and releases both native listeners after each scope", async () => {
  const result = await probe("proxy");
  expect(result.distinct).toBe(2);
  expect(result.released).toEqual([true, true]);
  for (const row of result.rows) {
    expect(row).toMatchObject({ status: 200, rejected: 403 });
    expect(row.html).toContain(`Cookie:session=${row.identity}`);
    expect(row.html).toContain("localStorage");
    expect(row.html).not.toContain(
      `Cookie:session=${row.identity === "one" ? "two" : "one"}`
    );
  }
}, 30000);
it("cancels an in-flight native body read, closes its connection and accepts a fresh session", async () => {
  const result = await probe("cancel");
  expect(result).toMatchObject({
    cancelled: { code: "USER_CANCELLED" },
    reused: 200,
  });
  expect(hung).toBe(true);
  // The managed process has exited; its native HTTP connection has been closed.
  if (!disconnected) await new Promise((resolve) => setTimeout(resolve, 50));
  expect(disconnected).toBe(true);
}, 30000);
