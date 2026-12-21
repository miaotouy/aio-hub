// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { BackendPluginRuntime } from "./runtime";
import { PluginManagement } from "./management";
import { createPluginOcrTool } from "./ocr";
import { BackendToolRegistry } from "../tools/registry";
import { BackendToolRuntime } from "../tools/runtime";
import { NodeToolRuntimeStorage } from "../tools/node-storage";
import type { ToolLogger } from "../tools/types";
import type { ToolTaskSnapshot } from "../../shared/runtime/tools";
import { PLUGIN_OCR_TOOL_ID } from "../../shared/runtime/plugin-ocr";
let root: string,
  registry: BackendToolRegistry,
  management: PluginManagement,
  runtime: BackendPluginRuntime,
  tools: BackendToolRuntime;
const logger: ToolLogger = { debug() {}, info() {}, warn() {}, error() {} };
const worker = String.raw`
const fs=require('node:fs'),path=require('node:path'),rl=require('node:readline');
let calls=0,jobs=new Map();
const trace=(value)=>fs.appendFileSync(path.join(process.cwd(),'trace.jsonl'),JSON.stringify({...value,pid:process.pid})+'\n');
const reply=(p,data,type='result')=>process.stdout.write(JSON.stringify({id:p.id,type,data})+'\n');
const emit=(event,data)=>process.stdout.write(JSON.stringify({type:'event',event,data})+'\n');
const result=(image)=>({blockId:image.blockId,imageId:image.imageId,text:' text '+image.blockId+' '});
rl.createInterface({input:process.stdin}).on('line',line=>{
 const p=JSON.parse(line),v=p.params||{},profile=v.options?.modelProfile;
 if(p.method==='shutdown'){process.exit(0)}
 if(p.method==='health'){reply(p,{ready:profile!=='unready',pid:process.pid});return}
 if(p.method==='recognize'){
  trace({method:p.method,count:v.images.length,streamId:v.streamId});
  calls++;
  if(profile==='second-failure'&&calls===2){reply(p,'failure','error');return}
  emit('progress',{streamId:'foreign',results:[{...result(v.images[0]),text:'foreign'}]});
  emit('progress',{streamId:v.streamId,results:[result(v.images[0])]});
  reply(p,{results:v.images.map(result)});return;
 }
 if(p.method==='submit'){
  const job={...v,profile};jobs.set(v.jobId,job);trace({method:'submit',jobId:v.jobId,count:v.images.length});
  if(profile==='crash'){process.exit(1)}
  const acknowledge=()=>{reply(p,{accepted:true,jobId:profile==='invalid-ack'?'foreign':v.jobId});trace({method:'ack',jobId:v.jobId});};
  if(profile==='early'){
   emit('done',{jobId:v.jobId,results:v.images.map(result)});setTimeout(acknowledge,20);return;
  }
  if(profile==='delayed-ack')setTimeout(acknowledge,70);else acknowledge();
  if(profile==='foreign-only'||profile==='foreign-image-only'){
   job.timer=setInterval(()=>emit('progress',{jobId:profile==='foreign-only'?'foreign':v.jobId,results:[profile==='foreign-only'?result(v.images[0]):{imageId:'foreign',blockId:'foreign',text:'foreign'}]}),10);return;
  }
  emit('progress',{jobId:v.jobId,results:[result(v.images[0])]});
  if(['hold','silent','delayed-ack','invalid-ack'].includes(profile))return;
  job.timer=setTimeout(()=>{trace({method:'done',jobId:v.jobId});emit('done',{jobId:v.jobId,results:v.images.map(result)});jobs.delete(v.jobId)},60);return;
 }
 if(p.method==='cancel'){
  const job=jobs.get(v.jobId);trace({method:'cancel',jobId:v.jobId});reply(p,{cancelled:true});
  if(!job||job.profile==='silent'||['foreign-only','foreign-image-only'].includes(job.profile))return;
  clearTimeout(job.timer);setTimeout(()=>{trace({method:'cancelled',jobId:v.jobId});emit('cancelled',{jobId:v.jobId,results:[result(job.images[0])]});jobs.delete(v.jobId)},70);return;
 }
 reply(p,{pid:process.pid});
});`;
const images = (count = 3) =>
  Array.from({ length: count }, (_, i) => ({
    id: "block-" + i,
    groupId: "image",
    dataUrl: "data:image/png;base64,AQID",
    width: 10,
    height: 10,
  }));
