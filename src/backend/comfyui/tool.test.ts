// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComfyMethods } from "../../shared/runtime/comfyui";
import { assertJson } from "../tools/types";
import { createComfyTool } from "./tool";

let root: string;
const readImage = vi.fn(async () => ({
  type: "image" as const,
  b64: "AQ==",
  mimeType: "image/png",
}));
const reportProgress = vi.fn();
const assets = vi.fn(async () => ({ id: "output-asset" }));
const credentialCrypto = {
  encrypt: async (values: string[]) =>
    values.map((v) => Buffer.from(v).toString("base64")),
  decrypt: async (values: string[]) =>
    values.map((v) => Buffer.from(v, "base64").toString()),
};
const start = () =>
  createComfyTool(root, { assets, readImage, credentialCrypto });
const saveNode = {
  SaveImage: { input: { required: { filename_prefix: ["STRING"] } } },
};
const loadNode = { LoadImage: { input: { required: { image: ["STRING"] } } } };
let service: ReturnType<typeof start>;
async function call<M extends keyof ComfyMethods>(
  method: M,
  args: ComfyMethods[M][0]
): Promise<ComfyMethods[M][1]> {
  const action = service.methods.find((m) => m.metadata.name === method)!;
  const result = await action.invoke(args, {
    taskId: crypto.randomUUID(),
    settings: {},
    signal: new AbortController().signal,
    reportProgress,
    async requestApproval() {
      throw Error("Unexpected approval");
    },
  });
  assertJson(result);
  return result as ComfyMethods[M][1];
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-comfy-"));
  service = start();
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  await service.dispose?.();
  if (
    path.dirname(root) !== os.tmpdir() ||
    !path.basename(root).startsWith("aio-comfy-")
  )
    throw Error("Unexpected cleanup root");
  await fs.rm(root, { recursive: true, force: true });
});

const graph = {
  "1": { class_type: "SaveImage", inputs: { filename_prefix: "photo" } },
};
const entry = {
  prompt: [
    1,
    "job",
    graph,
    {
      extra_pnginfo: {
        workflow: { extra: { linearData: { inputs: [], outputs: ["1"] } } },
      },
    },
  ],
  status: { status_str: "success" },
  outputs: { "1": { images: [{ filename: "result.png", type: "output" }] } },
};

it("discovers a portable installation from its inner folder, groups launchers by port and verifies the API", async () => {
  const source = path.join(root, "ComfyUI");
  await fs.mkdir(path.join(source, "comfy"), { recursive: true });
  await fs.writeFile(path.join(source, "main.py"), "");
  await fs.writeFile(path.join(source, "comfy/cli_args.py"), "");
  await fs.writeFile(
    path.join(root, "run_nvidia_gpu.bat"),
    "python ComfyUI/main.py --port=8412"
  );
  await fs.writeFile(
    path.join(root, "run_gpu.cmd"),
    "python ComfyUI/main.py --port 8412"
  );
  await fs.writeFile(
    path.join(root, "run_cpu.bat"),
    "rem python main.py --port 1000\r\npython ComfyUI/main.py --cpu"
  );
  const fetch = vi.fn(async (url: string) =>
    Response.json(
      url === "http://127.0.0.1:8412/system_stats"
        ? { system: {}, devices: [] }
        : { ok: true }
    )
  );
  vi.stubGlobal("fetch", fetch);
  const instances = await call("scanLocal", { directory: source });
  expect(instances).toHaveLength(2);
  expect(instances).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "portable",
        port: 8412,
        online: true,
        defaultPort: false,
      }),
      expect.objectContaining({
        kind: "portable",
        port: 8188,
        online: false,
        defaultPort: true,
      }),
    ])
  );
  expect(fetch).toHaveBeenCalledTimes(2);
  expect((await call("connections", {})).map((c) => c.port)).toEqual([8188]);
});

