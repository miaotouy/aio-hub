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
export type DistilleryHttpRequest = DistilleryFetchRequest &
  Omit<HtmlExtractionRequest, "html" | "mode">;
/** Private shared local engines. Public tool registration follows browser/cloud composition. */
export class BackendDistilleryLocal {
  private lifetime = new AbortController();
  private active = new Set<Promise<FetchResult>>();
  private closing?: Promise<void>;
  constructor(
    private native: DistilleryNativeOwner,
    private extractor = new DistilleryHtmlExtractor()
  ) {}
  static create(root: string, runtimeRoot: string) {
    return new BackendDistilleryLocal(
      new DistilleryNativeOwner(runtimeRoot, () =>
        distilleryNetworkOptions(root)
      )
    );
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
