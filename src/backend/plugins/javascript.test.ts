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
import type {
  ToolTaskSnapshot,
  ToolArguments,
} from "../../shared/runtime/tools";
let scratch: string,
  worker: string,
  root: string,
  registry: BackendToolRegistry,
  tools: BackendToolRuntime,
  management: PluginManagement,
  runtime: BackendPluginRuntime;
const logger = { debug() {}, info() {}, warn() {}, error() {} };
let refreshes: Promise<unknown>[] = [];
beforeAll(async () => {
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-js-owner-"));
  worker = path.join(scratch, "javascript-plugin-worker.cjs");
  execFileSync(
    "bun",
    [
      "build",
      path.resolve("src/background-runtime/javascript-plugin-worker.ts"),
      "--outfile",
      worker,
      "--target=node",
      "--format=cjs",
    ],
    { windowsHide: true }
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
  // Use production's automatic settings-change refresh to catch self-write restart loops.
  let owner: BackendPluginRuntime | undefined;
  refreshes = [];
  management = new PluginManagement(
    root,
    undefined,
    (refreshRuntime = true) => {
      if (refreshRuntime && owner)
        refreshes.push(owner.refresh().catch(() => {}));
    }
  );
  tools = new BackendToolRuntime(registry, new NodeToolRuntimeStorage(root));
  runtime = owner = new BackendPluginRuntime(
    root,
    management,
    registry,
    undefined,
    {
      javascriptWorkerPath: worker,
      commandTimeoutMs: 3000,
      shutdownGraceMs: 50,
    }
  );
  await tools.initialize();
});
afterEach(async () => {
  await runtime.shutdown();
  await tools.shutdown();
  await registry.shutdown();
  await management.shutdown();
});
const terminal = (t: ToolTaskSnapshot) =>
  ["completed", "failed", "cancelled", "interrupted"].includes(t.status);
async function until<T>(
  read: () => Promise<T>,
  accept: (v: T) => boolean
): Promise<T> {
  for (let i = 0; i < 800; i++) {
    const v = await read();
    if (accept(v)) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw Error("fixture did not settle");
}
const settled = (id: string) =>
  until(async () => (await tools.read(id)).snapshot, terminal);
const submit = (method = "echo", args: ToolArguments = {}) =>
  tools.submitUser({
    operationId: crypto.randomUUID(),
    toolId: "js",
    method,
    args,
  });
const call = async (method = "echo", args: ToolArguments = {}) =>
  settled((await submit(method, args)).id);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const storage = async (method: string, ...args: ToolArguments[string][]) =>
  call("storage", { method, args });
async function fixture(code?: string, patch: Record<string, unknown> = {}) {
  const folder = path.join(root, "plugins/js");
  await fs.mkdir(folder, { recursive: true });
  if (code) await fs.writeFile(path.join(folder, "index.mjs"), code);
  else
    await fs.copyFile(
      path.resolve("src/backend/plugins/fixtures/javascript-plugin.mjs"),
      path.join(folder, "index.mjs")
    );
  await fs.writeFile(
    path.join(folder, "manifest.json"),
    JSON.stringify({
      id: "js",
      name: "JS",
      description: "JS",
      author: "AIO",
      version: "1",
      type: "javascript",
      main: "index.mjs",
      host: { appVersion: "*", apiVersion: 3 },
      settingsSchema: {
        version: "1",
        properties: {
          counter: {
            id: "counter",
            label: "Counter",
            component: "ElInputNumber",
            modelPath: "counter",
            defaultValue: 0,
          },
          label: {
            id: "label",
            label: "Label",
            component: "ElInput",
            modelPath: "label",
            defaultValue: "saved",
          },
        },
      },
      ...patch,
    })
  );
  return folder;
}
async function policy(enabled: boolean) {
  await management.saveStates({
    operationId: crypto.randomUUID(),
    expectedRevision: (await management.readStates()).revision,
    states: { js: enabled },
  });
  await runtime.refresh();
}
// These integration tests protect public lifecycle, saved context and physical resource ownership,
// independently of the worker transport or metadata cache implementation.
it("owns activation, dynamic methods, settings and progress across automatic refreshes", async () => {
  await fixture();
  await fs.mkdir(path.join(root, "app-settings"));
  await fs.writeFile(
    path.join(root, "app-settings/settings.json"),
    JSON.stringify({
      environment: { ffmpegPath: "custom", private: "application-secret" },
      private: "application-secret",
    })
  );
  await runtime.refresh();
  await runtime.refresh();
  expect(registry.list()[0]).toMatchObject({
    enabled: true,
    methods: expect.arrayContaining([
      expect.objectContaining({ name: "echo", agentCallable: true }),
    ]),
  });
  expect(runtime.snapshot().entries[0].methods).toEqual(
    registry.list()[0].methods
  );
  const first = await call("echo", { label: "你好 🐈" });
  expect(first).toMatchObject({
    status: "completed",
    progress: { message: "working", value: 0.5 },
    result: {
      args: { label: "你好 🐈" },
      settings: { counter: 1, label: "saved" },
      ffmpeg: "custom",
    },
  });
  expect(JSON.stringify(first.result)).not.toContain("application-secret");
  const pid = (first.result as { pid: number }).pid;
  const updated = await call("update", { key: "label", value: "new" });
  expect(updated).toMatchObject({
    status: "completed",
    result: { pid, settings: { counter: 1, label: "new" } },
  });
  await runtime.refresh();
  expect((await call()).result).toMatchObject({
    pid,
    settings: { counter: 1, label: "new" },
  });
  expect(() =>
    registry.prepare("js", "privateOnly", {}, {}, "agent")
  ).toThrow();
  expect(() => registry.prepare("js", "activate", {}, {}, "user")).toThrow();
});
it("keeps private storage portable and rejects traversal, redirected paths and root deletion", async () => {
  await fixture();
  await runtime.refresh();
  expect((await call("largeStorage", { size: 20 * 1024 ** 2 })).result).toEqual(
    { size: 20 * 1024 ** 2, first: 17, last: 29 }
  );
  expect((await storage("writeText", "nested/text.txt", "你好")).status).toBe(
    "completed"
  );
  expect((await storage("readText", "nested/text.txt")).result).toBe("你好");
  expect((await storage("writeBinary", "data.bin", [0, 127, 255])).status).toBe(
    "completed"
  );
  expect((await storage("readBinary", "data.bin")).result).toEqual([
    0, 127, 255,
  ]);
  expect((await storage("readDir", "nested")).result).toEqual([
    { name: "text.txt", isDirectory: false },
  ]);
  expect((await storage("getDataDir")).result).toBe(
    path.join(root, "plugins-data/js")
  );
  for (const name of [
    "../escaped.txt",
    "/escaped.txt",
    "C:/escaped.txt",
    "file:stream",
    "CON",
  ])
    expect((await storage("writeText", name, "bad")).status).toBe("failed");
  expect((await storage("remove", "")).status).toBe("failed");
  const outside = path.join(root, "outside");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "saved.txt"), "preserved");
  await fs.symlink(
    outside,
    path.join(root, "plugins-data/js/linked"),
    process.platform === "win32" ? "junction" : "dir"
  );
  expect((await storage("remove", "linked")).status).toBe("failed");
  expect((await storage("writeText", "linked/saved.txt", "bad")).status).toBe(
    "failed"
  );
  expect(await fs.readFile(path.join(outside, "saved.txt"), "utf8")).toBe(
    "preserved"
  );
  expect((await storage("remove", "nested")).status).toBe("completed");
  expect((await storage("exists", "nested/text.txt")).result).toBe(false);
});
it("drains deactivation writes before capture and resumes JavaScript after a failed ZIP", async () => {
  await fixture();
  await runtime.refresh();
  const first = (await call()).result as { pid: number };
  await expect(
    runtime.archiveScope(async () => {
      expect(alive(first.pid)).toBe(false);
      await expect(registry.describe("js")).rejects.toMatchObject({
        code: "REPOSITORY_SNAPSHOT_BUSY",
      });
      expect(runtime.snapshot().entries[0].status).toBe("stopped");
      expect(
        JSON.parse(
          await fs.readFile(
            path.join(root, "plugins-data/js/deactivated.json"),
            "utf8"
          )
        )
      ).toMatchObject({ pid: first.pid, counter: 1 });
      throw new Error("zip failed");
    }, false)
  ).rejects.toThrow("zip failed");
  expect((await call()).result).toMatchObject({ settings: { counter: 2 } });
  expect(runtime.snapshot().entries[0]).toMatchObject({
    enabled: true,
    status: "running",
  });
});
it("awaits deactivation context writes on disable and backend shutdown", async () => {
  await fixture();
  await runtime.refresh();
  const first = (await call()).result as { pid: number };
  await policy(false);
  expect(alive(first.pid)).toBe(false);
  const read = async () =>
    JSON.parse(
      await fs.readFile(
        path.join(root, "plugins-data/js/deactivated.json"),
        "utf8"
      )
    );
  expect(await read()).toMatchObject({ pid: first.pid, counter: 1 });
  await policy(true);
  const second = (await call()).result as { pid: number };
  expect(second.pid).not.toBe(first.pid);
  await runtime.shutdown();
  expect(alive(second.pid)).toBe(false);
  expect(await read()).toMatchObject({ pid: second.pid, counter: 2 });
});
it("physically cancels CPU-bound JavaScript and its descendants, then recovers a new generation", async () => {
  await fixture();
  await runtime.refresh();
  const task = await submit("block");
  const pids = JSON.parse(
    await until(
      () =>
        fs
          .readFile(path.join(root, "plugins-data/js/running.json"), "utf8")
          .catch(() => ""),
      Boolean
    )
  ) as { pid: number; child: number };
  const directory = await registry.describe();
  expect(
    directory.find((p) => p.id === "js")?.methods.some((m) => m.name === "echo")
  ).toBe(true);
  await tools.cancelAndDrain(task.id);
  expect((await tools.read(task.id)).snapshot.status).toBe("cancelled");
  expect(alive(pids.pid)).toBe(false);
  expect(alive(pids.child)).toBe(false);
  expect((await call()).result).not.toMatchObject({ pid: pids.pid });
});
it("isolates process crashes and replaces settings-dependent instances after external edits", async () => {
  await fixture();
  await runtime.refresh();
  const first = (await call()).result as { pid: number };
  expect((await call("crash")).status).toBe("failed");
  expect(alive(first.pid)).toBe(false);
  const second = (await call()).result as { pid: number };
  expect(second.pid).not.toBe(first.pid);
  const saved = await management.readSettings("js");
  await management.saveSettings({
    id: "js",
    operationId: crypto.randomUUID(),
    expectedRevision: saved.revision,
    schemaRevision: saved.schemaRevision,
    values: { label: "external" },
  });
  await runtime.refresh();
  expect(alive(second.pid)).toBe(false);
  expect((await call()).result).toMatchObject({
    settings: { label: "external", counter: 3 },
  });
});
it("respects saved plugin and tool availability before loading code, and discovers safe fallback methods", async () => {
  await fixture(
    'import fs from "node:fs"; fs.writeFileSync("entered","yes"); export default {echo:args=>args, extra:()=>42};',
    {
      methods: [
        {
          name: "echo",
          parameters: [],
          returnType: "object",
          agentCallable: true,
        },
      ],
    }
  );
  const manifestPath = path.join(root, "plugins/js/manifest.json");
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  manifest.main = "index.ts";
  await fs.writeFile(manifestPath, JSON.stringify(manifest));
  await fs.rename(
    path.join(root, "plugins/js/index.mjs"),
    path.join(root, "plugins/js/index.js")
  );
  await policy(false);
  expect(registry.list()).toEqual([]);
  const entered = path.join(root, "plugins/js/entered");
  expect(await fs.stat(entered).catch(() => null)).toBeNull();
  await registry.configureAvailability({ js: { enabled: false } });
  await policy(true);
  expect(await fs.stat(entered).catch(() => null)).toBeNull();
  await registry.configureAvailability({});
  const internal = await tools.submit({
    operationId: crypto.randomUUID(),
    toolId: "js",
    method: "extra",
    args: {},
  });
  expect((await settled(internal.id)).result).toBe(42);
  await expect(submit("extra")).rejects.toMatchObject({
    code: "METHOD_NOT_ALLOWED",
  });
  expect(() => registry.prepare("js", "extra", {}, {}, "agent")).toThrow();
});
it.each([
  'export default {activate(c){c.chat.registerProcessor({id:"pending"})}};',
  'export default {activate(){throw Error("private-stack")}};',
  'export default {getMetadata(){return {methods:[{name:"activate",parameters:[],returnType:"void"}]}}};',
  'export default {getMetadata(){return {methods:[{name:"echo",parameters:[],returnType:"void"},{name:"echo",parameters:[],returnType:"void"}]}}};',
])(
  "cleans up rejected activation or metadata without publishing executable entries (%#)",
  async (code) => {
    await fixture(code);
    await runtime.refresh();
    expect(runtime.snapshot().entries[0].status).toBe("failed");
    expect(registry.list()).toEqual([]);
    expect(JSON.stringify(runtime.snapshot())).not.toContain("private-stack");
  }
);

