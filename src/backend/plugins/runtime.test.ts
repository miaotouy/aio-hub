// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BackendPluginRuntime } from "./runtime";
import { PluginManagement } from "./management";
import { BackendToolRegistry } from "../tools/registry";
import { BackendToolRuntime } from "../tools/runtime";
import { NodeToolRuntimeStorage } from "../tools/node-storage";
import type {
  ToolArguments,
  ToolTaskSnapshot,
} from "../../shared/runtime/tools";
import type { ToolLogger } from "../tools/types";
import { deferred } from "../tools/__tests__/fixture";
let root: string,
  dev: string,
  registry: BackendToolRegistry,
  tools: BackendToolRuntime,
  management: PluginManagement,
  runtime: BackendPluginRuntime;
const logger: ToolLogger = { info() {}, debug() {}, warn() {}, error() {} };
const code = `
const fs=require('node:fs'), {spawn}=require('node:child_process'), rl=require('node:readline');
let start;
function out(p,type,data) { process.stdout.write(JSON.stringify({id:p.id,type,data})+'\\n'); }
function work(p) {
 if(p.type==='event'&&p.event==='forward_result') {out({id:p.data.id},'result',p.data);return;}
 if(p.method==='forward') {process.stdout.write(JSON.stringify({id:p.id,type:'forward',target:p.params.key,method:'echo',params:{}})+'\\n');return;}
 if(p.method==='shutdown') process.exit(0);
 if(p.method==='initialize') {start=p.params;out(p,'result',{ok:true});return;}
 if(p.method==='silent') { process.exit(0); }
 if(p.method==='fail') {out(p,'error','private-error-detail'); if(!p.id)process.exit(0);return;}
 if(p.method==='crash') {process.stderr.write('private-error-detail');process.exit(9);}
 if(p.method==='finish') {
   const key=p.params.key;
   const frame=JSON.stringify({type:'result',data:key==='success'?false:'discard-me'});
   process.stdout.write(frame+'\\n',()=>fs.writeFileSync('sent-'+key,''));
   const timer=setInterval(()=>{
     if(!fs.existsSync('exit-'+key))return;
     clearInterval(timer);
     process.exit(key==='success'?0:9);
   },10);
   return;
 }
 if(p.method==='hang') {
   const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
   fs.writeFileSync('running-'+p.params.key+'.json',JSON.stringify({pid:process.pid,child:child.pid}));return;
 }
 const data={pid:process.pid,cwd:process.cwd(),dataDir:process.env.AIOHUB_PLUGIN_DATA_DIR,params:p.params,settings:p.settings,environment:p.environment,hostContext:p.hostContext,start};
 // Remove absent properties before serializing a normal protocol response.
 out(p,'result',data);
 if(!p.id)process.exit(0);
}
if(process.argv[2]==='oneshot') {let v='';process.stdin.on('data',c=>v+=c);process.stdin.on('end',()=>work(JSON.parse(v)));}
else rl.createInterface({input:process.stdin}).on('line',v=>work(JSON.parse(v)));
`;
const methods = [
  "echo",
  "hang",
  "fail",
  "crash",
  "silent",
  "forward",
  "finish",
].map((name) => ({
  name,
  agentCallable: true,
  parameters: [{ name: "key", type: "string", required: false }],
  returnType: "object",
}));
async function fixture(
  id: string,
  resident = false,
  development = false,
  patch: Record<string, unknown> = {}
) {
  const folder = path.join(development ? dev : path.join(root, "plugins"), id);
  await fs.mkdir(path.join(folder, "bin"), { recursive: true });
  const executable = path.join(folder, "bin", path.basename(process.execPath));
  await fs.copyFile(process.execPath, executable);
  await fs.writeFile(path.join(folder, "worker.cjs"), code);
  const manifest = {
    id,
    name: id,
    version: "1",
    description: "Test",
    author: "Test",
    type: "sidecar",
    host: { appVersion: "*", apiVersion: 3 },
    methods,
    sidecar: {
      resident,
      startupMethod: resident ? "initialize" : undefined,
      startupParams: { cold: true },
      executable: {
        [`${process.platform}-${process.arch}`]:
          "bin/" + path.basename(executable),
      },
      args: ["worker.cjs", resident ? "resident" : "oneshot"],
    },
    settingsSchema: {
      version: "1",
      properties: {
        flag: {
          id: "flag",
          label: "Flag",
          component: "ElSwitch",
          modelPath: "flag",
          defaultValue: true,
        },
        secret: {
          id: "secret",
          component: "ElInput",
          modelPath: "secret",
          defaultValue: "private-default",
          props: { type: "password" },
          label: "Secret",
        },
      },
    },
    ...patch,
  };
  await fs.writeFile(
    path.join(folder, "manifest.json"),
    JSON.stringify(manifest)
  );
  return folder;
}
async function wait<T>(
  read: () => Promise<T>,
  match: (value: T) => boolean
): Promise<T> {
  const deadline = performance.now() + 10_000;
  let value: T | undefined;
  do {
    value = await read();
    if (match(value)) return value;
    await new Promise((r) => setTimeout(r, 10));
  } while (performance.now() < deadline);
  throw new Error("fixture did not settle: " + JSON.stringify(value));
}
const terminal = (s: ToolTaskSnapshot) =>
  ["completed", "failed", "cancelled", "interrupted"].includes(s.status);
