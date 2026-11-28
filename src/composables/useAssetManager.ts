// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { invokeAsset } from "@/services/backend-assets-client";
import { getBrowserClipboard } from "@/platform/browser";

import { convertFileSrc, invoke } from "@/platform/native/core";
import { listen, emit } from "@/platform/native/events";
import { ref, computed, getCurrentInstance, onUnmounted } from "vue";
import { createModuleLogger } from "@/utils/logger";
import {
  sampleAudioWaveform,
  needsWaveformSampling,
} from "@/utils/audioSampler";
import type {
  Asset,
  AssetImportOptions,
  AssetType,
  AssetOrigin,
  AssetMetadata,
  AssetImportWarning,
  AssetImportResult,
  ListAssetsPaginatedPayload,
  PaginatedAssetsResponse,
  AssetStats,
  AssetSidecarAction,
} from "@/types/asset-management";
import { toolPresentationRegistry } from "@/presentation/tools";
import { customMessage } from "@/utils/customMessage";

// 缓存资产根目录，避免重复 IPC 调用
let assetBasePathRequest: Promise<string> | undefined;
const _audioWaveformTasks = new Map<string, Promise<Asset>>();

// 动态注册的附属操作
const _registeredSidecarActions = ref<AssetSidecarAction[]>([]);
let _isActionsInitialized = false;

function showAssetImportWarnings(warnings?: AssetImportWarning[]) {
  if (!warnings?.length) return;

  for (const warning of warnings) {
    customMessage.warning({
      message: warning.message || warning.title,
      duration: 12000,
      showClose: true,
    });
  }
}

/**
 * 重置资产根目录的缓存。
 * 当用户在设置中更改了资产路径时，需要调用此函数。
 */
export function resetAssetBasePathCache() {
  assetBasePathRequest = undefined;
}

/**
 * 资产管理核心引擎
 *
 * 包含所有与后端交互和无状态的业务逻辑。
 * 这个对象不依赖 Vue 的响应式系统，可以在任何地方安全地使用。
 */
