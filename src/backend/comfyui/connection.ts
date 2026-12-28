// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  desktopStartup,
  type ComfyConnection,
  type ComfyConnectionTest,
  type ComfyProbe,
} from "../../shared/runtime/comfyui";
import { dataObject } from "../storage/json-document";
import { fail } from "./app";

export function localConnection(
  port: unknown,
  connectionId: string,
  name?: string
): ComfyConnection {
  if (
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    fail("请填写本机 ComfyUI 端口（1–65535）");
  const apiBaseUrl = `http://127.0.0.1:${port}`;
  return {
    connectionId,
    kind: "local",
    name: name || `本机 ${port}`,
    port,
    apiBaseUrl,
    editorUrl: `${apiBaseUrl}/`,
    adapter: "native",
  };
}

function address(value: unknown, label: string) {
  if (
    typeof value !== "string" ||
    !/^https?:\/\//i.test(value.trim()) ||
    !URL.canParse(value)
  )
    fail(`请填写完整的 ${label}（http 或 https）`);
  const url = new URL(value);
  if (url.username || url.password || /[?#]/.test(url.href))
    fail(`${label} 请只填写服务地址和路径，认证信息请单独配置`);
  return url.href;
}

export function connectionFromInput(
  input: Record<string, unknown>,
  connectionId: string
): ComfyConnection {
  const { kind } = input;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (kind === "local") {
    const local = localConnection(input.port, connectionId, name);
    const seconds = input.desktopStartupSeconds;
    if (seconds !== undefined) {
      if (
        typeof seconds !== "number" ||
        !Number.isInteger(seconds) ||
        seconds < desktopStartup.min ||
        seconds > desktopStartup.max
      )
        fail(
          `启动等待时间请填写 ${desktopStartup.min}–${desktopStartup.max} 秒的整数`
        );
      local.desktopStartupSeconds = seconds;
    }
    return local;
  }
  if (kind !== "lan" && kind !== "remote" && kind !== "cloud")
    fail("请选择连接类型");
  if (!name) fail("请输入连接名称");
  const connection: ComfyConnection = {
    connectionId,
    kind,
    name,
    adapter: "native",
    apiBaseUrl: address(input.apiBaseUrl, "API 基址").replace(/\/+$/, ""),
  };
  if (input.editorUrl)
    connection.editorUrl = address(input.editorUrl, "编辑器网址");
  if (input.authRef !== undefined) fail("请在连接中直接配置 API 认证");
  return connection;
}

export function isComfyStats(stats: unknown) {
  return (
    dataObject(stats) &&
    dataObject(stats.system) &&
    Array.isArray(stats.devices)
  );
}

export function refused(error: unknown) {
  const isRefused = (value: unknown) =>
    dataObject(value) && value.code === "ECONNREFUSED";
  return isRefused(error) || (error instanceof Error && isRefused(error.cause));
}

// The editor is a separate site. Only the API probe receives API credentials.
export async function testConnection(
  connection: ComfyConnection,
  signal: AbortSignal,
  headers: () => Promise<Record<string, string>>
): Promise<ComfyConnectionTest> {
  async function probe(url: string, api: boolean): Promise<ComfyProbe> {
    try {
      const auth = api ? await headers().catch(() => null) : {};
      signal.throwIfAborted();
      if (!auth)
        return { ok: false, message: "无法读取 API 认证，请重新保存凭据" };
      const response = await fetch(url, {
        ...(api && { headers: auth }),
        redirect: "manual",
        credentials: "omit",
        signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        const message = [401, 403].includes(response.status)
          ? "需要授权"
          : `请求失败（HTTP ${response.status}）`;
        return { ok: false, message };
      }
      if (!api) {
        await response.body?.cancel();
        return response.headers.get("content-type")?.includes("text/html")
          ? { ok: true, message: "编辑器入口可访问" }
          : { ok: false, message: "编辑器网址未返回网页" };
      }
      const stats: unknown = await response.json().catch(() => null);
      return isComfyStats(stats)
        ? { ok: true, message: "ComfyUI API 可访问" }
        : {
            ok: false,
            message: "请检查 API 基址，服务未返回 ComfyUI 系统信息",
          };
    } catch {
      signal.throwIfAborted();
      return { ok: false, message: "连接失败，请检查地址和服务状态" };
    }
  }
  const [api, editor] = await Promise.all([
    probe(`${connection.apiBaseUrl}/system_stats`, true),
    connection.editorUrl ? probe(connection.editorUrl, false) : undefined,
  ]);
  return editor ? { api, editor } : { api };
}