async function fixture(
  job = true,
  patch: Record<string, unknown> = {},
  resident = true
) {
  const directory = path.join(root, "plugins/ocr");
  await fs.mkdir(path.join(directory, "bin"), { recursive: true });
  const executable = path.join(
    directory,
    "bin",
    path.basename(process.execPath)
  );
  await fs.copyFile(process.execPath, executable);
  await fs.writeFile(path.join(directory, "worker.cjs"), worker);
  const caps = job
    ? {
        executionMode: "job",
        batchMode: "plugin",
        streamingResults: true,
        progressEvent: "progress",
        completionEvent: "done",
        failureEvent: "failed",
        cancelledEvent: "cancelled",
        cancelMethod: "cancel",
        idleTimeoutMs: 180,
      }
    : {
        batchMode: "host",
        maxBatchSize: 2,
        streamingResults: true,
        progressEvent: "progress",
      };
  await fs.writeFile(
    path.join(directory, "manifest.json"),
    JSON.stringify({
      id: "ocr",
      name: "OCR",
      version: "1",
      description: "OCR",
      author: "AIO",
      type: "sidecar",
      host: { appVersion: "*", apiVersion: 3 },
      sidecar: {
        resident,
        startupMethod: "health",
        executable: {
          [process.platform + "-" + process.arch]:
            "bin/" + path.basename(executable),
        },
        args: ["worker.cjs"],
      },
      methods: [
        {
          name: "health",
          parameters: [{ name: "options", type: "object", required: false }],
        },
        {
          name: job ? "submit" : "recognize",
          parameters: [
            ...(job ? [{ name: "jobId", type: "string", required: true }] : []),
            { name: "images", type: "array", required: true },
            { name: "options", type: "object", required: false },
          ],
        },
        {
          name: "cancel",
          parameters: [{ name: "jobId", type: "string", required: true }],
        },
      ].map((method) => ({ ...method, returnType: "object" })),
      contributions: [
        {
          type: "ocr-engine",
          id: "primary",
          method: job ? "submit" : "recognize",
          capabilities: { ...caps, ...patch },
        },
      ],
    })
  );
  await runtime.refresh();
}
const ended = (t: ToolTaskSnapshot) =>
  ["completed", "failed", "cancelled", "interrupted"].includes(t.status);
