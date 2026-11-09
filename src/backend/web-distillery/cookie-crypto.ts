// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { RepositoryOwnerScope } from "../../shared/runtime/repository-owner";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  runCapturedProcess,
  ProcessExecutionError,
  type CapturedProcess,
} from "../../background-runtime/host/process-runner";
import { ToolRuntimeError } from "../tools/types";
import {
  cookieCryptoRequest,
  COOKIE_CRYPTO_OUTPUT_BYTES,
  type CookieCryptoRequest,
} from "../../shared/web-distillery/cookie-crypto";
export interface CookieCryptoPort {
  withRepositoryRestore?<T>(action: () => Promise<T>): Promise<T>;
  encrypt(
    values: string[],
    signal?: AbortSignal,
    existingKey?: boolean
  ): Promise<string[]>;
  decrypt(values: string[], signal?: AbortSignal): Promise<string[]>;
  shutdown(): Promise<void>;
}
const failure = (
  suffix = "FAILED",
  message = "Cookie 加密服务暂时不可用，原文件已保留，请检查系统凭证服务后重试"
) => new ToolRuntimeError("DISTILLERY_CRYPTO_" + suffix, message);
/** One active provider process, eight accepted batches. The deadline includes waiting and cleanup precedes settlement. */
export class DistilleryCookieCrypto implements CookieCryptoPort {
  private lifetime = new AbortController();
  private decrypting = new Map<string, Promise<string[]>>();
  private active = new Set<Promise<unknown>>();
  private archive = new RepositoryOwnerScope(
    () => this.active.size > 0,
    "REPOSITORY_DISTILLERY_ACTIVE",
    "请等待网页请求及身份处理完成，再导入配置"
  );
  withRepositoryRestore<T>(action: () => Promise<T>) {
    return this.archive.restore(action);
  }
  private running = false;
  private waiting: Array<{
    ready(): void;
    abort(): void;
    signal: AbortSignal;
  }> = [];
  private closing?: Promise<void>;
  constructor(
    private runtimeDirectory = path.dirname(
      process.argv[1] ?? process.execPath
    ),
    private run: CapturedProcess = runCapturedProcess,
    private nativeRuntimeRoot = runtimeDirectory
  ) {}
  encrypt(
    values: string[],
    signal = new AbortController().signal,
    existingKey = false
  ) {
    return this.transform(
      {
        action: "encrypt",
        values,
        ...(existingKey ? { existingKey: true } : {}),
      },
      signal
    );
  }
  async decrypt(values: string[], signal?: AbortSignal): Promise<string[]> {
    this.archive.assertAvailable();
    // Repository reads can fan out across windows after one invalidation. Share only in-flight
    // unscoped batches; individually cancellable callers retain their own process ownership.
    if (signal) return this.transform({ action: "decrypt", values }, signal);
    let request: CookieCryptoRequest;
    try {
      request = cookieCryptoRequest({ action: "decrypt", values });
    } catch {
      return Promise.reject(
        failure("INVALID", "Cookie 身份数据过大或格式无效，请整理后重试")
      );
    }
    const key = createHash("sha256")
      .update(JSON.stringify(request.values))
      .digest("hex");
    let pending = this.decrypting.get(key);
    if (!pending) {
      pending = this.transform(request, new AbortController().signal).finally(
        () => this.decrypting.delete(key)
      );
      this.decrypting.set(key, pending);
    }
    return pending.then((result) => result.slice());
  }
  private async transform(
    value: CookieCryptoRequest,
    signal: AbortSignal
  ): Promise<string[]> {
    this.archive.assertAvailable();
    let request: CookieCryptoRequest;
    try {
      request = cookieCryptoRequest(value);
    } catch {
      return Promise.reject(
        failure("INVALID", "Cookie 身份数据过大或格式无效，请整理后重试")
      );
    }
    if (signal.aborted) return Promise.reject(signal.reason);
    if (this.lifetime.signal.aborted)
      return Promise.reject(failure("CLOSED", "Cookie 加密服务已关闭"));
    if (this.active.size >= 8)
      return Promise.reject(failure("BUSY", "Cookie 保存操作较多，请稍后重试"));
    const timeout = new AbortController();
    const timer = setTimeout(
      () =>
        timeout.abort(
          failure(
            "TIMEOUT",
            "Cookie 加密服务响应超时，原文件已保留，请检查系统凭证服务后重试"
          )
        ),
      30000
    );
    const combined = AbortSignal.any([
      signal,
      timeout.signal,
      this.lifetime.signal,
    ]);
    const input = JSON.stringify(request);
    const pending = this.execute(request, input, combined).finally(() => {
      clearTimeout(timer);
      this.active.delete(pending);
    });
    this.active.add(pending);
    return pending;
  }
  private acquire(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (!this.running) {
      this.running = true;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const item = {
        signal,
        ready: resolve,
        abort: () => {
          this.waiting = this.waiting.filter((entry) => entry !== item);
          reject(signal.reason);
        },
      };
      this.waiting.push(item);
      signal.addEventListener("abort", item.abort, { once: true });
    });
  }
  private release() {
    const next = this.waiting.shift();
    if (!next) {
      this.running = false;
      return;
    }
    next.signal.removeEventListener("abort", next.abort);
    next.ready();
  }
  private async execute(
    request: CookieCryptoRequest,
    input: string,
    signal: AbortSignal
  ): Promise<string[]> {
    await this.acquire(signal);
    try {
      return await this.executeProvider(request, input, signal);
    } finally {
      this.release();
    }
  }
  private async executeProvider(
    request: CookieCryptoRequest,
    input: string,
    signal: AbortSignal
  ): Promise<string[]> {
    signal.throwIfAborted();
    const env: Record<string, string> = {};
    // OS keychains require user/session discovery; app credentials and proxy settings stay outside this leaf.
    for (const [key, value] of Object.entries(process.env))
      if (
        value !== undefined &&
        /^(systemroot|windir|temp|tmp|tmpdir|lang|lc_all|path|home|user|logname|xdg_runtime_dir|dbus_session_bus_address)$/i.test(
          key
        )
      )
        env[key] = value;
    let output;
    try {
      output = await this.run(
        process.execPath,
        [
          path.join(
            this.runtimeDirectory,
            "distillery-cookie-crypto-worker.cjs"
          ),
          path.join(
            this.nativeRuntimeRoot,
            "native-runtime/knowledge-addon.node"
          ),
        ],
        {
          input,
          signal,
          timeoutMs: 30000,
          maxOutputBytes: COOKIE_CRYPTO_OUTPUT_BYTES + 1024 ** 2,
          inheritEnv: false,
          env,
          ownedProcessTree: true,
        }
      );
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (
        error instanceof ProcessExecutionError &&
        error.code === "PROCESS_OUTPUT_LIMIT"
      )
        throw failure("LIMIT", "Cookie 加密结果过大，请整理身份数据后重试");
      throw failure();
    }
    signal.throwIfAborted();
    if (Buffer.byteLength(output.stdout) > COOKIE_CRYPTO_OUTPUT_BYTES)
      throw failure("LIMIT", "Cookie 加密结果过大，请整理身份数据后重试");
    let frame;
    try {
      frame = JSON.parse(output.stdout);
    } catch {
      throw failure();
    }
    if (
      output.exitCode !== 0 ||
      frame?.ok !== true ||
      !Array.isArray(frame.values) ||
      frame.values.length !== request.values.length ||
      frame.values.some((value: unknown) => typeof value !== "string") ||
      (request.action === "encrypt" &&
        frame.values.some(
          (value: string) => !/^enc:[A-Za-z0-9+/]+={0,2}$/.test(value)
        ))
    )
      throw failure();
    return frame.values;
  }
  shutdown(): Promise<void> {
    return (this.closing ??= (async () => {
      this.lifetime.abort(failure("CLOSED", "Cookie 加密服务已关闭"));
      await Promise.allSettled(this.active);
    })());
  }
}
