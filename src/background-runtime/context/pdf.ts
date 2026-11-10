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
import {
  PDF_TEXT_MAX_BYTES,
  PDF_TEXT_MAX_PAGES,
  type PdfTextResult,
} from "../../shared/pdf/text";
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024 + 1024 * 1024;
type PdfMode = "render" | "text" | "sample-text";
/** CPU-heavy PDF work stays out of the business event loop and dies with its owner. */
export class NodeContextPdf {
  private lifetime = new AbortController();
  private active = new Set<Promise<unknown>>();
  private pending = new Set<Promise<unknown>>();
  constructor(private runtimeRoot: string) {}
  async convert(
    data: Uint8Array | ArrayBuffer,
    options: { scale?: number; maxPages?: number; signal?: AbortSignal } = {}
  ): Promise<PdfPageImage[]> {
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
    return this.schedule(data, options.signal, (signal) =>
      this.execute(data, "render", scale, maxPages, signal, (result) => {
        const pages = result.pages as PdfPageImage[];
        if (
          !Array.isArray(pages) ||
          pages.length > maxPages ||
          pages.some(
            (page, index) =>
              !page ||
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
        return pages;
      })
    );
  }
  async extractText(
    data: Uint8Array | ArrayBuffer,
    options: { maxPages?: number; sample?: boolean; signal?: AbortSignal } = {}
  ): Promise<PdfTextResult> {
    const maxPages = options.maxPages ?? PDF_TEXT_MAX_PAGES;
    if (
      !Number.isInteger(maxPages) ||
      maxPages < 1 ||
      maxPages > PDF_TEXT_MAX_PAGES
    )
      throw Error("PDF 文本提取页数限制无效");
    return this.schedule(data, options.signal, (signal) =>
      this.execute(
        data,
        options.sample ? "sample-text" : "text",
        1,
        maxPages,
        signal,
        (result) => {
          if (
            typeof result.text !== "string" ||
            Buffer.byteLength(result.text) > PDF_TEXT_MAX_BYTES ||
            !Number.isInteger(result.pageCount) ||
            (result.pageCount as number) < 1 ||
            (!options.sample && (result.pageCount as number) > maxPages)
          )
            throw new ContextDependencyError(
              "PDF 文本提取结果无效，请检查应用文件后重试"
            );
          return { text: result.text, pageCount: result.pageCount as number };
        }
      )
    );
  }
  private schedule<T>(
    data: Uint8Array | ArrayBuffer,
    caller: AbortSignal | undefined,
    action: (signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    const signal = AbortSignal.any([
      this.lifetime.signal,
      ...(caller ? [caller] : []),
    ]);
    const operation = (async () => {
      signal.throwIfAborted();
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
      const processing = action(signal);
      this.active.add(processing);
      try {
        return await processing;
      } finally {
        this.active.delete(processing);
      }
    })();
    this.pending.add(operation);
    void operation.then(
      () => this.pending.delete(operation),
      () => this.pending.delete(operation)
    );
    return operation;
  }
  private execute<T>(
    data: Uint8Array | ArrayBuffer,
    mode: PdfMode,
    scale: number,
    maxPages: number,
    signal: AbortSignal,
    decode: (value: Record<string, unknown>) => T
  ): Promise<T> {
    const label = mode !== "render" ? "文本提取" : "转图片";
    return new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          path.join(this.runtimeRoot, "pdf-runtime/worker.mjs"),
          String(scale),
          String(maxPages),
          String(data.byteLength),
          mode,
        ],
        { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }
      );
      const chunks: Buffer[] = [];
      let size = 0,
        failure: { error: unknown } | undefined;
      const stop = (error: unknown) => {
        failure ??= { error };
        child.kill();
      };
      const abort = () => stop(signal.reason);
      const timer = setTimeout(
        () =>
          stop(
            new ContextDependencyError(
              "PDF " + label + "超时，请拆分文件后重试"
            )
          ),
        60000
      );
      timer.unref();
      signal.addEventListener("abort", abort, { once: true });
      child.on("error", () =>
        stop(
          new ContextDependencyError("PDF 服务无法启动，请检查应用文件后重试")
        )
      );
      child.stdin.on("error", () =>
        stop(new ContextDependencyError("PDF 处理连接已中断，请重试"))
      );
      child.stdout.on("error", () =>
        stop(new ContextDependencyError("PDF 处理结果读取失败，请重试"))
      );
      child.stderr.resume();
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_OUTPUT_BYTES)
          stop(
            new ContextDependencyError("PDF 处理结果过大，请拆分文件后重试")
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
          const result: unknown = JSON.parse(
            Buffer.concat(chunks).toString("utf8")
          );
          if (!result || typeof result !== "object" || Array.isArray(result))
            throw new ContextDependencyError(
              "PDF 处理结果无效，请检查应用文件后重试"
            );
          const value = result as Record<string, unknown>;
          if (value.ok === false) {
            if (value.code === "PDF_INPUT_INVALID")
              throw new Error(
                mode !== "render"
                  ? "PDF 文本提取失败，请检查文件是否完整或受密码保护"
                  : "PDF 无法转换为图片，请检查文件是否完整或受密码保护"
              );
            if (value.code === "PDF_PAGE_LIMIT")
              throw new Error("PDF 页数超过文本提取上限，请拆分文件后重试");
            if (value.code === "PDF_TEXT_TOO_LARGE")
              throw new Error("PDF 文本内容过多，请拆分文件后重试");
            throw new ContextDependencyError(
              value.code === "PDF_OUTPUT_TOO_LARGE"
                ? "PDF 页面图片过大，请拆分文件后重试"
                : "PDF 处理失败，请检查应用文件后重试"
            );
          }
          if (code !== 0 || value.ok !== true)
            throw new ContextDependencyError(
              "PDF 处理结果无效，请检查应用文件后重试"
            );
          resolve(decode(value));
        } catch (error) {
          reject(
            error instanceof SyntaxError
              ? new ContextDependencyError(
                  "PDF 服务已中断，请检查应用文件后重试"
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