it("lazily migrates colliding history IDs and updates a favorite by source after changing its default", async () => {
  const file = path.join(root, "comfyui/apps.json");
  const legacy = JSON.stringify({
    apps: [8188, 8190].map((port) => ({
      id: "job",
      port,
      name: "test",
      graph,
      inputs: [],
      targets: [],
      outputs: ["1"],
    })),
  });
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, legacy);
  const [a, b] = await call("library", {});
  expect(a.hasWorkflow).toBeFalsy();
  await expect(call("workflow", { appId: a.appId })).rejects.toThrow(
    /重新发布/
  );
  expect(a.appId).not.toBe(b.appId);
  expect(a.defaultConnectionId).not.toBe(b.defaultConnectionId);
  expect(await call("library", {})).toEqual([a, b]);
  expect((await call("connections", {})).map((c) => c.port)).toEqual([
    8188, 8190,
  ]);
  expect(await fs.readFile(file, "utf8")).toBe(legacy);
  await call("setDefault", {
    appId: a.appId,
    connectionId: b.defaultConnectionId,
  });
  expect(JSON.parse(await fs.readFile(file, "utf8")).apps[0].appId).toBe(
    a.appId
  );
  vi.stubGlobal("fetch", async (url: string) => {
    expect(url).toBe("http://127.0.0.1:8188/history/job");
    return Response.json({ job: entry });
  });
  const history = { connectionId: a.defaultConnectionId, promptId: "job" };
  const updated = await call("capture", { ...history, name: "new" });
  expect(updated).toMatchObject({
    appId: a.appId,
    history,
    editorConnectionId: a.defaultConnectionId,
    defaultConnectionId: b.defaultConnectionId,
    name: "new",
  });
  expect(await call("library", {})).toEqual([updated, b]);
  await call("removeConnection", { connectionId: b.defaultConnectionId });
  await call("removeConnection", { connectionId: a.defaultConnectionId });
  expect(await call("connections", {})).toEqual([]);
  expect(await call("library", {})).toEqual([updated, b]);
  await expect(call("run", { appId: a.appId, values: [] })).rejects.toThrow(
    /重新选择/
  );
});

it("preserves named fields when refreshing a favorite from the same job", async () => {
  const [{ connectionId }] = await call("connections", {});
  const args = { connectionId, promptId: "job", name: "旧名" };
  vi.stubGlobal("fetch", async (url: string) =>
    Response.json(url.endsWith("/history/job") ? { job: entry } : saveNode)
  );
  const { appId } = await call("capture", args);
  const spec = {
    workflow: "命名测试",
    summary: "设置前缀",
    inputs: { 前缀: { node: "1", widget: "filename_prefix", required: true } },
    outputs: ["1"],
  };
  await call("configureWorkflow", { appId, spec });
  const saved = await call("capture", { ...args, name: "新名" });
  expect(saved).toMatchObject({
    appId,
    agent: spec,
    inputs: [{ kind: "text", initial: "photo" }],
  });
});

it("pins an override before submission and recovers the accepted job after an edit, deletion and restart", async () => {
  const [local] = await call("connections", {});
  const other = await call("saveConnection", { kind: "local", port: 8190 });
  const { appId } = await call("importFile", {
    name: "sample",
    content: JSON.stringify(graph),
    connectionId: local.connectionId,
  });
  const urls: string[] = [];
  const original = "http://127.0.0.1:8190";
  let unavailable = true;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    urls.push(url);
    if (url.endsWith("/object_info/SaveImage")) return Response.json(saveNode);
    if (url.endsWith("/prompt")) {
      expect(JSON.parse(String(init.body))).toEqual({ prompt: graph });
      await call("saveConnection", {
        connectionId: other.connectionId,
        kind: "local",
        port: 8191,
      });
      return Response.json({ prompt_id: "job" });
    }
    if (unavailable) return new Response(null, { status: 403 });
    if (url.endsWith("/history/job")) return Response.json({ job: entry });
    return new Response("image", { headers: { "content-type": "image/png" } });
  });
  reportProgress.mockClear();
  await expect(
    call("run", { appId, connectionId: other.connectionId, values: [] })
  ).rejects.toThrow(/授权/);
  expect((await call("library", {}))[0].defaultConnectionId).toBe(
    local.connectionId
  );
  expect(urls).toEqual([
    original + "/object_info/SaveImage",
    original + "/prompt",
    original + "/history/job",
  ]);
  await call("removeConnection", { connectionId: other.connectionId });
  await call("remove", { appId });
  await service.dispose?.();
  service = start();
  const [run] = await call("runs", { appId });
  expect(run).toMatchObject({ appId, promptId: "job", target: other });
  expect(reportProgress).toHaveBeenNthCalledWith(
    1,
    expect.any(String),
    undefined,
    { runId: run.runId }
  );
  expect(reportProgress).toHaveBeenLastCalledWith(
    expect.any(String),
    undefined,
    { runId: run.runId, promptId: "job" }
  );
  unavailable = false;
  urls.length = 0;
  expect(await call("refetch", { runId: run.runId })).toEqual(["output-asset"]);
  expect(urls.map((url) => url.split("?")[0])).toEqual([
    original + "/history/job",
    original + "/view",
  ]);
  expect(new URL(urls[1]).searchParams.get("filename")).toBe("result.png");
  expect(assets).toHaveBeenCalledWith(
    expect.objectContaining({
      args: expect.objectContaining({
        options: expect.objectContaining({
          origin: {
            type: "generated",
            source: "sample",
            sourceModule: "comfyui",
          },
        }),
      }),
    })
  );
});