async function until<T>(
  read: () => Promise<T>,
  accept: (v: T) => boolean
): Promise<T> {
  for (let i = 0; i < 300; i++) {
    const v = await read();
    if (accept(v)) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw Error("Observation did not settle");
}
async function submit(profile = "normal", count = 3) {
  return tools.submit({
    toolId: PLUGIN_OCR_TOOL_ID,
    method: "recognize",
    args: {
      pluginId: "ocr",
      contributionId: "primary",
      images: images(count),
      modelProfile: profile,
    },
    operationId: crypto.randomUUID(),
  });
}
async function settled(id: string) {
  return until(async () => (await tools.read(id)).snapshot, ended);
}
async function trace() {
  const text = await fs
    .readFile(path.join(root, "plugins/ocr/trace.jsonl"), "utf8")
    .catch(() => "");
  return text.trim()
    ? text
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
}
async function waitTrace(method: string) {
  return until(trace, (v) => v.some((t) => t.method === method));
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aiohub-plugin-ocr-"));
  registry = new BackendToolRegistry(logger);
  management = new PluginManagement(root);
  runtime = new BackendPluginRuntime(root, management, registry, undefined, {
    commandTimeoutMs: 1000,
    shutdownGraceMs: 30,
    jobCancelGraceMs: 100,
    jobAckTimeoutMs: 1000,
  });
  await registry.register(createPluginOcrTool(management, runtime, registry));
  tools = new BackendToolRuntime(registry, new NodeToolRuntimeStorage(root));
  await tools.initialize();
});
afterEach(async () => {
  await runtime.shutdown();
  await tools.shutdown();
  await registry.shutdown();
  await management.shutdown();
  // This absolute mkdtemp directory and every child are owned by this fixture.
  await fs.rm(root, {
    recursive: true,
    force: true,
    maxRetries: 6,
    retryDelay: 100,
  });
});
it.each([
  {
    label: "streaming disabled",
    capabilities: { streamingResults: false },
    resident: true,
  },
  {
    label: "missing completion event",
    capabilities: { completionEvent: undefined },
    resident: true,
  },
  {
    label: "undeclared cancel method",
    capabilities: { cancelMethod: "unknown" },
    resident: true,
  },
  { label: "one-shot process", capabilities: {}, resident: false },
])(
  "rejects an OCR job manifest with $label before exposing its methods",
  async ({ capabilities, resident }) => {
    await fixture(true, capabilities, resident);
    expect(runtime.snapshot().entries).toMatchObject([
      {
        id: "ocr",
        status: "failed",
        error: expect.stringContaining("OCR 作业能力"),
      },
    ]);
    expect(registry.list().map((entry) => entry.id)).toEqual([
      PLUGIN_OCR_TOOL_ID,
    ]);
  }
);
it("owns job acknowledgements, correlated progress and final results across detached observers", async () => {
  await fixture();
  const receipt = await submit("hold");
  await waitTrace("ack");
  const running = await until(
    async () => await tools.read(receipt.id),
    (v) =>
      Array.isArray(v.snapshot.progress?.data) &&
      (v.snapshot.progress!.data as unknown[]).some(
        (r: any) => r.status === "success"
      )
  );
  expect(running.snapshot.status).toBe("running");
  expect(running.events.every((e) => !e.progress?.data)).toBe(true);
  expect((await trace()).filter((v) => v.method === "submit")).toHaveLength(1);
  await tools.cancelAndDrain(receipt.id);
  const finished = (await tools.read(receipt.id)).snapshot;
  expect(finished.status).toBe("cancelled");
  expect(finished.result).toMatchObject([
    { text: "text block-0", status: "success" },
    { status: "cancelled" },
    { status: "cancelled" },
  ]);
  const pid = (await trace())[0].pid;
  expect(alive(pid)).toBe(true);
  const next = await settled((await submit()).id);
  expect(next.status).toBe("completed");
  expect(next.result).toMatchObject(
    images().map((i) => ({
      blockId: i.id,
      text: "text " + i.id,
      status: "success",
    }))
  );
  expect(
    (await trace())
      .filter((v) => v.method === "submit")
      .every((v) => v.pid === pid)
  ).toBe(true);
});
it("serializes jobs from independent accepted tasks and never host-slices a job batch", async () => {
  await fixture(true, { maxBatchSize: 1 });
  const a = await submit(),
    b = await submit();
  expect((await settled(a.id)).status).toBe("completed");
  expect((await settled(b.id)).status).toBe("completed");
  const events = await trace();
  expect(
    events.filter((v) => v.method === "submit").map((v) => v.count)
  ).toEqual([3, 3]);
  expect(events.findIndex((v) => v.method === "done")).toBeLessThan(
    events.map((v) => v.method).lastIndexOf("submit")
  );
});
it("submits before forwarding cancellation raised while acknowledgement is pending and drains its terminal event", async () => {
  await fixture();
  const receipt = await submit("delayed-ack");
  await waitTrace("submit");
  let finished = false;
  const cancel = tools.cancelAndDrain(receipt.id).then(() => {
    finished = true;
  });
  await new Promise((r) => setTimeout(r, 25));
  expect(finished).toBe(false);
  await cancel;
  const events = await trace();
  expect(events.findIndex((v) => v.method === "ack")).toBeLessThan(
    events.findIndex((v) => v.method === "cancel")
  );
  expect(events.some((v) => v.method === "cancelled")).toBe(true);
});
it.each(["silent", "foreign-only", "foreign-image-only"])(
  "recycles a %s job before returning and can start a fresh resident",
  async (profile) => {
    await fixture();
    const receipt = await submit(profile);
    await waitTrace("submit");
    const pid = (await trace())[0].pid;
    if (profile === "silent") await tools.cancelAndDrain(receipt.id);
    else
      expect((await settled(receipt.id)).error?.code).toBe(
        "PLUGIN_JOB_IDLE_TIMEOUT"
      );
    expect(alive(pid)).toBe(false);
    expect((await settled((await submit()).id)).status).toBe("completed");
    expect(
      (await trace()).reverse().find((v) => v.method === "submit").pid
    ).not.toBe(pid);
  }
);
it.each(["early", "invalid-ack", "crash"])(
  "handles a %s job without leaking its lease or completing from an invalid acknowledgement",
  async (profile) => {
    await fixture();
    const task = await settled((await submit(profile)).id);
    expect(task.status).toBe(profile === "early" ? "completed" : "failed");
    if (profile !== "early") expect(alive((await trace())[0].pid)).toBe(false);
    expect((await settled((await submit()).id)).status).toBe("completed");
  }
);
it("batches request engines in Bun, preserves completed results on a later failure and rejects changed contributions", async () => {
  await fixture(false);
  const task = await settled((await submit("second-failure")).id);
  expect(task.status).toBe("failed");
  expect(task.result).toMatchObject([
    { status: "success" },
    { status: "success" },
    { status: "error" },
  ]);
  expect(
    (await trace()).filter((v) => v.method === "recognize").map((v) => v.count)
  ).toEqual([2, 1]);
  const receipt = await tools.submit({
    toolId: PLUGIN_OCR_TOOL_ID,
    method: "recognize",
    args: { pluginId: "ocr", contributionId: "missing", images: images(1) },
    operationId: crypto.randomUUID(),
  });
  expect((await settled(receipt.id)).error?.code).toBe(
    "PLUGIN_OCR_CONTRIBUTION_INVALID"
  );
});
it("keeps a request-mode plugin-managed batch whole and ignores another stream", async () => {
  await fixture(false, { batchMode: "plugin", maxBatchSize: 1 });
  const task = await settled((await submit()).id);
  expect(task.status).toBe("completed");
  expect(task.result).toMatchObject([
    { text: "text block-0" },
    { text: "text block-1" },
    { text: "text block-2" },
  ]);
  expect(
    (await trace()).filter((v) => v.method === "recognize").map((v) => v.count)
  ).toEqual([3]);
});
it("runs declared profile health checks in Bun and fails before submitting unready OCR work", async () => {
  await fixture();
  const task = await settled((await submit("unready")).id);
  expect(task.error?.code).toBe("PLUGIN_OCR_NOT_READY");
  expect(await trace()).toEqual([]);
});
