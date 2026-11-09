// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { createRequire } from "node:module";
import { DistilleryError } from "../../shared/web-distillery/errors";
import type { RawFetchPayload } from "../../shared/web-distillery/types";
import type { DistilleryNetwork } from "./network-settings";

export interface DistilleryNativeRuntime {
  run(command: string, configuration: string, network: string): Promise<string>;
  cancel(): void;
  shutdown(): Promise<void>;
}
export interface DistilleryNativeAddon {
  WebDistilleryRuntime: new () => DistilleryNativeRuntime;
}
export interface DistilleryFetchRequest {
  url: string;
  timeout?: number;
  headers?: Record<string, string>;
  cookies?: string;
}
export interface DistilleryNativeSession {
  readonly signal: AbortSignal;
  fetch(request: DistilleryFetchRequest): Promise<RawFetchPayload>;
  startProxy(
    request?: Pick<DistilleryFetchRequest, "url" | "headers">
  ): Promise<string>;
  setCookies(cookies: string | null): Promise<void>;
  setLocalStorage(data: Record<string, string> | null): Promise<void>;
}
const failed = () =>
  new DistilleryError(
    "NATIVE_REQUEST_FAILED",
    "网页请求失败，请检查地址、网络或身份配置后重试",
    undefined,
    true
  );