async function importImageApp(connectionId: string) {
  const imageGraph = {
    ...graph,
    "2": { class_type: "LoadImage", inputs: { image: "file.png" } },
  };
  const workflow = {
    extra: { linearData: { inputs: [["2", "image"]], outputs: ["1"] } },
  };
  vi.stubGlobal("fetch", async () =>
    Response.json({ LoadImage: { input: { required: { image: ["STRING"] } } } })
  );
  return call("importFile", {
    connectionId,
    name: "image",
    content: JSON.stringify({ prompt: imageGraph, workflow }),
  });
}

it("uploads the selected image and runs against the saved local default", async () => {
  const [local] = await call("connections", {});
  const { appId } = await importImageApp(local.connectionId);
  const { connectionId } = await call("saveConnection", {
    kind: "local",
    port: 8192,
  });
  await call("setDefault", { appId, connectionId });
  const request = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.error()
  );
  request
    .mockResolvedValueOnce(Response.json(saveNode))
    .mockResolvedValueOnce(Response.json(loadNode))
    .mockResolvedValueOnce(
      Response.json({ subfolder: "aiohub", name: "sample.png" })
    )
    .mockResolvedValueOnce(Response.json({ prompt_id: "job" }))
    .mockResolvedValueOnce(Response.json({ job: entry }))
    .mockResolvedValueOnce(
      new Response("image", { headers: { "content-type": "image/png" } })
    );
  vi.stubGlobal("fetch", request);
  expect(await call("run", { appId, values: ["input-asset"] })).toEqual([
    "output-asset",
  ]);
  expect(request.mock.calls.map(([url]) => url.split("?")[0])).toEqual(
    [
      "/object_info/SaveImage",
      "/object_info/LoadImage",
      "/upload/image",
      "/prompt",
      "/history/job",
      "/view",
    ].map((path) => "http://127.0.0.1:8192" + path)
  );
  expect(
    JSON.parse(String(request.mock.calls[3][1].body)).prompt["2"].inputs.image
  ).toBe("aiohub/sample.png");
});

const remote = {
  kind: "remote" as const,
  name: "GPU",
  apiBaseUrl: "https://example.test/proxy/a/",
  editorUrl: "https://editor.test/ui/",
};

const canvas = {
  nodes: [{ id: 1, type: "SaveImage", pos: [50, 90] }],
  links: [],
};
const appCanvas = {
  ...canvas,
  extra: { linearData: { inputs: [[1, "filename_prefix"]], outputs: [1] } },
};
const appPublication = JSON.stringify({
  workflow: appCanvas,
  output: {
    1: { ...graph[1], _meta: { title: "成品" } },
    2: { class_type: "PreviewImage", inputs: {} },
  },
});