export const assetManagerEngine = {
  /**
   * 获取资产存储根目录
   */
  getAssetBasePath: (): Promise<string> => {
    if (!assetBasePathRequest) {
      const request = invokeAsset<string>("get_asset_base_path").catch(
        (error: unknown) => {
          if (assetBasePathRequest === request)
            assetBasePathRequest = undefined;
          throw error;
        }
      );
      assetBasePathRequest = request;
    }
    return assetBasePathRequest;
  },

  /**
   * 从文件路径导入资产，并返回完整的后端导入结果
   */
  importAssetFromPathResult: async (
    originalPath: string,
    options?: AssetImportOptions
  ): Promise<AssetImportResult> => {
    return await invokeAsset<AssetImportResult>("import_asset_from_path", {
      originalPath,
      options,
    });
  },

  /**
   * 从文件路径导入资产
   */
  importAssetFromPath: async (
    originalPath: string,
    options?: AssetImportOptions
  ): Promise<Asset> => {
    const result = await assetManagerEngine.importAssetFromPathResult(
      originalPath,
      options
    );
    return result.asset;
  },

  /**
   * 从字节数据导入资产
   */
  importAssetFromBytes: async (
    bytes: ArrayBuffer,
    originalName: string,
    options?: AssetImportOptions
  ): Promise<Asset> => {
    const uint8Array = new Uint8Array(bytes);
    return await invokeAsset<Asset>("import_asset_from_bytes", {
      bytes: uint8Array,
      originalName,
      options,
    });
  },

  /**
   * 获取资产的二进制数据
   * 注意：对于大文件（>10MB），此方法由于 Tauri 的 JSON 序列化限制（Vec<u8> 转数组）会非常慢且阻塞主线程。
   * 建议优先使用 getAssetBase64。
   */
  getAssetBinary: async (relativePath: string): Promise<ArrayBuffer> => {
    const bytes = await invoke<number[]>("get_asset_binary", {
      relativePath,
    });
    return new Uint8Array(bytes).buffer;
  },

  /**
   * 获取资产的 Base64 编码数据
   * 相比 getAssetBinary，此方法在 Rust 侧直接转换，避免了巨大的 JSON 数字数组传输，效率更高。
   */
  getAssetBase64: async (relativePath: string): Promise<string> => {
    return await invoke<string>("get_asset_base64", {
      relativePath,
    });
  },

  /**
   * 将资产路径转换为可用的 URL（同步版本）
   * @param relativePath 相对于资产根目录的路径
   * @param basePath 资产根目录的绝对路径（必需）
   */
  convertToAssetProtocol: (relativePath: string, basePath: string): string => {
    try {
      // 资产数据可能来自历史会话或导入中的占位对象，此时路径尚未就绪。
      // 先返回空 URL，避免对 undefined 调用 replace 并让附件卡片继续显示占位图标。
      if (typeof relativePath !== "string" || !relativePath.trim()) {
        return "";
      }
      if (typeof basePath !== "string" || !basePath.trim()) {
        return "";
      }

      // 正斜杠兼容 POSIX、Windows 盘符和 UNC，保留根目录的前导分隔符。
      const normalizedBase = basePath.replace(/\\/g, "/").replace(/\/+$/, "");
      const normalizedRelative = relativePath
        .replace(/\\/g, "/")
        .replace(/^\/+/, "");
      const fullPath = `${normalizedBase}/${normalizedRelative}`;

      // 使用 Tauri v2 的 convertFileSrc
      return convertFileSrc(fullPath, "asset");
    } catch (error) {
      console.error("转换资产 URL 失败:", error, relativePath);
      return "";
    }
  },
  /**
   * 获取资产的显示 URL
   * 对于缩略图，使用 Blob URL 以便缓存和快速显示
   * 对于原图/视频，优先使用 asset:// 协议以支持流式加载和避免内存阻塞
   */
  getAssetUrl: async (asset: Asset, useThumbnail = false): Promise<string> => {
    try {
      if (useThumbnail && asset.thumbnailPath) {
        const basePath = await assetManagerEngine.getAssetBasePath();
        return assetManagerEngine.convertToAssetProtocol(
          asset.thumbnailPath,
          basePath
        );
      }

      // 获取原始文件，使用 asset:// 协议
      const basePath = await assetManagerEngine.getAssetBasePath();
      return assetManagerEngine.convertToAssetProtocol(asset.path, basePath);
    } catch (error) {
      console.error("获取资产 URL 失败:", error, asset);
      return "";
    }
  },

  /**
   * 根据资产类型获取图标
   */
  getAssetIcon: (asset: Asset): string => {
    switch (asset.type) {
      case "image":
        return "🖼️"; // 对于图片，返回 emoji，URL 由调用方单独获取
      case "audio":
        return "🎵";
      case "video":
        return "🎬";
      case "document":
        return "📄";
      default:
        return "📎";
    }
  },

  /**
   * 格式化文件大小
   */
  formatFileSize: (bytes: number): string => {
    if (bytes === 0) return "0 B";
    const units = ["B", "KB", "MB", "GB", "TB"];
    const i = Math.floor(Math.log(bytes) / Math.log(1024));
    return `${parseFloat((bytes / Math.pow(1024, i)).toFixed(2))} ${units[i]}`;
  },

  /**
   * @deprecated Use listAssetsPaginated instead.
   * 列出所有已导入的资产
   */
  listAllAssets: async (): Promise<Asset[]> => {
    return await invokeAsset<Asset[]>("list_all_assets");
  },

  /**
   * 为现有资产添加一个来源
   */
  addAssetSource: async (
    assetId: string,
    origin: AssetOrigin
  ): Promise<Asset> => {
    return await invokeAsset<Asset>("add_asset_source", { assetId, origin });
  },

  /**
   * 从资产中移除一个来源。如果这是最后一个来源，资产将被删除。
   * @returns {Promise<{deleted: boolean, asset: Asset | null}>} 返回操作结果，如果资产被删除，asset为null
   */
  removeAssetSource: async (
    assetId: string,
    sourceModule: string
  ): Promise<{ deleted: boolean; asset: Asset | null }> => {
    return await invokeAsset<{ deleted: boolean; asset: Asset | null }>(
      "remove_asset_source",
      {
        assetId,
        sourceModule,
      }
    );
  },

  /**
   * 完全删除资产（移除所有来源并删除文件）
   */
  removeAssetCompletely: async (assetId: string): Promise<void> => {
    return await invokeAsset<void>("remove_asset_completely", { assetId });
  },

  /**
   * 根据 ID 获取单个资产
   */
  getAssetById: async (assetId: string): Promise<Asset | null> => {
    return await invokeAsset<Asset | null>("get_asset_by_id", { assetId });
  },

  /**
   * 批量完全删除资产（移除所有来源并删除文件）
   * @returns {Promise<string[]>} 返回删除失败的资产 ID 列表
   */
  removeAssetsCompletely: async (assetIds: string[]): Promise<string[]> => {
    return await invokeAsset<string[]>("remove_assets_completely", {
      assetIds,
    });
  },

  /**
   * 分页、筛选和排序资产
   */
  listAssetsPaginated: async (
    payload: ListAssetsPaginatedPayload
  ): Promise<PaginatedAssetsResponse> => {
    return await invokeAsset<PaginatedAssetsResponse>("list_assets_paginated", {
      payload,
    });
  },

  /**
   * 获取资产统计信息
   */
  getAssetStats: async (): Promise<AssetStats> => {
    return await invokeAsset<AssetStats>("get_asset_stats");
  },

  /**
   * 重建哈希索引 (用于查重)
   */
  rebuildHashIndex: async (): Promise<string> => {
    return await invokeAsset<string>("rebuild_hash_index");
  },

  /**
   * 重建前端查询用的 Catalog 索引
   */
  rebuildCatalogIndex: async (): Promise<string> => {
    return await invokeAsset<string>("rebuild_catalog_index");
  },

  /**
   * 保存资产缩略图
   * @param assetId 资产 ID
   * @param base64Data Base64 编码的图片数据
   */
  saveAssetThumbnail: async (
    assetId: string,
    base64Data: string
  ): Promise<Asset> => {
    return await invokeAsset<Asset>("save_asset_thumbnail", {
      assetId,
      base64Data,
    });
  },

  /**
   * 更新音频资产的波形采样数据
   * @param assetId 资产 ID
   * @param waveform 0-255 的波形采样数组
   */
  updateAudioWaveform: async (
    assetId: string,
    waveform: number[]
  ): Promise<Asset> => {
    return await invokeAsset<Asset>("update_audio_waveform", {
      assetId,
      waveform,
    });
  },

  /**
   * 确保音频资产有波形采样数据
   * 如果资产是音频且没有波形数据，则自动在后台采样并保存
   * @param asset 资产对象
   * @returns 更新后的资产对象（如果发生了采样），或原资产
   */
  ensureAudioWaveform: async (asset: Asset): Promise<Asset> => {
    // 1. 如果传入的资产已经有波形数据，直接返回
    if (!needsWaveformSampling(asset)) return asset;

    // 2. 传入的资产没有波形，但可能后端数据库中已经存在（例如之前已采样并保存，但调用方持有的是旧快照）
    // 先尝试从后端获取最新的资产数据进行校验，避免重复采样
    try {
      const latestAsset = await assetManagerEngine.getAssetById(asset.id);
      if (latestAsset && !needsWaveformSampling(latestAsset)) {
        logger.debug("音频资产在后端已存在波形采样，无需重复生成", {
          assetId: asset.id,
          name: asset.name,
        });
        return latestAsset;
      }
    } catch (err) {
      logger.warn("尝试获取最新音频资产失败", {
        assetId: asset.id,
        error: err,
      });
    }

    const pendingTask = _audioWaveformTasks.get(asset.id);
    if (pendingTask) return pendingTask;

    const task = (async () => {
      try {
        logger.debug("开始为音频资产生成波形采样", {
          assetId: asset.id,
          name: asset.name,
        });

        // 获取资产 URL
        const url = await assetManagerEngine.getAssetUrl(asset);
        if (!url) {
          logger.warn("无法获取音频资产 URL", { assetId: asset.id });
          return asset;
        }

        // 采样
        const waveform = await sampleAudioWaveform(url);
        if (waveform.length === 0) {
          logger.warn("波形采样结果为空", { assetId: asset.id });
          return asset;
        }

        // 保存到后端
        const updatedAsset = await assetManagerEngine.updateAudioWaveform(
          asset.id,
          waveform
        );

        logger.debug("音频波形采样已保存", {
          assetId: asset.id,
          points: waveform.length,
        });

        return updatedAsset;
      } catch (error) {
        logger.error("音频波形采样失败", error as Error, {
          assetId: asset.id,
        });
        return asset;
      }
    })();

    _audioWaveformTasks.set(asset.id, task);

    try {
      return await task;
    } finally {
      if (_audioWaveformTasks.get(asset.id) === task) {
        _audioWaveformTasks.delete(asset.id);
      }
    }
  },

  /**
   * 初始化并收集所有工具提供的附属操作
   */
  initializeSidecarActions: () => {
    if (_isActionsInitialized) return;

    for (const action of toolPresentationRegistry.getAssetSidecarActions()) {
      if (
        !_registeredSidecarActions.value.some((entry) => entry.id === action.id)
      )
        _registeredSidecarActions.value.push(action);
    }
    _isActionsInitialized = true;
  },

  /**
   * 注册一个新的附属操作
   */
  registerSidecarAction: (action: AssetSidecarAction) => {
    if (!_registeredSidecarActions.value.some((a) => a.id === action.id)) {
      _registeredSidecarActions.value.push(action);
    }
  },

  /**
   * 获取资产的附属操作列表
   */
  getSidecarActions: (asset: Asset): AssetSidecarAction[] => {
    // 确保已从 Registry 收集
    assetManagerEngine.initializeSidecarActions();

    return _registeredSidecarActions.value
      .filter((action) => action.isVisible(asset))
      .sort((a, b) => (a.order || 0) - (b.order || 0));
  },
};

