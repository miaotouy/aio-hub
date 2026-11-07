// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { version } from "../../../package.json";
import {
  ChatContextConfiguration,
  mergeContextDefaults,
} from "./context-configuration";
import { ChatTranscriptionMediaRuntime } from "./transcription-media-runtime";
import { assetPath } from "../../background-runtime/host/asset-path";
import {
  transcriptionResultPath,
  transcriptionResultReference,
} from "../../background-runtime/host/transcription-result";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
import { AudioTranscriptionEngineCore } from "../../tools/transcription/core/audio";
import { VideoTranscriptionEngineCore } from "../../tools/transcription/core/video";
import { DocxTranscriptionEngineCore } from "../../tools/transcription/core/docx";
import { getModelParams } from "../../tools/transcription/core/config";
import { DEFAULT_TRANSCRIPTION_CONFIG } from "../../tools/transcription/defaults";
import { createDocxParser } from "../../utils/docx-core";
import { isDocxAssetLike } from "../../utils/document-types";
import { createModuleLogger } from "../logging";
import type {
  TranscriptionConfig,
  TranscriptionTask,
  EngineResult,
} from "../../tools/transcription/types";
import type { TranscriptionRequestPorts } from "../../tools/transcription/core/ports";
import type { ChannelModelServices } from "../../llm-apis/execution/modelServices";
import type { BackgroundContextHostCapabilities } from "../../background-runtime/host/capabilities";
const logger = createModuleLogger("backend/chat/transcription");
interface ExecuteOptions {
  assetId: string;
  /** Supplied by the saved-state chat owner, matching the existing task override semantics. */
  overrideConfig?: Partial<TranscriptionConfig>;
  fallbackModelIdentifier?: string;
  signal?: AbortSignal;
}
/** Internal execution owner for audio, video and DOCX. Results outlive windows through the native asset catalog. */
export class ChatTranscriptionRuntime {
  readonly media: ChatTranscriptionMediaRuntime;
  private configuration: ChatContextConfiguration;
  private operations = new Map<
    string,
    { controller: AbortController; task: Promise<unknown> }
  >();
  private closing = false;
  private stopping?: Promise<void>;
  constructor(
    root: string,
    private host: BackgroundContextHostCapabilities,
    private models: () => Pick<ChannelModelServices, "createScope"> | undefined,
    media?: ChatTranscriptionMediaRuntime
  ) {
    this.configuration = new ChatContextConfiguration(root);
    this.media = media ?? new ChatTranscriptionMediaRuntime(root, host);
  }
  execute(options: ExecuteOptions) {
    if (this.closing) return Promise.reject(new Error("后台转写服务正在退出"));
    if (!/^[a-zA-Z0-9_-]{1,256}$/.test(options.assetId))
      return Promise.reject(new Error("转写资产标识无效"));
    if (this.operations.has(options.assetId))
      return Promise.reject(new Error("该资产正在转写，请等待当前任务完成"));
    options = {
      ...options,
      overrideConfig: options.overrideConfig
        ? structuredClone(options.overrideConfig)
        : undefined,
    };
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      ...(options.signal ? [options.signal] : []),
    ]);
    const task = this.run(options, signal);
    this.operations.set(options.assetId, { controller, task });
    void task.then(
      () => this.operations.delete(options.assetId),
      () => this.operations.delete(options.assetId)
    );
    return task;
  }
  private async run(options: ExecuteOptions, signal: AbortSignal) {
    if (!this.host.getAssetById || !this.host.publishTranscriptionResult)
      throw new Error("后台转写资产服务尚未连接");
    const [asset, root, saved] = await Promise.all([
      waitForOwnerOperation(
        () => this.host.getAssetById!(options.assetId, signal),
        signal
      ),
      waitForOwnerOperation(() => this.host.getAssetRoot(signal), signal),
      this.configuration.read("transcription/config.json", signal),
    ]);
    signal.throwIfAborted();
    if (!asset) throw new Error("转写资产已删除");
    if (!["audio", "video"].includes(asset.type) && !isDocxAssetLike(asset))
      throw new Error("该类型的后台转写正在接入，请使用已有转写入口");
    const config = mergeContextDefaults(
      DEFAULT_TRANSCRIPTION_CONFIG,
      saved ?? {}
    ) as TranscriptionConfig;
    if (!config.modelIdentifier)
      config.modelIdentifier = options.fallbackModelIdentifier || "";
    const task: TranscriptionTask = {
      id: crypto.randomUUID(),
      assetId: asset.id,
      assetType: asset.type as TranscriptionTask["assetType"],
      path: asset.path,
      mimeType: asset.mimeType,
      filename: asset.name,
      status: "processing",
      retryCount: 0,
      createdAt: Date.now(),
      startedAt: Date.now(),
      overrideConfig: options.overrideConfig,
    };
    const context = { task, config, signal };
    let modelScope:
      Awaited<ReturnType<ChannelModelServices["createScope"]>> | undefined;
    let mediaScope:
      | Awaited<ReturnType<ChatTranscriptionMediaRuntime["createScope"]>>
      | undefined;
    try {
      const models = this.models();
      if (!models) throw new Error("后台模型服务尚未连接");
      modelScope = await models.createScope({
        signal,
        headers: {
          appName: "AIO Hub",
          appVersion: version,
          userAgent: `AIOHub/${version}`,
          secChUa: '"AIO Hub"',
          secChUaPlatform: os.platform(),
          acceptLanguage: Intl.DateTimeFormat().resolvedOptions().locale,
        },
      });
      signal.throwIfAborted();
      const profiles = modelScope.getProfiles();
      const read = async (relative: string): Promise<ArrayBuffer> => {
        signal.throwIfAborted();
        const filename = await assetPath(root, relative);
        const handle = await fs.open(filename, "r");
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.size > 64 * 1024 * 1024)
            throw new Error("转写输入需为 64 MiB 内的普通文件");
          const buffer = new ArrayBuffer(stat.size + 1);
          const bytes = new Uint8Array(buffer);
          let size = 0;
          while (size < bytes.length) {
            signal.throwIfAborted();
            const chunk = await handle.read(
              bytes,
              size,
              bytes.length - size,
              null
            );
            if (!chunk.bytesRead) break;
            size += chunk.bytesRead;
          }
          if (size > stat.size) throw new Error("转写输入在读取期间发生变化");
          await assetPath(root, relative);
          signal.throwIfAborted();
          return buffer.slice(0, size);
        } finally {
          await handle.close();
        }
      };
      const ports: TranscriptionRequestPorts = {
        assets: {
          getAssetBasePath: async () => {
            signal.throwIfAborted();
            return root;
          },
          getAssetById: (id) =>
            waitForOwnerOperation(
              () => this.host.getAssetById!(id, signal),
              signal
            ),
          getAssetBinary: read,
          getAssetBase64: async (relative) =>
            Buffer.from(await read(relative)).toString("base64"),
        },
        sendRequest: (request) => {
          signal.throwIfAborted();
          return modelScope!.sendRequest(request);
        },
        getProfileById: (id) => profiles.find((profile) => profile.id === id),
        getNetworkStrategy: () => "background",
        logger,
      };
      let result: EngineResult;
      if (isDocxAssetLike(asset)) {
        result = await new DocxTranscriptionEngineCore({
          ...ports,
          parseDocx: createDocxParser({
            input: (bytes) => ({ buffer: Buffer.from(bytes) }),
            sanitizeHtml: () => "",
          }),
        }).execute(context);
      } else {
        mediaScope = await this.media.createScope({ signal });
        const mediaPorts = { ...ports, ...mediaScope.ports };
        result = await (
          asset.type === "audio"
            ? new AudioTranscriptionEngineCore(mediaPorts)
            : new VideoTranscriptionEngineCore(mediaPorts)
        ).execute(context);
      }
      signal.throwIfAborted();
      const relative = transcriptionResultPath(asset),
        filename = await assetPath(root, relative);
      const text = Buffer.from(result.text, "utf8");
      if (text.byteLength > 32 * 1024 * 1024)
        throw new Error("转写结果超过 32 MiB");
      const reference = transcriptionResultReference({
        assetId: asset.id,
        path: relative,
        updatedAt: new Date().toISOString(),
        provider:
          getModelParams(context, task.assetType).modelIdentifier || "docx",
        ...(result.warning || result.isEmpty
          ? { warning: result.warning || "模型返回空内容" }
          : {}),
      });
      const temporary = `${filename}.${crypto.randomUUID()}.tmp`;
      await fs.mkdir(path.dirname(filename), { recursive: true });
      try {
        await assetPath(root, path.relative(root, temporary));
        await fs.writeFile(temporary, text, { flag: "wx" });
        await assetPath(root, relative);
        signal.throwIfAborted();
        // Publication is an admitted write: cancellation drains both bytes and catalog acknowledgement.
        await fs.rename(temporary, filename);
        const published = await this.host.publishTranscriptionResult(reference);
        Object.assign(task, {
          status: "completed",
          completedAt: Date.now(),
          resultPath: relative,
          resultText: result.text,
          warning: result.warning,
        });
        return { asset: published, result, task };
      } finally {
        await assetPath(root, path.relative(root, temporary));
        await fs.rm(temporary, { force: true });
      }
    } finally {
      await Promise.all([mediaScope?.dispose(), modelScope?.dispose()]);
    }
  }
  shutdown(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.closing = true;
    const operations = [...this.operations.values()];
    for (const operation of operations) operation.controller.abort();
    return (this.stopping = (async () => {
      await Promise.allSettled(operations.map((operation) => operation.task));
      await this.media.shutdown();
    })());
  }
}