it("previews the selected APP bindings locally and only reads definitions from the confirmed API", async () => {
  const target = await call("saveConnection", remote);
  const draft = {
    connectionId: target.connectionId,
    editorUrl: remote.editorUrl,
    content: appPublication,
  };
  const file = path.join(root, "comfyui/apps.json");
  const previous = await fs.readFile(file, "utf8");
  const request = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json(saveNode)
  );
  vi.stubGlobal("fetch", request);
  const preview = await call("previewPublish", draft);
  expect(preview).toEqual({
    connectionName: remote.name,
    apiBaseUrl: target.apiBaseUrl,
    inputs: ["成品 · filename_prefix"],
    outputs: ["成品 · SaveImage"],
  });
  expect(request).not.toHaveBeenCalled();
  expect(await fs.readFile(file, "utf8")).toBe(previous);
  const args = {
    ...draft,
    name: "图片",
    confirmedApiBaseUrl: preview.apiBaseUrl,
  };
  const publish = service.methods.find((m) => m.metadata.name === "publish")!;
  expect(await publish.summarizeRequest?.(args)).toBeNull();
  const app = await call("publish", args);
  expect(request).toHaveBeenCalledExactlyOnceWith(
    `${preview.apiBaseUrl}/object_info/SaveImage`,
    expect.objectContaining({ method: "GET", body: undefined })
  );
  expect(app).toMatchObject({
    hasWorkflow: true,
    inputs: [{ kind: "text", initial: "photo" }],
    defaultConnectionId: target.connectionId,
    editorConnectionId: target.connectionId,
  });
  expect(app).not.toHaveProperty("workflow");
  expect(app).not.toHaveProperty("graph");
  await service.dispose?.();
  service = start();
  expect(await call("library", {})).toEqual([app]);
  expect(JSON.parse(await call("workflow", { appId: app.appId }))).toEqual(
    appCanvas
  );
  expect(await call("runs", {})).toEqual([]);
});

it("links only an identical graph, preserving the favorite and its settings without reading definitions", async () => {
  const [local] = await call("connections", {});
  const { connectionId, apiBaseUrl } = await call("saveConnection", remote);
  vi.stubGlobal("fetch", async () => Response.json({ job: entry }));
  const favorite = await call("capture", {
    connectionId: local.connectionId,
    promptId: "job",
    name: "原应用",
  });
  const previous = await call("setDefault", {
    appId: favorite.appId,
    connectionId,
  });
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  // A different key order is immaterial. The new canvas exposes a control
  // that was not public on the saved favorite; linking must keep its old form.
  const args = {
    connectionId,
    editorUrl: remote.editorUrl,
    content: JSON.stringify({
      workflow: appCanvas,
      output: { 1: { inputs: graph[1].inputs, class_type: "SaveImage" } },
    }),
    name: "新名字",
    confirmedApiBaseUrl: apiBaseUrl,
    linkAppId: previous.appId,
  };
  expect((await call("previewPublish", args)).linkableApps).toEqual([
    { appId: previous.appId, name: previous.name },
  ]);
  const updated = await call("publish", args);
  expect(updated).toEqual({ ...previous, hasWorkflow: true });
  expect(await call("library", {})).toEqual([updated]);
  expect((await call("previewPublish", args)).linkableApps).toBeUndefined();
  await expect(call("publish", args)).rejects.toThrow(/已有画布/);
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(Response.json({ job: entry }));
  const refreshed = await call("capture", {
    connectionId: local.connectionId,
    promptId: "job",
    name: "重新收藏",
  });
  expect(refreshed).toEqual({ ...updated, name: "重新收藏" });
  expect(JSON.parse(await call("workflow", { appId: previous.appId }))).toEqual(
    appCanvas
  );
});

