// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createModuleLogger } from "../backend/logging";
import type { Asset } from "../types/asset-management";
import type { LlmResponse } from "../llm-apis/types";
import type { MediaAssetOutput } from "../shared/runtime/media-generation";
import { storeGeneratedMedia } from "../tools/media-generator/services/storeGeneratedMedia";
import type { AssetManager } from "./assets/asset-manager";
import type { ChannelTaskChatOptions } from "./channel-task-protocol";
import { writeAtomic } from "./host/application-files";
import { assetPath } from "./host/asset-path";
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
    signal: AbortSignal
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
        download: async (url, signal) => {
          // Provider output can point to a CDN, but must never be interpreted as a host file path.
          for (let redirects = 0; ; redirects++) {
            const reply = await llmHttpFetch(
              url,
              { method: "GET", signal },
              {
                bodyKind: "raw",
                expandJson: false,
                relaxIdCerts: false,
                proxy: { mode: "system" },
              },
              resolveProxy
            );
            const location = reply.headers.get("location");
            if (
              [301, 302, 303, 307, 308].includes(reply.status) &&
              location &&
              redirects < 5
            ) {
              await reply.body?.cancel();
              url = new URL(location, url).href;
              continue;
            }
            if (!reply.ok) {
              await reply.body?.cancel();
              throw new Error(`下载远程媒体失败（HTTP ${reply.status}）`);
            }
            return reply.arrayBuffer();
          }
        },
        importBytes: async (bytes, originalName, options) =>
          (await manager.run("import_asset_from_bytes", {
            bytes: new Uint8Array(bytes),
            originalName,
            options,
          })) as Asset,
        async writeDerived(asset, metadata) {
          const now = new Date().toISOString();
          const relative = `derived/media-generator/${now.slice(0, 10)}/${asset.id}.json`;
          const target = await assetPath(
            (await manager.run("get_asset_base_path")) as string,
            relative
          );
          await writeAtomic(target, JSON.stringify(metadata, null, 2));
          await manager.run("update_asset_derived_data", {
            assetId: asset.id,
            key: "generation",
            data: {
              path: relative,
              updatedAt: now,
              provider: "media-generator",
            },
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
              typeof item.id !== "string"
            )
              return [];
            const { id, name, mimeType, type, size, role } = item;
            return [{ id, name, mimeType, type, size, role }];
          }),
        }
      : {}),
  };
}
