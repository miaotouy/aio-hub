// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import {
  runCapturedProcess,
  type CapturedProcess,
} from "../host/process-runner";
import { llmHttpFetch } from "../host/network/node-fetch";
import { NodeModelPreferences } from "../host/model-preferences";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
import { setTimeout as delay } from "node:timers/promises";
import { ChatContextConfiguration } from "../../backend/chat/context-configuration";
import { createCloudOcrRecognizer } from "../../backend/ocr/cloud";
import { createVlmOcrRecognizer } from "../../backend/ocr/vlm";
import type {
  ImageBlock,
  OcrEngineConfig,
  OcrResult,
} from "../../shared/ocr/types";
import type { OcrRunOptions } from "../../shared/ocr/platform";
import type { OcrProfile } from "../../shared/ocr/cloud";
import type { ImageTranscriptionPorts } from "../../backend/transcription/ports";
import type { PluginOcrRunner } from "../../shared/runtime/plugin-ocr-client";
import { imageBlockToOcrImage } from "../../shared/ocr/image-input";
interface NativeRuntime {
  run(command: string, configuration: string): Promise<string>;
  cancel(): void;
}
interface Addon {
  ImageCaptureRuntime: new () => NativeRuntime;
}
type Ports = Pick<
  ImageTranscriptionPorts<ArrayBuffer>,
  | "sendRequest"
  | "getProfileById"
  | "getImageDimensions"
  | "resizeImage"
  | "logger"
