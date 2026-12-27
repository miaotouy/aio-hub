// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openWorkspaceDirectory } from "../../background-runtime/host/tool-work-directory";
import { openComfyDesktop } from "../../background-runtime/host/comfy-desktop";
import { DEFAULT_AGENT_KNOWLEDGE_ACCESS } from "../../shared/agents/knowledge-access";
import type { ToolArguments } from "../../shared/runtime/tools";
import {
  assertJson,
  type ToolCallContext,
  type ToolService,
} from "../tools/types";
import { createNativeToolPlan } from "../chat/execution/native-tools";
import { runNativeBatch } from "../chat/execution/native-batch";
import { createComfyTool } from "./tool";

vi.mock("../../background-runtime/host/comfy-desktop", () => ({
  openComfyDesktop: vi.fn(),
}));

const graph = {
  "1": { class_type: "LoadImage", inputs: { image: "original.png" } },
  "2": { class_type: "LoadImage", inputs: { image: "reference.png" } },
  "3": {
    class_type: "Edit",
    inputs: { source: ["1", 0], reference: ["2", 0], seed: 12, expand: 5 },
  },
  "4": { class_type: "PreviewImage", inputs: { images: ["3", 0] } },
  "5": { class_type: "SaveImage", inputs: { images: ["3", 0] } },
};
const spec = {
  workflow: "立绘/修边",
  summary: "按样张修改边缘",
  guide: "第一张图定构图。",
  inputs: {
    原图: { node: "1", widget: "image" },
    样张: { node: "2", widget: "image" },
    种子: { node: "3", widget: "seed", randomValue: -1 },
    边缘: { node: "3", widget: "expand" },
  },
  outputs: ["5"],
};
const ref = "agent-asset://self/style/K1";
const request = {
  workflow: spec.workflow,
  inputs: { 样张: ref, 边缘: -1, 原图: "chat", 种子: -1 },
};
const agent = {
  id: "author",
  revision: 1,
  knowledgeAccess: DEFAULT_AGENT_KNOWLEDGE_ACCESS,
};
const uploaded: number[] = [];
const submitted: (typeof graph)[] = [];
let service: ToolService,
  root: string,
  context: ToolCallContext,
  connectionId: string;
const recheck = vi.fn(async () => {});
const fetcher = vi.fn(async (url: string, init: RequestInit) => {
  const route = new URL(url).pathname;
  if (route.startsWith("/object_info/")) {
    const type = route.split("/").pop()!;
    return Response.json({
      [type]: {
        input: {
          optional: {
            image: ["STRING"],
            seed: ["INT", { min: 2, max: 99 }],
            expand: ["INT", { min: -3, max: 10 }],
          },
        },
      },
    });
  }
  if (route === "/upload/image") {
    const file = (init.body as FormData).get("image") as Blob;
    uploaded.push(new Uint8Array(await file.arrayBuffer())[0]);
    return Response.json({
      name: uploaded.at(-1) + ".png",
      subfolder: "aiohub",
    });
  }
  if (route === "/prompt") {
    submitted.push(JSON.parse(String(init.body)).prompt);
    return Response.json({ prompt_id: "job" });
  }
  if (route === "/history/job")
    return Response.json({
      job: {
        status: { status_str: "success" },
        outputs: {
          "4": { images: [{ filename: "preview.png" }] },
          "5": { images: [{ filename: "final.png", type: "output" }] },
        },
      },
    });
  if (
    route === "/view" &&
    new URL(url).searchParams.get("filename") === "final.png"
  )
    return new Response("png", { headers: { "content-type": "image/png" } });
  throw Error("Unexpected URL " + url);
});

async function call(name: string, args: ToolArguments, caller = context) {
  const result = await service.methods
    .find((m) => m.metadata.name === name)!
    .invoke(args, caller);
  assertJson(result);
  return result as ToolArguments;
}
const publish = () =>
  call("publish_workflow", { ...spec, source: "workspace:demo.json" });
beforeEach(async () => {
  vi.clearAllMocks();
  uploaded.length = submitted.length = 0;
  vi.stubGlobal("fetch", fetcher);
  root = await fs.mkdtemp(path.join(os.tmpdir(), "workflow-agent-"));
  const dir = await openWorkspaceDirectory(root, "session");
  await fs.writeFile(path.join(dir, "demo.json"), JSON.stringify(graph));
  context = {
    agent,
    chatSessionId: "session",
    taskId: "task",
    referenceMediaAssetIds: ["chat"],
    signal: new AbortController().signal,
    settings: {},
    reportProgress: vi.fn(),
    requestApproval: async () => {
      throw Error("unexpected approval");
    },
  };
  service = createComfyTool(root, {
    readImage: async () => ({
      type: "image",
      mimeType: "image/png",
      b64: "AQ==",
    }),
    assets: async () => ({
      id: "result",
      type: "image",
      name: "done.png",
      path: "assets/done.png",
      mimeType: "image/png",
      size: 3,
    }),
    agent: {
      policy: async () => ({
        allowedDirectories: [],
        blackListRules: [],
        sandboxMode: "whitelist",
      }),
      images: {
        read: async () => ({
          type: "image",
          mimeType: "image/png",
          id: "private",
          size: 1,
          name: "K1",
          b64: "Ag==",
        }),
        recheck,
      },
      resolveAssetPath: async (file) => path.join(root, file),
      returnImages: async () => false,
    },
  });
  connectionId = "local-8188";
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await service.dispose?.();
  await fs.rm(root, { recursive: true, force: true });
});

