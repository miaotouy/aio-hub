// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { useTranscriptionManager } from "./composables/useTranscriptionManager";
import { useTranscriptionStore } from "./stores/transcriptionStore";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import type { ToolRegistry } from "@/services/types";
import type { Asset } from "@/types/asset-management";
import type {
  TranscriptionConfig,
  TranscriptionTask,
} from "../../shared/transcription/types";

const logger = createModuleLogger("transcription/registry");

const errorHandler = createModuleErrorHandler("transcription/registry");

export default class TranscriptionRegistry implements ToolRegistry {
  public readonly id = "transcription";
  public readonly runMode = "main-only";
  public readonly name = "多模态转写管理";
  public readonly description =
    "管理从图片、音频、视频和 PDF 中提取文本内容的转写任务";

  private _manager: ReturnType<typeof useTranscriptionManager> | null = null;

  /**
   * 获取转写管理器实例（惰性初始化）
   */
  private get manager() {
    if (!this._manager) {
      this._manager = useTranscriptionManager();
    }
    return this._manager;
  }

  // ==================== 核心业务方法 ====================

  /**
   * 添加转写任务
   * @param asset 资产对象
   * @param overrideConfig 覆盖配置
   * @param options 额外选项
   * @param options.activateWorkbench 是否请求工作台加载该资产（用于外部模块发送场景）
   */
  public addTask(
    asset: Asset,
    overrideConfig?: Partial<TranscriptionConfig>,
    options?: { activateWorkbench?: boolean }
  ): Promise<TranscriptionTask | null> {
    return errorHandler.wrapAsync(
      async () => {
        logger.info("添加转写任务", {
          assetId: asset.id,
          assetName: asset.name,
          activateWorkbench: options?.activateWorkbench,
        });
        const task = await this.manager.addTask(asset, overrideConfig);

        // 如果请求激活工作台，设置 pending 标记
        if (options?.activateWorkbench) {
          const store = useTranscriptionStore();
          store.pendingWorkbenchAssetId = asset.id;
        }

        return task;
      },
      {
        userMessage: "添加转写任务失败",
        context: { assetId: asset.id },
      }
    );
  }

  /**
   * 获取转写文本
   * @param asset 资产对象
   */
  public async getTranscriptionText(asset: Asset): Promise<string | null> {
    return await errorHandler.wrapAsync(
      async () => {
        return await this.manager.getTranscriptionText(asset);
      },
      {
        userMessage: "获取转写文本失败",
        context: { assetId: asset.id },
      }
    );
  }

  /**
   * 重试转写任务
   * @param asset 资产对象
   * @param overrideConfig 覆盖配置
   */
  public retryTask(
    asset: Asset,
    overrideConfig?: Partial<TranscriptionConfig>
  ): Promise<unknown> {
    return errorHandler.wrapAsync(
      async () => {
        logger.info("重试转写任务", { assetId: asset.id });
        return await this.manager.retryTask(asset, overrideConfig);
      },
      {
        userMessage: "重试转写任务失败",
        context: { assetId: asset.id },
      }
    );
  }

  /**
   * 取消转写任务
   * @param assetId 资产 ID
   */
  public cancelTask(assetId: string): Promise<unknown> {
    return errorHandler.wrapAsync(
      async () => {
        logger.info("取消转写任务", { assetId });
        return await this.manager.cancelTask(assetId);
      },
      {
        userMessage: "取消转写任务失败",
        context: { assetId },
      }
    );
  }
}

export const transcriptionRegistry = new TranscriptionRegistry();
