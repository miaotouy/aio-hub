// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { NodeContextPdf } from "./pdf";
import path from "node:path";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
import { NodeContextAttachments } from "./attachments";
import { NodeContextImages } from "./images";
import { NodeTokenCalculator } from "./token-calculator";
import type { BackgroundContextHostCapabilities } from "../host/capabilities";
import type { LlmModelInfo } from "../../types/llm-profiles";
import type { LongImageSlicingConfig } from "../../tools/smart-ocr/utils/imageSlicePlan";

type ScopeOptions = {
  models: readonly Pick<
    LlmModelInfo,
    "id" | "tokenizerProfileId" | "capabilities"
  >[];
  signal?: AbortSignal;
  slicing?: LongImageSlicingConfig;
  statistics?: boolean;
  logger: Pick<Console, "warn">;
};
/** Application-owned resources; scopes own cancellation, snapshots, plans and the pinned token registry. */
export class BackgroundContextServices {
  private images: NodeContextImages;
  private tokens: NodeTokenCalculator;
  private pdf: NodeContextPdf;
  private scopes = new Set<() => void>();
  private preparing = new Set<Promise<unknown>>();
  private closing = false;
  private stopping?: Promise<void>;
  constructor(
    private root: string,
    private host: BackgroundContextHostCapabilities
  ) {
    this.images = new NodeContextImages(host.runtimeRoot);
    this.pdf = new NodeContextPdf(host.runtimeRoot);
    this.tokens = new NodeTokenCalculator({
      root,
      bundledAssetsDir: path.join(host.runtimeRoot, "renderer/tokenizers"),
    });
  }
  createScope(options: ScopeOptions) {
    if (this.closing) return Promise.reject(new Error("后台上下文服务已关闭"));
    options = {
      ...options,
      models: structuredClone(options.models),
      slicing: options.slicing ? { ...options.slicing } : undefined,
    };
    const lifetime = new AbortController();
    const signal = options.signal
      ? AbortSignal.any([options.signal, lifetime.signal])
      : lifetime.signal;
    const attachments = new NodeContextAttachments(
      {
        root: this.root,
        getAssetRoot: () => this.host.getAssetRoot(signal),
        getLocalSecurity: () => this.host.getLocalSecurity(signal),
      },
      signal
    );
    let imageScope: ReturnType<NodeContextImages["createScope"]> | undefined;
    const dispose = () => {
      lifetime.abort();
      imageScope?.dispose();
      attachments.dispose();
      this.scopes.delete(dispose);
    };
    this.scopes.add(dispose);
    const operation = (async () => {
      try {
        const tokens = await this.tokens.createScope(options.models, signal);
        signal.throwIfAborted();
        imageScope = this.images.createScope(attachments, {
          ...options,
          signal,
        });
        const calculator = imageScope.wrapTokenCalculator(tokens);
        return {
          ...imageScope,
          tokens: calculator,
          convertPdfToImages: (
            data: ArrayBuffer | Uint8Array,
            scale?: number,
            maxPages?: number
          ) => this.pdf.convert(data, { scale, maxPages, signal }),
          dispose,
          getAssetById: (id: string) => {
            if (!this.host.getAssetById)
              return Promise.reject(new Error("后台资产元数据服务尚未连接"));
            return waitForOwnerOperation(
              () => this.host.getAssetById!(id, signal),
              signal
            );
          },
        };
      } catch (error) {
        dispose();
        throw error;
      }
    })();
    this.preparing.add(operation);
    void operation.then(
      () => this.preparing.delete(operation),
      () => this.preparing.delete(operation)
    );
    return operation;
  }
  shutdown(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.closing = true;
    for (const dispose of [...this.scopes]) dispose();
    this.stopping = Promise.allSettled([
      ...this.preparing,
      this.images.shutdown(),
      this.pdf.shutdown(),
    ]).then(() => {});
    return this.stopping;
  }
}