function submitCall(id: string, method: string, args: ToolArguments) {
  return tools.submitUser({
    operationId: crypto.randomUUID(),
    toolId: id,
    method,
    args,
  });
}
const readTask = async (id: string) => (await tools.read(id)).snapshot;
async function call(id: string, method = "echo", args: ToolArguments = {}) {
  const receipt = await submitCall(id, method, args);
  return wait(() => readTask(receipt.id), terminal);
}
async function policy(states: Record<string, boolean>) {
  await management.saveStates({
    operationId: crypto.randomUUID(),
    expectedRevision: (await management.readStates()).revision,
    states,
  });
  return runtime.refresh();
}
async function alive(pid: number) {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (process.platform !== "linux") return true;
  const stat = await fs.readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
  return !!stat && !/^[ZX]/.test(stat.slice(stat.lastIndexOf(")") + 2));
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-plugin-owner-"));
  dev = path.join(root, "workspace-plugins");
  registry = new BackendToolRegistry(logger);
  tools = new BackendToolRuntime(registry, new NodeToolRuntimeStorage(root));
  management = new PluginManagement(root, dev);
  runtime = new BackendPluginRuntime(root, management, registry, undefined, {
    shutdownGraceMs: 100,
  });
  await tools.initialize();
});
afterEach(async () => {
  await runtime.shutdown();
  await tools.shutdown();
  await registry.shutdown();
  await management.shutdown();
  // root is mkdtemp's explicit test workspace; all children are test fixtures.
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 6,
    retryDelay: 100,
  });
});
it("reads declared resident status without accumulating task history", async () => {
  await fixture("monitor", true, false, {
    methods: [
      { name: "status", kind: "query", parameters: [], returnType: "object" },
      { name: "start", parameters: [], returnType: "object" },
    ],
  });
  await runtime.refresh();
  expect(await tools.query("monitor", "status", {})).toMatchObject({
    pid: expect.any(Number),
  });
  await expect(tools.query("monitor", "start", {})).rejects.toMatchObject({
    code: "METHOD_NOT_ALLOWED",
  });
  expect((await tools.history({})).tasks).toHaveLength(0);
});
it("admits declared sidecar methods through durable user tasks and supplies only saved plugin/environment inputs", async () => {
  const folder = await fixture("one");
  await fs.mkdir(path.join(root, "app-settings"), { recursive: true });
  await fs.writeFile(
    path.join(root, "app-settings/settings.json"),
    JSON.stringify({
      environment: {
        ffmpegPath: "custom-ffmpeg",
        runtimes: { pythonCommand: "python3" },
        private: "application-secret",
      },
      unrelated: "application-secret",
    })
  );
  const saved = await management.readSettings("one");
  await management.saveSettings({
    id: "one",
    operationId: crypto.randomUUID(),
    expectedRevision: saved.revision,
    schemaRevision: saved.schemaRevision,
    values: { flag: false },
  });
  await runtime.refresh();
  expect(registry.list()).toMatchObject([{ id: "one", enabled: true }]);
  expect(registry.list()[0].methods).toContainEqual(
    expect.objectContaining({ name: "echo", agentCallable: true })
  );
  const result = await call("one", "echo", { key: "private-argument" });
  expect(result).toMatchObject({
    status: "completed",
    requestSummary: null,
    result: {
      cwd: folder,
      dataDir: path.join(root, "plugins-data/one"),
      params: { key: "private-argument" },
      settings: { flag: false, secret: "private-default" },
      environment: {
        ffmpegPath: "custom-ffmpeg",
        runtimes: { pythonCommand: "python3" },
      },
      hostContext: { pluginApiVersion: 3, sidecarProtocolVersion: 3 },
    },
  });
  expect(JSON.stringify(result.result)).not.toContain("application-secret");
  expect((await call("one", "fail")).error).toMatchObject({
    code: "PLUGIN_CALL_FAILED",
  });
  expect(JSON.stringify(await tools.list())).not.toContain(
    "private-error-detail"
  );
  expect((await call("one", "silent")).status).toBe("failed");
  await expect(
    tools.submitUser({
      operationId: crypto.randomUUID(),
      toolId: "one",
      method: "undeclared",
      args: {},
    })
  ).rejects.toMatchObject({ code: "METHOD_NOT_ALLOWED" });
});
it("settles concurrent one-shot calls independently after exit and discards output from a failed process", async () => {
  const folder = await fixture("one");
  await runtime.refresh();
  const [success, failure] = await Promise.all([
    submitCall("one", "finish", { key: "success" }),
    submitCall("one", "finish", { key: "failure" }),
  ]);
  const sent = (key: string) =>
    wait(
      () =>
        fs.access(path.join(folder, "sent-" + key)).then(
          () => true,
          () => false
        ),
      Boolean
    );
  await Promise.all([sent("success"), sent("failure")]);

  await fs.writeFile(path.join(folder, "exit-failure"), "");
  const failed = await wait(() => readTask(failure.id), terminal);
  expect(failed).toMatchObject({
    status: "failed",
    error: { code: "PLUGIN_EXECUTION_FAILED" },
  });
  expect(failed.result ?? null).toBeNull();
  expect(terminal(await readTask(success.id))).toBe(false);

  await fs.writeFile(path.join(folder, "exit-success"), "");
  expect(await wait(() => readTask(success.id), terminal)).toMatchObject({
    status: "completed",
    result: false,
  });
});
it("continues serving API v2 one-shot calls with their original request shape", async () => {
  await fixture("legacy", false, false, {
    host: { appVersion: ">=999.0.0", apiVersion: 2 },
  });
  await runtime.refresh();

  const task = await call("legacy", "echo", { key: "legacy" });
  expect(task).toMatchObject({
    status: "completed",
    result: { params: { key: "legacy" }, settings: { flag: true } },
  });
  expect(task.result).not.toHaveProperty("hostContext");
});
it("initializes resident code once per backend lifetime, isolates dev identity and recovers after crash without replaying a failed call", async () => {
  await fixture("resident", true);
  await fixture("resident", true, true);
  await runtime.refresh();
  const a = await call("resident"),
    b = await call("resident-dev");
  expect(a.result).toMatchObject({
    start: {
      cold: true,
      hostContext: { pluginApiVersion: 3, sidecarProtocolVersion: 3 },
    },
    dataDir: path.join(root, "plugins-data/resident"),
  });
  expect(b.result).toMatchObject({
    dataDir: path.join(root, "plugins-data/resident-dev"),
  });
  const pid = (a.result as { pid: number }).pid;
  expect((b.result as { pid: number }).pid).not.toBe(pid);
  await runtime.refresh();
  expect((await call("resident")).result).toMatchObject({ pid });
  const crash = await call("resident", "crash");
  expect(crash.status).toBe("failed");
  expect(
    runtime.snapshot().entries.find((p) => p.id === "resident")?.status
  ).toBe("failed");
  const recovered = await call("resident");
  expect(recovered.status).toBe("completed");
  expect((recovered.result as { pid: number }).pid).not.toBe(pid);
  expect((await call("resident-dev")).result).toMatchObject({
    pid: (b.result as { pid: number }).pid,
  });
});
it("routes development Broker targets to the development identity while keeping installed peers separate", async () => {
  await fixture("target", true);
  await fixture("target", true, true);
  await fixture("source", true, true);
  await runtime.refresh();
  const installed = (await call("target")).result as { pid: number };
  const development = (await call("target-dev")).result as { pid: number };
  const forwarded = await call("source-dev", "forward", { key: "target" });
  expect(forwarded).toMatchObject({
    status: "completed",
    result: { error: null, result: { pid: development.pid } },
  });
  expect(development.pid).not.toBe(installed.pid);
});
it.each([false, true])(
  "cancels a %s resident call only after its spawned process tree is gone",
  async (resident) => {
    const folder = await fixture("work", resident);
    await runtime.refresh();
    const receipt = await tools.submitUser({
      operationId: crypto.randomUUID(),
      toolId: "work",
      method: "hang",
      args: { key: "cancel" },
    });
    const pids = JSON.parse(
      await wait(
        () =>
          fs
            .readFile(path.join(folder, "running-cancel.json"), "utf8")
            .catch(() => ""),
        Boolean
      )
    ) as { pid: number; child: number };
    await expect(
      runtime.withRepositoryRestore(async () => {})
    ).rejects.toMatchObject({ code: "REPOSITORY_PLUGINS_ACTIVE" });
    await expect(
      runtime.archiveScope(async () => {}, false)
    ).rejects.toMatchObject({ code: "REPOSITORY_PLUGINS_ACTIVE" });
    await tools.cancelAndDrain(receipt.id);
    const result = await wait(
      async () => (await tools.read(receipt.id)).snapshot,
      terminal
    );
    expect(result.status).toBe("cancelled");
    expect(await alive(pids.pid)).toBe(false);
    expect(await alive(pids.child)).toBe(false);
    if (resident)
      expect(
        runtime.snapshot().entries.find((p) => p.id === "work")?.status
      ).toBe("stopped");
  }
);
it("applies plugin policy and persisted tool availability before code starts, and drains accepted work when disabled", async () => {
  const folder = await fixture("resident", true);
  await policy({ resident: false });
  expect(registry.list()).toEqual([]);
  await registry.configureAvailability({ resident: { enabled: false } });
  await policy({ resident: true });
  expect(runtime.snapshot().entries).toMatchObject([
    { id: "resident", enabled: true, status: "stopped" },
  ]);
  await registry.configureAvailability({});
  const result = await call("resident");
  const pid = (result.result as { pid: number }).pid;
  const receipt = await tools.submitUser({
    operationId: crypto.randomUUID(),
    toolId: "resident",
    method: "hang",
    args: { key: "disable" },
  });
  const pids = JSON.parse(
    await wait(
      () =>
        fs
          .readFile(path.join(folder, "running-disable.json"), "utf8")
          .catch(() => ""),
      Boolean
    )
  );
  await policy({ resident: false });
  expect(await alive(pid)).toBe(false);
  expect(await alive(pids.child)).toBe(false);
  await wait(async () => (await tools.read(receipt.id)).snapshot, terminal);
  expect(registry.list()).toEqual([]);
  expect(runtime.snapshot().entries).toMatchObject([
    { id: "resident", status: "disabled" },
  ]);
});
it("rejects changed sources and out-of-domain links while allowing in-domain aliases and healthy plugins", async () => {
  const folder = await fixture("guard");
  await fixture("healthy");
  await fs.mkdir(path.join(root, "plugins/broken"), { recursive: true });
  await fs.writeFile(path.join(root, "plugins/broken/manifest.json"), "{");
  await runtime.refresh();
  expect(
    runtime.snapshot().entries.find((p) => p.id === "broken")?.status
  ).toBe("failed");
  const filename = path.join(folder, "manifest.json");
  const original = await fs.readFile(filename, "utf8");
  await fs.writeFile(
    filename,
    original.replace('"version":"1"', '"version":"2"')
  );
  expect((await call("guard")).status).toBe("failed");
  expect((await call("healthy")).status).toBe("completed");
  await fs.writeFile(filename, original);
  const bin = path.join(folder, "bin");
  await fs.rename(bin, bin + "-real");
  await fs.symlink(
    bin + "-real",
    bin,
    process.platform === "win32" ? "junction" : "dir"
  );
  expect((await call("guard")).status).toBe("completed");
  await fs.unlink(bin);
  const external = path.join(root, "external-bin");
  await fs.rename(bin + "-real", external);
  await fs.symlink(
    external,
    bin,
    process.platform === "win32" ? "junction" : "dir"
  );
  expect((await call("guard")).status).toBe("failed");
  await runtime.refresh();
  expect(runtime.snapshot().entries.find((p) => p.id === "guard")?.status).toBe(
    "failed"
  );
});
it("restarts settings-dependent residents, preserves failed configuration bytes and recovers after repair", async () => {
  await fixture("resident", true);
  await fixture("healthy");
  await runtime.refresh();
  const original = (await call("resident")).result as { pid: number };
  const s = await management.readSettings("resident");
  await management.saveSettings({
    id: "resident",
    operationId: crypto.randomUUID(),
    expectedRevision: s.revision,
    schemaRevision: s.schemaRevision,
    values: { flag: false },
  });
  await runtime.refresh();
  const updated = (await call("resident")).result as { pid: number };
  expect(updated.pid).not.toBe(original.pid);
  expect(await alive(original.pid)).toBe(false);
  const file = path.join(root, "plugins-config/resident/config.json"),
    bytes = await fs.readFile(file);
  await fs.writeFile(file, "{broken");
  await runtime.refresh();
  expect(await alive(updated.pid)).toBe(false);
  expect(await fs.readFile(file, "utf8")).toBe("{broken");
  expect((await call("healthy")).status).toBe("completed");
  await fs.writeFile(file, bytes);
  await runtime.refresh();
  expect((await call("resident")).status).toBe("completed");
});
it("reports incompatible API, app and platform requirements before exposing Sidecar methods", async () => {
  await fixture("future", true, false, {
    host: { appVersion: "*", apiVersion: 999 },
  });
  await fixture("future-app", true, false, {
    host: { appVersion: ">=999.0.0", apiVersion: 3 },
  });
  await fixture("missing-binary", true, false, {
    sidecar: { executable: {} },
  });
  await runtime.refresh();
  const { entries } = runtime.snapshot();
  for (const [id, reason] of [
    ["future", "宿主 API"],
    ["future-app", "应用版本"],
    ["missing-binary", "当前系统"],
  ]) {
    expect(entries.find((entry) => entry.id === id)).toMatchObject({
      status: "failed",
      error: expect.stringContaining(reason),
    });
  }
  expect(registry.list()).toEqual([]);
});
it("shuts down backend-owned residents and pending one-shot descendants before returning", async () => {
  const one = await fixture("one");
  await fixture("resident", true);
  await runtime.refresh();
  const resident = (await call("resident")).result as { pid: number };
  const receipt = await tools.submitUser({
    operationId: crypto.randomUUID(),
    toolId: "one",
    method: "hang",
    args: { key: "shutdown" },
  });
  const pids = JSON.parse(
    await wait(
      () =>
        fs
          .readFile(path.join(one, "running-shutdown.json"), "utf8")
          .catch(() => ""),
      Boolean
    )
  );
  await runtime.shutdown();
  expect(await alive(resident.pid)).toBe(false);
  expect(await alive(pids.pid)).toBe(false);
  expect(await alive(pids.child)).toBe(false);
  await wait(async () => (await tools.read(receipt.id)).snapshot, terminal);
  expect(() => runtime.refresh()).toThrow();
});