it("publishes a detached snapshot and runs a named mixed-image call with only the chosen result", async () => {
  await publish();
  await expect(publish()).rejects.toThrow(/调用名/);
  const other = {
    ...context,
    agent: { ...agent, id: "reader" },
    chatSessionId: "next",
  };
  expect(await call("list_workflows", {}, other)).toMatchObject({
    workflows: [{ workflow: spec.workflow }],
  });
  await fs.unlink(
    path.join(await openWorkspaceDirectory(root, "session"), "demo.json")
  );
  expect(
    await call("get_workflow_parameters", { workflow: spec.workflow }, other)
  ).toMatchObject({
    guide: spec.guide,
    inputs: { 原图: { required: true }, 边缘: { default: 5 } },
  });
  const result = await call("run_workflow", request, other);
  expect(uploaded).toEqual([1, 2]);
  expect(submitted[0]["1"].inputs.image).toBe("aiohub/1.png");
  expect(submitted[0]["2"].inputs.image).toBe("aiohub/2.png");
  const { seed, expand } = submitted[0]["3"].inputs;
  expect(expand).toBe(-1);
  expect(seed).toBeGreaterThanOrEqual(2);
  expect(seed).toBeLessThanOrEqual(99);
  expect(result).toMatchObject({
    seeds: { 种子: seed },
    assetIds: ["result"],
    localMedia: [{ id: "result", agentImageResult: "receipt" }],
  });
  await expect(call("run_workflow", { run_id: result.runId })).rejects.toThrow(
    /重取/
  );
  expect(
    await call(
      "run_workflow",
      { run_id: result.runId, workflow: spec.workflow },
      other
    )
  ).toMatchObject({ assetIds: ["result"], seeds: { 种子: seed } });
  await expect(
    call("run_workflow", { run_id: result.runId, workflow: "另一应用" }, other)
  ).rejects.toThrow(/调用名/);
  await expect(
    call(
      "run_workflow",
      { run_id: result.runId, inputs: request.inputs },
      other
    )
  ).rejects.toThrow(/重取/);
  expect(submitted).toHaveLength(1);
});
it("uses a desktop favorite immediately, keeping duplicate app and input names distinct", async () => {
  const args = {
    name: "对照",
    connectionId,
    content: JSON.stringify({
      prompt: graph,
      workflow: {
        extra: {
          linearData: {
            inputs: [
              ["1", "image"],
              ["2", "image"],
            ],
            outputs: ["5"],
          },
        },
      },
    }),
  };
  const first = await call("importFile", args);
  await call("importFile", args);
  expect(await call("list_workflows", {})).toMatchObject({
    workflows: [
      { workflow: "对照 2", inputs: ["图片", "图片 2"] },
      { workflow: "对照" },
    ],
  });
  await call("remove", { appId: first.appId });
  await expect(call("run_workflow", { workflow: "对照" })).rejects.toThrow(
    /不可用/
  );
  await call("run_workflow", {
    workflow: "对照 2",
    inputs: { "图片 2": ref, 图片: "chat" },
  });
  expect(uploaded).toEqual([1, 2]);
  expect(submitted).toHaveLength(1);
});

it("shares a Desktop launch and only submits the caller still waiting for the local API", async () => {
  await publish();
  await call("saveConnection", {
    kind: "local",
    connectionId,
    port: 8188,
    desktopStartupSeconds: 120,
  });
  let online = false;
  let probes = 0;
  let finishLaunch!: () => void;
  vi.mocked(openComfyDesktop).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishLaunch = resolve;
      })
  );
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.endsWith("/system_stats")) {
      if (online) return Response.json({ system: {}, devices: [] });
      probes++;
      throw Object.assign(new TypeError("offline"), { code: "ECONNREFUSED" });
    }
    return fetcher(url, init);
  });
  const controller = new AbortController();
  const first = call("run_workflow", request, {
    ...context,
    signal: controller.signal,
  });
  await vi.waitFor(() => expect(openComfyDesktop).toHaveBeenCalledOnce());
  const second = call("run_workflow", request);
  await vi.waitFor(() => expect(probes).toBe(2));
  expect(uploaded).toEqual([]);
  controller.abort(Error("cancelled"));
  await expect(first).rejects.toThrow("cancelled");
  online = true;
  finishLaunch();
  const result = await second;
  expect(result.assetIds).toEqual(["result"]);
  expect(uploaded).toEqual([1, 2]);
  expect(submitted).toHaveLength(1);
  await call("run_workflow", { run_id: result.runId });
  expect(openComfyDesktop).toHaveBeenCalledOnce();
  expect(submitted).toHaveLength(1);
});

