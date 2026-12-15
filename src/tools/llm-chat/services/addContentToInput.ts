// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { useChatInputSettings } from "../composables/input/useChatInputSettings";
import {
  createVirtualTextAttachment,
  textCharacterCount,
  MAX_TEXT_ATTACHMENT_BYTES,
  MAX_TEXT_ATTACHMENTS,
} from "../../../shared/chat/virtual-attachments";
import { customMessage } from "@/utils/customMessage";
import { useChatInputManager } from "../composables/input/useChatInputManager";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler, ErrorLevel } from "@/utils/errorHandler";

const logger = createModuleLogger("services/chat-input");
const errorHandler = createModuleErrorHandler("services/chat-input");

/**
 * 输入框操作结果
 */
export interface InputOperationResult {
  success: boolean;
  currentContent: string;
  currentAttachmentCount: number;
}

/**
 * 添加内容的选项
 */
export interface AddContentOptions {
  /** 添加位置 */
  position?: "append" | "prepend";
  sessionId?: string;
}

/** 插件 SDK 和聊天服务共用同步草稿写入，避免 SDK 加载会话管理。 */
export function addContentToInput(
  content: string,
  options: AddContentOptions = {}
): InputOperationResult | null {
  return errorHandler.wrapSync(
    () => {
      const { position = "append", sessionId } = options;

      logger.info("添加内容到输入框", {
        contentLength: content.length,
        position,
      });

      const settings = useChatInputSettings().value;
      const manager = useChatInputManager();
      const virtualAttachments = sessionId
        ? (manager.getDraftSnapshot(sessionId).virtualAttachments ?? [])
        : manager.virtualAttachments.value;
      const addText = () =>
        sessionId
          ? manager.addContent(content, position, sessionId)
          : manager.addContent(content, position);
      const shouldAttach =
        settings.longTextAsAttachment &&
        content.trim() &&
        textCharacterCount(content) >=
          Math.max(1, settings.textAttachmentThreshold);
      if (shouldAttach) {
        if (
          new TextEncoder().encode(content).byteLength >
            MAX_TEXT_ATTACHMENT_BYTES ||
          virtualAttachments.length >= MAX_TEXT_ATTACHMENTS
        ) {
          customMessage.warning("文本附件已达大小或数量上限，内容已放入正文");
          addText();
        } else {
          manager.addVirtualAttachment(
            createVirtualTextAttachment(content, virtualAttachments),
            sessionId,
            position
          );
        }
      } else {
        addText();
      }

      return {
        success: true,
        currentContent: manager.getContent(sessionId),
        currentAttachmentCount: sessionId
          ? manager.getDraftSnapshot(sessionId).attachments.length
          : manager.attachmentCount.value,
      };
    },
    {
      level: ErrorLevel.ERROR,
      userMessage: "添加内容到输入框失败",
      context: { contentLength: content.length, options },
    }
  );
}