// Restore must distinguish an idle request factory from a live process and rebuild its captured inputs.
it("reloads an initialized idle request plugin after restore, even when only executable bytes and settings changed", async () => {
  const folder = await fixture("reload");
  await runtime.refresh();
  expect((await call("reload")).status).toBe("completed");
  await runtime.withRepositoryRestore(() =>
    runtime.archiveScope(async () => {
      const config = path.join(root, "plugins-config/reload/config.json");
      await fs.mkdir(path.dirname(config), { recursive: true });
      await fs.writeFile(config, JSON.stringify({ name: "restored" }));
      await fs.writeFile(
        path.join(folder, "worker.cjs"),
        code.replace("const data={pid:", "const data={restored:true,pid:")
      );
      await management.validateArchive([
        "plugins-config/reload/config.json",
        "plugins/reload/worker.cjs",
      ]);
      await expect(
        Promise.resolve().then(() => runtime.refresh())
      ).rejects.toMatchObject({ code: "REPOSITORY_RESTORING" });
    }, true)
  );
  const result = await call("reload");
  expect(result.status).toBe("completed");
  expect(result.result).toMatchObject({
    restored: true,
    settings: { name: "restored" },
  });
});
it.each([false, true])(
  "pauses idle residents for capture and resumes after capture failure=%s",
  async (fail) => {
    await fixture("archive-resident", true);
    await runtime.refresh();
    const running = await call("archive-resident");
    const pid = (running.result as { pid: number }).pid;
    const states = await management.readStates();
    const capture = runtime.archiveScope(async () => {
      expect(await alive(pid)).toBe(false);
      expect(runtime.snapshot().entries[0].status).toBe("stopped");
      const blocked = await call("archive-resident");
      expect(blocked.status).toBe("failed");
      if (fail) throw new Error("zip write failed");
      return "captured";
    }, false);
    if (fail) await expect(capture).rejects.toThrow("zip write failed");
    else await expect(capture).resolves.toBe("captured");
    expect(await management.readStates()).toEqual(states);
    expect(runtime.snapshot().entries[0].status).toBe("running");
    const next = await call("archive-resident");
    expect(next.status).toBe("completed");
    expect((next.result as { pid: number }).pid).not.toBe(pid);
  }
);
it("requires resident exit before restoring configuration", async () => {
  await fixture("archive-resident", true);
  await runtime.refresh();
  const running = await call("archive-resident");
  const pid = (running.result as { pid: number }).pid;
  await expect(
    runtime.withRepositoryRestore(async () => {})
  ).rejects.toMatchObject({ code: "REPOSITORY_PLUGINS_ACTIVE" });
  expect(await alive(pid)).toBe(true);
  await policy({ "archive-resident": false });
  expect(await alive(pid)).toBe(false);
  await expect(
    runtime.withRepositoryRestore(() =>
      runtime.archiveScope(async () => "restored", true)
    )
  ).resolves.toBe("restored");
});
it("holds accepted refresh and package lifecycle work outside an archive and rejects restore while they are unfinished", async () => {
  const entered = deferred(),
    release = deferred(),
    original = management.readCatalog.bind(management);
  vi.spyOn(management, "readCatalog").mockImplementationOnce(async () => {
    entered.resolve();
    await release.promise;
    return original();
  });
  const refreshing = runtime.refresh();
  await entered.promise;
  await expect(
    runtime.withRepositoryRestore(async () => {})
  ).rejects.toMatchObject({ code: "REPOSITORY_PLUGINS_ACTIVE" });
  const captured = deferred(),
    finish = deferred();
  const capture = runtime.archiveScope(async () => {
    captured.resolve();
    await finish.promise;
  }, false);
  release.resolve();
  await refreshing;
  await captured.promise;
  let mutated = false;
  const mutation = runtime.mutatePackage(
    "next",
    async () => {
      mutated = true;
    },
    new AbortController().signal
  );
  try {
    await new Promise((r) => setTimeout(r, 30));
    expect(mutated).toBe(false);
    await expect(
      runtime.withRepositoryRestore(async () => {})
    ).rejects.toMatchObject({ code: "REPOSITORY_PLUGINS_ACTIVE" });
  } finally {
    finish.resolve();
  }
  await capture;
  await mutation;
  expect(mutated).toBe(true);
});

it("starts restored availability only after retiring old factories and publishing the replacement code", async () => {
  const folder = await fixture("availability", true);
  const worker = (label: string) =>
    code.replace(
      "if(p.method==='initialize') {",
      "if(p.method==='initialize') {fs.writeFileSync('startup-marker'," +
        JSON.stringify(label) +
        ");"
    );
  await fs.writeFile(path.join(folder, "worker.cjs"), worker("old"));
  await registry.configureAvailability({ availability: { enabled: false } });
  await runtime.refresh();
  await runtime.withRepositoryRestore(() =>
    runtime.archiveScope(async () => {
      await registry.configureAvailability({});
      await expect(
        fs.stat(path.join(folder, "startup-marker"))
      ).rejects.toMatchObject({ code: "ENOENT" });
      await fs.writeFile(path.join(folder, "worker.cjs"), worker("restored"));
    }, true)
  );
  expect(await fs.readFile(path.join(folder, "startup-marker"), "utf8")).toBe(
    "restored"
  );
  expect((await call("availability")).status).toBe("completed");
});
