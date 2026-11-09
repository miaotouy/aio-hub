// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createServer, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { beforeAll, afterAll, expect, it } from "vitest";
import { runCapturedProcess } from "../../background-runtime/host/process-runner";
let root: string, bun: string, base: string;
const electron = createRequire(import.meta.url)("electron") as string;
const browserIt = it.skipIf(
  process.platform === "linux" &&
    !process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY
);
let browserStarted = false;
const browserWaiting: ServerResponse[] = [];
let hung = false,
  disconnected = false;
const headers: Record<string, string | string[] | undefined>[] = [];
const waiting: ServerResponse[] = [];
const server = createServer((req, res) => {
  const route = new URL(req.url!, "http://localhost").pathname;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (route === "/dynamic") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<html><head><title>Dynamic article</title></head><body>
      <article><p id="advert">advertisement</p><p id="content"></p><p>Cookie:${req.headers.cookie}</p><p>Header:${req.headers["x-fixture"]};Auth:${req.headers.authorization}</p></article>
      <input id="query"><button id="hover">Hover</button><button id="apply">Apply</button>
      <script>
      let hovered = false;
      document.querySelector('#hover').addEventListener('mouseover', () => hovered = true);
      document.querySelector('#apply').onclick = async () => {
        let app = 'unavailable';
        if (window.__TAURI_INTERNALS__) app = await Promise.race([
          window.__TAURI_INTERNALS__.invoke('greet', {name: 'managed-browser-probe'}).then(() => 'allowed', () => 'blocked'),
          new Promise(resolve => setTimeout(() => resolve('blocked'), 200)),
        ]);
        let file = 'unavailable';
        if (window.__TAURI_INTERNALS__) file = await new Promise(resolve => {
          const frame = document.createElement('iframe');
          frame.sandbox = 'allow-scripts';
          const asset = window.__TAURI_INTERNALS__.convertFileSrc(${JSON.stringify(path.join(root, "probe-secret.js"))}, 'asset');
          const finish = value => { clearTimeout(timer); window.removeEventListener('message', listener); frame.remove(); resolve(value); };
          const listener = event => { if (event.source === frame.contentWindow && event.data === 'managed-file-fixture') finish('allowed'); };
          const timer = setTimeout(() => finish('blocked'), 600);
          window.addEventListener('message', listener);
          frame.srcdoc = '<script src="' + asset + '"></' + 'script>';
          document.body.append(frame);
        });
        const api = await fetch('/scoped-headers').then(r => r.text());
        alert('fixture dialog');
        document.querySelector('#content').textContent = 'Input:' + document.querySelector('#query').value + ';Storage:' + localStorage.getItem('identity') + ';Hover:' + hovered + ';Node:' + typeof require + ';IPC:' + typeof window.aiohub + ';App:' + app + ';File:' + file + ';API:' + api;
        const ready = document.createElement('div'); ready.id = 'ready'; document.body.append(ready);
        window.open('https://example.com');
      };
      </script></body></html>`);
  } else if (route === "/scoped-headers") {
    res.setHeader("Content-Type", "text/plain");
    res.end(
      `Header:${req.headers["x-fixture"]};Auth:${req.headers.authorization}`
    );
  } else if (route === "/navigate") {
    res.end(
      `<html><body><a id="next" href="${base}/destination">Continue</a></body></html>`
    );
  } else if (route === "/destination") {
    res.end(
      `<html><head><title>Arrived</title></head><body><article id="article">Waiting</article><button id="destination" onclick="document.querySelector('article').textContent='Navigation continued';this.id='arrived'">Finish</button></body></html>`
    );
  } else if (route === "/blocked") {
    res.end(
      '<html><body><script>fetch("/started");setTimeout(() => { while (true) {} }, 50);</script></body></html>'
    );
  } else if (route === "/endless") {
    res.end(
      '<html><body><article>Waiting</article><script>fetch("/started");</script></body></html>'
    );
  } else if (route === "/started") {
    browserStarted = true;
    for (const item of browserWaiting.splice(0)) item.end("ready");
    res.end("ready");
  } else if (route === "/browser-ready") {
    if (browserStarted) res.end("ready");
    else browserWaiting.push(res);
  } else if (route === "/article") {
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
  await fs.writeFile(
    path.join(root, "probe-secret.js"),
    'parent.postMessage("managed-file-fixture", "*");'
  );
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
      `const {prepareDistilleryRuntime}=await import(${JSON.stringify(builder)});await prepareDistilleryRuntime(${JSON.stringify(root)});const r=await Bun.build({entrypoints:[${JSON.stringify(probe)}],outdir:${JSON.stringify(root)},naming:"probe.cjs",target:"bun",format:"cjs"});if(!r.success)throw new AggregateError(r.logs);for(const [entry,naming,target] of ${JSON.stringify(
        [
          [
            path.resolve(
              "src/backend/web-distillery/fixtures/browser-probe.ts"
            ),
            "browser-probe.cjs",
            "bun",
          ],
          [
            path.resolve("electron/fixtures/managed-browser-host.ts"),
            "browser-host.cjs",
            "node",
          ],
        ]
      )}) {const b=await Bun.build({entrypoints:[entry],outdir:${JSON.stringify(root)},naming,target,format:"cjs",minify:true,external:["electron"]});if(!b.success)throw new AggregateError(b.logs);}`,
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

// Real native pages protect action/navigation semantics and physical teardown across Bun/host IPC.
async function browserProbe(scenario: string, host = "electron") {
  browserStarted = false;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(systemroot|windir|temp|tmp|tmpdir|lang|lc_all|home|display|xauthority|wayland_display|xdg_runtime_dir|dbus_session_bus_address|appdata|localappdata|userprofile|path|homedrive|homepath)$/i.test(
        key
      )
    )
  ) as Record<string, string>;
  const reply = await runCapturedProcess(
    host === "tauri" ? process.env.AIO_TEST_TAURI_BROWSER! : electron,
    host === "tauri"
      ? [bun, root, base, scenario]
      : [
          path.join(root, "browser-host.cjs"),
          Buffer.from(JSON.stringify([bun, root, base, scenario])).toString(
            "base64"
          ),
        ],
    {
      timeoutMs: 30000,
      cwd: root,
      inheritEnv: false,
      env,
      maxOutputBytes: 1024 ** 2,
    }
  ).catch((error) => {
    throw new Error(error.message + "\n" + error.output?.stderr?.toString());
  });
  expect(reply.exitCode, reply.stderr + reply.stdout).toBe(0);
  expect(reply.stdout.trim(), reply.stderr).not.toBe("");
  return JSON.parse(reply.stdout.trim().split("\n").slice(-1)[0]);
}
for (const host of process.env.AIO_TEST_TAURI_BROWSER
  ? ["electron", "tauri"]
  : ["electron"]) {
  browserIt(
    `runs minified shared page actions in isolated ${host} pages and continues after document navigation`,
    async () => {
      const { result, remaining } = await browserProbe("browser", host);
      expect(remaining).toBe(0);
      for (const [index, identity] of ["one", "two"].entries()) {
        const row = result.rows[index];
        expect(row).toMatchObject({ title: "Dynamic article", mode: "smart" });
        expect(row.content).toContain("Cookie:session=" + identity);
        expect(row.content).toContain(
          `Header:saved-${identity};Auth:Bearer ${identity}`
        );
        expect(row.content).toContain(
          `;API:Header:saved-${identity};Auth:Bearer ${identity}`
        );
        expect(row.content).toContain(
          "Input:" +
            identity +
            ";Storage:" +
            identity +
            ";Hover:true;Node:undefined;IPC:undefined"
        );
        expect(row.content).toContain(
          ";App:" + (host === "tauri" ? "blocked" : "unavailable")
        );
        expect(row.content).toContain(
          ";File:" + (host === "tauri" ? "blocked" : "unavailable")
        );
        expect(row.content).not.toContain("advertisement");
      }
      expect(result.navigation).toMatchObject({
        title: "Arrived",
        url: base + "/destination",
      });
      expect(result.navigation.content).toContain("Navigation continued");
    },
    45000
  );
  browserIt.each(["cancel", "timeout", "blocked", "early-cancel"])(
    `${host} tears down native pages before %s settles and accepts another capture`,
    async (scenario) => {
      const { result, counts, remaining } = await browserProbe(scenario, host);
      expect(result.cancelled.message).toContain(
        scenario === "timeout" ? "超时" : "probe-cancelled"
      );
      expect(result.reused.content).toContain("后台保留正文和结构。");
      expect(counts.length).toBeGreaterThanOrEqual(2);
      expect(counts.every((count: number) => count === 0)).toBe(true);
      expect(remaining).toBe(0);
    },
    45000
  );
  browserIt(
    `${host} destroys the owned native page when its Bun process exits abruptly`,
    async () => {
      const { remaining } = await browserProbe("crash", host);
      expect(remaining).toBe(0);
    },
    45000
  );
}
