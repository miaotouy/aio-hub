// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import http, { type Server, type RequestListener } from "node:http";
import { once } from "node:events";
import { gzipSync } from "node:zlib";
import { LlmInspector } from "./llm-inspector";
import { nativeHttpFetch } from "./llm-http";
import type {
  RequestRecord,
  ResponseRecord,
} from "../src/tools/llm-inspector/types/records";
import type { StreamUpdate } from "../src/tools/llm-inspector/types/stream";
const servers: Server[] = [],
  inspectors: LlmInspector[] = [];
async function serve(listener: RequestListener) {
  const server = http.createServer(listener);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    server,
    port: (server.address() as { port: number }).port,
    url: "http://127.0.0.1:" + (server.address() as { port: number }).port,
  };
}
async function freePort() {
  const t = await serve((_req, res) => res.end());
  await new Promise<void>((resolve) => t.server.close(() => resolve()));
  return t.port;
}
function setup() {
  const events: {
    owner: number;
    event: string;
    payload: RequestRecord | ResponseRecord | StreamUpdate;
  }[] = [];
  const resolveProxy = vi.fn(async () => "DIRECT");
  const host = new LlmInspector({
    emit: (owner, event, payload) =>
      events.push({
        owner,
        event,
        payload: payload as RequestRecord | ResponseRecord | StreamUpdate,
      }),
    fetch: (url, init) => nativeHttpFetch(url, init, {}, resolveProxy),
  });
  inspectors.push(host);
  const run = (
    command: string,
    args: Record<string, unknown> = {},
    owner = 1
  ) => host.run(owner, command, args);
  return { host, events, resolveProxy, run };
}
async function waitFor(check: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("expected proxy lifecycle event");
}
afterEach(async () => {
  await Promise.all(inspectors.splice(0).map((host) => host.shutdown()));
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        })
    )
  );
});
it("forwards JSON, overrides headers, decompresses upstream bytes and records the exact request and response", async () => {
  let upstream: {
    url?: string;
    authorization?: string;
    body?: string;
    marker?: string;
    hop?: string;
  } = {};
  const target = await serve(async (req, res) => {
    const chunks = [];
    for await (const bytes of req) chunks.push(bytes);
    upstream = {
      url: req.url,
      authorization: req.headers.authorization,
      body: Buffer.concat(chunks).toString(),
      marker: req.headers["x-aio-marker"] as string,
      hop: req.headers["x-hop"] as string,
    };
    const bytes = gzipSync(Buffer.from('{"result":"中文"}'));
    res.writeHead(201, {
      "content-type": "application/json",
      "content-encoding": "gzip",
      "content-length": bytes.length,
      "set-cookie": ["a=1; Path=/", "b=2; Path=/"],
    });
    res.end(bytes);
  });
  const t = setup(),
    port = await freePort();
  await t.run("start_llm_inspector", {
    config: {
      port,
      target_url: target.url + "/base/",
      header_override_rules: [
        {
          id: "one",
          enabled: true,
          key: "Authorization",
          value: "fixture-overridden",
        },
        { id: "off", enabled: false, key: "x-aio-marker", value: "wrong" },
      ],
    },
  });
  const response = await nativeHttpFetch(
    "http://127.0.0.1:" + port + "/v1/chat?x=1",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "fixture-original",
        "x-aio-marker": "keep",
        connection: "x-hop",
        "x-hop": "strip",
      },
      body: new TextEncoder().encode('{"prompt":"你好"}'),
    },
    {},
    async () => "DIRECT"
  );
  expect(response.status).toBe(201);
  expect(await response.text()).toBe('{"result":"中文"}');
  expect(response.headers.get("content-encoding")).toBeNull();
  expect(response.headers.getSetCookie()).toHaveLength(2);
  expect(upstream).toEqual({
    url: "/base/v1/chat?x=1",
    authorization: "fixture-overridden",
    body: '{"prompt":"你好"}',
    marker: "keep",
    hop: undefined,
  });
  const req = t.events.find((e) => e.event === "inspector-request")!
    .payload as RequestRecord;
  expect(req).toMatchObject({
    method: "POST",
    url: target.url + "/base/v1/chat?x=1",
    body: '{"prompt":"你好"}',
    request_size: Buffer.byteLength('{"prompt":"你好"}'),
  });
  expect(req.headers.authorization).toBe("fixture-original");
  expect(
    t.events.find((e) => e.event === "inspector-response")?.payload
  ).toMatchObject({
    id: req.id,
    status: 201,
    body: '{"result":"中文"}',
    response_size: Buffer.byteLength('{"result":"中文"}'),
  });
  const options = await fetch("http://127.0.0.1:" + port, {
    method: "OPTIONS",
  });
  expect(options.status).toBe(204);
  expect(options.headers.get("access-control-allow-origin")).toBe("*");
});
it("delivers SSE before completion and decodes split UTF-8 without corrupting forwarded bytes", async () => {
  const bytes = Buffer.from('data: {"text":"中文"}\n\ndata: [DONE]\n\n');
  let finish: (() => void) | undefined;
  const target = await serve((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    const split = bytes.indexOf(Buffer.from("中")) + 1;
    res.write(bytes.subarray(0, split));
    setTimeout(() => {
      res.write(bytes.subarray(split));
      finish = () => res.end();
    }, 15);
  });
  const t = setup(),
    port = await freePort();
  await t.run("start_llm_inspector", {
    config: { port, target_url: target.url, header_override_rules: [] },
  });
  const response = await fetch("http://127.0.0.1:" + port + "/stream");
  const output = response.arrayBuffer();
  await waitFor(
    () =>
      Boolean(finish) &&
      t.events.some(
        (e) =>
          e.event === "inspector-stream-update" &&
          (e.payload as StreamUpdate).chunk.includes("中文")
      )
  );
  expect(t.events.some((e) => e.event === "inspector-response")).toBe(false);
  finish!();
  expect(Buffer.from(await output)).toEqual(bytes);
  await waitFor(() =>
    t.events.some(
      (e) =>
        e.event === "inspector-stream-update" &&
        (e.payload as StreamUpdate).is_complete
    )
  );
  const stream = t.events
    .filter((e) => e.event === "inspector-stream-update")
    .map((e) => e.payload as StreamUpdate);
  expect(stream.map((e) => e.chunk).join("")).toBe(bytes.toString());
  expect(stream.at(-1)?.is_complete).toBe(true);
  expect(
    t.events.find((e) => e.event === "inspector-response")?.payload
  ).toMatchObject({ body: bytes.toString(), response_size: bytes.length });
});
it("reports bind failure accurately, recovers on another port and updates only future upstream requests", async () => {
  const target = await serve((_req, res) => res.end("one")),
    second = await serve((_req, res) => res.end("two"));
  const t = setup();
  await expect(
    t.run("start_llm_inspector", {
      config: {
        port: target.port,
        target_url: second.url,
        header_override_rules: [],
      },
    })
  ).rejects.toThrow("端口已被占用");
  expect(await t.run("get_inspector_status")).toEqual({
    is_running: false,
    port: 0,
    target_url: "",
  });
  const port = await freePort();
  await t.run("start_llm_inspector", {
    config: { port, target_url: target.url, header_override_rules: [] },
  });
  await expect(
    t.run("start_llm_inspector", {
      config: { port, target_url: target.url, header_override_rules: [] },
    })
  ).rejects.toThrow("已在运行");
  expect(await (await fetch("http://127.0.0.1:" + port)).text()).toBe("one");
  await t.run("update_inspector_target", { targetUrl: second.url });
  expect(await (await fetch("http://127.0.0.1:" + port)).text()).toBe("two");
  expect(await t.run("get_inspector_status")).toEqual({
    is_running: true,
    port,
    target_url: second.url,
  });
  await t.run("stop_llm_inspector");
  expect(await t.run("get_inspector_status")).toMatchObject({
    is_running: false,
  });
  await t.run("start_llm_inspector", {
    config: { port, target_url: target.url, header_override_rules: [] },
  });
});
it("stops active streams, releases the listener and revokes closed-page capture while allowing reattachment", async () => {
  let upstreamClosed = false;
  const target = await serve((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: open\n\n");
    res.once("close", () => {
      upstreamClosed = true;
    });
  });
  const t = setup(),
    port = await freePort();
  await t.run("start_llm_inspector", {
    config: { port, target_url: target.url, header_override_rules: [] },
  });
  t.host.disposeOwner(1);
  await t.run("get_inspector_status", {}, 2);
  const response = await fetch("http://127.0.0.1:" + port);
  const finished = response.text().catch(() => "closed");
  await waitFor(() =>
    t.events.some((e) => e.event === "inspector-stream-update")
  );
  expect(t.events.every((e) => e.owner === 2)).toBe(true);
  await t.run("stop_llm_inspector", {}, 2);
  await finished;
  await waitFor(() => upstreamClosed);
  const socket = http.createServer();
  servers.push(socket);
  socket.listen(port, "0.0.0.0");
  await once(socket, "listening");
});
it("returns 502 and a matching response record when the upstream is unavailable", async () => {
  const t = setup(),
    port = await freePort(),
    missing = await freePort();
  await t.run("start_llm_inspector", {
    config: {
      port,
      target_url: "http://127.0.0.1:" + missing,
      header_override_rules: [],
    },
  });
  const response = await fetch("http://127.0.0.1:" + port);
  expect(response.status).toBe(502);
  expect(await response.text()).toContain("代理请求失败");
  const request = t.events.find((e) => e.event === "inspector-request")!
    .payload as RequestRecord;
  expect(
    t.events.find((e) => e.event === "inspector-response")?.payload
  ).toMatchObject({
    id: request.id,
    status: 502,
    body: expect.stringContaining("代理请求失败"),
  });
});
