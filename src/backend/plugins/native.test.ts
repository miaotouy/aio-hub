// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { beforeAll, afterAll, beforeEach, afterEach, it, expect } from "vitest";
import { BackendPluginRuntime } from "./runtime";
import { PluginManagement } from "./management";
import { BackendToolRegistry } from "../tools/registry";
import { BackendToolRuntime } from "../tools/runtime";
import { NodeToolRuntimeStorage } from "../tools/node-storage";
import type { ToolTaskSnapshot } from "../../shared/runtime/tools";
let scratch: string,
  binary: string,
  worker: string,
  root: string,
  registry: BackendToolRegistry,
  tools: BackendToolRuntime,
  management: PluginManagement,
  runtime: BackendPluginRuntime;
const logger = { debug() {}, info() {}, warn() {}, error() {} };
beforeAll(async () => {
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-native-owner-"));
  binary = path.join(
    scratch,
    process.platform === "win32"
      ? "fixture.dll"
      : process.platform === "darwin"
        ? "fixture.dylib"
        : "fixture.so"
  );
  execFileSync(
    "rustc",
    [
      "--crate-type",
      "cdylib",
      "--edition=2021",
      path.resolve("src/backend/plugins/fixtures/native-plugin.rs"),
      "-o",
      binary,
    ],
    { windowsHide: true }
  );
  worker = path.join(scratch, "native-plugin-worker.cjs");
  execFileSync(
    "bun",
    [
      "build",
      path.resolve("src/background-runtime/native-plugin-worker.ts"),
      "--outfile",
      worker,
      "--target=node",
      "--format=cjs",
      "--external",
      "koffi",
    ],
    { windowsHide: true }
  );
  await fs.symlink(
    path.resolve("node_modules"),
    path.join(scratch, "node_modules"),
    process.platform === "win32" ? "junction" : "dir"
  );
}, 30000);
afterAll(async () => {
  await fs.rm(scratch, {
    recursive: true,
    force: true,
    maxRetries: 6,
    retryDelay: 100,
  });
});
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(scratch, "data-"));
  registry = new BackendToolRegistry(logger);
  management = new PluginManagement(root);
  tools = new BackendToolRuntime(registry, new NodeToolRuntimeStorage(root));
  runtime = new BackendPluginRuntime(root, management, registry, undefined, {
    nativeWorkerPath: worker,
    commandTimeoutMs: 2000,
    shutdownGraceMs: 50,
  });
  await tools.initialize();
});
afterEach(async () => {
  await runtime.shutdown();
  await tools.shutdown();
  await registry.shutdown();
  await management.shutdown();
});
const ended = (t: ToolTaskSnapshot) =>
  ["completed", "failed", "cancelled", "interrupted"].includes(t.status);
