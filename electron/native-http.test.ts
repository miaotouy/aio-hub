// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { nativeHttpFetch } from "./llm-http";
import { HttpRequests } from "./http";
import { verifyResponseIntegrity } from "../src/background-runtime/host/network/integrity";
let target: Server, proxy: Server, origin: string, proxyUrl: string;
const seen: { url?: string; auth?: string }[] = [];
beforeAll(async () => {
  target = createServer((req, res) => {
    res.end("direct:" + (req.headers["x-aio-test"] ?? "ok"));
  });
  proxy = createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers["proxy-authorization"] });
    res.end("proxied");
  });
  target.listen(0, "127.0.0.1");
  proxy.listen(0, "127.0.0.1");
  await Promise.all([once(target, "listening"), once(proxy, "listening")]);
  origin = "http://127.0.0.1:" + (target.address() as { port: number }).port;
  proxyUrl = "http://127.0.0.1:" + (proxy.address() as { port: number }).port;
});
afterAll(async () => {
  target.closeAllConnections();
  proxy.closeAllConnections();
  await Promise.all([
    new Promise<void>((resolve) => target.close(() => resolve())),
    new Promise<void>((resolve) => proxy.close(() => resolve())),
  ]);
});
describe("ordinary native HTTP options", () => {
  it("keeps certificate bypass local to one request and hostname bypass separate from certificate trust", async () => {
    const tls = createSecureServer(testTls, (_req, res) => res.end("tls-ok"));
    tls.listen(0, "127.0.0.1");
    await once(tls, "listening");
    const url = "https://127.0.0.1:" + (tls.address() as { port: number }).port;
    const direct = async () => "DIRECT";
    try {
      await expect(nativeHttpFetch(url, {}, {}, direct)).rejects.toThrow();
      await expect(
        nativeHttpFetch(
          url,
          {},
          { danger: { acceptInvalidHostnames: true } },
          direct
        )
      ).rejects.toThrow();
      expect(
        await (
          await nativeHttpFetch(
            url,
            {},
            { danger: { acceptInvalidCerts: true } },
            direct
          )
        ).text()
      ).toBe("tls-ok");
      await expect(nativeHttpFetch(url, {}, {}, direct)).rejects.toThrow();
    } finally {
      tls.closeAllConnections();
      await new Promise<void>((resolve) => tls.close(() => resolve()));
    }
  });

  it("applies explicit proxy and authentication to loopback requests without changing system policy", async () => {
    const resolve = vi.fn(async () => "DIRECT");
    const response = await nativeHttpFetch(
      origin + "/resource",
      {},
      {
        proxy: {
          all: {
            url: proxyUrl,
            basicAuth: { username: "user", password: "pass" },
          },
        },
      },
      resolve
    );
    expect(await response.text()).toBe("proxied");
    expect(seen.at(-1)).toEqual({
      url: origin + "/resource",
      auth: "Basic dXNlcjpwYXNz",
    });
    expect(resolve).not.toHaveBeenCalled();
  });
  it("honors noProxy domains/IP subnets and retains ordinary request headers", async () => {
    for (const noProxy of ["127.0.0.1", "127.0.0.0/8"]) {
      const response = await nativeHttpFetch(
        origin,
        { headers: { "x-aio-test": "preserved" } },
        { proxy: { http: { url: proxyUrl, noProxy } } },
        async () => "DIRECT"
      );
      expect(await response.text()).toBe("direct:preserved");
    }
  });
  it("validates the strongest digest, supports alternatives and rejects mismatches before exposing a response", async () => {
    const digest = (algorithm: string, text: string) =>
      algorithm + "-" + createHash(algorithm).update(text).digest("base64");
    const good = digest("sha512", "bytes");
    expect(
      await (
        await verifyResponseIntegrity(
          new Response("bytes"),
          digest("sha256", "wrong") + " " + good
        )
      ).text()
    ).toBe("bytes");
    await expect(
      verifyResponseIntegrity(
        new Response("bytes"),
        digest("sha256", "bytes") + " " + digest("sha512", "wrong")
      )
    ).rejects.toBeInstanceOf(TypeError);
    expect(
      await (
        await verifyResponseIntegrity(
          new Response("bytes"),
          digest("sha512", "wrong") + " " + good
        )
      ).text()
    ).toBe("bytes");
  });
  it("cancels an integrity download with its owner", async () => {
    let release!: () => void;
    const service = new HttpRequests(
      async (_url, init) =>
        new Response(
          new ReadableStream({
            start(controller) {
              release = () =>
                controller.enqueue(new TextEncoder().encode("late"));
              init.signal?.addEventListener("abort", () =>
                controller.error(init.signal!.reason)
              );
            },
          })
        )
    );
    const request = service.start(1, "integrity", {
      url: origin,
      method: "GET",
      headers: [],
      redirect: "follow",
      credentials: "omit",
      integrity: "sha256-YWJj",
    });
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    service.disposeOwner(1);
    await expect(request).rejects.toMatchObject({ code: "ABORT_ERR" });
  });
});

