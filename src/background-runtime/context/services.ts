// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { RepositoryOwnerScope } from "../../shared/runtime/repository-owner";
import type { SlicerConfig, ImageBlock } from "../../shared/ocr/types";
import { NodeContextPdf } from "./pdf";
import path from "node:path";
import { AsyncOperationOwner } from "../../utils/asyncOperationOwner";
import { assetPath } from "../host/asset-path";
import { NodeContextAttachments } from "./attachments";
import type { ContextAttachmentHost } from "./attachments";
import { NodeContextImages } from "./images";
import { NodeTokenCalculator } from "./token-calculator";
import type { BackgroundContextHostCapabilities } from "../host/capabilities";
import type { LlmModelInfo } from "../../types/llm-profiles";
import type { LongImageSlicingConfig } from "../../shared/ocr/image-slice-plan";

type ScopeOptions = {
  sessionId?: string;
  models: readonly Pick<
    LlmModelInfo,
    "id" | "tokenizerProfileId" | "capabilities"
  >[];
  signal?: AbortSignal;
  slicing?: LongImageSlicingConfig;
  statistics?: boolean;
  logger: Pick<Console, "warn">;
  authorizeAgentAsset?: ContextAttachmentHost["authorizeAgentAsset"];
};
/** Application-owned resources; scopes own cancellation, snapshots, plans and the pinned token registry. */
export class BackgroundContextServices {
  private images: NodeContextImages;
  private tokens: NodeTokenCalculator;
  private pdf: NodeContextPdf;
  private scopes = new Set<() => Promise<void>>();
  private attachmentScopes = new Set<() => Promise<void>>();
  private rasterScopes = new Set<() => Promise<void>>();
  private preparing = new Set<Promise<unknown>>();
  private closing = false;
  private stopping?: Promise<void>;
  private archive = new RepositoryOwnerScope(
    () =>
      this.tokens.isActive ||
      this.scopes.size > 0 ||
      this.preparing.size > 0 ||
      this.attachmentScopes.size > 0 ||
      this.rasterScopes.size > 0,
    "REPOSITORY_CONTEXT_ACTIVE",
    "请先完成或停止上下文与附件处理，再导入配置"
  );
  withRepositoryRestore<T>(action: () => Promise<T>) {
    return this.archive.restore(action);
  }
  constructor(
    private root: string,
    private host: BackgroundContextHostCapabilities,
    private resolveVcpToolMedia?: ContextAttachmentHost["resolveVcpToolMedia"]
  ) {
    this.images = new NodeContextImages(host.runtimeRoot);
    this.pdf = new NodeContextPdf(host.runtimeRoot);
    this.tokens = new NodeTokenCalculator({
      root,
      bundledAssetsDir: path.join(host.runtimeRoot, "renderer/tokenizers"),
    });
  }
  extractPdfText(data: Uint8Array, signal: AbortSignal) {
    try {
      this.archive.assertAvailable();
    } catch (error) {
      return Promise.reject(error);
    }
    if (this.closing) return Promise.reject(new Error("后台文档服务已关闭"));
    const operation = this.pdf.extractText(data, { signal });
    this.preparing.add(operation);
    void operation.then(
      () => this.preparing.delete(operation),
      () => this.preparing.delete(operation)
    );
    return operation;
  }
  createScope(options: ScopeOptions) {
    try {
      this.archive.assertAvailable();
    } catch (error) {
      return Promise.reject(error);
    }
    if (this.closing) return Promise.reject(new Error("后台上下文服务已关闭"));
    options = {
      ...options,
      models: structuredClone(options.models),
      slicing: options.slicing ? { ...options.slicing } : undefined,
    };
    const owner = new AsyncOperationOwner(options.signal);
    const signal = owner.signal;
    const attachments = new NodeContextAttachments(
      {
        root: this.root,
        getAssetRoot: () => this.host.getAssetRoot(signal),
        getLocalSecurity: () => this.host.getLocalSecurity(signal),
        resolveVcpToolMedia: this.resolveVcpToolMedia,
        sessionId: options.sessionId,
        authorizeAgentAsset: options.authorizeAgentAsset,
      },
      signal
    );
    let imageScope: ReturnType<NodeContextImages["createScope"]> | undefined;
    let disposal: Promise<void> | undefined;
    const dispose = () =>
      (disposal ??= Promise.allSettled([
        owner.dispose(),
        imageScope?.dispose(),
        attachments.dispose(),
      ]).then(() => {
        this.scopes.delete(dispose);
      }));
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
          resolveAssetPath: (relative: string) =>
            owner.observe(async () =>
              assetPath(await this.host.getAssetRoot(signal), relative)
            ),
          invalidateTranscriptions: () =>
            attachments.invalidateTranscriptions(),
          convertPdfToImages: (
            data: ArrayBuffer | Uint8Array,
            scale?: number,
            maxPages?: number
          ) =>
            owner.observe(() =>
              this.pdf.convert(data, { scale, maxPages, signal })
            ),
          dispose,
          getAssetById: (id: string) => {
            if (!this.host.getAssetById)
              return Promise.reject(new Error("后台资产元数据服务尚未连接"));
            return owner.observe(() => this.host.getAssetById!(id, signal));
          },
        };
      } catch (error) {
        await dispose();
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
  /** Text/export readers share file policy and native dimensions without loading token registries. */
  createAttachmentScope(options: { signal?: AbortSignal } = {}) {
    this.archive.assertAvailable();
    if (this.closing) throw new Error("后台附件服务已关闭");
    const lifetime = new AbortController();
    const signal = AbortSignal.any([
      lifetime.signal,
      ...(options.signal ? [options.signal] : []),
    ]);
    // The runtime cancels observers separately. Keep byte reads attached to their owner
    // until physical IO settles, so cancellation cannot release a slot or shutdown early.
    const attachments = new NodeContextAttachments({
      root: this.root,
      getAssetRoot: () => this.host.getAssetRoot(signal),
      getLocalSecurity: () => this.host.getLocalSecurity(signal),
      resolveVcpToolMedia: this.resolveVcpToolMedia,
    });
    const pending = new Set<Promise<unknown>>();
    let disposal: Promise<void> | undefined;
    const run = <T>(operation: () => Promise<T>): Promise<T> => {
      try {
        signal.throwIfAborted();
      } catch (error) {
        return Promise.reject(error);
      }
      const task = Promise.resolve().then(() => {
        signal.throwIfAborted();
        return operation();
      });
      pending.add(task);
      void task.then(
        () => pending.delete(task),
        () => pending.delete(task)
      );
      return task;
    };
    const dispose = () => {
      if (disposal) return disposal;
      lifetime.abort();
      return (disposal = Promise.allSettled(pending).then(async () => {
        await attachments.dispose();
        this.attachmentScopes.delete(dispose);
      }));
    };
    this.attachmentScopes.add(dispose);
    return {
      signal,
      dispose,
      getAttachmentBuffer: (
        attachment: Parameters<NodeContextAttachments["read"]>[0]
      ) => run(() => attachments.read(attachment)),
      invalidateTranscriptions: () => attachments.invalidateTranscriptions(),
      getImageDimensions: (buffer: ArrayBuffer) =>
        run(() => this.images.getImageDimensions(buffer, signal)),
      getAssetById: (id: string) =>
        run(() => {
          if (!this.host.getAssetById)
            return Promise.reject(new Error("后台资产元数据服务尚未连接"));
          return this.host.getAssetById(id, signal);
        }),
    };
  }
  /** Image/PDF execution uses the shared native owners without preparing token registries. */
  createRasterScope(options: { signal?: AbortSignal } = {}) {
    this.archive.assertAvailable();
    if (this.closing) throw new Error("后台图片与文档服务已关闭");
    const lifetime = new AbortController();
    const signal = AbortSignal.any([
      lifetime.signal,
      ...(options.signal ? [options.signal] : []),
    ]);
    const pending = new Set<Promise<unknown>>();
    let disposal: Promise<void> | undefined;
    const run = <T>(operation: () => Promise<T>): Promise<T> => {
      try {
        signal.throwIfAborted();
      } catch (error) {
        return Promise.reject(error);
      }
      const task = operation();
      pending.add(task);
      void task.then(
        () => pending.delete(task),
        () => pending.delete(task)
      );
      return task;
    };
    const dispose = () => {
      if (disposal) return disposal;
      lifetime.abort();
      return (disposal = Promise.allSettled(pending).then(() => {
        this.rasterScopes.delete(dispose);
      }));
    };
    this.rasterScopes.add(dispose);
    return {
      signal,
      dispose,
      getImageDimensions: (buffer: ArrayBuffer) =>
        run(() => this.images.getImageDimensions(buffer, signal)),
      resizeImage: (
        buffer: ArrayBuffer,
        options: Parameters<NodeContextImages["resizeImage"]>[1]
      ) => run(() => this.images.resizeImage(buffer, options, signal)),
      convertPdfToImages: (buffer: ArrayBuffer) =>
        run(() => this.pdf.convert(buffer, { signal })),
      sliceImage: (
        buffer: ArrayBuffer,
        config: SlicerConfig,
        imageId: string
      ) =>
        run(async () => {
          const plan = await this.images.plan(buffer, config, signal);
          let index = 0;
          const blocks = await this.images.slices(
            buffer,
            plan,
            signal,
            async (bytes) => {
              const region = plan.regions[index];
              const block: ImageBlock = {
                id: plan.regions.length === 1 ? "full" : `block-${index}`,
                imageId,
                canvas: null,
                dataUrl:
                  "data:image/png;base64," +
                  Buffer.from(bytes).toString("base64"),
                startY: region.startY,
                endY: region.endY,
                width: plan.width,
                height: region.endY - region.startY,
              };
              index++;
              return [block];
            }
          );
          return { blocks, lines: plan.lines };
        }),
    };
  }
  shutdown(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.closing = true;
    const draining = [
      ...[...this.scopes].map((dispose) => dispose()),
      ...[...this.attachmentScopes].map((dispose) => dispose()),
      ...[...this.rasterScopes].map((dispose) => dispose()),
      ...this.preparing,
    ];
    this.stopping = (async () => {
      await Promise.allSettled(draining);
      await Promise.allSettled([
        this.images.shutdown(),
        this.pdf.shutdown(),
        this.tokens.shutdown(),
      ]);
    })();
    return this.stopping;
  }
}
