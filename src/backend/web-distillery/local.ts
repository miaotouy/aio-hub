// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  DistilleryNativeOwner,
  distilleryFetchRequest,
  type DistilleryFetchRequest,
} from "../../background-runtime/web-distillery/native";
import { distilleryNetworkOptions } from "../../background-runtime/web-distillery/network-settings";
import {
  htmlExtractionRequest,
  type HtmlExtractionRequest,
} from "../../shared/web-distillery/extraction";
import {
  DistilleryError,
  BrowserUpgradeRequired,
} from "../../shared/web-distillery/errors";
import { detectShouldUpgrade } from "../../shared/web-distillery/quality";
import { DistilleryHtmlExtractor } from "./extraction";
import type { FetchResult } from "../../shared/web-distillery/types";
import type { BrowserCapturePort } from "../../background-runtime/host/browser";
import {
  browserPagePlan,
  browserPageScript,
  type BrowserPagePlan,
} from "../../shared/web-distillery/browser-page";
export type DistilleryBrowserRequest = DistilleryHttpRequest & {
  actions?: BrowserPagePlan["actions"];
  scroll?: BrowserPagePlan["scroll"];
  waitFor?: string;
  waitTimeout?: number;
  localStorage?: Record<string, string>;
};
export type DistilleryHttpRequest = DistilleryFetchRequest &
  Omit<HtmlExtractionRequest, "html" | "mode">;