// Generated self-signed fixture for localhost, valid 2020–2100; used only by this test server.
const testTls = {
  cert: "-----BEGIN CERTIFICATE-----\nMIICxDCCAaygAwIBAgIIH/XCZJvGesowDQYJKoZIhvcNAQELBQAwFDESMBAGA1UE\nAxMJbG9jYWxob3N0MCAXDTIwMDEwMTAwMDAwMFoYDzIxMDAwMTAxMDAwMDAwWjAU\nMRIwEAYDVQQDEwlsb2NhbGhvc3QwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEK\nAoIBAQDyT8ON+LBEaICMvQSV8hlTSUXceDclK5gp4mxfIDvmUpzXBXb4qBUJRJOk\nDMjEKcog6HUjDysAHaFHsw8DIwO6d9QceoVoA8qExZ1O0G3lXdDq4sQP1vW8Dp/8\nuVr0xaFc2ieMX7y0qwx2njrKi5CvW4BT4L819YxBo5OK9ZhXdXjaRJDPJuiO/hNR\nO0s0m/tyl7kyQSl1dEeB1YcFfRbV7m3M6hIPFzzznBgT5xrhuq1n/ENSAwV/4FRa\ntbJQ5AWI1unkXtF6RGHer5UYo/+rlY913YbisQCQyUyYN7/zsBOsNK4u64F2SxFu\noSRl76ad1JkztgVi9rGDo35pqQS1AgMBAAGjGDAWMBQGA1UdEQQNMAuCCWxvY2Fs\naG9zdDANBgkqhkiG9w0BAQsFAAOCAQEAhDAxmefmfcWLbJ0sxIW/HXZrmA2gQfqa\nYZAuivxYz6N8QYiajUjhWrX/C8K5v4+Pt27PQXbsZwWymVLjY1PQjTJN/tK8SlN+\nThOZ9FtcaKHQsqcOnE1/4HJQQXd995uV6v0JYZS/0W0VzuXb9B0bv7Ljt6Q7lEkY\ng7PYzajOjbSH4FaeojRTFV1Gs9XPfh28OIcXhzd0pos7RJuMWrXfmzx73DcnTE3K\nFzJRyKiGpwDsLF+A/2OFkrWFp8WYXxfGhTBUoEZkJPPjA5JC28lyZmWJX86MS0Cj\nYUXtKqHvsE5AlTreMfiZerOR66LAZIUHIH4FqN8H8klBtDMYMM2AJw==\n-----END CERTIFICATE-----",
  key: "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDyT8ON+LBEaICM\nvQSV8hlTSUXceDclK5gp4mxfIDvmUpzXBXb4qBUJRJOkDMjEKcog6HUjDysAHaFH\nsw8DIwO6d9QceoVoA8qExZ1O0G3lXdDq4sQP1vW8Dp/8uVr0xaFc2ieMX7y0qwx2\nnjrKi5CvW4BT4L819YxBo5OK9ZhXdXjaRJDPJuiO/hNRO0s0m/tyl7kyQSl1dEeB\n1YcFfRbV7m3M6hIPFzzznBgT5xrhuq1n/ENSAwV/4FRatbJQ5AWI1unkXtF6RGHe\nr5UYo/+rlY913YbisQCQyUyYN7/zsBOsNK4u64F2SxFuoSRl76ad1JkztgVi9rGD\no35pqQS1AgMBAAECggEBAIoIQBje4uKFOT1y62rTd/PG2MInxRoqhErPzfY+cYDZ\n7LhcR5KMhTc7VnNsSO3d9GPcp+Wp3U/6kQY8DUA3MQeG/VCfxuEiz7nkrKDaANBZ\nKgqz1QZE6MUQ+7hGinbHIg23xDGl0+SDT90+c7Uv3eLW1/pwG9yMHTLDEOhm0Tp3\n9+vLJOJdXrK+MVQhl+W4D/rOw9FltuedvFG+86T/OSJMh+I+Xm6+oU7uQAgji3VH\n/aeAZe3pOF31cT1ckcGOwXNeVKS8ZTqfWkpD2emPvloHtsEfPi1vgcixkJ9/JS8R\nheNk6tfCWDESE0yEyGQaEj8f+IvfKPfE2ffRV2a3Wl0CgYEA9ME6q5sJRhpXA3bq\n4WQzwA2a3/j+bdwQRu6Zl63pXML6VkNLMos+VN0h9vxTxn16Eb9oCSbIJyUkciCx\nt1BRImXvyMxwgdt4A2gyH9e6Ukc2vGJmDZ/IprmZRmscsxwQ6xMI5sgRn3mp/L5S\nt2/7hJFRNXKh8QvZijR2AWpsFusCgYEA/XHMQFNSNxd2xCIhUV90oALZYPfACg6a\ncSkHI33SElfe5SOAWpnfSI7Wdjb6QI/QKD3VInKbBnYDYCPTsrZ1JcKUybKtWlvK\n5vOF+vWYe1RE7SQywy8pObaURjcXYj2MmK/O13Mok40hFqxXoq5OcKNQvN1aSp2U\nanURh6qbqt8CgYBA9bAOr71MX91MTBmW7LNXe8TpQPq2SbwAN3+IZF4VgqJSltW0\neoR2naJQHTRW8CKf5z9DfomM6iy8JbVFRAnkqU10693IeWlm7havoOAQylnasfsI\nDqqApa3qpK8fUomi+pBYQC19OBtHu3PUv+Hvk2oMV3pnsY9xQO84/PfnNQKBgESx\nal3o93itKGiio4stpyuTeh25KNjQ+nU/XIr3GFAWdvh+NdTYrdc5t9EUt6F2GUI+\n+By9GV2X8PRG4aMnpvrUEYXVovzBsm4EhUTu+iQ7Q+9Oh1+10aOt4+RgHDtpWUkt\nJY/py46qitRdY+dY/TO0YDbAfC+LJGXyUw0FZenbAoGAbkBHcIsc2TYaxCUt7QYr\ns0P2UjcjV/A8G2MrGDhJHVHadi0gUlP6Lbhm8nDR0zD0pIy/Y6TAVfQAytTO7NME\nAEkfQw8vmm9opMsBF2za1k2iMM43mcbPqUNSHE6y0ARpx/isbF9kQp7r4J2pvYhC\nRK5ZPux5qA1Rt3yiohnWUv4=\n-----END PRIVATE KEY-----",
};

it("applies a persisted proxy policy while preserving ordinary HTTP headers", async () => {
  const resolve = vi.fn(async () => "PROXY " + new URL(proxyUrl).host);
  const response = await nativeHttpFetch(
    origin,
    { headers: { "x-aio-test": "preserved" } },
    {},
    resolve,
    { mode: "none" }
  );
  expect(await response.text()).toBe("direct:preserved");
  expect(resolve).not.toHaveBeenCalled();
  const proxied = await nativeHttpFetch(origin, {}, {}, resolve, {
    mode: "custom",
    customUrl: proxyUrl,
  });
  expect(await proxied.text()).toBe("proxied");
});