>;
/** Backend-owned OCR. Native recognition shares the existing Rust implementation through N-API. */
export class NodeTranscriptionOcr {
  private configuration: ChatContextConfiguration;
  private preferences: NodeModelPreferences;
  private scopes = new Set<() => Promise<void>>();
  private tesseract = new Set<Promise<unknown>>();
  private closing = false;
  private stopping?: Promise<void>;
  constructor(
    root: string,
    private runtimeRoot: string,
    private resolveProxy?: (url: string) => Promise<string>,
    private run: CapturedProcess = runCapturedProcess,
    private loadAddon = (filename: string): Addon =>
      createRequire(import.meta.url)(filename),
    private pluginOcr?: PluginOcrRunner
  ) {
    this.configuration = new ChatContextConfiguration(root);
    this.preferences = new NodeModelPreferences(root);
  }
  createScope(ports: Ports, parent?: AbortSignal) {
    if (this.closing) throw new Error("后台 OCR 服务正在退出");
    const lifetime = new AbortController();
    const signal = AbortSignal.any([
      lifetime.signal,
      ...(parent ? [parent] : []),
    ]);
    const pending = new Set<Promise<unknown>>();
    let cloudProfiles: Promise<OcrProfile[]> | undefined;
    let preferences: ReturnType<NodeModelPreferences["load"]> | undefined;
    let disposal: Promise<void> | undefined;
    const cloud = createCloudOcrRecognizer(async (url, init) => {
      const { proxy } = await (preferences ??= this.preferences.load(signal));
      const operationSignal = AbortSignal.any([
        signal,
        AbortSignal.timeout(120000),
        ...(init.signal ? [init.signal] : []),
      ]);
      try {
        return await llmHttpFetch(
          url,
          {
            ...init,
            body:
              init.body === undefined
                ? undefined
                : new TextEncoder().encode(String(init.body)),
            signal: operationSignal,
          },
          { proxy, bodyKind: "raw", expandJson: false, relaxIdCerts: false },
          this.resolveProxy ??
            (async () => {
              throw new Error("系统代理服务尚未连接");
            })
        );
      } catch {
        operationSignal.throwIfAborted();
        throw new Error("云端 OCR 请求失败，请检查服务地址、网络和代理设置");
      }
    });
    const vlm = createVlmOcrRecognizer<ImageBlock>({
      ...ports,
      getImageBinary: async (block) => {
        const bytes = Buffer.from(
          block.dataUrl.slice(block.dataUrl.indexOf(",") + 1),
          "base64"
        );
        const buffer = new ArrayBuffer(bytes.length);
        new Uint8Array(buffer).set(bytes);
        return buffer;
      },
    });
    const execute = async (
      blocks: ImageBlock[],
      config: OcrEngineConfig,
      options: OcrRunOptions
    ): Promise<OcrResult[]> => {
      const combined = AbortSignal.any([
        signal,
        ...(options.signal ? [options.signal] : []),
      ]);
      combined.throwIfAborted();
      if (blocks.length > 64) throw new Error("OCR 单批最多识别 64 张图片");
      let total = 0;
      const images = blocks.map((block) => {
        if (!/^data:image\/(?:png|jpeg|webp|bmp);base64,/.test(block.dataUrl))
          throw new Error("OCR 图片编码无效");
        const base64 = block.dataUrl.slice(block.dataUrl.indexOf(",") + 1);
        if (base64.length > 44 * 1024 * 1024)
          throw new Error("OCR 单张图片超过 32 MiB");
        const bytes = Buffer.from(base64, "base64");
        total += bytes.length;
        if (
          bytes.toString("base64") !== base64 ||
          bytes.length > 32 * 1024 * 1024 ||
          total > 64 * 1024 * 1024
        )
          throw new Error("OCR 图片无效或总量超过 64 MiB");
        return base64;
      });
      const results: OcrResult[] = blocks.map((block) => ({
        blockId: block.id,
        imageId: block.imageId,
        text: "",
        status: "pending",
      }));
      if (!blocks.length) return results;
      options.onProgress?.(results);
      if (config.type === "plugin") {
        if (!this.pluginOcr)
          throw new Error("OCR 插件服务暂不可用，请检查插件运行状态后重试");
        return this.pluginOcr(blocks.map(imageBlockToOcrImage), config, {
          ...options,
          signal: combined,
        });
      }
      if (config.type === "tesseract") {
        const output = await this.recognizeTesseract(
          images,
          config.language,
          config.concurrency ?? 4,
          combined
        );
        combined.throwIfAborted();
        output.forEach((value, i) =>
          Object.assign(
            results[i],
            value.error
              ? { status: "error", error: value.error }
              : {
                  status: "success",
                  text: value.text,
                  confidence: value.confidence,
                }
          )
        );
        options.onProgress?.(results);
        return results;
      }
      let profile: OcrProfile | undefined;
      if (config.type === "cloud") {
        const profiles = await (cloudProfiles ??= this.configuration
          .read("ocr-service/profiles.json", signal)
          .then((value) => {
            if (value?.profiles !== undefined && !Array.isArray(value.profiles))
              throw new Error("云端 OCR 配置无效，请重新保存");
            return (value?.profiles ?? []) as OcrProfile[];
          }));
        profile = profiles.find((value) => value.id === config.activeProfileId);
        if (!profile || !profile.enabled)
          throw new Error("请先配置并启用所选的云端 OCR 服务");
      }
      if (config.type === "native") {
        combined.throwIfAborted();
        const addon = this.loadAddon(
          path.join(this.runtimeRoot, "native-runtime/knowledge-addon.node")
        );
        const native = new addon.ImageCaptureRuntime();
        const cancel = () => native.cancel();
        combined.addEventListener("abort", cancel, { once: true });
        try {
          await native.run("check_native_ocr_availability", "{}");
          for (let index = 0; index < blocks.length; index++) {
            combined.throwIfAborted();
            results[index].status = "processing";
            options.onProgress?.([...results]);
            try {
              const result = JSON.parse(
                await native.run(
                  "native_ocr",
                  JSON.stringify({ imageData: blocks[index].dataUrl })
                )
              );
              if (typeof result.text !== "string")
                throw new Error("原生 OCR 返回结果无效");
              Object.assign(results[index], {
                text: result.text.trim(),
                confidence: result.confidence,
                status: "success",
              });
            } catch (error) {
              combined.throwIfAborted();
              Object.assign(results[index], {
                status: "error",
                error:
                  error instanceof Error ? error.message : "原生 OCR 识别失败",
              });
            }
            options.onProgress?.([...results]);
          }
          combined.throwIfAborted();
          return results;
        } finally {
          combined.removeEventListener("abort", cancel);
          native.cancel();
        }
      }
      const concurrency =
        config.type === "vlm"
          ? (config.concurrency ?? 3)
          : profile!.concurrency || 3;
      const pause =
        config.type === "vlm" ? (config.delay ?? 0) : profile?.delay || 0;
      if (
        !Number.isInteger(concurrency) ||
        concurrency < 1 ||
        concurrency > 16 ||
        !Number.isFinite(pause) ||
        pause < 0 ||
        pause > 60000
      )
        throw new Error("OCR 并发或延迟设置无效");
      let next = 0;
      const workers = Array.from(
        { length: Math.min(concurrency, blocks.length) },
        async () => {
          let first = true;
          for (;;) {
            const index = next++;
            if (index >= blocks.length) break;
            if (combined.aborted) {
              results[index].status = "cancelled";
              continue;
            }
            results[index].status = "processing";
            options.onProgress?.([...results]);
            try {
              if (!first && pause)
                await delay(pause, undefined, { signal: combined });
              combined.throwIfAborted();
              if (config.type === "vlm")
                results[index].text = await vlm(
                  blocks[index],
                  config,
                  combined
                );
              else
                results[index].text = (
                  await cloud.recognize(images[index], profile!, combined)
                ).trim();
              results[index].status = combined.aborted
                ? "cancelled"
                : "success";
            } catch (error) {
              results[index].status = combined.aborted ? "cancelled" : "error";
              if (!combined.aborted)
                results[index].error =
                  error instanceof Error ? error.message : "OCR 识别失败";
            }
            first = false;
            options.onProgress?.([...results]);
          }
        }
      );
      // An observer failure must still drain the other admitted recognition calls.
      const settled = await Promise.allSettled(workers);
      const failed = settled.find((value) => value.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
      combined.throwIfAborted();
      return results;
    };
    const dispose = () => {
      if (disposal) return disposal;
      lifetime.abort();
      cloud.clear();
      return (disposal = Promise.allSettled(pending).then(() => {
        cloud.clear();
        this.scopes.delete(dispose);
      }));
    };
    this.scopes.add(dispose);
    return {
      dispose,
      listOcrExtensions: () => [],
      runOcr: (
        blocks: ImageBlock[],
        config: OcrEngineConfig,
        options: OcrRunOptions = {}
      ) => {
        try {
          signal.throwIfAborted();
        } catch (error) {
          return Promise.reject(error);
        }
        const operation = execute(
          blocks.map((block) => ({ ...block })),
          structuredClone(config),
          options
        );
        pending.add(operation);
        void operation.then(
          () => pending.delete(operation),
          () => pending.delete(operation)
        );
        return operation;
      },
    };
  }
  private get tesseractLanguageDirectory(): string {
    return path.join(this.runtimeRoot, "ocr-runtime/languages");
  }
  async listTesseractLanguages(): Promise<string[]> {
    const entries = await fs.readdir(this.tesseractLanguageDirectory, {
      withFileTypes: true,
    });
    return entries
      .flatMap((entry) => {
        const code = /^([A-Za-z0-9_]+)\.traineddata\.gz$/.exec(entry.name)?.[1];
        return entry.isFile() && code ? [code] : [];
      })
      .sort();
  }
  private async recognizeTesseract(
    images: string[],
    language: string,
    concurrency: number,
    signal: AbortSignal
  ): Promise<Array<{ text?: string; confidence?: number; error?: string }>> {
    if (
      !/^[A-Za-z0-9_]+(?:\+[A-Za-z0-9_]+)*$/.test(language) ||
      !Number.isInteger(concurrency) ||
      concurrency < 1 ||
      concurrency > 4
    )
      throw new Error("Tesseract 语言或并发设置无效");
    for (const code of language.split("+")) {
      try {
        await fs.access(
          path.join(this.tesseractLanguageDirectory, code + ".traineddata.gz")
        );
      } catch {
        throw new Error("缺少 Tesseract 语言文件，请检查应用资源：" + code);
      }
    }
    while (this.tesseract.size >= 2)
      await waitForOwnerOperation(
        () =>
          Promise.race([...this.tesseract].map((task) => task.catch(() => {}))),
        signal
      );
    signal.throwIfAborted();
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key, value]) =>
          [
            "PATH",
            "Path",
            "SystemRoot",
            "WINDIR",
            "TEMP",
            "TMP",
            "LANG",
            "LC_ALL",
          ].includes(key) && value !== undefined
      )
    ) as Record<string, string>;
    const operation = this.run(
      process.execPath,
      [
        ...(process.versions.bun ? ["--no-env-file"] : []),
        path.join(this.runtimeRoot, "ocr-runtime/worker.mjs"),
      ],
      {
        signal,
        cwd: this.runtimeRoot,
        timeoutMs: 120000,
        ownedProcessTree: true,
        inheritEnv: false,
        env,
        maxOutputBytes: 32 * 1024 * 1024,
        input: JSON.stringify({ images, language, concurrency }),
      }
    );
    this.tesseract.add(operation);
    try {
      const result = await operation;
      signal.throwIfAborted();
      if (result.exitCode !== 0)
        throw new Error("Tesseract 识别服务失败，请检查应用资源与图片格式");
      const values: unknown = JSON.parse(result.stdout);
      if (
        !Array.isArray(values) ||
        values.length !== images.length ||
        values.some(
          (value) =>
            !value ||
            (typeof value.text !== "string" && typeof value.error !== "string")
        )
      )
        throw new Error("Tesseract 识别结果无效");
      return values;
    } finally {
      this.tesseract.delete(operation);
    }
  }
  shutdown(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.closing = true;
    return (this.stopping = Promise.all(
      [...this.scopes].map((dispose) => dispose())
    ).then(() => {}));
  }
}
