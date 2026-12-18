// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createModuleLogger } from "../backend/logging";
import type { Asset } from "../types/asset-management";
import type { LlmProxySettings } from "../llm-apis/transports/capabilities";
import type { LlmResponse } from "../llm-apis/types";
import type { MediaAssetOutput } from "../shared/runtime/media-generation";
import { downloadGeneratedMedia } from "../tools/media-generator/services/downloadGeneratedMedia";
import { storeGeneratedMedia } from "../tools/media-generator/services/storeGeneratedMedia";
import type { AssetManager } from "./assets/asset-manager";
import type { ChannelTaskChatOptions } from "./channel-task-protocol";
import { llmHttpFetch } from "./host/network/node-fetch";

const logger = createModuleLogger("media-generator/assets");

/** Store in the same asset catalog the workbench, gallery and chat use. */
export function createMediaAssetImporter(
  manager: Pick<AssetManager, "run">,
  resolveProxy: (url: string) => Promise<string>
) {
  return async (
    output: MediaAssetOutput,
    options: ChannelTaskChatOptions,
    response: LlmResponse,
    signal: AbortSignal,
    proxy: LlmProxySettings
  ) => {
    if (options.mediaOperation) {
      // Explicit generation methods return the requested media type only.
      response = {
        ...response,
        images: output.type === "image" ? response.images : undefined,
        videos: output.type === "video" ? response.videos : undefined,
        audios:
          output.type === "speech" || output.type === "music"
            ? response.audios
            : undefined,
      };
    }
    const params = generationParameters({ ...options, ...options.params });
    return storeGeneratedMedia(
      {
        output,
        params,
        prompt: options.prompt ?? "",
        negativePrompt: options.negativePrompt,
        profileId: options.profileId,
        modelId: options.modelId,
      },
      response,
      {
        download: (url, signal) =>
          downloadGeneratedMedia(
            url,
            signal,
            proxy,
            (address, init, settings) =>
              llmHttpFetch(address, init, settings, resolveProxy)
          ),
        importBytes: async (bytes, originalName, options) =>
          (await manager.run("import_asset_from_bytes", {
            bytes: new Uint8Array(bytes),
            originalName,
            options,
          })) as Asset,
        async writeDerived(asset, metadata) {
          await manager.run("save_asset_generation", {
            assetId: asset.id,
            metadata,
          });
        },
        logger,
      },
      signal
    );
  };
}

// Save editable generation settings and attachment references, without embedding
// the prepared conversation or binary inputs inside every output file.
function generationParameters(options: Record<string, unknown>) {
  const {
    messages,
    inputAttachments,
    params,
    inspectorContext,
    mask,
    audio_base64,
    audioBase64,
    imageBase64,
    videoBase64,
    ...settings
  } = options;
  return {
    ...settings,
    ...(Array.isArray(inputAttachments)
      ? {
          inputAttachments: inputAttachments.flatMap((item) => {
            if (
              !item ||
              typeof item !== "object" ||
              typeof item.id !== "string" ||
              item.id.startsWith("agent-asset-entry://")
            )
              return [];
            const { id, name, mimeType, type, size, role } = item;
            return [{ id, name, mimeType, type, size, role }];
          }),
        }
      : {}),
  };
}