const logger = createModuleLogger("useAssetManager");

/**
 * 资产管理 Composable
 *
 * 为 Vue 组件提供响应式的资产管理状态和方法。
 * 它使用 assetManagerEngine 来执行核心操作，并管理一个本地的、响应式的资产列表。
 */
export function useAssetManager() {
  // 状态管理
  const isLoading = ref(false);
  const isAppending = ref(false); // 用于加载更多
  const error = ref<string | null>(null);
  const assets = ref<Asset[]>([]);
  const rebuildProgress = ref({ current: 0, total: 0, currentType: "" });
  let unlistenRebuildProgress: (() => void) | null = null;
  let unlistenCatalogRebuildProgress: (() => void) | null = null;

  // 分页状态
  const currentPage = ref(1);
  const totalPages = ref(0);
  const hasMore = ref(false);
  const totalItems = ref(0);

  // 统计状态
  const assetStats = ref<AssetStats>({
    totalAssets: 0,
    totalSize: 0,
    typeCounts: { image: 0, video: 0, audio: 0, document: 0, other: 0 },
    sourceModuleCounts: {},
    originCounts: { local: 0, clipboard: 0, network: 0, generated: 0 },
  });

  // --- 方法 ---

  const handleError = (err: unknown, message: string) => {
    const errorMsg = `${message}: ${err instanceof Error ? err.message : String(err)}`;
    error.value = errorMsg;
    throw new Error(errorMsg);
  };

  const withLoading = async <T>(
    promise: Promise<T>,
    append = false
  ): Promise<T> => {
    if (append) {
      isAppending.value = true;
    } else {
      isLoading.value = true;
    }
    error.value = null;
    try {
      return await promise;
    } finally {
      if (append) {
        isAppending.value = false;
      } else {
        isLoading.value = false;
      }
    }
  };

  /**
   * 分页加载资产
   */
  const loadAssetsPaginated = async (
    payload: ListAssetsPaginatedPayload,
    append = false
  ) => {
    try {
      // 准备要发送到后端的载荷
      const backendPayload: any = { ...payload };

      if (backendPayload.filterType === "all") {
        delete backendPayload.filterType;
      }
      if (backendPayload.filterOrigin === "all") {
        delete backendPayload.filterOrigin;
      }
      if (backendPayload.filterSourceModule === "all") {
        delete backendPayload.filterSourceModule;
      }

      const promise = assetManagerEngine.listAssetsPaginated(backendPayload);
      const response = await withLoading(promise, append);

      if (append) {
        assets.value.push(...response.items);
      } else {
        assets.value = response.items;
      }

      currentPage.value = response.page;
      totalPages.value = response.totalPages;
      hasMore.value = response.hasMore;
      totalItems.value = response.totalItems;
    } catch (err) {
      handleError(err, "加载资产列表失败");
    }
  };
  /**
   * 获取资产统计信息
   */
  const fetchAssetStats = async () => {
    try {
      const stats = await assetManagerEngine.getAssetStats();
      assetStats.value = stats;

      // 记录统计信息
      const moduleCount = Object.keys(stats.sourceModuleCounts || {}).length;
      const moduleCounts = stats.sourceModuleCounts || {};

      logger.info("资产统计已更新", {
        totalAssets: stats.totalAssets,
        totalSize: assetManagerEngine.formatFileSize(stats.totalSize),
        sourceModuleCount: moduleCount,
        rawSourceModuleCounts: moduleCounts,
      });

      if (moduleCount > 0) {
        logger.debug("来源模块分布", { moduleCounts });
      } else {
        logger.warn("未找到任何来源模块统计数据", {
          hint: "可能需要重建 Catalog 索引或检查资产的 origins 数据",
          rawStats: stats,
        });
      }
    } catch (err) {
      handleError(err, "获取资产统计信息失败");
    }
  };

  /**
   * 导入后刷新
   * @param updatedOrNewAsset
   */
  const handlePostImport = async (updatedOrNewAsset: Asset) => {
    // 检查资产是否已存在于列表中
    const existingAssetIndex = assets.value.findIndex(
      (a) => a.id === updatedOrNewAsset.id
    );

    if (existingAssetIndex !== -1) {
      // 如果存在，说明是为现有资产添加了新来源，更新它
      assets.value.splice(existingAssetIndex, 1, updatedOrNewAsset);
    } else {
      // 如果不存在，是新资产，添加到列表顶部
      assets.value.unshift(updatedOrNewAsset);
      totalItems.value++;
    }
    // 导入成功后，重新获取统计信息
    await fetchAssetStats();

    // 发射全局事件，通知其他模块（如转写管理器）
    emit("asset-imported", updatedOrNewAsset).catch((err) => {
      logger.error("发射 asset-imported 事件失败", err);
    });
  };

  /**
   * 从文件路径导入资产，并更新响应式列表
   */
  const importAssetFromPath = async (
    originalPath: string,
    options?: AssetImportOptions
  ): Promise<Asset> => {
    try {
      const promise = assetManagerEngine.importAssetFromPathResult(
        originalPath,
        options
      );
      const result = await withLoading(promise);
      showAssetImportWarnings(result.warnings);
      const asset = result.asset;
      await handlePostImport(asset);
      return asset;
    } catch (err) {
      handleError(err, "导入资产失败");
      // @ts-ignore
      return Promise.reject(err);
    }
  };

  /**
   * 批量导入资产
   */
  const importMultipleAssets = async (
    paths: string[],
    options?: AssetImportOptions
  ): Promise<Asset[]> => {
    // 批量导入时，只在最后刷新一次列表和统计
    const importedAssets: Asset[] = [];
    isLoading.value = true;
    for (const path of paths) {
      try {
        const result = await assetManagerEngine.importAssetFromPathResult(
          path,
          options
        );
        showAssetImportWarnings(result.warnings);
        const asset = result.asset;
        importedAssets.push(asset);
      } catch (err) {
        console.error(`导入文件 ${path} 失败:`, err);
      }
    }
    isLoading.value = false;

    // 如果有任何文件导入成功，则刷新
    if (importedAssets.length > 0) {
      await fetchAssetStats();
      // 这里可以触发一次列表重载，或者将新文件添加到顶部
      // 为简单起见，暂时不重载整个列表，依赖用户手动刷新或下次筛选
    }
    return importedAssets;
  };

  /**
   * 从字节数据导入资产
   */
  const importAssetFromBytes = async (
    bytes: ArrayBuffer,
    originalName: string,
    options?: AssetImportOptions
  ): Promise<Asset> => {
    try {
      const promise = assetManagerEngine.importAssetFromBytes(
        bytes,
        originalName,
        options
      );
      const asset = await withLoading(promise);
      await handlePostImport(asset);
      return asset;
    } catch (err) {
      handleError(err, "导入字节数据失败");
      // @ts-ignore
      return Promise.reject(err);
    }
  };

  /**
   * 从剪贴板导入图片
   */
  const importAssetFromClipboard = async (
    options?: AssetImportOptions
  ): Promise<Asset> => {
    try {
      const clipboardItems = await getBrowserClipboard().read();
      for (const item of clipboardItems) {
        for (const type of item.types) {
          if (type.startsWith("image/")) {
            const blob = await item.getType(type);
            const arrayBuffer = await blob.arrayBuffer();
            const extension = type.split("/")[1] || "png";
            const fileName = `clipboard-image-${Date.now()}.${extension}`;
            const importOptions: AssetImportOptions = {
              ...options,
              origin: {
                type: "clipboard",
                source: "clipboard",
                sourceModule:
                  options?.sourceModule ||
                  options?.origin?.sourceModule ||
                  "unknown",
              },
            };
            return await importAssetFromBytes(
              arrayBuffer,
              fileName,
              importOptions
            );
          }
        }
      }
      throw new Error("剪贴板中没有找到图片");
    } catch (err) {
      return handleError(err, "从剪贴板导入失败");
    }
  };

  /**
   * 重建前端查询用的 Catalog 索引
   */
  const rebuildCatalogIndex = async (): Promise<string> => {
    // 开始监听进度事件
    if (!unlistenCatalogRebuildProgress) {
      const unlisten = await listen<{
        current: number;
        total: number;
        currentType: string;
      }>("rebuild-catalog-progress", (event) => {
        rebuildProgress.value = event.payload;
      });
      unlistenCatalogRebuildProgress = unlisten;
    }

    rebuildProgress.value = {
      current: 0,
      total: 0,
      currentType: "starting...",
    };
    try {
      const promise = assetManagerEngine.rebuildCatalogIndex();
      const result = await withLoading(promise);
      await fetchAssetStats(); // 重建后刷新统计信息
      // 可以在这里触发一次列表刷新
      return result;
    } catch (err) {
      return handleError(err, "重建目录索引失败");
    } finally {
      // 停止监听并重置进度
      if (unlistenCatalogRebuildProgress) {
        unlistenCatalogRebuildProgress();
        unlistenCatalogRebuildProgress = null;
      }
      rebuildProgress.value = { current: 0, total: 0, currentType: "" };
    }
  };

  /**
   * 重建用于查重的哈希索引
   */
  const rebuildHashIndex = async (): Promise<string> => {
    // 开始监听进度事件
    if (!unlistenRebuildProgress) {
      const unlisten = await listen<{
        current: number;
        total: number;
        currentType: string;
      }>("rebuild-index-progress", (event) => {
        rebuildProgress.value = event.payload;
      });
      unlistenRebuildProgress = unlisten;
    }

    rebuildProgress.value = {
      current: 0,
      total: 0,
      currentType: "starting...",
    };
    try {
      const promise = assetManagerEngine.rebuildHashIndex();
      return await withLoading(promise);
    } catch (err) {
      return handleError(err, "重建哈希索引失败");
    } finally {
      // 停止监听并重置进度
      if (unlistenRebuildProgress) {
        unlistenRebuildProgress();
        unlistenRebuildProgress = null;
      }
      rebuildProgress.value = { current: 0, total: 0, currentType: "" };
    }
  };

  const cleanupProgressListeners = () => {
    if (unlistenRebuildProgress) {
      unlistenRebuildProgress();
      unlistenRebuildProgress = null;
    }
    if (unlistenCatalogRebuildProgress) {
      unlistenCatalogRebuildProgress();
      unlistenCatalogRebuildProgress = null;
    }
  };

  // 组件卸载时确保取消监听；服务层/store 调用时没有组件实例。
  if (getCurrentInstance()) {
    onUnmounted(cleanupProgressListeners);
  }

  /**
   * 从资产中移除指定来源（供业务模块使用）
   *
   * 这是业务模块（如 LLM Chat、Smart OCR）删除附件时应该调用的方法。
   * 后端会自动判断：如果移除来源后资产没有任何来源在使用，则自动删除物理文件。
   *
   * @param assetId 资产 ID
   * @param sourceModule 来源模块标识（如 'llm-chat', 'smart-ocr'）
   *
   * @example
   * // LLM Chat 删除附件时
   * await removeSourceFromAsset(attachment.id, 'llm-chat');
   */
  const removeSourceFromAsset = async (
    assetId: string,
    sourceModule: string
  ): Promise<void> => {
    try {
      const result = await assetManagerEngine.removeAssetSource(
        assetId,
        sourceModule
      );

      const index = assets.value.findIndex((a) => a.id === assetId);
      if (index === -1) return; // Not in the current list, do nothing

      if (result.deleted) {
        // 资产被完全删除（不再有任何来源）
        assets.value.splice(index, 1);
        totalItems.value--;
        await fetchAssetStats(); // Update stats
      } else if (result.asset) {
        // 资产已更新（来源已移除，但仍有其他来源）
        assets.value.splice(index, 1, result.asset);
      }
    } catch (err) {
      handleError(err, "移除资产来源失败");
    }
  };

  /**
   * 完全删除资产（供资产管理器使用）
   *
   * 这个方法会移除所有来源并删除物理文件，主要供资产管理器工具使用。
   * 业务模块应该使用 removeSourceFromAsset 而不是这个方法。
   *
   * @param assetId 资产 ID
   *
   * @example
   * // 资产管理器中删除资产
   * await deleteAssetCompletely(asset.id);
   */
  const deleteAssetCompletely = async (assetId: string): Promise<void> => {
    try {
      await assetManagerEngine.removeAssetCompletely(assetId);

      const index = assets.value.findIndex((a) => a.id === assetId);
      if (index !== -1) {
        assets.value.splice(index, 1);
        totalItems.value--;
        await fetchAssetStats();
      }
    } catch (err) {
      handleError(err, "删除资产失败");
    }
  };

  /**
   * 批量移除资产来源（供业务模块使用）
   *
   * @param assetIds 资产 ID 列表
   * @param sourceModule 来源模块标识
   */
  const removeSourceFromAssets = async (
    assetIds: string[],
    sourceModule: string
  ): Promise<void> => {
    await withLoading(
      Promise.all(assetIds.map((id) => removeSourceFromAsset(id, sourceModule)))
    );
  };

  /**
   * 批量完全删除资产（供资产管理器使用）
   *
   * @param assetIds 资产 ID 列表
   * @returns 删除失败的资产 ID 列表
   */
  const deleteAssetsCompletely = async (
    assetIds: string[]
  ): Promise<string[]> => {
    try {
      const failedIds =
        await assetManagerEngine.removeAssetsCompletely(assetIds);

      // 从本地列表中移除成功删除的资产
      const successIds = assetIds.filter((id) => !failedIds.includes(id));
      assets.value = assets.value.filter((a) => !successIds.includes(a.id));
      totalItems.value -= successIds.length;

      await fetchAssetStats();
      return failedIds;
    } catch (err) {
      handleError(err, "批量删除资产失败");
      return assetIds; // All failed
    }
  };

  /**
   * 移除指定资产（仅从本地列表移除，不删除文件）
   * @deprecated 请使用 deleteAsset 代替
   */
  const removeAsset = (assetId: string): void => {
    const index = assets.value.findIndex((asset) => asset.id === assetId);
    if (index !== -1) {
      assets.value.splice(index, 1);
    }
  };

  // --- 计算属性 ---
  // 大部分计算属性已移除，因为筛选和统计由后端处理
  const totalAssets = computed(() => assetStats.value.totalAssets);
  const totalSize = computed(() => assetStats.value.totalSize);

  return {
    // 状态
    isLoading,
    isAppending,
    error,
    assets,
    rebuildProgress,
    assetStats,

    // 分页状态
    currentPage,
    totalPages,
    hasMore,
    totalItems,

    // 计算属性
    totalAssets,
    totalSize,

    // 方法 - 直接从 engine 暴露，因为它们是无状态的
    getAssetById: assetManagerEngine.getAssetById,
    getAssetBasePath: assetManagerEngine.getAssetBasePath,
    convertToAssetProtocol: assetManagerEngine.convertToAssetProtocol,
    getAssetBinary: assetManagerEngine.getAssetBinary,
    getAssetBase64: assetManagerEngine.getAssetBase64,
    getAssetUrl: assetManagerEngine.getAssetUrl,
    getAssetIcon: assetManagerEngine.getAssetIcon,
    formatFileSize: assetManagerEngine.formatFileSize,

    // 方法 - 包装了状态管理
    loadAssetsPaginated,
    fetchAssetStats,
    importAssetFromPath,
    importMultipleAssets,
    importAssetFromBytes,
    importAssetFromClipboard,

    // 删除方法 - 业务模块应使用 removeSourceFromAsset
    removeSourceFromAsset,
    removeSourceFromAssets,

    // 删除方法 - 资产管理器使用
    deleteAssetCompletely,
    deleteAssetsCompletely,

    // Deprecated 方法
    removeAsset, // @deprecated 直接操作本地列表，不推荐使用

    rebuildHashIndex,
    rebuildCatalogIndex,
    saveAssetThumbnail: assetManagerEngine.saveAssetThumbnail,
    updateAudioWaveform: assetManagerEngine.updateAudioWaveform,
    ensureAudioWaveform: assetManagerEngine.ensureAudioWaveform,
    getSidecarActions: assetManagerEngine.getSidecarActions,
    registerSidecarAction: assetManagerEngine.registerSidecarAction,
  };
}