it("rejects linking if another favorite capture changed a saved parameter since preview", async () => {
  const [local] = await call("connections", {});
  const favorite = {
    connectionId: local.connectionId,
    promptId: "job",
    name: "原应用",
  };
  const changed = structuredClone(entry);
  changed.prompt[2] = {
    1: { ...graph[1], inputs: { filename_prefix: "changed" } },
  };
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ job: entry }))
    .mockResolvedValueOnce(Response.json({ job: changed }));
  vi.stubGlobal("fetch", request);
  const { appId } = await call("capture", favorite);
  const draft = {
    connectionId: local.connectionId,
    editorUrl: local.editorUrl!,
    content: JSON.stringify({ workflow: canvas, output: graph }),
  };
  expect((await call("previewPublish", draft)).linkableApps?.[0].appId).toBe(
    appId
  );
  const replacement = await call("capture", favorite);
  expect((await call("previewPublish", draft)).linkableApps).toBeUndefined();
  await expect(
    call("publish", {
      ...draft,
      name: "新名字",
      linkAppId: appId,
      confirmedApiBaseUrl: local.apiBaseUrl,
    })
  ).rejects.toThrow(/执行图/);
  expect(await call("library", {})).toEqual([replacement]);
  expect(request).toHaveBeenCalledTimes(2);
});

it("rejects stale editors and changed API addresses before fetching and again before saving", async () => {
  const { connectionId, apiBaseUrl } = await call("saveConnection", remote);
  const args = {
    connectionId,
    editorUrl: remote.editorUrl,
    content: appPublication,
    name: "图片",
    confirmedApiBaseUrl: apiBaseUrl,
  };
  const edit = {
    ...remote,
    connectionId,
    editorUrl: "https://editor.test/other/",
  };
  const request = vi.fn(async () => {
    await call("saveConnection", edit);
    return Response.json(saveNode);
  });
  vi.stubGlobal("fetch", request);
  await call("saveConnection", edit);
  await expect(call("previewPublish", args)).rejects.toThrow(/编辑器/);
  await expect(call("publish", args)).rejects.toThrow(/编辑器/);
  await call("saveConnection", {
    ...remote,
    connectionId,
    apiBaseUrl: "https://other.test/",
  });
  await expect(call("publish", args)).rejects.toThrow(/确认/);
  expect(request).not.toHaveBeenCalled();
  await call("saveConnection", { ...remote, connectionId });
  await expect(call("publish", args)).rejects.toThrow(/地址已变更/);
  expect(await call("library", {})).toEqual([]);
});

it("requires both bridge graphs even locally, limits UTF-8 bytes and keeps ordinary workflows runnable", async () => {
  const [local] = await call("connections", {});
  const args = {
    connectionId: local.connectionId,
    editorUrl: local.editorUrl!,
    name: "普通工作流",
    confirmedApiBaseUrl: local.apiBaseUrl,
    content: JSON.stringify({ workflow: canvas, output: graph }),
  };
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  for (const value of [
    { workflow: canvas, prompt: graph },
    {
      workflow: canvas,
      output: { 1: { class_type: "SaveImage", inputs: [] } },
    },
    { output: graph },
    { workflow: { nodes: [] }, output: graph },
  ]) {
    const invalid = { ...args, content: JSON.stringify(value) };
    await expect(call("previewPublish", invalid)).rejects.toThrow(
      /画布|执行图/
    );
    await expect(call("publish", invalid)).rejects.toThrow(/画布|执行图/);
  }
  await expect(
    call("previewPublish", {
      ...args,
      content: JSON.stringify({
        workflow: { ...canvas, note: "图".repeat(1400000) },
        output: graph,
      }),
    })
  ).rejects.toThrow(/4 MiB/);
  await expect(
    call("publish", { ...args, confirmedApiBaseUrl: "" })
  ).rejects.toThrow(/确认/);
  expect(await call("previewPublish", args)).toMatchObject({
    inputs: [],
    outputs: ["SaveImage"],
  });
  const { appId } = await call("publish", args);
  expect(request).not.toHaveBeenCalled();
  request
    .mockResolvedValueOnce(Response.json({ prompt_id: "job" }))
    .mockResolvedValueOnce(Response.json({ job: entry }))
    .mockResolvedValueOnce(
      new Response("image", { headers: { "content-type": "image/png" } })
    );
  await call("run", { appId, values: [] });
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ prompt: graph });
});