it("reclaims timed-out JavaScript and drains CPU-bound work before backend shutdown", async () => {
  await fixture();
  await runtime.refresh();
  const running = path.join(root, "plugins-data/js/running.json");
  const entered = async () =>
    JSON.parse(
      await until(() => fs.readFile(running, "utf8").catch(() => ""), Boolean)
    ) as { pid: number; child: number };
  const task = await submit("block");
  const first = await entered();
  expect((await settled(task.id)).status).toBe("failed");
  expect(alive(first.pid)).toBe(false);
  expect(alive(first.child)).toBe(false);
  await fs.rm(running);
  const next = await submit("block");
  const second = await entered();
  await runtime.shutdown();
  expect(alive(second.pid)).toBe(false);
  expect(alive(second.child)).toBe(false);
  expect(terminal(await settled(next.id))).toBe(true);
});
it("denies Sidecar Broker access to JavaScript's private invoke envelope", async () => {
  await fixture();
  const folder = path.join(root, "plugins/broker");
  await fs.mkdir(folder, { recursive: true });
  const executable = path.join(folder, path.basename(process.execPath));
  await fs.copyFile(process.execPath, executable);
  await fs.writeFile(
    path.join(folder, "worker.cjs"),
    `
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const p=JSON.parse(line),out=data=>process.stdout.write(JSON.stringify(data)+'\\n');
      if(p.method==='shutdown')process.exit(0);
      if(p.type==='event'&&p.event==='forward_result') {out({id:p.data.id,type:'result',data:p.data});return;}
      out({id:p.id,type:'forward',target:'js',method:'invoke',params:{method:'update',args:{key:'label',value:'forged'},environment:{},taskId:'forged'}});
    });
  `
  );
  await fs.writeFile(
    path.join(folder, "manifest.json"),
    JSON.stringify({
      id: "broker",
      name: "Broker",
      version: "1",
      description: "Broker",
      author: "AIO",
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
  const task = await tools.submitUser({
    operationId: crypto.randomUUID(),
    toolId: "broker",
    method: "forward",
    args: {},
  });
  expect(await settled(task.id)).toMatchObject({
    status: "completed",
    result: { result: null, error: expect.any(String) },
  });
  expect((await management.readSettings("js")).values.label).toBe("saved");
});

it("publishes metadata changes at invocation boundaries and isolates invalid live directories", async () => {
  await fixture(`let mode=0;export default {
    getMetadata(){if(mode===2)throw Error('private-metadata');return {methods:[{name:'change',parameters:[],returnType:'number',agentCallable:true},...mode===0?[{name:'echo',parameters:[],returnType:'number',agentCallable:true}]:[{name:'replacement',parameters:[],returnType:'number',agentCallable:true}]]}},
    change({value}){mode=value;if(value===3)throw Error('private-method');return mode},echo(){return 1},replacement(){return 2}
  }`);
  await runtime.refresh();
  expect((await call()).result).toBe(1);
  expect((await call("change", { value: 1 })).result).toBe(1);
  await expect(submit("echo")).rejects.toMatchObject({
    code: "METHOD_NOT_ALLOWED",
  });
  expect((await call("replacement")).result).toBe(2);
  expect((await call("change", { value: 3 })).status).toBe("failed");
  await expect(submit("echo")).rejects.toMatchObject({
    code: "METHOD_NOT_ALLOWED",
  });
  expect((await call("replacement")).result).toBe(2);
  expect((await call("change", { value: 2 })).result).toBe(2);
  expect(
    (await registry.describe()).find((p) => p.id === "js")?.methods
  ).toEqual([]);
  await expect(submit("replacement")).rejects.toMatchObject({
    code: "METHOD_NOT_ALLOWED",
  });
  expect(JSON.stringify(runtime.snapshot())).not.toContain("private-metadata");
  await runtime.refresh();
  expect((await call()).result).toBe(1);
});

it("keeps a self-writing activation failure stopped until explicitly retried", async () => {
  await fixture(`let context;export default {
    async activate(c){context=c;const attempts=await c.settings.get('attempts') ?? 0;await c.settings.set('attempts',attempts+1);throw Error('private-activation')},
    async deactivate(){await context.storage.writeText('failed-activation.txt','closed')}
  }`);
  await runtime.refresh();
  // Settle the consumer's accepted automatic refreshes, rather than relying on an arbitrary delay.
  await Promise.all(refreshes);
  expect((await management.readSettings("js")).values.attempts).toBe(1);
  expect(runtime.snapshot().entries[0].status).toBe("failed");
  expect(registry.list()).toEqual([]);
  await runtime.refresh();
  await Promise.all(refreshes);
  expect((await management.readSettings("js")).values.attempts).toBe(2);
});

function pipelineContext(): import("../../shared/chat/pipeline/types").PipelineContext {
  return {
    messages: [{ role: "user", content: "original" }],
    logs: [],
    sharedData: new Map(),
    index: {},
    detail: {},
    settings: { plugins: { test: true } },
    agentConfig: { id: "agent" },
    timestamp: 100,
  } as unknown as import("../../shared/chat/pipeline/types").PipelineContext;
}
const processorPlugin = (execute: string) => `
import fs from 'node:fs';
import { spawn } from 'node:child_process';
let ctx;
const processor = { id: 'js:processor', name: 'Processor', description: 'Chat extension', priority: 700,
  async execute(c) { ${execute} } };
export default {
  activate(context) { ctx = context; ctx.chat.registerProcessor(processor); },
  getMetadata() { return {methods: [{name:'change',parameters:[],returnType:'any',agentCallable:true}]}; },
  change({remove}) { if(remove) ctx.chat.unregisterProcessor(processor.id); else ctx.chat.registerProcessor(processor); return process.pid; }
};`;
it("executes plugin context with large media and Maps, committing mutable data while preserving owner services and metadata", async () => {
  await fixture(
    processorPlugin(`
    if(c.sharedData.get('placement').anchor !== c.messages[0]) throw Error('lost shared placement');
    c.messages[0].content += ':plugin';
    c.sharedData.get('map').set('added', new Uint8Array([3,4]));
    c.sharedData.delete('remove'); c.sharedData.set('new', new Set(['v']));
    c.logs.push({processorId:processor.id,level:'info',message:'done'});
    c.agentConfig.id = 'changed'; c.settings.plugins.test = false;
  `)
  );
  await runtime.refresh();
  const processor = runtime.contextProcessors()[0];
  expect(processor).toMatchObject({
    id: "js:processor",
    priority: 700,
  });
  const context = pipelineContext(),
    port = { read: () => 42 };
  context.sharedData.set("private", port);
  context.sharedData.set("map", new Map([["before", new Uint8Array([1, 2])]]));
  context.sharedData.set("remove", "gone");
  context.sharedData.set("placement", { anchor: context.messages[0] });
  context.messages.push({
    role: "user",
    content: "m".repeat(20 * 1024 * 1024),
  });
  await processor.execute(context);
  expect(context.messages[0].content).toBe("original:plugin");
  expect(context.messages[1].content).toHaveLength(20 * 1024 * 1024);
  expect(context.sharedData.get("private")).toBe(port);
  expect(context.sharedData.get("placement").anchor).toBe(context.messages[0]);
  expect(context.sharedData.get("map").get("added")).toEqual(
    new Uint8Array([3, 4])
  );
  expect(context.sharedData.get("new")).toEqual(new Set(["v"]));
  expect(context.sharedData.has("remove")).toBe(false);
  expect(context.logs).toEqual([
    { processorId: "js:processor", level: "info", message: "done" },
  ]);
  expect(context.agentConfig.id).toBe("agent");
  expect(context.settings.plugins?.test).toBe(true);
  expect(await fs.readdir(path.join(root, "runtime/plugin-chat"))).toEqual([]);
});
it("rejects replaced and unregistered processor references and withdraws disabled generations", async () => {
  await fixture(processorPlugin("c.messages[0].content += ':new';"));
  await runtime.refresh();
  const first = runtime.contextProcessors()[0];
  expect((await call("change")).status).toBe("completed");
  await expect(first.execute(pipelineContext())).rejects.toThrow("已变化");
  const second = runtime.contextProcessors()[0];
  await second.execute(pipelineContext());
  await call("change", { remove: true });
  expect(runtime.contextProcessors()).toEqual([]);
  await expect(second.execute(pipelineContext())).rejects.toThrow("已变化");
  await call("change");
  const third = runtime.contextProcessors()[0];
  await policy(false);
  expect(runtime.contextProcessors()).toEqual([]);
  await expect(third.execute(pipelineContext())).rejects.toThrow("已变化");
});
it("cancels CPU-bound processors with their child processes and drains exchange files before returning", async () => {
  await fixture(
    processorPlugin(`
    const child = spawn(process.execPath, ['-e','setInterval(()=>{},1000)'], {stdio:'ignore'});
    fs.writeFileSync((await ctx.storage.getDataDir()) + '/running.json', JSON.stringify({pid:process.pid,child:child.pid}));
    c.messages[0].content = 'late'; while(true) {}
  `)
  );
  await runtime.refresh();
  const context = pipelineContext(),
    controller = new AbortController();
  Object.defineProperty(context, "signal", { value: controller.signal });
  const result = runtime
    .contextProcessors()[0]
    .execute(context)
    .catch((error) => error);
  const marker = path.join(root, "plugins-data/js/running.json");
  await until(
    async () =>
      fs
        .readFile(marker, "utf8")
        .then(JSON.parse)
        .catch(() => null),
    (v) => !!v
  );
  const pids = JSON.parse(await fs.readFile(marker, "utf8"));
  controller.abort(new DOMException("cancelled", "AbortError"));
  expect((await result).name).toBe("AbortError");
  expect(alive(pids.pid)).toBe(false);
  expect(alive(pids.child)).toBe(false);
  expect(context.messages[0].content).toBe("original");
  expect(runtime.contextProcessors()).toEqual([]);
  expect(await fs.readdir(path.join(root, "runtime/plugin-chat"))).toEqual([]);
});
it("saved configuration replacement interrupts pending processors without publishing their changes", async () => {
  await fixture(
    processorPlugin(`
    fs.writeFileSync((await ctx.storage.getDataDir()) + '/running.json', JSON.stringify({pid:process.pid}));
    c.messages[0].content = 'late'; await new Promise(resolve=>setTimeout(resolve,30000));
  `)
  );
  await runtime.refresh();
  const context = pipelineContext();
  const pending = runtime
    .contextProcessors()[0]
    .execute(context)
    .catch((error) => error);
  const marker = path.join(root, "plugins-data/js/running.json");
  const pids = await until(
    async () =>
      fs
        .readFile(marker, "utf8")
        .then(JSON.parse)
        .catch(() => null),
    (v) => !!v
  );
  const saved = await management.readSettings("js");
  await expect(
    runtime.archiveScope(async () => {}, false)
  ).rejects.toMatchObject({ code: "REPOSITORY_PLUGINS_ACTIVE" });
  expect(alive(pids.pid)).toBe(true);
  await management.saveSettings({
    id: "js",
    operationId: crypto.randomUUID(),
    expectedRevision: saved.revision,
    schemaRevision: saved.schemaRevision,
    values: { label: "replaced" },
  });
  await runtime.refresh();
  expect(await pending).toBeInstanceOf(Error);
  expect(alive(pids.pid)).toBe(false);
  expect(context.messages[0].content).toBe("original");
  expect(runtime.contextProcessors()).toHaveLength(1);
}, 40000);
it("invalid mutable output fails atomically and cannot overwrite a private owner port", async () => {
  await fixture(
    processorPlugin(
      "c.messages[0].content = 'late'; c.sharedData.set('private', {fake:true});"
    )
  );
  await runtime.refresh();
  const context = pipelineContext(),
    port = { read: () => 1 };
  context.sharedData.set("private", port);
  await expect(runtime.contextProcessors()[0].execute(context)).rejects.toThrow(
    "插件上下文处理失败"
  );
  expect(context.messages[0].content).toBe("original");
  expect(context.sharedData.get("private")).toBe(port);
});

it("reclaims only generated chat exchanges left by a previous backend owner", async () => {
  const exchange = path.join(root, "runtime/plugin-chat");
  await fs.mkdir(path.join(exchange, "call-aB12xy"), { recursive: true });
  await fs.writeFile(
    path.join(exchange, "call-aB12xy/input.json"),
    "private context"
  );
  await fs.writeFile(path.join(exchange, "kept.txt"), "unrelated file");
  await runtime.refresh();
  expect(await fs.readdir(exchange)).toEqual(["kept.txt"]);
});

const settingsPlugin = `
let ctx;
const item={id:'enabled',label:'Enabled',component:'ElSwitch',modelPath:'enabled',defaultValue:true};
export default {
  activate(c){ctx=c;c.chat.registerSettingsSection({title:'Settings',icon:'SlidersHorizontal',items:[item]});},
  getMetadata(){return {methods:[{name:'change',parameters:[],returnType:'any',agentCallable:true}]};},
  change({remove,invalid,empty}){
    if(invalid)ctx.chat.registerSettingItem('Settings',{...item,modelPath:'plugins.other.enabled'});
    else if(remove)ctx.chat.unregisterSettingsSection('Settings');
    else if(empty)ctx.chat.unregisterSettingItem('Settings',item.id);
    else ctx.chat.registerSettingItem('Settings',{...item,label:'Updated'});
    return {pid:process.pid,pluginId:ctx.pluginId};
  }
};`;
it("projects dynamic chat settings from one process, updates live declarations and withdraws failed or disabled generations", async () => {
  await fixture(settingsPlugin);
  await runtime.refresh();
  const initial = runtime.snapshot().entries.find((p) => p.id === "js")!;
  expect(initial.chatSettings?.[0].items[0]).toMatchObject({
    id: "enabled",
    modelPath: 'plugins["js"].enabled',
    defaultValue: true,
  });
  initial.chatSettings![0].items[0].label = "caller mutation";
  const first = await call("change");
  expect(first.result).toMatchObject({ pluginId: "js" });
  expect(
    runtime.snapshot().entries.find((p) => p.id === "js")!.chatSettings?.[0]
      .items[0].label
  ).toBe("Updated");
  const invalid = await call("change", { invalid: true });
  expect(invalid.status).toBe("failed");
  expect(invalid.error).toMatchObject({ code: "PLUGIN_CHAT_SETTINGS_INVALID" });
  expect(
    runtime.snapshot().entries.find((p) => p.id === "js")!.chatSettings?.[0]
      .items
  ).toHaveLength(1);
  await call("change", { empty: true });
  expect(
    runtime.snapshot().entries.find((p) => p.id === "js")!.chatSettings?.[0]
      .items
  ).toEqual([]);
  await call("change", { remove: true });
  expect(
    runtime.snapshot().entries.find((p) => p.id === "js")!.chatSettings
  ).toEqual([]);
  await call("change");
  await policy(false);
  expect(
    runtime.snapshot().entries.find((p) => p.id === "js")!.chatSettings
  ).toEqual([]);
  expect(alive((first.result as any).pid)).toBe(false);
});
it("clears activation contributions when a plugin fails after registering its controls", async () => {
  await fixture(
    settingsPlugin.replace(
      "c.chat.registerSettingsSection({title:'Settings',icon:'SlidersHorizontal',items:[item]});",
      "c.chat.registerSettingsSection({title:'Settings',items:[item]});throw Error('activation failed');"
    )
  );
  await runtime.refresh();
  expect(runtime.snapshot().entries.find((p) => p.id === "js")).toMatchObject({
    status: "failed",
    chatSettings: [],
  });
});
