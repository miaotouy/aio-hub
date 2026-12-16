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
    reportProgress() {},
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
  await expect(call("refetch", { runId: run.runId })).rejects.toThrow(/认证/);
  expect(request).not.toHaveBeenCalled();
});
