// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { defaultVcpConfig } from "../../shared/vcp/settings";
import { VcpAdminPanel } from "./admin-panel";
import { BackgroundRuntimeServices } from "../../background-runtime/services";
import { BACKGROUND_RUNTIME_PROTOCOL_VERSION } from "../../background-runtime/protocol";

let root: string;
let panel: VcpAdminPanel;
let server: http.Server | undefined;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "aio-vcp-admin-"));
  panel = new VcpAdminPanel();
});
afterEach(async () => {
  panel.shutdown();
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
  await fs.rm(root, { recursive: true, force: true });
});
async function fixture(status = 200, separate = false) {
  const requests: { path: string; authorization?: string }[] = [];
  server = http.createServer((req, res) => {
    requests.push({ path: req.url!, authorization: req.headers.authorization });
    if (status === 302)
      res.setHeader("Location", "http://example.invalid/login");
    res
      .writeHead(status, {
        "Set-Cookie": `admin_auth=${encodeURIComponent(req.headers.authorization ?? "")}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400`,
      })
      .end("{}");
  });
  await new Promise<void>((resolve) =>
    server!.listen(0, "127.0.0.1", () => resolve())
  );
  const port = (server.address() as { port: number }).port;
  await fs.writeFile(
    path.join(root, "config.env"),
    `PORT=${port - Number(separate)}\nAdminUsername=fixture-user\nAdminPassword="fixture:密 码#test"\n`
  );
  if (separate)
    await fs.writeFile(path.join(root, "adminServer.js"), "// fixture");
  return {
    requests,
    target: `http://127.0.0.1:${port}/AdminPanel/`,
    config: { ...defaultVcpConfig(), vcpPath: root, adminPanelAutoLogin: true },
  };
}

it("opens remote URLs without local login and converts the WS default", async () => {
  expect(
    await panel.open({
      ...defaultVcpConfig(),
      wsUrl: "wss://vcp.example:6505/vcpinfo/VCP_Key=secret",
    })
  ).toEqual({ url: "https://vcp.example:6505/AdminPanel/" });
  expect(
    await panel.open({
      ...defaultVcpConfig(),
      adminPanelUrl: "https://vcp.example/custom/panel/",
    })
  ).toEqual({ url: "https://vcp.example/custom/panel/" });
  await expect(
    panel.open({ ...defaultVcpConfig(), adminPanelUrl: "file:///tmp/panel" })
  ).rejects.toThrow("HTTP");
});

it.each([false, true])(
  "verifies local login and hands the VCP cookie to the browser once (separate panel: %s)",
  async (separate) => {
    const { config, target, requests } = await fixture(200, separate);
    expect(await panel.open({ ...config, adminPanelAutoLogin: false })).toEqual(
      { url: target }
    );
    expect(requests).toHaveLength(0);
    const opened = await panel.open(config);
    const authorization =
      "Basic " +
      Buffer.from("fixture-user:fixture:密 码#test").toString("base64");
    expect(requests).toEqual([
      { path: "/admin_api/verify-login", authorization },
    ]);
    const wrong = new URL("/wrong", opened.url);
    const rejected = await fetch(wrong);
    expect(rejected.status).toBe(404);
    expect(rejected.headers.get("set-cookie")).toBeNull();
    const handoff = await fetch(opened.url, { redirect: "manual" });
    expect(handoff.status).toBe(302);
    expect(handoff.headers.get("location")).toBe(target);
    expect(handoff.headers.get("set-cookie")).toBe(
      `admin_auth=${encodeURIComponent(authorization)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400`
    );
    await handoff.body?.cancel();
    await expect(fetch(opened.url)).rejects.toThrow();
  }
);

it("keeps local credentials on the configured loopback port and never follows login redirects", async () => {
  const { config, requests } = await fixture(302);
  for (const adminPanelUrl of [
    "http://example.invalid/AdminPanel/",
    "http://127.0.0.1:1/AdminPanel/",
    "https://localhost/AdminPanel/",
  ])
    await expect(panel.open({ ...config, adminPanelUrl })).rejects.toThrow(
      "本机管理面板"
    );
  expect(requests).toHaveLength(0);
  await expect(panel.open(config)).rejects.toThrow("自动登录失败");
  expect(requests).toHaveLength(1);
});

it("replaces pending handoffs and closes them when the owner stops", async () => {
  const { config } = await fixture();
  const first = await panel.open(config);
  const second = await panel.open(config);
  await expect(fetch(first.url)).rejects.toThrow();
  panel.shutdown();
  await expect(fetch(second.url)).rejects.toThrow();
});

it("opens the saved panel URL through the Worker dispatch and validates the direct RPC payload", async () => {
  const runtime = new BackgroundRuntimeServices(root);
  try {
    const settings = await runtime.backend!.vcpSettings.read("connection");
    const url = "https://vcp.example/custom/panel/?theme=dark#/dashboard";
    await runtime.backend!.vcpSettings.save({
      scope: "connection",
      operationId: crypto.randomUUID(),
      expectedRevision: settings.revision,
      config: { ...settings.config, adminPanelUrl: url },
    });
    const request = {
      protocolVersion: BACKGROUND_RUNTIME_PROTOCOL_VERSION,
      id: "open-panel",
      method: "vcpAdminPanel.open",
      payload: {},
    };
    expect(await runtime.dispatch(request, {})).toMatchObject({
      ok: true,
      result: { url },
    });
    expect(
      await runtime.dispatch(
        { ...request, payload: { url: "http://other.invalid" } },
        {}
      )
    ).toMatchObject({ ok: false, error: { code: "INVALID_ARGUMENTS" } });
  } finally {
    await runtime.shutdown();
  }
});
