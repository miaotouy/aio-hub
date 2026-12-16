// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolRegistry } from "@/services/types";
import type { Asset } from "@/types/asset-management";
import { createModuleLogger } from "@/utils/logger";
import { useMediaGenInputManager } from "./composables/useMediaGenInputManager";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import definition from "./media-generator.definition";

const logger = createModuleLogger("media-generator/registry");

const errorHandler = createModuleErrorHandler("media-generator/registry");

export default class MediaGeneratorRegistry implements ToolRegistry {
  readonly id = "media-generator";
  readonly name = "媒体生成中心";
  readonly description = definition.description;

  private _inputManager: ReturnType<typeof useMediaGenInputManager> | null =
    null;

  /**
   * 获取输入管理器实例（惰性初始化）
   */
  private get inputManager() {
    if (!this._inputManager) {
      this._inputManager = useMediaGenInputManager();
    }
    return this._inputManager;
  }

  // ==================== 核心业务方法 ====================

  /**
   * 向输入框添加内容
   * @param content 要添加的内容
   * @param options 添加选项
   */
  public addContentToInput(
    content: string,
    options: { position?: "append" | "prepend" } = {}
  ) {
    return errorHandler.wrapSync(
      () => {
        const { position = "append" } = options;
        logger.info("添加内容到输入框", {
          contentLength: content.length,
          position,
        });
        this.inputManager.addContent(content, position);
        return {
          success: true,
          currentContent: this.inputManager.getContent(),
          currentAttachmentCount: this.inputManager.attachmentCount,
        };
      },
      {
        userMessage: "添加内容到输入框失败",
      }
    )!;
  }

  /**
   * 获取当前输入框内容
   */
  public getInputContent(): string {
    return this.inputManager.getContent();
  }

  /**
   * 设置输入框内容（完全覆盖）
   */
  public setInputContent(content: string) {
    return errorHandler.wrapSync(
      () => {
        logger.info("设置输入框内容", { contentLength: content.length });
        this.inputManager.setContent(content);
        return {
          success: true,
          currentContent: this.inputManager.getContent(),
          currentAttachmentCount: this.inputManager.attachmentCount,
        };
      },
      {
        userMessage: "设置输入框内容失败",
      }
    )!;
  }

  /**
   * 批量添加附件
   */
  public addAssets(assets: Asset[]): number {
    return errorHandler.wrapSync(
      () => {
        logger.info("批量添加附件", { count: assets.length });
        return this.inputManager.addAssets(assets);
      },
      {
        userMessage: "添加附件失败",
      }
    )!;
  }
}