async function until<T>(read: () => Promise<T>, accept: (v: T) => boolean) {
  for (let i = 0; i < 500; i++) {
    const v = await read();
    if (accept(v)) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw Error("observation timed out");
}
async function fixture() {
  const folder = path.join(root, "plugins/native");
  await fs.mkdir(folder, { recursive: true });
  await fs.copyFile(binary, path.join(folder, path.basename(binary)));
  await fs.writeFile(
    path.join(folder, "manifest.json"),
    JSON.stringify({
      id: "native",
      name: "Native",
      description: "Native",
      author: "AIO",
      version: "1",
      type: "native",
      host: { appVersion: "*", apiVersion: 3 },
      native: {
        reloadable: false,
        library: {
          [process.platform + "-" + process.arch]: path.basename(binary),
        },
      },
      settingsSchema: {
        version: "1",
        properties: {
          label: {
            id: "label",
            label: "Label",
            component: "ElInput",
            modelPath: "label",
            defaultValue: "default",
          },
        },
      },
      methods: [
        "echo",
        "identity",
        "block",
        "crash",
        "null",
        "invalid",
        "large",
      ].map((name) => ({
        name,
        parameters: [],
        returnType: "object",
        agentCallable: true,
      })),
    })
  );
  return folder;
}
async function submit(method = "echo", args = {}) {
  return tools.submitUser({
    operationId: crypto.randomUUID(),
    toolId: "native",
    method,
    args,
  });
}
const settled = (id: string) =>
  until(async () => (await tools.read(id)).snapshot, ended);
const call = async (method = "echo", args = {}) =>
  settled((await submit(method, args)).id);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function policy(enabled: boolean) {
  const previous = await management.readStates();
  await management.saveStates({
    operationId: crypto.randomUUID(),
    expectedRevision: previous.revision,
    states: { native: enabled },
  });
  await runtime.refresh();
}
it("registers native methods under saved policy and shares a backend process with bounded ABI ownership", async () => {
  await fixture();
  await fs.mkdir(path.join(root, "app-settings"));
  await fs.writeFile(
    path.join(root, "app-settings/settings.json"),
    JSON.stringify({
      environment: { ffmpegPath: "custom", private: "secret" },
      private: "secret",
    })
  );
  await runtime.refresh();
  const first = (await call("identity")).result as {
    pid: number;
    freed: number;
  };
  expect(first.freed).toBe(0);
  const echo = await call("echo", { label: "input" });
  expect(echo).toMatchObject({
    status: "completed",
    result: {
      method: "echo",
      params: { label: "input" },
      settings: { label: "default" },
      environment: { ffmpegPath: "custom" },
    },
  });
  expect(JSON.stringify(echo.result)).not.toContain("secret");
  const second = (await call("identity")).result as {
    pid: number;
    freed: number;
  };
  expect(second).toMatchObject({ pid: first.pid, freed: 2 });
  const values = ["你好 🐈", "false", "", "a\0b"];
  const concurrent = await Promise.all(
    values.map((label) => call("echo", { label }))
  );
  expect(
    concurrent.map(
      (t) => (t.result as { params: { label: string } }).params.label
    )
  ).toEqual(values);
  await policy(false);
  expect(alive(first.pid)).toBe(false);
  expect(runtime.snapshot().entries[0].status).toBe("disabled");
  await policy(true);
  expect((await call("identity")).result).toMatchObject({ freed: 0 });
});
it("drains a blocked C call on cancellation and recovers in a fresh process", async () => {
  const folder = await fixture();
  await runtime.refresh();
  const work = await submit("block");
  const pid = Number(
    await until(
      () =>
        fs
          .readFile(path.join(folder, "native-entered"), "utf8")
          .catch(() => ""),
      Boolean
    )
  );
  await tools.cancelAndDrain(work.id);
  expect(alive(pid)).toBe(false);
  expect((await tools.read(work.id)).snapshot.status).toBe("cancelled");
  expect((await call("identity")).result).not.toMatchObject({ pid });
});
it("isolates native crashes and can recover without restarting the business worker", async () => {
  await fixture();
  await runtime.refresh();
  const first = (await call("identity")).result as { pid: number };
  expect((await call("crash")).status).toBe("failed");
  expect(alive(first.pid)).toBe(false);
  expect((await call("echo")).status).toBe("completed");
});
it("rejects null, invalid UTF-8 and oversized native output while freeing returned allocations", async () => {
  await fixture();
  await runtime.refresh();
  for (const method of ["null", "invalid", "large"])
    expect((await call(method)).status).toBe("failed");
  expect((await call("identity")).result).toMatchObject({ freed: 2 });
});
it("drains active native work before disable, permits in-domain aliases and rejects external library links", async () => {
  const folder = await fixture();
  await runtime.refresh();
  const work = await submit("block");
  const pid = Number(
    await until(
      () =>
        fs
          .readFile(path.join(folder, "native-entered"), "utf8")
          .catch(() => ""),
      Boolean
    )
  );
  await policy(false);
  expect(alive(pid)).toBe(false);
  await settled(work.id);
  const filename = path.join(folder, path.basename(binary));
  await fs.rename(filename, filename + ".old");
  await fs.symlink(filename + ".old", filename, "file");
  await policy(true);
  expect(runtime.snapshot().entries[0].status).toBe("running");
  expect((await call("echo")).status).toBe("completed");
  await policy(false);
  await fs.unlink(filename);
  const external = path.join(
    root,
    "external-native-library" + path.extname(binary)
  );
  await fs.copyFile(filename + ".old", external);
  await fs.symlink(external, filename, "file");
  await policy(true);
  expect(runtime.snapshot().entries[0].status).toBe("failed");
});

it("physically stops timed-out native calls and drains a busy library before backend shutdown", async () => {
  const folder = await fixture();
  await runtime.refresh();
  const work = await submit("block");
  const entered = () =>
    until(
      () =>
        fs
          .readFile(path.join(folder, "native-entered"), "utf8")
          .catch(() => ""),
      Boolean
    );
  const pid = Number(await entered());
  expect((await settled(work.id)).status).toBe("failed");
  expect(alive(pid)).toBe(false);
  await fs.rm(path.join(folder, "native-entered"));
  const next = await submit("block");
  const nextPid = Number(await entered());
  expect(nextPid).not.toBe(pid);
  await runtime.shutdown();
  expect(alive(nextPid)).toBe(false);
  expect(ended(await settled(next.id))).toBe(true);
});

it("keeps native worker control messages private from Sidecar Broker forwarding", async () => {
  // Broker forwarding must not bypass the native tool's configuration envelope.
  await fixture();
  const folder = path.join(root, "plugins/broker");
  await fs.mkdir(folder, { recursive: true });
  await fs.copyFile(
    process.execPath,
    path.join(folder, path.basename(process.execPath))
  );
  await fs.writeFile(
    path.join(folder, "worker.cjs"),
    `require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const p=JSON.parse(line);
      const out=data=>process.stdout.write(JSON.stringify(data)+'\\n');
      if(p.type==='event'&&p.event==='forward_result') {
        out({id:p.data.id,type:'result',data:p.data}); return;
      }
      if(p.method==='shutdown') process.exit(0);
      out({id:p.id,type:'forward',target:'native',method:'invoke',
        params:{method:'echo',payload:JSON.stringify('forged')}});
    });`
  );
  await fs.writeFile(
    path.join(folder, "manifest.json"),
    JSON.stringify({
      id: "broker",
      name: "Broker",
      description: "Broker",
      author: "AIO",
      version: "1",
      type: "sidecar",
      host: { appVersion: "*", apiVersion: 3 },
      sidecar: {
        resident: true,
        executable: {
          [process.platform + "-" + process.arch]: path.basename(
            process.execPath
          ),
        },
        args: ["worker.cjs"],
      },
      methods: [
        {
          name: "forward",
          parameters: [],
          returnType: "object",
          agentCallable: true,
        },
      ],
    })
  );
  await runtime.refresh();
  expect((await call("identity")).result).toMatchObject({ freed: 0 });
  const task = await tools.submitUser({
    operationId: crypto.randomUUID(),
    toolId: "broker",
    method: "forward",
    args: {},
  });
  const forwarded = await settled(task.id);
  expect(forwarded.status).toBe("completed");
  expect(forwarded.result).toMatchObject({
    result: null,
    error: expect.any(String),
  });
  expect((forwarded.result as { error: string }).error.length).toBeGreaterThan(
    0
  );
  expect((await call("identity")).result).toMatchObject({ freed: 1 });
});