it("collects only image outputs of the submitting editor, once per target and job, across restart", async () => {
  const { connectionId, apiBaseUrl } = await call("saveConnection", remote);
  const receipt = {
    connectionId,
    sourceApiBaseUrl: apiBaseUrl,
    editorUrl: remote.editorUrl,
    created: 123456,
    clientId: "this-page",
    promptId: "job",
  };
  let owner = "another-page";
  const request = vi.fn(async (url: string) => {
    if (url.endsWith("/history/job"))
      return Response.json({
        job: {
          ...entry,
          prompt: [1, "job", graph, { client_id: owner }],
          outputs: {
            1: {
              images: [
                { type: "output", filename: "result.png", subfolder: "x" },
              ],
            },
            2: { images: [{ type: "input", filename: "private.png" }] },
            3: { images: [{ type: "temp", filename: "preview.png" }] },
          },
        },
      });
    return new Response("picture", {
      headers: { "Content-Type": "image/png" },
    });
  });
  vi.stubGlobal("fetch", request);
  await expect(call("previewEditorOutputs", receipt)).rejects.toThrow(
    /当前编辑器/
  );
  owner = receipt.clientId;
  expect(await call("previewEditorOutputs", receipt)).toEqual({
    connectionName: "GPU",
    files: ["x/result.png", "preview.png"],
    collected: false,
  });
  owner = "another-page";
  await expect(call("collectEditorOutputs", receipt)).rejects.toThrow(
    /当前编辑器/
  );
  expect(
    request.mock.calls.every(([url]) => url === apiBaseUrl + "/history/job")
  ).toBe(true);
  expect(assets).not.toHaveBeenCalled();
  owner = receipt.clientId;
  const results = await Promise.allSettled([
    call("collectEditorOutputs", receipt),
    call("collectEditorOutputs", receipt),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(assets).toHaveBeenCalledTimes(2);
  expect(assets).toHaveBeenCalledWith(
    expect.objectContaining({
      args: expect.objectContaining({
        originalName: "preview.png",
        options: expect.objectContaining({
          origin: {
            type: "generated",
            sourceModule: "comfyui",
            source: "ComfyUI 编辑器 · GPU",
          },
        }),
      }),
    })
  );
  await service.dispose?.();
  service = start();
  request.mockClear();
  expect((await call("previewEditorOutputs", receipt)).collected).toBe(true);
  await expect(call("collectEditorOutputs", receipt)).rejects.toThrow(/已记录/);
  const moved = await call("saveConnection", {
    ...remote,
    connectionId,
    apiBaseUrl: "https://gpu.test/b",
  });
  await expect(call("collectEditorOutputs", receipt)).rejects.toThrow(/地址/);
  expect(request).not.toHaveBeenCalled();
  await call("collectEditorOutputs", {
    ...receipt,
    sourceApiBaseUrl: moved.apiBaseUrl,
  });
  const history = await call("runs", {});
  expect(history.map((r) => r.target.apiBaseUrl).sort()).toEqual(
    [apiBaseUrl, moved.apiBaseUrl].sort()
  );
  expect(history[0]).toMatchObject({ editorAssetIds: ["output-asset"] });
});

it("uploads one editor asset to the reviewed API only while both connection addresses still match", async () => {
  const { connectionId, apiBaseUrl } = await call("saveConnection", remote);
  const request = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ subfolder: "aiohub", name: "studio.png" })
  );
  vi.stubGlobal("fetch", request);
  const input = {
    connectionId,
    editorUrl: remote.editorUrl,
    confirmedApiBaseUrl: apiBaseUrl,
    assetId: "chosen",
  };
  for (const change of [
    { apiBaseUrl: "https://new.test/api" },
    { editorUrl: "https://new.test/editor" },
  ]) {
    await call("saveConnection", { ...remote, connectionId, ...change });
    await expect(call("uploadEditorImage", input)).rejects.toThrow(/地址/);
  }
  expect(readImage).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  await call("saveConnection", { ...remote, connectionId });
  expect(await call("uploadEditorImage", input)).toBe("aiohub/studio.png");
  expect(readImage).toHaveBeenCalledWith("chosen", expect.any(AbortSignal));
  expect(request).toHaveBeenCalledExactlyOnceWith(
    `${apiBaseUrl}/upload/image`,
    expect.objectContaining({ method: "POST", body: expect.any(FormData) })
  );
  expect(await call("runs", {})).toEqual([]);
});

