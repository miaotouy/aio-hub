// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { BackgroundHostClient } from "./client";
export interface BrowserCaptureRequest {
  id: string;
  url: string;
  script: string;
  resultKey: string;
  timeoutMs: number;
}
export interface BrowserCaptureResult {
  html: string;
  title: string;
  url: string;
}
export type BrowserCapturePort = (
  request: BrowserCaptureRequest,
  signal: AbortSignal
) => Promise<BrowserCaptureResult>;
export function browserCaptureId(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
  )
    throw Error("网页浏览会话无效");
  return value;
}
export function browserCaptureRequest(value: unknown): BrowserCaptureRequest {
  const v = value as BrowserCaptureRequest;
  browserCaptureId(v?.id);
  if (
    typeof v.url !== "string" ||
    v.url.length > 16384 ||
    typeof v.script !== "string" ||
    Buffer.byteLength(v.script) > 256 * 1024 ||
    typeof v.resultKey !== "string" ||
    !/^__aioCapture_[a-f0-9]{32}$/.test(v.resultKey) ||
    !Number.isSafeInteger(v.timeoutMs) ||
    v.timeoutMs < 1 ||
    v.timeoutMs > 120000
  )
    throw Error("网页浏览参数无效");
  const url = new URL(v.url);
  const target = new URL(url.searchParams.get("url") ?? "");
  if (
    url.protocol !== "http:" ||
    !/^[a-f0-9]{32}\.localhost$/.test(url.hostname) ||
    !url.port ||
    url.username ||
    url.password ||
    url.pathname !== "/proxy" ||
    !["http:", "https:"].includes(target.protocol) ||
    target.username ||
    target.password
  )
    throw Error("网页浏览地址无效");
  return {
    id: v.id,
    url: url.href,
    script: v.script,
    resultKey: v.resultKey,
    timeoutMs: v.timeoutMs,
  };
}
export function browserCaptureResult(value: unknown): BrowserCaptureResult {
  const v = value as BrowserCaptureResult;
  if (
    !v ||
    typeof v.html !== "string" ||
    Buffer.byteLength(v.html) > 8 * 1024 ** 2 ||
    typeof v.title !== "string" ||
    v.title.length > 8192 ||
    typeof v.url !== "string" ||
    v.url.length > 8192
  )
    throw Error("网页浏览结果无效或过大");
  const url = new URL(v.url);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw Error("网页浏览来源无效");
  return { html: v.html, title: v.title, url: url.href };
}
/** Cancellation waits for the original native capture and its physical page teardown. */
export function createBrowserCapturePort(
  host: BackgroundHostClient
): BrowserCapturePort {
  return async (input, signal) => {
    signal.throwIfAborted();
    const request = browserCaptureRequest(input);
    let cancelling: Promise<unknown> | undefined;
    const cancel = () => {
      cancelling ??= host
        .call("context.browser.cancel", { id: request.id }, undefined, {
          waitForCompletion: true,
        })
        .catch(() => {});
    };
    const pending = host.call("context.browser.capture", request, undefined, {
      waitForCompletion: true,
    });
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    try {
      const result = await pending;
      signal.throwIfAborted();
      return browserCaptureResult(result);
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      const code = (error as { code?: string } | null)?.code;
      if (code && Object.prototype.hasOwnProperty.call(browserMessages, code))
        throw new BrowserCaptureError(code as keyof typeof browserMessages);
      throw error;
    } finally {
      signal.removeEventListener("abort", cancel);
      await cancelling;
    }
  };
}

/** Keep every document in its native session's proxy, including script-driven navigation. */
export function browserNavigationUrl(
  value: string,
  proxyOrigin: string
): string | null {
  try {
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return null;
    if (url.origin === proxyOrigin) {
      if (url.pathname === "/proxy-resource" && url.searchParams.has("url"))
        url.pathname = "/proxy";
      return url.href;
    }
    return proxyOrigin + "/proxy?url=" + encodeURIComponent(url.href);
  } catch {
    return null;
  }
}
const browserMessages = {
  BROWSER_INVALID_REQUEST: "网页浏览参数无效，请检查地址和配方",
  BROWSER_UNAVAILABLE: "当前宿主的受管浏览器尚未连接",
  BROWSER_BUSY: "网页浏览任务较多，请稍后重试",
  BROWSER_CANCELLED: "网页浏览已取消",
  BROWSER_TIMEOUT: "网页浏览超时，请调整等待条件后重试",
  BROWSER_PROCESS_EXITED: "网页浏览进程已退出，请重试",
  BROWSER_LOAD_FAILED: "网页加载失败，请检查网络与地址",
  BROWSER_ACTION_FAILED: "网页动作或等待条件执行失败，请检查配方",
  BROWSER_RESULT_INVALID: "网页浏览结果无效或过大",
  BROWSER_CLEANUP_FAILED: "网页浏览资源释放失败，请重启应用",
  BROWSER_FAILED: "网页浏览失败，请检查地址或稍后重试",
} as const;
export class BrowserCaptureError extends Error {
  constructor(readonly code: keyof typeof browserMessages) {
    super(browserMessages[code]);
  }
}