const closed = () => new DistilleryError("DISTILLERY_CLOSED", "网页服务已关闭");
export function distilleryFetchRequest(
  value: DistilleryFetchRequest
): DistilleryFetchRequest {
  let url: URL;
  try {
    url = new URL(value.url);
  } catch {
    throw new DistilleryError(
      "INVALID_URL",
      "请输入有效的 HTTP 或 HTTPS 网页地址"
    );
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    value.url.length > 8192
  )
    throw new DistilleryError(
      "INVALID_URL",
      "请输入有效的 HTTP 或 HTTPS 网页地址"
    );
  if (
    value.timeout !== undefined &&
    (!Number.isSafeInteger(value.timeout) ||
      value.timeout < 1 ||
      value.timeout > 120000)
  )
    throw new DistilleryError(
      "INVALID_TIMEOUT",
      "网页请求超时需在 1 至 120000 毫秒之间"
    );
  const headers: Record<string, string> = {};
  if (value.headers !== undefined) {
    if (
      !value.headers ||
      typeof value.headers !== "object" ||
      Array.isArray(value.headers) ||
      Object.keys(value.headers).length > 128
    )
      throw new DistilleryError("INVALID_HEADERS", "网页请求头无效");
    for (const [key, val] of Object.entries(value.headers)) {
      if (
        !/^[!#$%&'*+.^_`|~0-9a-z-]{1,256}$/i.test(key) ||
        /^(host|connection|proxy-connection|proxy-authorization|keep-alive|transfer-encoding|upgrade|te|trailer|content-length)$/i.test(
          key
        ) ||
        typeof val !== "string" ||
        val.length > 8192 ||
        /[\r\n\0]/.test(val)
      )
        throw new DistilleryError("INVALID_HEADERS", "网页请求头无效");
      Object.defineProperty(headers, key, {
        value: val,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  if (
    value.cookies !== undefined &&
    (typeof value.cookies !== "string" ||
      value.cookies.length > 1024 ** 2 ||
      /[\r\n\0]/.test(value.cookies))
  )
    throw new DistilleryError(
      "INVALID_COOKIES",
      "网页身份数据无效，请重新保存身份卡片"
    );
  return {
    url: url.href,
    timeout: value.timeout,
    headers,
    cookies: value.cookies,
  };
}

/** Bun owns each native session. Observing windows never participate in its lifetime. */
export class DistilleryNativeOwner {
  private addon?: DistilleryNativeAddon;
  private lifetime = new AbortController();
  private active = new Set<Promise<unknown>>();
  private closing?: Promise<void>;
  constructor(
    private runtimeRoot: string,
    private networkOptions: () => Promise<DistilleryNetwork>,
    private loadAddon = (filename: string): DistilleryNativeAddon =>
      createRequire(import.meta.url)(filename)
  ) {}
  withSession<T>(
    signal: AbortSignal,
    operation: (session: DistilleryNativeSession) => Promise<T>
  ): Promise<T> {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (this.lifetime.signal.aborted) return Promise.reject(closed());
    if (this.active.size >= 8)
      return Promise.reject(
        new DistilleryError(
          "DISTILLERY_BUSY",
          "网页任务较多，请稍后重试",
          undefined,
          true
        )
      );
    const deadline = new AbortController();
    const timer = setTimeout(
      () =>
        deadline.abort(
          new DistilleryError(
            "DISTILLERY_TIMEOUT",
            "网页任务超时，请缩小处理范围后重试",
            undefined,
            true
          )
        ),
      120000
    );
    const combined = AbortSignal.any([
      signal,
      this.lifetime.signal,
      deadline.signal,
    ]);
    const pending = Promise.resolve()
      .then(() => this.execute(combined, operation))
      .finally(() => {
        clearTimeout(timer);
        this.active.delete(pending);
      });
    this.active.add(pending);
    return pending;
  }
  private async execute<T>(
    signal: AbortSignal,
    operation: (session: DistilleryNativeSession) => Promise<T>
  ): Promise<T> {
    signal.throwIfAborted();
    const network = JSON.stringify(await this.networkOptions());
    signal.throwIfAborted();
    let runtime: DistilleryNativeRuntime;
    try {
      const addon = (this.addon ??= this.loadAddon(
        path.join(this.runtimeRoot, "native-runtime/knowledge-addon.node")
      ));
      runtime = new addon.WebDistilleryRuntime();
    } catch {
      throw new DistilleryError(
        "DISTILLERY_RUNTIME_UNAVAILABLE",
        "网页原生运行库不可用，请重新安装当前版本"
      );
    }
    const pending = new Set<Promise<unknown>>();
    let accepting = true;
    let cancellationFailed = false;
    const abort = () => {
      try {
        runtime.cancel();
      } catch {
        cancellationFailed = true;
      }
    };
    signal.addEventListener("abort", abort, { once: true });
    const run = async (
      command: string,
      args: Record<string, unknown> = {}
    ): Promise<unknown> => {
      signal.throwIfAborted();
      if (!accepting) throw closed();
      const configuration = JSON.stringify(args);
      if (Buffer.byteLength(configuration) > 8 * 1024 ** 2)
        throw new DistilleryError(
          "DISTILLERY_INPUT_LIMIT",
          "网页请求参数过大，请减少身份或存储数据"
        );
      const call = Promise.resolve()
        .then(() => runtime.run(command, configuration, network))
        .then((reply) => JSON.parse(reply) as unknown);
      pending.add(call);
      try {
        const result = await call;
        signal.throwIfAborted();
        return result;
      } catch {
        if (signal.aborted) throw signal.reason;
        throw failed();
      } finally {
        pending.delete(call);
      }
    };
    const session: DistilleryNativeSession = {
      signal,
      fetch: async (input) => {
        const request = distilleryFetchRequest(input);
        const value = await run("distillery_quick_fetch", {
          url: request.url,
          options: {
            url: request.url,
            timeout: request.timeout ?? 15000,
            headers: request.headers,
          },
          cookies: request.cookies,
        });
        const result = value as RawFetchPayload;
        if (
          !result ||
          result.url !== request.url ||
          typeof result.html !== "string" ||
          !Number.isSafeInteger(result.statusCode) ||
          result.statusCode < 100 ||
          result.statusCode > 599 ||
          typeof result.isChallengePage !== "boolean" ||
          !Number.isSafeInteger(result.contentLength) ||
          result.contentLength < 0 ||
          !result.responseHeaders ||
          typeof result.responseHeaders !== "object" ||
          Object.values(result.responseHeaders).some(
            (value) => typeof value !== "string"
          )
        )
          throw failed();
        return result;
      },
      startProxy: async (input) => {
        if (input) {
          const request = distilleryFetchRequest(input);
          await run("distillery_configure_proxy_request", {
            url: request.url,
            headers: request.headers,
          });
        }
        await run("distillery_start_proxy");
        const origin = await run("distillery_get_proxy_origin");
        if (
          typeof origin !== "string" ||
          !/^http:\/\/[a-f0-9]{32}\.localhost:\d+$/.test(origin)
        )
          throw failed();
        return origin;
      },
      setCookies: async (cookies) => {
        if (cookies !== null)
          distilleryFetchRequest({ url: "https://example.test", cookies });
        await run("distillery_set_proxy_cookies", { cookies });
      },
      setLocalStorage: async (data) => {
        await run("distillery_set_proxy_local_storage", {
          data: data === null ? null : JSON.stringify(data),
        });
      },
    };
    const result = await Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return operation(session);
      })
      .then(
        (value) => ({ ok: true as const, value }),
        (error) => ({ ok: false as const, error })
      );
    accepting = false;
    abort();
    await Promise.allSettled(pending);
    let cleanupFailed = cancellationFailed;
    try {
      await runtime.shutdown();
    } catch {
      cleanupFailed = true;
    }
    signal.removeEventListener("abort", abort);
    if (cleanupFailed) {
      const error = new DistilleryError(
        "DISTILLERY_CLEANUP_FAILED",
        "网页会话释放失败，请重启应用后重试"
      );
      this.lifetime.abort(error);
      throw error;
    }
    if (!result.ok) throw result.error;
    signal.throwIfAborted();
    return result.value;
  }

  shutdown(): Promise<void> {
    return (this.closing ??= (async () => {
      this.lifetime.abort(closed());
      await Promise.allSettled(this.active);
    })());
  }
}
