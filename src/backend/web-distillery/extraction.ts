// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import {
  runCapturedProcess,
  ProcessExecutionError,
  type CapturedProcess,
} from "../../background-runtime/host/process-runner";
import {
  htmlExtractionRequest,
  HtmlExtractionError,
  HTML_EXTRACTION_INPUT_BYTES,
  HTML_EXTRACTION_OUTPUT_BYTES,
  type HtmlExtractionRequest,
} from "../../shared/web-distillery/extraction";
import { RECIPE_MATCH_READY } from "../../background-runtime/web-distillery/extraction-protocol";
import type { FetchResult } from "../../shared/web-distillery/types";
import {
  recipeMatchRequest,
  type RecipeMatchRequest,
} from "../../shared/web-distillery/recipe-match";

interface Waiting {
  ready(): void;
  abort(): void;
  signal: AbortSignal;
}
/** Owner-independent, bounded parsing pool. Process termination is awaited before a slot is reused. */
export class DistilleryHtmlExtractor {
  private lifetime = new AbortController();
  private running = 0;
  private waiting: Waiting[] = [];
  private active = new Set<Promise<unknown>>();
  private closed?: Promise<void>;
  constructor(
    private runtimeDirectory = path.dirname(
      process.argv[1] ?? process.execPath
    ),
    private run: CapturedProcess = runCapturedProcess
  ) {}
  async extract(
    request: HtmlExtractionRequest,
    signal: AbortSignal
  ): Promise<FetchResult> {
    return this.enqueue(htmlExtractionRequest(request), signal, (value) => {
      const result = value as FetchResult | null;
      if (
        !result ||
        typeof result.content !== "string" ||
        typeof result.title !== "string" ||
        typeof result.url !== "string" ||
        !["markdown", "text", "html", "json"].includes(result.format) ||
        !["fast", "smart"].includes(result.mode) ||
        !Number.isSafeInteger(result.contentLength) ||
        result.contentLength < 0 ||
        typeof result.quality !== "number" ||
        !Number.isFinite(result.quality) ||
        result.quality < 0 ||
        result.quality > 1 ||
        typeof result.fetchedAt !== "string" ||
        !Number.isFinite(Date.parse(result.fetchedAt))
      )
        throw new HtmlExtractionError(
          "EXTRACTION_PROCESS_FAILED",
          "网页正文提取进程未返回有效结果，请重试"
        );
      return result as FetchResult;
    });
  }
  async matchRecipes(
    request: RecipeMatchRequest,
    signal: AbortSignal
  ): Promise<string | null> {
    const accepted = recipeMatchRequest(request);
    return this.enqueue(
      { kind: "recipe-match", ...accepted },
      signal,
      (value) => {
        if (
          value === null ||
          (typeof value === "string" &&
            accepted.recipes.some((r) => r.id === value))
        )
          return value;
        throw new HtmlExtractionError(
          "EXTRACTION_PROCESS_FAILED",
          "配方匹配进程未返回有效结果，请重试"
        );
      },
      30000,
      "站点配方匹配",
      2000
    );
  }
  private enqueue<T>(
    request: unknown,
    signal: AbortSignal,
    decode: (value: unknown) => T,
    timeoutMs = 30000,
    label = "网页正文提取",
    executionTimeoutMs?: number
  ): Promise<T> {
    signal.throwIfAborted();
    if (this.lifetime.signal.aborted)
      throw new HtmlExtractionError("EXTRACTION_CLOSED", "网页提取服务已关闭");
    if (this.active.size >= 32)
      throw new HtmlExtractionError(
        "EXTRACTION_BUSY",
        "网页提取任务较多，请稍后重试"
      );
    const input = JSON.stringify(request);
    if (Buffer.byteLength(input) > HTML_EXTRACTION_INPUT_BYTES)
      throw new HtmlExtractionError(
        "EXTRACTION_INPUT_LIMIT",
        "网页内容过大，请缩小提取范围"
      );
    const timeout = new AbortController();
    const timer = setTimeout(
      () =>
        timeout.abort(
          new HtmlExtractionError(
            "EXTRACTION_TIMEOUT",
            label + "超时，请缩小内容或调整配方规则"
          )
        ),
      timeoutMs
    );
    const combined = AbortSignal.any([
      signal,
      this.lifetime.signal,
      timeout.signal,
    ]);
    const owner = this.execute(
      input,
      combined,
      decode,
      timeoutMs,
      executionTimeoutMs
    ).finally(() => {
      clearTimeout(timer);
      this.active.delete(owner);
    });
    this.active.add(owner);
    return owner;
  }
  private acquire(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (this.running < 2) {
      this.running++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const item: Waiting = {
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
      this.running--;
      return;
    }
    next.signal.removeEventListener("abort", next.abort);
    next.ready();
  }
  private async execute<T>(
    input: string,
    signal: AbortSignal,
    decode: (value: unknown) => T,
    timeoutMs: number,
    executionTimeoutMs?: number
  ): Promise<T> {
    await this.acquire(signal);
    const execution = new AbortController();
    signal = AbortSignal.any([signal, execution.signal]);
    let executionTimer: ReturnType<typeof setTimeout> | undefined;
    let prelude = "";
    const onStdoutChunk =
      executionTimeoutMs === undefined
        ? undefined
        : (chunk: Buffer) => {
            if (prelude.length === RECIPE_MATCH_READY.length || signal.aborted)
              return;
            prelude += chunk
              .subarray(0, RECIPE_MATCH_READY.length - prelude.length)
              .toString("latin1");
            if (!RECIPE_MATCH_READY.startsWith(prelude))
              throw new HtmlExtractionError(
                "EXTRACTION_PROCESS_FAILED",
                "配方匹配进程未返回有效结果，请重试"
              );
            if (prelude === RECIPE_MATCH_READY)
              executionTimer = setTimeout(
                () =>
                  execution.abort(
                    new HtmlExtractionError(
                      "EXTRACTION_TIMEOUT",
                      "站点配方匹配超时，请调整配方规则"
                    )
                  ),
                executionTimeoutMs
              );
          };
    try {
      signal.throwIfAborted();
      const env: Record<string, string> = {};
      // Keep OS process setup; credentials and host proxy settings stay outside the parser.
      for (const [key, value] of Object.entries(process.env))
        if (
          value !== undefined &&
          /^(systemroot|windir|temp|tmp|tmpdir|lang|lc_all)$/i.test(key)
        )
          env[key] = value;
      let output;
      try {
        output = await this.run(
          process.execPath,
          [
            path.join(
              this.runtimeDirectory,
              "distillery-extraction-worker.cjs"
            ),
          ],
          {
            input,
            signal,
            onStdoutChunk,
            timeoutMs,
            maxOutputBytes: HTML_EXTRACTION_OUTPUT_BYTES + 1024 ** 2,
            inheritEnv: false,
            env,
            ownedProcessTree: true,
          }
        );
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        if (error instanceof ProcessExecutionError) {
          const limited = error.code === "PROCESS_OUTPUT_LIMIT";
          throw new HtmlExtractionError(
            limited ? "EXTRACTION_OUTPUT_LIMIT" : "EXTRACTION_PROCESS_FAILED",
            limited
              ? "提取结果过大，请缩小提取范围"
              : "网页正文提取进程执行失败，请重试"
          );
        }
        throw error;
      }
      signal.throwIfAborted();
      let resultFrame = output.stdout;
      if (executionTimeoutMs !== undefined) {
        if (
          prelude !== RECIPE_MATCH_READY ||
          !resultFrame.startsWith(RECIPE_MATCH_READY)
        )
          throw new HtmlExtractionError(
            "EXTRACTION_PROCESS_FAILED",
            "配方匹配进程未返回有效结果，请重试"
          );
        resultFrame = resultFrame.slice(RECIPE_MATCH_READY.length);
      }
      if (Buffer.byteLength(resultFrame) > HTML_EXTRACTION_OUTPUT_BYTES)
        throw new HtmlExtractionError(
          "EXTRACTION_OUTPUT_LIMIT",
          "提取结果过大，请缩小提取范围"
        );
      let frame;
      try {
        frame = JSON.parse(resultFrame);
      } catch {
        throw new HtmlExtractionError(
          "EXTRACTION_PROCESS_FAILED",
          "网页正文提取进程未返回有效结果，请重试"
        );
      }
      if (
        frame?.ok === false &&
        typeof frame.code === "string" &&
        typeof frame.message === "string"
      )
        throw new HtmlExtractionError(frame.code, frame.message);
      if (output.exitCode !== 0 || frame?.ok !== true)
        throw new HtmlExtractionError(
          "EXTRACTION_PROCESS_FAILED",
          "网页处理进程未返回有效结果，请重试"
        );
      return decode(frame.result);
    } finally {
      clearTimeout(executionTimer);
      this.release();
    }
  }
  shutdown(): Promise<void> {
    return (this.closed ??= (async () => {
      this.lifetime.abort(
        new HtmlExtractionError("EXTRACTION_CLOSED", "网页提取服务已关闭")
      );
      await Promise.allSettled(this.active);
    })());
  }
}