/** Owned local network, managed-browser capture and inert extraction leaves. */
export class BackendDistilleryLocal {
  private lifetime = new AbortController();
  private active = new Set<Promise<unknown>>();
  private closing?: Promise<void>;
  constructor(
    private native: DistilleryNativeOwner,
    private extractor = new DistilleryHtmlExtractor(),
    private browserCapture?: BrowserCapturePort
  ) {}
  static create(
    root: string,
    runtimeRoot: string,
    browserCapture?: BrowserCapturePort
  ) {
    return new BackendDistilleryLocal(
      new DistilleryNativeOwner(runtimeRoot, () =>
        distilleryNetworkOptions(root)
      ),
      undefined,
      browserCapture
    );
  }
  /** Cloud readers use the same owned native HTTP leaf without local challenge detection or HTML parsing. */
  async fetchRaw(request: DistilleryFetchRequest, signal: AbortSignal) {
    const combined = AbortSignal.any([signal, this.lifetime.signal]);
    combined.throwIfAborted();
    if (this.active.size >= 32)
      throw new DistilleryError("DISTILLERY_BUSY", "网页任务较多，请稍后重试");
    const fetch = distilleryFetchRequest(request);
    const pending = this.native
      .withSession(combined, (session) => session.fetch(fetch))
      .finally(() => this.active.delete(pending));
    this.active.add(pending);
    return pending;
  }
  async fetchHttp(
    request: DistilleryHttpRequest,
    signal: AbortSignal
  ): Promise<FetchResult> {
    const combined = AbortSignal.any([signal, this.lifetime.signal]);
    combined.throwIfAborted();
    if (this.active.size >= 32)
      throw new DistilleryError(
        "DISTILLERY_BUSY",
        "网页任务较多，请稍后重试",
        undefined,
        true
      );
    const fetch = distilleryFetchRequest(request);
    const extraction = htmlExtractionRequest({
      html: "",
      url: fetch.url,
      format: request.format,
      cleanMode: request.cleanMode,
      extractSelectors: request.extractSelectors,
      excludeSelectors: request.excludeSelectors,
      recipe: request.recipe,
      builtinRecipeId: request.builtinRecipeId,
    });
    const pending = this.execute(fetch, extraction, combined).finally(() =>
      this.active.delete(pending)
    );
    this.active.add(pending);
    return pending;
  }
  private async execute(
    fetch: DistilleryFetchRequest,
    extraction: HtmlExtractionRequest,
    signal: AbortSignal
  ): Promise<FetchResult> {
    const raw = await this.native.withSession(signal, (session) =>
      session.fetch(fetch)
    );
    signal.throwIfAborted();
    const upgrade = detectShouldUpgrade(raw);
    if (upgrade) throw new BrowserUpgradeRequired(upgrade);
    if (raw.statusCode >= 400)
      throw new DistilleryError(
        "HTTP_ERROR",
        `网页请求失败：HTTP ${raw.statusCode}`,
        raw.statusCode,
        raw.statusCode >= 500
      );
    const result = await this.extractor.extract(
      { ...extraction, html: raw.html, mode: "fast" },
      signal
    );
    return { ...result, domSnapshot: raw.html };
  }
  async extractHtml(request: HtmlExtractionRequest, signal: AbortSignal) {
    return this.extractor.extract(
      request,
      AbortSignal.any([signal, this.lifetime.signal])
    );
  }
  async fetchBrowser(
    request: DistilleryBrowserRequest,
    signal: AbortSignal
  ): Promise<FetchResult> {
    const fetch = distilleryFetchRequest(request);
    const extraction = htmlExtractionRequest({
      html: "",
      url: fetch.url,
      format: request.format,
      cleanMode: request.cleanMode,
      extractSelectors: request.extractSelectors,
      excludeSelectors: request.excludeSelectors,
      recipe: request.recipe,
      builtinRecipeId: request.builtinRecipeId,
    });

    const captured = await this.captureBrowser(request, signal);
    const result = await this.extractHtml(
      { ...extraction, html: captured.html, url: captured.url, mode: "smart" },
      signal
    );
    return {
      ...result,
      title: captured.title || result.title,
      domSnapshot: captured.html,
    };
  }
  async captureBrowser(request: DistilleryBrowserRequest, signal: AbortSignal) {
    if (!this.browserCapture)
      throw new DistilleryError(
        "BROWSER_UNAVAILABLE",
        "当前宿主的受管浏览器尚未连接"
      );
    const combined = AbortSignal.any([signal, this.lifetime.signal]);
    combined.throwIfAborted();
    if (this.active.size >= 32)
      throw new DistilleryError("DISTILLERY_BUSY", "网页任务较多，请稍后重试");
    const fetch = distilleryFetchRequest(request);
    if (Object.keys(fetch.headers ?? {}).length)
      throw new DistilleryError(
        "BROWSER_HEADERS_UNAVAILABLE",
        "受管浏览器暂未支持自定义请求头，请使用 HTTP 抓取"
      );
    const plan = browserPagePlan({
      actions: request.actions,
      scroll: request.scroll,
      waitFor: request.waitFor,
      waitTimeout: request.waitTimeout,
    });
    const storage =
      request.localStorage === undefined
        ? undefined
        : structuredClone(request.localStorage);
    const pending = this.native
      .withSession(combined, async (session) => {
        if (fetch.cookies !== undefined)
          await session.setCookies(fetch.cookies);
        if (storage !== undefined) await session.setLocalStorage(storage);
        const origin = await session.startProxy();
        const id = crypto.randomUUID();
        const resultKey = "__aioCapture_" + id.replace(/-/g, "");
        const captured = await this.browserCapture!(
          {
            id,
            resultKey,
            url: origin + "/proxy?url=" + encodeURIComponent(fetch.url),
            timeoutMs: Math.min(120000, fetch.timeout ?? 60000),
            script: browserPageScript(plan, resultKey, fetch.url),
          },
          session.signal
        );
        session.signal.throwIfAborted();
        return captured;
      })
      .finally(() => this.active.delete(pending));
    this.active.add(pending);
    return pending;
  }
  shutdown(): Promise<void> {
    return (this.closing ??= (async () => {
      this.lifetime.abort(
        new DistilleryError("DISTILLERY_CLOSED", "网页服务已关闭")
      );
      await Promise.allSettled([
        this.native.shutdown(),
        this.extractor.shutdown(),
        ...this.active,
      ]);
    })());
  }
}
