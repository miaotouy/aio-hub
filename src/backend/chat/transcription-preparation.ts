// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { ChatTranscriptionTasks } from "./transcription-tasks";
import { ContextDependencyError } from "../../shared/chat/context-errors";
import {
  needsTranscription,
  supportsTranscription,
  persistedTranscriptionStatus,
  transcriptionModelIdentifier,
} from "../../shared/chat/transcription-policy";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
import type { Asset } from "../../types/asset-management";
import type { LlmProfile } from "../../types/llm-profiles";
import type { ChatSettings } from "../../shared/chat/types/settings";
import type { TranscriptionConfig } from "../../shared/transcription/types";
import type { BackgroundContextHostCapabilities } from "../../background-runtime/host/capabilities";
export interface ChatTranscriptionPreparationOptions {
  operationId: string;
  assets: Asset[];
  modelId: string;
  profileId: string;
  settings: ChatSettings;
  profiles: LlmProfile[];
  forceAssetIds?: Set<string>;
  /** Generated result images may fall back to a receipt while an asset task continues. */
  optionalAssetIds?: Set<string>;
  signal?: AbortSignal;
}
/** Observes asset-owned work. A chat timeout or cancellation never revokes accepted transcription. */
export class ChatTranscriptionPreparation {
  constructor(
    private tasks: ChatTranscriptionTasks,
    private host: Pick<BackgroundContextHostCapabilities, "getAssetById">
  ) {}
  async ensure(
    input: ChatTranscriptionPreparationOptions
  ): Promise<Map<string, Asset>> {
    input.signal?.throwIfAborted();
    const assets = new Map(input.assets.map((asset) => [asset.id, asset]));
    if (!input.settings.transcription.enabled) return assets;
    const seconds = input.settings.transcription.timeout || 120;
    if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600)
      throw new ContextDependencyError(
        "附件转写等待时间无效，请重新保存聊天设置"
      );
    const observation = new AbortController();
    const timeout = AbortSignal.timeout(Math.ceil(seconds * 1000));
    const signal = AbortSignal.any([
      observation.signal,
      timeout,
      ...(input.signal ? [input.signal] : []),
    ]);
    const observe = <T>(operation: () => Promise<T>) =>
      waitForOwnerOperation(operation, signal);
    const read = async (id: string) => {
      if (!this.host.getAssetById) throw Error("后台资产服务尚未连接");
      const asset = await observe(() => this.host.getAssetById!(id, signal));
      if (!asset) throw Error("附件资产已删除，请重新选择附件");
      assets.set(id, asset);
      return asset;
    };
    const model = input.profiles
      .find((profile) => profile.id === input.profileId)
      ?.models.find((model) => model.id === input.modelId);
    const prepare = async (original: Asset) => {
      let task = await observe(() => this.tasks.activeForAsset(original.id));
      const asset = await read(original.id);
      if (
        !task &&
        (input.forceAssetIds?.has(asset.id) ||
          needsTranscription(asset, input.settings.transcription, model)) &&
        persistedTranscriptionStatus(asset) === "none"
      ) {
        const selected = transcriptionModelIdentifier(
          asset,
          input.settings,
          input
        );
        // Offline OCR and DOCX text extraction can execute with no selected model.
        const config = structuredClone(input.settings.transcription);
        const {
          enabled: _enabled,
          strategy: _strategy,
          forceTranscriptionAfter: _depth,
          autoInsertPlaceholder: _placeholder,
          smartPrioritizeTranscription: _prioritize,
          ...override
        } = config;
        const overrideConfig: TranscriptionConfig = {
          ...override,
          modelIdentifier: selected,
          image: { ...override.image, modelIdentifier: selected },
          audio: { ...override.audio, modelIdentifier: selected },
          video: { ...override.video, modelIdentifier: selected },
          document: { ...override.document, modelIdentifier: selected },
        };
        task = await observe(() =>
          this.tasks.admitOrObserve({
            operationId:
              "chat-" +
              createHash("sha256")
                .update(JSON.stringify([input.operationId, asset.id]))
                .digest("hex"),
            assetId: asset.id,
            overrideConfig,
          })
        );
      }
      if (task) {
        const terminal = await this.tasks.wait(task.id, signal);
        if (
          terminal.status === "cancelled" ||
          terminal.status === "interrupted"
        )
          throw Error("附件转写已停止，请重新发起转写");
      }
      await read(original.id);
    };
    try {
      await Promise.all(
        [...assets.values()]
          .filter(supportsTranscription)
          .map(async (asset) => {
            try {
              await prepare(asset);
            } catch (error) {
              input.signal?.throwIfAborted();
              if (!input.optionalAssetIds?.has(asset.id)) throw error;
              // Context rendering reports missing generated-image content using the receipt.
            }
          })
      );
      return assets;
    } catch (error) {
      input.signal?.throwIfAborted();
      throw new ContextDependencyError(
        timeout.aborted
          ? "等待附件转写超时，转写任务将继续运行，可完成后重新发送"
          : "附件转写准备失败，请检查资产与转写任务后重新发送",
        { cause: error }
      );
    } finally {
      observation.abort();
    }
  }
}
