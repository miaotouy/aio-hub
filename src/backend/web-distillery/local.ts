// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { RepositoryOwnerScope } from "../../shared/runtime/repository-owner";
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
  private archive = new RepositoryOwnerScope(
    () => this.active.size > 0,
    "REPOSITORY_DISTILLERY_ACTIVE",
    "请等待网页请求及身份处理完成，再导入配置"
  );
  withRepositoryRestore<T>(action: () => Promise<T>) {
    return this.archive.restore(action);
  }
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
    const input = distilleryFetchRequest(request);
    return this.run(
      (active) =>
        this.native.withSession(active, (session) => session.fetch(input)),
      signal
    );
  }
  async fetchHttp(
    request: DistilleryHttpRequest,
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
    return this.run(
      (active) => this.execute(fetch, extraction, active),
      signal
    );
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
    const input = structuredClone(request);
    return this.run((active) => this.extractor.extract(input, active), signal);
  }
  async fetchBrowser(
    request: DistilleryBrowserRequest,
    signal: AbortSignal
  ): Promise<FetchResult> {
    const input = structuredClone(request),
      fetch = distilleryFetchRequest(input);
    const extraction = htmlExtractionRequest({
      html: "",
      url: fetch.url,
      format: input.format,
      cleanMode: input.cleanMode,
      extractSelectors: input.extractSelectors,
      excludeSelectors: input.excludeSelectors,
      recipe: input.recipe,
      builtinRecipeId: input.builtinRecipeId,
    });
    return this.run(async (active) => {
      const captured = await this.capture(input, active);
      const result = await this.extractor.extract(
        {
          ...extraction,
          html: captured.html,
          url: captured.url,
          mode: "smart",
        },
        active
      );
      return {
        ...result,
        title: captured.title || result.title,
        domSnapshot: captured.html,
      };
    }, signal);
  }
  async captureBrowser(request: DistilleryBrowserRequest, signal: AbortSignal) {
    const input = structuredClone(request);
    return this.run((active) => this.capture(input, active), signal);
  }
  private capture(request: DistilleryBrowserRequest, signal: AbortSignal) {
    const fetch = distilleryFetchRequest(request);
    const plan = browserPagePlan({
      actions: request.actions,
      scroll: request.scroll,
      waitFor: request.waitFor,
      waitTimeout: request.waitTimeout,
    });
    return this.capturePage(
      fetch,
      request.localStorage,
      (key) => browserPageScript(plan, key, fetch.url),
      signal
    );
  }
  /** Backend-owned page kernels only. No renderer-supplied script or shared browser state. */
  captureLocalPage(
    port: number,
    script: (resultKey: string) => string,
    signal: AbortSignal
  ) {
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw Error("本机端口无效");
    return this.run(
      (active) =>
        this.capturePage(
          { url: `http://127.0.0.1:${port}/` },
          undefined,
          script,
          active
        ),
      signal
    );
  }
  private capturePage(
    fetch: DistilleryFetchRequest,
    storage: Record<string, string> | undefined,
    script: (resultKey: string) => string,
    signal: AbortSignal
  ) {
    const capture = this.browserCapture;
    if (!capture)
      throw new DistilleryError(
        "BROWSER_UNAVAILABLE",
        "当前宿主的受管浏览器尚未连接"
      );
    return this.native.withSession(signal, async (session) => {
      if (fetch.cookies !== undefined) await session.setCookies(fetch.cookies);
      if (storage !== undefined) await session.setLocalStorage(storage);
      const origin = await session.startProxy(fetch);
      const id = crypto.randomUUID(),
        resultKey = "__aioCapture_" + id.replace(/-/g, "");
      const captured = await capture(
        {
          id,
          resultKey,
          url: origin + "/proxy?url=" + encodeURIComponent(fetch.url),
          timeoutMs: Math.min(120000, fetch.timeout ?? 60000),
          script: script(resultKey),
        },
        session.signal
      );
      session.signal.throwIfAborted();
      return captured;
    });
  }
  private async run<T>(
    action: (signal: AbortSignal) => Promise<T>,
    signal: AbortSignal
  ): Promise<T> {
    this.archive.assertAvailable();
    const combined = AbortSignal.any([signal, this.lifetime.signal]);
    combined.throwIfAborted();
    if (this.active.size >= 32)
      throw new DistilleryError("DISTILLERY_BUSY", "网页任务较多，请稍后重试");
    const pending = Promise.resolve()
      .then(() => {
        combined.throwIfAborted();
        return action(combined);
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
