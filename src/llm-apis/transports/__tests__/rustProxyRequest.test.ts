// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from "vitest";
import { buildRustProxyRequest } from "../rustProxyRequest";
const capability = { port: 43210, token: "fixture-capability" };
describe("Rust network capability request contract", () => {
  it("uses the authorized loopback endpoint and preserves native file/body routing", () => {
    const body = JSON.stringify({
      image: { kind: "local-file-ref", path: "C:/fixture/image.png" },
    });
    const expanded = buildRustProxyRequest(
      "https://provider.invalid/v1",
      {
        body,
        hasLocalFile: true,
        headers: {
          "X-Proxy-Token": "untrusted",
          "X-AIO-Target-URL": "https://other.invalid",
          "X-AIO-Body-Kind": "untrusted",
        },
      },
      capability,
      { mode: "none" }
    );
    expect(expanded.url).toBe("http://127.0.0.1:43210/proxy/json-expand");
    const headers = new Headers(expanded.init.headers);
    expect(headers.get("x-proxy-token")).toBe("fixture-capability");
    expect(headers.get("x-aio-target-url")).toBe("https://provider.invalid/v1");
    expect(headers.get("x-aio-json-expand")).toBe("true");
    expect(expanded.init.body).toBe(body);
    for (const kind of ["file-ref", "multipart-manifest"] as const) {
      const request = buildRustProxyRequest(
        "https://provider.invalid/v1",
        { body, proxyBodyKind: kind, headers: { "X-AIO-JSON-Expand": "true" } },
        capability,
        { mode: "none" }
      );
      expect(request.url).toBe("http://127.0.0.1:43210/proxy/raw");
      const headers = new Headers(request.init.headers);
      expect(headers.get("x-aio-body-kind")).toBe(kind);
      expect(headers.has("x-aio-json-expand")).toBe(false);
      expect(request.init.body).toBe(body);
    }
  });
  it("rejects unusable capabilities and non-HTTP upstream targets before network access", () => {
    expect(() =>
      buildRustProxyRequest(
        "https://provider.invalid",
        {},
        { port: 0, token: "fixture" },
        { mode: "none" }
      )
    ).toThrow(TypeError);
    expect(() =>
      buildRustProxyRequest("file:///C:/fixture/private.txt", {}, capability, {
        mode: "none",
      })
    ).toThrow(TypeError);
  });
});
