// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
import { AsyncOperationOwner } from "../../utils/asyncOperationOwner";
import {
  effectiveImageSlicingConfig,
  planImageSlicesFromVariances,
  type ImageSlicePlan,
  type LongImageSlicingConfig,
} from "../../shared/ocr/image-slice-plan";
import {
  toPipelineAttachment,
  type AttachmentLike,
  type PipelineAttachment,
} from "../../shared/chat/pipeline-attachment";
import type { TokenCalculationScope } from "../../shared/tokenizers/message-token-calculator";
import type { SlicerConfig } from "../../shared/ocr/types";
import type { NodeContextAttachments } from "./attachments";

export interface RasterImageRuntime {
  load(input: Buffer): Promise<{ width: number; height: number }>;
  rowVariances(): Promise<number[]>;
  encode(options: string): Promise<Buffer>;
  close(): void;
}
interface RasterAddon {
  RasterImageRuntime: new () => RasterImageRuntime;
}
type Logger = Pick<Console, "warn">;
interface ResizeOptions {
  maxWidth: number;
  maxHeight: number;
  format?: "png" | "jpeg" | "webp";
  quality?: number;
}
interface ImageContext {
  readonly signal?: AbortSignal;
  settings?: {
    requestSettings?: { longImageSlicing?: LongImageSlicingConfig };
  };
}
interface ImageDimensions {
  width: number;
  height: number;
  byteLength: number;
}
interface CachedImage {
  dimensions: ImageDimensions;
  data?: ArrayBuffer;
}
const standalone = (bytes: Uint8Array): ArrayBuffer => {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
};

