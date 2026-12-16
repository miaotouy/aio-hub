// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import type { ToolCallContext } from "../tools/types";
import { ComfyClient, type ComfyPorts } from "./client";
import { connectionFromInput, localConnection } from "./connection";
import { resolveFile } from "./file";

const signal = new AbortController().signal;
const context: ToolCallContext = {
  signal,
  taskId: "task",
  settings: {},
  reportProgress() {},
  async requestApproval() {
    throw Error("Unexpected approval");
  },
};
const ports = {
  assets: vi.fn<ComfyPorts["assets"]>(async () => ({ id: "result-asset" })),
  readImage: vi.fn<ComfyPorts["readImage"]>(async () => ({
    type: "image" as const,
    mimeType: "image/png",
    b64: "AQ==",
  })),
};
const headers = { Authorization: "Bearer mock-only" };
const base = "https://gpu.example.test/proxy/comfy";
const target = connectionFromInput(
  { kind: "remote", name: "GPU", apiBaseUrl: `${base}/` },
  "gpu"
);
const graph = {
  1: { class_type: "LoadImage", inputs: { image: "original.png" } },
  2: { class_type: "SaveImage", inputs: { images: ["1", 0] } },
};
const workflow = {
  nodes: [{ id: 1, type: "LoadImage" }],
  extra: { linearData: { inputs: [["1", "image"]], outputs: ["2"] } },
};
const entry = {
  prompt: [1, "source", graph, { extra_pnginfo: { workflow } }],
  status: { status_str: "success" },
  outputs: {
    2: {
      images: [{ filename: "a & b.png", subfolder: "out", type: "output" }],
    },
  },
};
const run = {
  runId: "run",
  promptId: "job",
  appName: "photo",
  appId: "app",
  created: 1,
  outputs: ["2"],
  target,
};
const imageInfo = { LoadImage: { input: { required: { image: ["STRING"] } } } };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("uses the authenticated API prefix from history through upload, submission and image recovery", async () => {
  const request = vi.fn(async (url: string, _init: RequestInit) => {
    switch (url.slice(base.length).split("?")[0]) {
      case "/history":
      case "/history/source":
        return Response.json({ source: entry });
      case "/object_info/LoadImage":
        return Response.json(imageInfo);
      case "/object_info/SaveImage":
        return Response.json({
          SaveImage: { input: { required: { images: ["IMAGE"] } } },
        });
      case "/upload/image":
        return Response.json({ name: "new.png", subfolder: "aiohub" });
      case "/prompt":
        return Response.json({ prompt_id: "job" });
      case "/history/job":
        return Response.json({ job: entry });
      case "/view":
        return new Response("img", {
          headers: { "Content-Type": "image/png" },
        });
      default:
        return Response.error();
    }
  });
  vi.stubGlobal("fetch", request);
  const client = new ComfyClient(target, signal, headers);
  const [candidate] = await client.recent();
  expect(candidate).toMatchObject({ id: "source", count: 1 });
  const app = await client.capture(candidate.id, run.appName);
  expect(app).toMatchObject({
    sourceApiBaseUrl: base,
    history: { connectionId: target.connectionId, promptId: candidate.id },
  });
  expect(JSON.stringify(app)).not.toContain(headers.Authorization);
  const promptId = await client.submit(app, ["selected"], ports, context);
  expect(ports.readImage).toHaveBeenCalledWith("selected", signal);
  expect(
    await client.collect({ ...run, promptId }, ports, context, false)
  ).toEqual(["result-asset"]);
  expect(ports.assets).toHaveBeenCalledWith(
    expect.objectContaining({
      args: expect.objectContaining({
        originalName: "a & b.png",
        bytesBase64: "aW1n",
      }),
    })
  );
  for (const [url, init] of request.mock.calls) {
    expect(url.startsWith(`${base}/`)).toBe(true);
    expect(init.redirect).toBe("error");
    const sent = new Headers(init.headers);
    expect(sent.get("Authorization")).toBe(headers.Authorization);
    if (url.endsWith("/upload/image")) {
      expect(sent.has("content-type")).toBe(false);
      expect((init.body as FormData).get("image")).toBeInstanceOf(Blob);
    } else if (url.endsWith("/prompt")) {
      expect(sent.get("content-type")).toBe("application/json");
      expect(JSON.parse(String(init.body)).prompt[1].inputs.image).toBe(
        "aiohub/new.png"
      );
    }
  }
  expect(new URL(request.mock.lastCall![0]).searchParams.get("filename")).toBe(
    "a & b.png"
  );
});