it("requires approval of the exact destination before any remote input or workflow transfer", async () => {
  const [local] = await call("connections", {});
  const { appId } = await importImageApp(local.connectionId);
  const target = await call("saveConnection", remote);
  const { connectionId } = target;
  await call("setDefault", { appId, connectionId });
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const args = { appId, values: ["test-image"] };
  await expect(call("run", args)).rejects.toThrow(/确认/);
  await call("saveConnection", {
    ...remote,
    connectionId,
    apiBaseUrl: "https://new.test/api",
  });
  await expect(
    call("run", { ...args, confirmedApiBaseUrl: target.apiBaseUrl })
  ).rejects.toThrow(/确认/);
  expect(readImage).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  await expect(
    call("saveConnection", {
      ...remote,
      apiBaseUrl: "https://user:pass@example.test",
    })
  ).rejects.toThrow(/认证/);
});

it("keeps API authentication bound to the submitted service across edits, restart, and explicit removal", async () => {
  const secret = "fixture-only";
  const connection = await call("saveConnection", {
    ...remote,
    auth: { mode: "bearer", value: secret },
  });
  const { connectionId, apiBaseUrl } = connection;
  const { appId } = await call("importFile", {
    name: "sample",
    connectionId,
    content: JSON.stringify(graph),
  });
  const request = vi.fn(async (url: string, _init: RequestInit) => {
    if (url === remote.editorUrl)
      return new Response("login", {
        headers: { "Content-Type": "text/html" },
      });
    if (url.endsWith("/system_stats"))
      return Response.json({ system: {}, devices: [] });
    if (url.endsWith("/object_info/SaveImage")) return Response.json(saveNode);
    if (url.endsWith("/prompt")) return Response.json({ prompt_id: "job" });
    if (url.endsWith("/history/job")) return Response.json({ job: entry });
    return new Response("image", { headers: { "content-type": "image/png" } });
  });
  vi.stubGlobal("fetch", request);
  expect(await call("testConnection", { connectionId })).toMatchObject({
    api: { ok: true },
    editor: { ok: true },
  });
  expect(
    await call("run", { appId, confirmedApiBaseUrl: apiBaseUrl, values: [] })
  ).toEqual(["output-asset"]);
  const [run] = await call("runs", { appId });
  expect(
    JSON.stringify([
      connection,
      run,
      await call("connections", {}),
      await call("library", {}),
    ])
  ).not.toContain(secret);
  for (const file of ["apps.json", "runs.json"])
    expect(
      await fs.readFile(path.join(root, "comfyui", file), "utf8")
    ).not.toContain(secret);
  const changed = await call("saveConnection", {
    ...remote,
    connectionId,
    apiBaseUrl: "https://new.test/api",
    auth: null,
  });
  await call("testConnection", { connectionId });
  await service.dispose?.();
  service = start();
  expect(await call("refetch", { runId: run.runId })).toEqual(["output-asset"]);
  for (const [url, init] of request.mock.calls) {
    const auth = new Headers(init.headers).get("authorization");
    expect(auth).toBe(
      url.startsWith(apiBaseUrl + "/") ? `Bearer ${secret}` : null
    );
  }
  expect(
    request.mock.calls.some(([url]) => url.startsWith(changed.apiBaseUrl))
  ).toBe(true);
  expect(request.mock.lastCall?.[0]).toContain(apiBaseUrl + "/view");
  await call("removeConnection", { connectionId });
  request.mockClear();
  reportProgress.mockClear();
  await expect(call("refetch", { runId: run.runId })).rejects.toThrow(/认证/);
  expect(reportProgress).toHaveBeenCalledWith(expect.any(String), undefined, {
    runId: run.runId,
    promptId: run.promptId,
  });
  expect(request).not.toHaveBeenCalled();
});
