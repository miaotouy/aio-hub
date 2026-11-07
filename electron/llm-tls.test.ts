// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createServer } from "node:https";
import { createServer as createProxy } from "node:http";
import { connect, type Socket } from "node:net";
import { once } from "node:events";
import { fixtureCert, fixtureKey } from "./fixtures/llm-tls";
import { createNodeLlmTransport } from "./llm-transport";
import { llmHttpFetch } from "./llm-http";
import type { LlmHttpOptions } from "./shared";

const sockets = new Set<Socket>();
let secureProxy: ReturnType<typeof createServer>;
let secureProxyUrl: string;
let upstream: ReturnType<typeof createServer>,
  proxy: ReturnType<typeof createProxy>;
let direct: string, tunneled: string, proxyUrl: string, closedStreams: number;
let tunnels: { authorization?: string; target?: string }[];
const policy: LlmHttpOptions = {
  bodyKind: "raw",
  expandJson: false,
  relaxIdCerts: false,
  proxy: { mode: "none" },
};
const track = (socket: Socket) => {
  sockets.add(socket);
  socket.once("close", () => sockets.delete(socket));
};
beforeEach(async () => {
  closedStreams = 0;
  tunnels = [];
  upstream = createServer(
    { key: fixtureKey, cert: fixtureCert },
    (req, res) => {
      if (req.url === "/stream") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("data: first\n\n");
        res.once("close", () => closedStreams++);
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          authorization: req.headers.authorization,
          custom: req.headers["x-fixture"],
          proxyAuthorization: req.headers["proxy-authorization"],
          capability: req.headers["x-proxy-token"],
        })
      );
    }
  );
  upstream.on("connection", track);
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const port = (upstream.address() as { port: number }).port;
  direct = `https://127.0.0.1:${port}`;
  tunneled = `https://provider.fixture.invalid:${port}`;
  proxy = createProxy();
  proxy.on("connection", track);
  const onConnect = (
    req: import("node:http").IncomingMessage,
    client: import("node:stream").Duplex,
    head: Buffer
  ) => {
    tunnels.push({
      authorization: req.headers["proxy-authorization"],
      target: req.url,
    });
    const remote = connect(port, "127.0.0.1");
    track(remote);
    remote.once("connect", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) remote.write(head);
      client.pipe(remote);
      remote.pipe(client);
    });
    client.on("error", () => remote.destroy());
    remote.on("error", () => client.destroy());
    client.on("close", () => remote.destroy());
    remote.on("close", () => client.destroy());
  };
  proxy.on("connect", onConnect);
  secureProxy = createServer({ key: fixtureKey, cert: fixtureCert });
  secureProxy.on("request", (req, res) =>
    res.end(
      JSON.stringify({ target: req.url, custom: req.headers["x-fixture"] })
    )
  );
  secureProxy.on("connection", track);
  secureProxy.on("connect", onConnect);
  secureProxy.listen(0, "127.0.0.1");
  await once(secureProxy, "listening");
  secureProxyUrl = `https://fixture-user:fixture-password@127.0.0.1:${(secureProxy.address() as { port: number }).port}`;
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  proxyUrl = `http://fixture-user:fixture-password@127.0.0.1:${(proxy.address() as { port: number }).port}`;
});
afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await Promise.all([
    new Promise<void>((resolve) => secureProxy.close(() => resolve())),
    new Promise<void>((resolve) => upstream.close(() => resolve())),
    new Promise<void>((resolve) => proxy.close(() => resolve())),
  ]);
});
const fetchFixture = (url: string, options: LlmHttpOptions) =>
  llmHttpFetch(
    url,
    {
      method: "GET",
      headers: {
        authorization: "Bearer fixture-provider",
        "x-fixture": "fixture-header",
        "x-proxy-token": "private-host-capability",
      },
    },
    options,
    async () => "DIRECT"
  );

it("keeps strict certificate verification request-local around an explicitly relaxed request", async () => {
  await expect(fetchFixture(direct, policy)).rejects.toMatchObject({
    code: "DEPTH_ZERO_SELF_SIGNED_CERT",
  });
  expect(
    await (await fetchFixture(direct, { ...policy, relaxIdCerts: true })).json()
  ).toMatchObject({
    authorization: "Bearer fixture-provider",
    custom: "fixture-header",
  });
  await expect(fetchFixture(direct, policy)).rejects.toMatchObject({
    code: "DEPTH_ZERO_SELF_SIGNED_CERT",
  });
});
it.each(["http", "https"] as const)(
  "applies TLS policy through %s CONNECT and keeps proxy credentials out of provider traffic",
  async (scheme) => {
    const config = {
      ...policy,
      proxy: {
        mode: "custom" as const,
        customUrl: scheme === "https" ? secureProxyUrl : proxyUrl,
      },
    };
    await expect(fetchFixture(tunneled, config)).rejects.toMatchObject({
      code: "DEPTH_ZERO_SELF_SIGNED_CERT",
    });
    const body = await (
      await fetchFixture(tunneled, { ...config, relaxIdCerts: true })
    ).json();
    expect(body).toEqual({
      authorization: "Bearer fixture-provider",
      custom: "fixture-header",
    });
    expect(tunnels).toHaveLength(scheme === "https" ? 1 : 2);
    expect(tunnels[0]).toEqual({
      authorization:
        "Basic " +
        Buffer.from("fixture-user:fixture-password").toString("base64"),
      target: new URL(tunneled).host,
    });
  }
);
it.each(["cancel", "deadline", "dispose"] as const)(
  "closes the tunneled TLS stream on %s",
  async (action) => {
    const transport = createNodeLlmTransport({
      getProxy: () => ({ mode: "custom", customUrl: proxyUrl }),
      resolveProxy: async () => "DIRECT",
    });
    const controller = new AbortController();
    try {
      const response = await transport.send(
        {
          method: "GET",
          url: tunneled + "/stream",
          headers: {},
          streaming: true,
        },
        {
          requestId: "tls-stream",
          signal: controller.signal,
          timeoutMs: action === "deadline" ? 1000 : 5000,
          network: { relaxInvalidCerts: true },
        }
      );
      const iterator = response.body[Symbol.asyncIterator]();
      expect(new TextDecoder().decode((await iterator.next()).value)).toContain(
        "first"
      );
      const next = iterator.next();
      if (action === "cancel")
        controller.abort(
          new DOMException("fixture cancellation", "AbortError")
        );
      if (action === "dispose") transport.dispose();
      await expect(next).rejects.toMatchObject({
        name: action === "deadline" ? "TimeoutError" : "AbortError",
      });
      await vi.waitFor(() => expect(closedStreams).toBe(1));
      expect(tunnels).toHaveLength(1);
    } finally {
      transport.dispose();
    }
  }
);

it("uses the same request-local TLS policy when an HTTPS proxy forwards an HTTP target", async () => {
  const config = {
    ...policy,
    proxy: { mode: "custom" as const, customUrl: secureProxyUrl },
  };
  const target = "http://provider.fixture.invalid/echo";
  await expect(fetchFixture(target, config)).rejects.toMatchObject({
    code: "DEPTH_ZERO_SELF_SIGNED_CERT",
  });
  expect(
    await (await fetchFixture(target, { ...config, relaxIdCerts: true })).json()
  ).toEqual({ target, custom: "fixture-header" });
  await expect(fetchFixture(target, config)).rejects.toMatchObject({
    code: "DEPTH_ZERO_SELF_SIGNED_CERT",
  });
});
