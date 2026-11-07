// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { spawn } from "node:child_process";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
import { ContextDependencyError } from "../../tools/llm-chat/core/pipeline/errors";
import {
  PDF_MAX_DIMENSION,
  PDF_MAX_TOTAL_PIXELS,
  type PdfPageImage,
} from "../../shared/pdf/rendering";
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024 + 1024 * 1024;
/** CPU-heavy PDF work stays out of the business event loop and dies with its owner. */
export class NodeContextPdf {
  private lifetime = new AbortController();
  private active = new Set<Promise<PdfPageImage[]>>();
  private pending = new Set<Promise<PdfPageImage[]>>();
  constructor(private runtimeRoot: string) {}
  convert(
    data: Uint8Array | ArrayBuffer,
    options: { scale?: number; maxPages?: number; signal?: AbortSignal } = {}
  ): Promise<PdfPageImage[]> {
    const signal = AbortSignal.any([
      this.lifetime.signal,
      ...(options.signal ? [options.signal] : []),
    ]);
    const operation = (async () => {
      signal.throwIfAborted();
      const scale = options.scale ?? 1.5,
        maxPages = options.maxPages ?? 50;
      if (
        !Number.isFinite(scale) ||
        scale <= 0 ||
        !Number.isInteger(maxPages) ||
        maxPages <= 0 ||
        maxPages > 50
      )
        throw Error("PDF 渲染选项无效");
      if (data.byteLength > 32 * 1024 * 1024)
        throw new Error("PDF 文件过大，请拆分后重试");
      while (this.active.size >= 2)
        await waitForOwnerOperation(
          () =>
            Promise.race(
              [...this.active].map((task) => task.catch(() => undefined))
            ),
          signal
        );
      signal.throwIfAborted();
      const rendering = this.render(data, scale, maxPages, signal);
      this.active.add(rendering);
      try {
        return await rendering;
      } finally {
        this.active.delete(rendering);
      }
    })();
    this.pending.add(operation);
    void operation.then(
      () => this.pending.delete(operation),
      () => this.pending.delete(operation)
    );
    return operation;
  }
  private render(
    data: Uint8Array | ArrayBuffer,
    scale: number,
    maxPages: number,
    signal: AbortSignal
  ): Promise<PdfPageImage[]> {
    return new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          path.join(this.runtimeRoot, "pdf-runtime/worker.mjs"),
          String(scale),
          String(maxPages),
          String(data.byteLength),
        ],
        { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }
      );
      const chunks: Buffer[] = [];
      let size = 0;
      let failure: { error: unknown } | undefined;
      const stop = (error: unknown) => {
        failure ??= { error };
        child.kill();
      };
      const abort = () => stop(signal.reason);
      const timer = setTimeout(
        () =>
          stop(new ContextDependencyError("PDF 转图片超时，请拆分文件后重试")),
        60000
      );
      timer.unref();
      signal.addEventListener("abort", abort, { once: true });
      child.on("error", () =>
        stop(
          new ContextDependencyError(
            "PDF 渲染服务无法启动，请检查应用文件后重试"
          )
        )
      );
      child.stdin.on("error", () =>
        stop(new ContextDependencyError("PDF 渲染连接已中断，请重试"))
      );
      child.stdout.on("error", () =>
        stop(new ContextDependencyError("PDF 渲染结果读取失败，请重试"))
      );
      child.stderr.resume();
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_OUTPUT_BYTES)
          stop(
            new ContextDependencyError("PDF 页面图片过大，请拆分文件后重试")
          );
        else chunks.push(chunk);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        if (failure) {
          reject(failure.error);
          return;
        }
        try {
          const result = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            ok?: boolean;
            code?: string;
            message?: string;
            pages?: PdfPageImage[];
          };
          if (result.ok === false) {
            if (result.code === "PDF_INPUT_INVALID")
              throw new Error(
                "PDF 无法转换为图片，请检查文件是否完整或受密码保护"
              );
            throw new ContextDependencyError(
              result.code === "PDF_OUTPUT_TOO_LARGE"
                ? "PDF 页面图片过大，请拆分文件后重试"
                : "PDF 渲染失败，请检查应用文件后重试"
            );
          }
          if (
            code !== 0 ||
            result.ok !== true ||
            !Array.isArray(result.pages) ||
            result.pages.length > maxPages ||
            result.pages.some(
              (page, index) =>
                page.pageNumber !== index + 1 ||
                typeof page.base64 !== "string" ||
                !Number.isInteger(page.width) ||
                page.width <= 0 ||
                page.width > PDF_MAX_DIMENSION ||
                !Number.isInteger(page.height) ||
                page.height <= 0 ||
                page.height > PDF_MAX_DIMENSION ||
                page.width * page.height > PDF_MAX_TOTAL_PIXELS
            )
          )
            throw new ContextDependencyError(
              "PDF 渲染结果无效，请检查应用文件后重试"
            );
          resolve(result.pages);
        } catch (error) {
          reject(
            error instanceof SyntaxError
              ? new ContextDependencyError(
                  "PDF 渲染服务已中断，请检查应用文件后重试"
                )
              : error
          );
        }
      });
      if (signal.aborted) abort();
      else
        child.stdin.write(
          Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data)
        );
    });
  }
  async shutdown() {
    this.lifetime.abort(new DOMException("PDF 服务已关闭", "AbortError"));
    await Promise.allSettled(this.pending);
  }
}
