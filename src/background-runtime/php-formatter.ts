// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { runCapturedProcess } from "./host/process-runner";

export class PhpFormatter {
  private readonly lifetime = new AbortController();
  private active = 0;

  constructor(private readonly runtimeRoot: string) {}

  async format(payload: unknown): Promise<string> {
    const { code, options } = (payload ?? {}) as {
      code?: unknown;
      options?: unknown;
    };
    if (typeof code !== "string") throw new Error("请提供要格式化的 PHP 代码");
    if (!code.trim()) return "";
    if (Buffer.byteLength(code) > 4 * 1024 * 1024)
      throw new Error("代码超过 4 MiB，请分段格式化");
    if (this.active >= 4) throw new Error("格式化任务较多，请稍后重试");

    this.lifetime.signal.throwIfAborted();
    this.active++;
    try {
      const result = await runCapturedProcess(
        process.execPath,
        [
          "--no-env-file",
          path.join(this.runtimeRoot, "php-formatter-worker.mjs"),
        ],
        {
          cwd: this.runtimeRoot,
          signal: this.lifetime.signal,
          timeoutMs: 15_000,
          maxOutputBytes: 32 * 1024 * 1024,
          inheritEnv: false,
          // This helper runs a single in-memory formatter and starts no child processes.
          input: JSON.stringify({ code, options }),
        }
      );
      if (result.exitCode !== 0)
        throw new Error("PHP 格式化服务未能完成任务，请重试");
      const response: { formatted?: unknown; error?: unknown } = JSON.parse(
        result.stdout
      );
      if (typeof response.error === "string") throw new Error(response.error);
      if (typeof response.formatted !== "string")
        throw new Error("PHP 格式化结果无效");
      return response.formatted;
    } catch (error) {
      if (error instanceof SyntaxError) throw new Error("PHP 格式化结果无效");
      throw error;
    } finally {
      this.active--;
    }
  }

  stop(): void {
    this.lifetime.abort(new Error("PHP 格式化服务正在退出"));
  }
}