it("accepts compiled cloud imports but never hands a remote canvas to the local editor", async () => {
  vi.stubGlobal("fetch", vi.fn());
  const client = new ComfyClient({ ...target, kind: "cloud" }, signal);
  const capture = vi.fn();
  await expect(
    resolveFile(JSON.stringify(workflow), client.port, capture, signal)
  ).rejects.toThrow(/API/);
  const resolved = await resolveFile(
    JSON.stringify(graph),
    client.port,
    capture,
    signal
  );
  expect(await client.snapshot("photo", resolved)).toMatchObject({
    graph,
    outputs: ["2"],
    sourceApiBaseUrl: base,
  });
  expect(capture).not.toHaveBeenCalled();
});

it("stops at a missing LAN node before reading or sending an image", async () => {
  const request = vi.fn(async (url: string) =>
    Response.json(url.endsWith("/object_info/LoadImage") ? imageInfo : {})
  );
  vi.stubGlobal("fetch", request);
  const client = new ComfyClient({ ...target, kind: "lan" }, signal);
  const resolved = await resolveFile(
    JSON.stringify({ prompt: graph, workflow }),
    client.port,
    undefined,
    signal
  );
  const app = await client.snapshot("photo", resolved);
  await expect(
    client.submit(app, ["selected"], ports, context)
  ).rejects.toThrow(/SaveImage/);
  expect(ports.readImage).not.toHaveBeenCalled();
  expect(
    request.mock.calls.every(([url]) => url.startsWith(`${base}/object_info/`))
  ).toBe(true);
});

it.each([
  [
    "timeout",
    async () => {
      throw new DOMException(headers.Authorization, "TimeoutError");
    },
  ],
  [
    "gateway failure",
    async () => new Response(headers.Authorization, { status: 504 }),
  ],
  ["malformed reply", async () => new Response(headers.Authorization)],
  ["missing task ID", async () => Response.json({})],
] as const)(
  "asks to check the original queue without resubmitting after %s",
  async (_, reply) => {
    const local = localConnection(8188, "local");
    const client = new ComfyClient(local, signal);
    const request = vi.fn(async (_url: string) => reply());
    vi.stubGlobal("fetch", request);
    const resolved = await resolveFile(
      JSON.stringify(graph),
      client.port,
      undefined,
      signal
    );
    const app = await client.snapshot("photo", resolved);
    await expect(client.submit(app, [], ports, context)).rejects.toThrow(
      /先.*原.*队列/
    );
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      `${local.apiBaseUrl}/prompt`,
    ]);
  }
);

it("keeps echoed request details and node exceptions out of errors", async () => {
  const client = new ComfyClient(target, signal, headers);
  const detail = `private prompt ${headers.Authorization}`;
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ error: { details: detail } }, { status: 400 })
      )
      .mockResolvedValueOnce(
        Response.json({
          job: {
            status: {
              status_str: "error",
              messages: [["execution_error", { exception_message: detail }]],
            },
          },
        })
      )
  );
  for (const action of [
    () => client.recent(),
    () => client.collect(run, ports, context, false),
  ]) {
    await expect(action()).rejects.toMatchObject({
      code: "COMFYUI",
      message: expect.not.stringMatching(/private prompt|mock-only/),
    });
  }
});
