// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { parse } from "dotenv";
import type { VcpConfig } from "../../shared/vcp/settings";
import { ToolRuntimeError } from "../tools/types";

const fail = (message: string): never => {
  throw new ToolRuntimeError("VCP_ADMIN_PANEL_FAILED", message);
};
const loopback = (url: URL) =>
  ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

function panelUrl(raw: string) {
  try {
    const url = new URL(raw);
    if (url.protocol === "ws:") url.protocol = "http:";
    if (url.protocol === "wss:") url.protocol = "https:";
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      throw Error();
    return url;
  } catch {
    return fail("请填写有效的 HTTP 或 HTTPS 管理面板地址");
  }
}

/** A short-lived browser handoff. Cookies are host-scoped, so the loopback
 * response can transfer VCP's own login cookie across local ports. */
export class VcpAdminPanel {
  private handoffs = new Set<() => void>();
  private closed = false;

  async open(config: VcpConfig): Promise<{ url: string }> {
    if (this.closed) return fail("应用正在关闭，请稍后重试");
    let env: Record<string, string> | undefined;
    let localUrl: URL | undefined;
    if (config.vcpPath) {
      try {
        env = parse(await fs.readFile(path.join(config.vcpPath, "config.env")));
        const port = Number(env.PORT);
        if (Number.isInteger(port) && port > 0 && port <= 65535) {
          const separate = await fs
            .access(path.join(config.vcpPath, "adminServer.js"))
            .then(
              () => true,
              () => false
            );
          if (port + Number(separate) <= 65535)
            localUrl = new URL(
              `http://127.0.0.1:${port + Number(separate)}/AdminPanel/`
            );
        }
      } catch {
        // Remote/VCPChat configurations can still open an explicitly set URL.
      }
    }
    const target = config.adminPanelUrl.trim()
      ? panelUrl(config.adminPanelUrl.trim())
      : (localUrl ?? panelUrl(config.wsUrl));
    if (!config.adminPanelUrl.trim() && !localUrl) {
      target.pathname = "/AdminPanel/";
      target.search = "";
      target.hash = "";
    }
    if (!config.adminPanelAutoLogin) return { url: target.href };
    if (
      !localUrl ||
      !env ||
      !loopback(target) ||
      target.port !== localUrl.port ||
      target.protocol !== "http:"
    )
      return fail(
        "自动登录需要所选 VCP 本地目录对应的本机管理面板，请检查目录和面板地址"
      );
    if (!env.AdminUsername || !env.AdminPassword)
      return fail(
        "请在 VCP 目录的 config.env 中配置 AdminUsername 和 AdminPassword"
      );
    // Use one fixed host for both the handoff and panel cookie.
    target.hostname = "127.0.0.1";
    const authorization =
      "Basic " +
      Buffer.from(`${env.AdminUsername}:${env.AdminPassword}`, "utf8").toString(
        "base64"
      );
    let response: Response;
    try {
      response = await fetch(new URL("/admin_api/verify-login", target), {
        method: "POST",
        headers: { Authorization: authorization, Accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      return fail("无法连接本机 VCP 管理面板，请确认服务已启动并检查面板地址");
    }
    await response.body?.cancel();
    if (!response.ok)
      return fail(
        response.status === 429
          ? "VCP 登录尝试过于频繁，请稍后再试"
          : "VCP 自动登录失败，请检查本地管理员配置与运行中的服务是否一致"
      );
    const cookie = response.headers
      .getSetCookie()
      .find((value) => value.startsWith("admin_auth="));
    if (
      !cookie ||
      cookie.split(";")[0] !== `admin_auth=${encodeURIComponent(authorization)}`
    )
      return fail("VCP 未返回可用的登录凭据，请关闭自动登录后手动登录");
    if (this.closed) return fail("应用正在关闭，请稍后重试");
    return { url: await this.handoff(target.href, cookie.split(";")[0]) };
  }

  private async handoff(target: string, cookie: string) {
    // Reopening replaces an unused handoff instead of accumulating listeners.
    for (const close of this.handoffs) close();
    const token = "/" + crypto.randomUUID();
    let used = false;
    let timer: ReturnType<typeof setTimeout>;
    const server = http.createServer((req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Referrer-Policy", "no-referrer");
      if (used || req.method !== "GET" || req.url !== token) {
        res.writeHead(404).end();
        return;
      }
      used = true;
      res
        .writeHead(302, {
          Location: target,
          "Set-Cookie": `${cookie}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400`,
        })
        .end();
      close();
    });
    const close = () => {
      clearTimeout(timer);
      server.close();
      this.handoffs.delete(close);
    };
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    if (this.closed) {
      close();
      return fail("应用正在关闭，请稍后重试");
    }
    this.handoffs.add(close);
    timer = setTimeout(close, 60000);
    timer.unref();
    const address = server.address();
    if (!address || typeof address === "string") {
      close();
      return fail("创建本机登录入口失败，请重试");
    }
    return `http://127.0.0.1:${address.port}${token}`;
  }

  shutdown() {
    this.closed = true;
    for (const close of this.handoffs) close();
  }
}