it("leaves a different local service alone and sends it no images", async () => {
  await publish();
  await call("saveConnection", {
    kind: "local",
    connectionId,
    port: 8188,
    desktopStartupSeconds: 120,
  });
  const other = vi.fn(async () => Response.json({ system: "other" }));
  vi.stubGlobal("fetch", other);
  await expect(call("run_workflow", request)).rejects.toThrow(/端口/);
  expect(other).toHaveBeenCalledOnce();
  expect(openComfyDesktop).not.toHaveBeenCalled();
});

it("validates the entire request before uploading even the first input", async () => {
  await publish();
  for (const inputs of [
    { 原图: "chat" },
    { ...request.inputs, 样张: "outside" },
    { ...request.inputs, 边缘: 999 },
    { ...request.inputs, 多余: true },
  ]) {
    await expect(
      call("run_workflow", { workflow: spec.workflow, inputs })
    ).rejects.toThrow();
  }
  recheck.mockRejectedValueOnce(Error("素材已撤回"));
  await expect(call("run_workflow", request)).rejects.toThrow(/撤回/);
  expect(uploaded).toHaveLength(0);
  expect(submitted).toHaveLength(0);
});
it("publishes to the named connection when more than one is configured", async () => {
  await call("saveConnection", { kind: "local", port: 8191, name: "绘画" });
  await expect(publish()).rejects.toThrow(/绘画/);
  await call("publish_workflow", {
    ...spec,
    source: "workspace:demo.json",
    connection: "绘画",
  });
  await call("run_workflow", request);
  expect(submitted).toHaveLength(1);
  expect(fetcher.mock.calls.find(([url]) => url.endsWith("/prompt"))?.[0]).toBe(
    "http://127.0.0.1:8191/prompt"
  );
});

it("rechecks the default connection after remote confirmation", async () => {
  const { appId } = await publish();
  const remote = await call("saveConnection", {
    kind: "remote",
    name: "studio",
    apiBaseUrl: "https://studio.test",
  });
  await call("setDefault", { appId, connectionId: remote.connectionId });
  context.requestApproval = async (prompt) => {
    expect(prompt.details).toMatchObject({
      上传图片数: 2,
      目标地址: remote.apiBaseUrl,
    });
    await call("setDefault", { appId, connectionId });
  };
  await expect(call("run_workflow", request)).rejects.toThrow(/已变更/);
  expect(uploaded).toHaveLength(0);
  expect(submitted).toHaveLength(0);
});

it("only follows a unique native keyword match with a separately approved detail lookup", async () => {
  await publish();
  const plan = createNativeToolPlan("openai-responses", [
    {
      toolId: service.id,
      toolName: service.name,
      methods: service.methods
        .map((m) => m.metadata)
        .filter((m) => m.agentCallable),
    },
  ]);
  const inspect = async (keyword: string, deny = false) => {
    const request = await plan.bindChild!("inspect_workflows", { keyword });
    const methods: string[] = [];
    const reply = await runNativeBatch(
      request,
      plan,
      async (child) => {
        methods.push(child.methodName);
        const refused = deny && child.methodName === "get_workflow_parameters";
        const structuredResult = refused
          ? undefined
          : await call(child.methodName, child.nativeArgs!);
        return {
          requestId: child.requestId,
          toolName: child.toolName,
          status: refused ? "denied" : "success",
          result: refused ? "denied" : JSON.stringify(structuredResult),
          structuredResult,
          durationMs: 0,
        };
      },
      context.signal,
      { parallelExecution: false }
    );
    return { reply, methods };
  };
  const one = await inspect("修边");
  expect(one.methods).toEqual(["list_workflows", "get_workflow_parameters"]);
  expect(JSON.parse(one.reply.result)).toMatchObject({
    guide: spec.guide,
    inputs: { 边缘: { default: 5 } },
  });
  expect((await inspect("修边", true)).reply.status).toBe("denied");
  await call("publish_workflow", {
    ...spec,
    source: "workspace:demo.json",
    workflow: "立绘/修边二",
  });
  const many = await inspect("修边");
  expect(many.methods).toEqual(["list_workflows"]);
  expect(JSON.parse(many.reply.result).workflows).toHaveLength(2);
  expect((await inspect("旁白")).methods).toEqual(["list_workflows"]);
  expect(submitted).toHaveLength(0);
});
