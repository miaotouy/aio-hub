// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  createBackendToolsClient,
  type ToolTaskObserver,
} from "@/shared/runtime/tool-client";
import {
  ASSET_MANAGEMENT_TOOL_ID,
  ASSET_QUERY_COMMANDS,
  type AssetCommand,
} from "@/shared/runtime/assets";
import type { ToolArguments } from "@/shared/runtime/tools";
import { backgroundJsRuntimeBridge } from "./background-js-runtime-bridge";
import { createModuleLogger } from "@/utils/logger";
import { convertArrayBufferToBase64 } from "@/utils/base64";
import type {
  Asset,
  AssetImportResult,
  GalleryModule,
  GalleryFilters,
  GalleryQuery,
  GalleryPage,
  GalleryCleanupPreview,
  GalleryCleanupTarget,
  GalleryCleanupResult,
  GalleryFavoriteResult,
} from "@/types/asset-management";
const logger = createModuleLogger("AssetImport");
const COMPACT_BYTES_MIN = 64 * 1024;
function isByteArray(value: unknown): value is number[] {
  if (!Array.isArray(value)) return false;
  for (const byte of value)
    if (!Number.isInteger(byte) || byte < 0 || byte > 255) return false;
  return true;
}
const client = createBackendToolsClient({
  call: (method, payload) =>
    backgroundJsRuntimeBridge.call(method, payload, 120000),
});

export const galleryAssets = {
  saveGeneration: (assetId: string, metadata: object) =>
    invokeAsset<Asset>("save_asset_generation", { assetId, metadata }),
  list: (query: GalleryQuery) =>
    invokeAsset<GalleryPage>("list_gallery_assets", { ...query }),
  setFavorite: (
    assetId: string,
    favorite: boolean,
    sourceModule?: GalleryModule,
    confirmDelete = false
  ) =>
    invokeAsset<GalleryFavoriteResult>("set_asset_favorite", {
      assetId,
      favorite,
      sourceModule,
      confirmDelete,
    }),
  setDiscarded: (
    assetId: string,
    sourceModule: GalleryModule,
    discarded: boolean
  ) =>
    invokeAsset<Asset>("set_gallery_discarded", {
      assetId,
      sourceModule,
      discarded,
    }),
  removeSource: (assetId: string, sourceModule: GalleryModule) =>
    invokeAsset<Asset | null>("remove_gallery_source", {
      assetId,
      sourceModule,
    }),
  previewCleanup: (filters: GalleryFilters = {}) =>
    invokeAsset<GalleryCleanupPreview>("preview_gallery_cleanup", {
      ...filters,
    }),
  commitCleanup: (targets: readonly GalleryCleanupTarget[]) =>
    invokeAsset<GalleryCleanupResult>("commit_gallery_cleanup", { targets }),
};
/** Detaching an observer leaves accepted writes owned by the backend. */
export async function invokeAsset<T = unknown>(
  command: AssetCommand,
  args: Record<string, unknown> = {},
  observer?: ToolTaskObserver & { operationId?: string }
): Promise<T> {
  const isImport =
    command === "import_asset_from_path" ||
    command === "import_asset_from_bytes";
  const started = performance.now();
  let serializedAt = started;
  let taskId: string | undefined;
  const operationId = isImport
    ? (observer?.operationId ?? crypto.randomUUID())
    : undefined;
  try {
    observer?.signal?.throwIfAborted();
    // Keep large byte inputs as one JSON string through transport and task fingerprinting.
    // The worker transfers its buffer, so give it an owned copy of the caller's exact view.
    const compactBytes =
      command === "import_asset_from_bytes" &&
      args.bytesBase64 == null &&
      ((args.bytes instanceof Uint8Array &&
        args.bytes.byteLength >= COMPACT_BYTES_MIN) ||
        (Array.isArray(args.bytes) &&
          args.bytes.length >= COMPACT_BYTES_MIN &&
          isByteArray(args.bytes)));
    const { bytes, ...withoutBytes } = args;
    const payload = JSON.parse(
      JSON.stringify(compactBytes ? withoutBytes : args, (_key, value) =>
        value instanceof Uint8Array ? Array.from(value) : value
      )
    ) as ToolArguments;
    if (compactBytes)
      payload.bytesBase64 = await convertArrayBufferToBase64(
        new Uint8Array(bytes as Uint8Array | number[])
      );
    serializedAt = performance.now();
    const result = await ((ASSET_QUERY_COMMANDS as readonly string[]).includes(
      command
    )
      ? client.query<T>(ASSET_MANAGEMENT_TOOL_ID, command, payload)
      : client.execute<T>(
          ASSET_MANAGEMENT_TOOL_ID,
          command,
          payload,
          isImport
            ? {
                ...observer,
                operationId,
                onProgress(task) {
                  taskId = task.id;
                  observer?.onProgress?.(task);
                },
              }
            : observer
        ));
    if (isImport) {
      const asset =
        command === "import_asset_from_path"
          ? (result as AssetImportResult).asset
          : (result as Asset);
      logger.info("资产导入请求完成", {
        command,
        operationId,
        taskId,
        assetId: asset?.id,
        firstImportId: asset?.metadata?.importTiming?.importId,
        serializationMs: Math.round((serializedAt - started) * 100) / 100,
        totalMs: Math.round((performance.now() - started) * 100) / 100,
      });
    }
    return result;
  } catch (error) {
    if (isImport)
      logger.warn("资产导入请求失败", {
        command,
        operationId,
        taskId,
        totalMs: Math.round((performance.now() - started) * 100) / 100,
        error,
      });
    throw error;
  }
}