/**
 * 资产管理相关的工具函数
 */
export const assetUtils = {
  /**
   * 检查文件是否为支持的图片格式
   */
  isImageFile: (fileName: string): boolean => {
    const imageExtensions = [
      "jpg",
      "jpeg",
      "png",
      "gif",
      "webp",
      "svg",
      "bmp",
      "ico",
      "tiff",
      "avif",
    ];
    const ext = fileName.split(".").pop()?.toLowerCase();
    return ext ? imageExtensions.includes(ext) : false;
  },

  /**
   * 检查文件是否为支持的音频格式
   */
  isAudioFile: (fileName: string): boolean => {
    const audioExtensions = ["mp3", "wav", "ogg", "flac", "aac", "m4a"];
    const ext = fileName.split(".").pop()?.toLowerCase();
    return ext ? audioExtensions.includes(ext) : false;
  },

  /**
   * 检查文件是否为支持的视频格式
   */
  isVideoFile: (fileName: string): boolean => {
    const videoExtensions = ["mp4", "webm", "avi", "mov", "mkv", "flv"];
    const ext = fileName.split(".").pop()?.toLowerCase();
    return ext ? videoExtensions.includes(ext) : false;
  },

  /**
   * 检查文件是否为支持的文档格式
   */
  isDocumentFile: (fileName: string): boolean => {
    const documentExtensions = [
      "pdf",
      "doc",
      "docx",
      "wps",
      "odt",
      "ott",
      "fodt",
      "xls",
      "xlsx",
      "ppt",
      "pptx",
      "txt",
      "md",
      "json",
      "xml",
      "html",
      "css",
      "js",
      "ts",
    ];
    const ext = fileName.split(".").pop()?.toLowerCase();
    return ext ? documentExtensions.includes(ext) : false;
  },

  /**
   * 根据文件名推断资产类型
   */
  inferAssetType: (fileName: string): AssetType => {
    if (assetUtils.isImageFile(fileName)) return "image";
    if (assetUtils.isAudioFile(fileName)) return "audio";
    if (assetUtils.isVideoFile(fileName)) return "video";
    if (assetUtils.isDocumentFile(fileName)) return "document";
    return "other";
  },

  /**
   * 生成默认的导入选项
   */
  createDefaultImportOptions: (
    overrides?: Partial<AssetImportOptions>
  ): AssetImportOptions => {
    return {
      generateThumbnail: true,
      enableDeduplication: true,
      ...overrides,
    };
  },
};

export type {
  Asset,
  AssetImportOptions,
  AssetImportWarning,
  AssetImportResult,
  AssetType,
  AssetOrigin,
  AssetMetadata,
};