/** Application-owned native codec pool; cancellation closes only the requesting bitmap. */
export class NodeContextImages {
  private addon?: RasterAddon;
  private active = new Set<RasterImageRuntime>();
  private queued = 0;
  private tail = Promise.resolve();
  private closing = false;
  private results = new Map<string, CachedImage>();
  private resultBytes = 0;
  constructor(
    private appPath: string,
    private loadAddon = (file: string): RasterAddon =>
      createRequire(import.meta.url)(file),
    private cacheLimits = { maxEntries: 256, maxBytes: 64 * 1024 * 1024 }
  ) {}
  private imageKey(buffer: ArrayBuffer, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.closing) throw new Error("图片服务已关闭");
    return createHash("sha256").update(new Uint8Array(buffer)).digest("hex");
  }
  private cached(key: string) {
    const entry = this.results.get(key);
    if (entry) {
      this.results.delete(key);
      this.results.set(key, entry);
    }
    return entry;
  }
  private remember(key: string, entry: CachedImage) {
    const size = (entry.data?.byteLength ?? 0) + 64 + key.length * 2;
    if (
      this.closing ||
      this.cacheLimits.maxEntries < 1 ||
      size > this.cacheLimits.maxBytes
    )
      return;
    const remove = (key: string, value: CachedImage) => {
      this.results.delete(key);
      this.resultBytes -= (value.data?.byteLength ?? 0) + 64 + key.length * 2;
    };
    const previous = this.results.get(key);
    if (previous) remove(key, previous);
    while (
      this.results.size >= this.cacheLimits.maxEntries ||
      this.resultBytes + size > this.cacheLimits.maxBytes
    ) {
      const oldest = this.results.entries().next().value;
      if (!oldest) break;
      remove(...oldest);
    }
    // Keep the pool independent from caller-owned mutable buffers and metadata.
    this.results.set(key, {
      dimensions: { ...entry.dimensions },
      ...(entry.data && { data: entry.data.slice(0) }),
    });
    this.resultBytes += size;
  }
  private async bitmap<T>(
    buffer: ArrayBuffer,
    signal: AbortSignal | undefined,
    operation: (
      image: RasterImageRuntime,
      dimensions: { width: number; height: number }
    ) => Promise<T>
  ): Promise<T> {
    return this.withBitmap(buffer, signal, operation);
  }
  private async withBitmap<T>(
    buffer: ArrayBuffer,
    signal: AbortSignal | undefined,
    operation: (
      image: RasterImageRuntime,
      dimensions: { width: number; height: number }
    ) => Promise<T>
  ): Promise<T> {
    signal?.throwIfAborted();
    if (this.closing) throw new Error("图片服务已关闭");
    if (this.queued >= 32) throw new Error("图片处理任务较多，请稍后重试");
    this.queued++;
    let release!: () => void;
    const previous = this.tail;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Single decoded bitmap at a time bounds native working memory across all contexts.
    try {
      await waitForOwnerOperation(() => previous, signal);
      if (this.closing) throw new Error("图片服务已关闭");
      const addonPath = path.join(
        this.appPath,
        "native-runtime/knowledge-addon.node"
      );
      try {
        this.addon ??= this.loadAddon(addonPath);
      } catch (cause) {
        throw Object.assign(new Error(`图片处理组件加载失败：${addonPath}`), {
          cause,
        });
      }
      const image = new this.addon.RasterImageRuntime();
      this.active.add(image);
      const abort = () => image.close();
      signal?.addEventListener("abort", abort, { once: true });
      try {
        const dimensions = await image.load(Buffer.from(buffer));
        signal?.throwIfAborted();
        const result = await operation(image, dimensions);
        signal?.throwIfAborted();
        return result;
      } catch (error) {
        signal?.throwIfAborted();
        throw error;
      } finally {
        signal?.removeEventListener("abort", abort);
        image.close();
        this.active.delete(image);
      }
    } finally {
      // Cancelled queued work cannot let the next operation overtake an active bitmap.
      void previous.finally(release);
      this.queued--;
    }
  }
  async getImageDimensions(buffer: ArrayBuffer, signal?: AbortSignal) {
    const key = "dimensions:" + this.imageKey(buffer, signal);
    const cached = this.cached(key);
    if (cached) return { ...cached.dimensions };
    const dimensions = await this.bitmap(
      buffer,
      signal,
      async (_image, dimensions) => ({
        ...dimensions,
        byteLength: buffer.byteLength,
      })
    );
    this.remember(key, { dimensions });
    return dimensions;
  }
  async resizeImage(
    buffer: ArrayBuffer,
    options: ResizeOptions,
    signal?: AbortSignal
  ) {
    const identity = this.imageKey(buffer, signal);
    options = { ...options };
    if (
      ![options.maxWidth, options.maxHeight].every(
        (n) => Number.isFinite(n) && n > 0
      )
    )
      throw new Error("图片缩放上限无效");
    const key = JSON.stringify([
      "resize",
      identity,
      options.maxWidth,
      options.maxHeight,
      options.format ?? "png",
      String(options.quality),
    ]);
    const original = this.cached("dimensions:" + identity)?.dimensions;
    if (
      original &&
      original.width <= options.maxWidth &&
      original.height <= options.maxHeight &&
      (!options.format || options.format === "png")
    )
      return buffer;
    const cached = this.cached(key);
    if (cached?.data) return cached.data.slice(0);
    const result = await this.bitmap(
      buffer,
      signal,
      async (image, dimensions) => {
        const scale = Math.min(
          1,
          options.maxWidth / dimensions.width,
          options.maxHeight / dimensions.height
        );
        const width = Math.max(1, Math.floor(dimensions.width * scale)),
          height = Math.max(1, Math.floor(dimensions.height * scale));
        if (scale === 1 && (!options.format || options.format === "png"))
          return { data: buffer, original: dimensions, width, height };
        const data = standalone(
          await image.encode(
            JSON.stringify({
              width,
              height,
              format: options.format ?? "png",
              quality: options.quality,
            })
          )
        );
        return { data, original: dimensions, width, height };
      }
    );
    this.remember("dimensions:" + identity, {
      dimensions: { ...result.original, byteLength: buffer.byteLength },
    });
    if (result.data !== buffer) {
      const dimensions = {
        width: result.width,
        height: result.height,
        byteLength: result.data.byteLength,
      };
      this.remember(key, { data: result.data, dimensions });
      this.remember("dimensions:" + this.imageKey(result.data, signal), {
        dimensions,
      });
    }
    return result.data;
  }
  /** Re-encode a selected preview even when its dimensions stay unchanged. */
  encodeImage(
    buffer: ArrayBuffer,
    format: "png" | "jpeg" | "webp",
    signal?: AbortSignal
  ) {
    return this.bitmap(buffer, signal, async (image, dimensions) => {
      if (dimensions.width * dimensions.height > 32 * 1024 * 1024)
        throw new Error("图片像素过多，请缩小图片后重试");
      return standalone(
        await image.encode(JSON.stringify({ ...dimensions, format }))
      );
    });
  }
  async plan(
    buffer: ArrayBuffer,
    config: LongImageSlicingConfig & Partial<SlicerConfig>,
    signal?: AbortSignal
  ) {
    return this.bitmap(buffer, signal, async (image, dimensions) => {
      const effective = {
        ...effectiveImageSlicingConfig(config),
        ...(config.blankThreshold === undefined
          ? {}
          : { blankThreshold: config.blankThreshold }),
        ...(config.minBlankHeight === undefined
          ? {}
          : { minBlankHeight: config.minBlankHeight }),
        ...(config.cutLineOffset === undefined
          ? {}
          : { cutLineOffset: config.cutLineOffset }),
      };
      if (
        !Number.isFinite(effective.blankThreshold) ||
        !Number.isFinite(effective.minBlankHeight) ||
        effective.minBlankHeight < 1 ||
        !Number.isFinite(effective.cutLineOffset) ||
        effective.cutLineOffset < -1 ||
        effective.cutLineOffset > 1
      )
        throw new Error("图片切片配置无效，请重新保存转写设置");
      const variances =
        effective.enabled &&
        dimensions.height / dimensions.width > effective.aspectRatioThreshold
          ? await image.rowVariances()
          : [];
      signal?.throwIfAborted();
      return planImageSlicesFromVariances(
        dimensions.width,
        dimensions.height,
        variances,
        effective
      );
    });
  }
  async slices<T>(
    buffer: ArrayBuffer,
    plan: ImageSlicePlan,
    signal: AbortSignal | undefined,
    process: (part: ArrayBuffer) => Promise<T[]>
  ): Promise<T[]> {
    // Finish encoding the complete group before exposing any parts; native errors leave no partial group.
    const encoded = await this.bitmap(
      buffer,
      signal,
      async (image, dimensions) => {
        if (
          dimensions.width !== plan.width ||
          dimensions.height !== plan.height
        )
          throw new Error("图片内容已变化，请重新准备附件");
        const parts: ArrayBuffer[] = [];
        let bytes = 0;
        for (const region of plan.regions) {
          signal?.throwIfAborted();
          const slice = await image.encode(
            JSON.stringify({
              startY: region.startY,
              endY: region.endY,
              format: "png",
            })
          );
          bytes += slice.byteLength;
          if (bytes > 64 * 1024 * 1024)
            throw new Error("图片切片总量超过 64 MiB");
          parts.push(standalone(slice));
        }
        return parts;
      }
    );
    const result: T[] = [];
    for (const part of encoded) {
      signal?.throwIfAborted();
      result.push(...(await process(part)));
    }
    signal?.throwIfAborted();
    return result;
  }
  createScope(
    attachments: NodeContextAttachments,
    options: {
      signal?: AbortSignal;
      slicing?: LongImageSlicingConfig;
      statistics?: boolean;
      logger: Logger;
    }
  ) {
    options = {
      ...options,
      slicing: options.slicing ? { ...options.slicing } : undefined,
    };
    const owner = new AsyncOperationOwner(options.signal);
    const signal = owner.signal;
    let disposal: Promise<void> | undefined;
    const plans = new Map<string, Promise<ImageSlicePlan | undefined>>();
    const check = () => signal.throwIfAborted();
    const planFor = async (
      asset: PipelineAttachment,
      config: LongImageSlicingConfig,
      buffer?: ArrayBuffer
    ) => {
      check();
      const key = JSON.stringify([
        asset.source,
        effectiveImageSlicingConfig(config),
      ]);
      let plan = plans.get(key);
      if (!plan && !options.statistics) {
        plan = (async () => {
          try {
            return await this.plan(
              buffer ?? (await attachments.read(asset)),
              config,
              signal
            );
          } catch (error) {
            check();
            options.logger.warn("长图分析失败，沿用原图", {
              assetId: asset.id,
              error,
            });
            return undefined;
          }
        })();
        plans.set(key, plan);
      }
      return plan;
    };
    return {
      getAttachmentBuffer: async (asset: PipelineAttachment) =>
        owner.observe(() => attachments.read(asset)),
      getImageDimensions: (buffer: ArrayBuffer) =>
        owner.observe(() => this.getImageDimensions(buffer, signal)),
      resizeImage: (buffer: ArrayBuffer, resize: ResizeOptions) =>
        owner.observe(() => this.resizeImage(buffer, resize, signal)),
      convertArrayBufferToBase64: async (data: ArrayBuffer | Uint8Array) => {
        check();
        return Buffer.from(
          data instanceof Uint8Array ? data : new Uint8Array(data)
        ).toString("base64");
      },
      wrapTokenCalculator: (
        base: TokenCalculationScope
      ): TokenCalculationScope => ({
        calculateTokens: async (...args) =>
          waitForOwnerOperation(() => base.calculateTokens(...args), signal),
        calculateMessageTokens: async (text, id, input, tokenOptions) => {
          check();
          if (!options.slicing?.enabled || !input?.length)
            return waitForOwnerOperation(
              () => base.calculateMessageTokens(text, id, input, tokenOptions),
              signal
            );
          const prepared: typeof input = [];
          let estimated = false;
          for (const original of input) {
            check();
            // Shared pipeline inputs are full attachments; metadata-only consumers keep their estimate.
            if (
              original.type !== "image" ||
              !("source" in original || "path" in original)
            ) {
              prepared.push(original);
              continue;
            }
            const asset = toPipelineAttachment(original as AttachmentLike);
            const plan = await planFor(asset, options.slicing);
            if (plan)
              for (const { startY, endY } of plan.regions)
                prepared.push({
                  ...asset,
                  metadata: {
                    ...asset.metadata,
                    width: plan.width,
                    height: endY - startY,
                  },
                });
            else {
              prepared.push(original);
              const { width, height } = original.metadata ?? {};
              estimated ||=
                !width ||
                !height ||
                height / width >
                  effectiveImageSlicingConfig(options.slicing)
                    .aspectRatioThreshold;
            }
          }
          const result = await waitForOwnerOperation(
            () => base.calculateMessageTokens(text, id, prepared, tokenOptions),
            signal
          );
          check();
          return { ...result, isEstimated: result.isEstimated || estimated };
        },
      }),
      processImageSlices: async <T>(
        asset: PipelineAttachment,
        buffer: ArrayBuffer,
        context: ImageContext,
        process: (part: ArrayBuffer) => Promise<T[]>
      ): Promise<T[]> =>
        owner.observe(async () => {
          check();
          context.signal?.throwIfAborted();
          const config =
            options.slicing ??
            context.settings?.requestSettings?.longImageSlicing;
          if (!config?.enabled) return process(buffer);
          const plan = await planFor(asset, config, buffer);
          check();
          context.signal?.throwIfAborted();
          if (!plan || plan.regions.length < 2) return process(buffer);
          try {
            return await this.slices(
              buffer,
              plan,
              context.signal
                ? AbortSignal.any([signal, context.signal])
                : signal,
              process
            );
          } catch (error) {
            check();
            context.signal?.throwIfAborted();
            options.logger.warn("长图切分失败，整组回退到原图", {
              assetId: asset.id,
              error,
            });
            plans.set(
              JSON.stringify([
                asset.source,
                effectiveImageSlicingConfig(config),
              ]),
              Promise.resolve({
                ...plan,
                regions: [{ startY: 0, endY: plan.height }],
                lines: [],
              })
            );
            return process(buffer);
          }
        }),
      dispose: () =>
        (disposal ??= Promise.allSettled([
          owner.dispose(),
          attachments.dispose(),
          ...plans.values(),
        ]).then(() => {
          plans.clear();
        })),
    };
  }
  async shutdown() {
    this.closing = true;
    this.results.clear();
    this.resultBytes = 0;
    for (const image of this.active) image.close();
    await this.tail;
  }
}
