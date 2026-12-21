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

import {
  addContentToInput,
  type AddContentOptions,
  type InputOperationResult,
} from "./addContentToInput";
import { useChatInputManager } from "../composables/input/useChatInputManager";
import { useLlmChatStore } from "../stores/llmChatStore";
import { useLlmChatUiState } from "../composables/ui/useLlmChatUiState";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler, ErrorLevel } from "@/utils/errorHandler";
import type { Asset } from "@/types/asset-management";
import type { ModelIdentifier } from "../../../shared/chat/llm";

const logger = createModuleLogger("services/llm-chat-service");
const errorHandler = createModuleErrorHandler("services/llm-chat-service");

export class LlmChatService {
  private _inputManager: ReturnType<typeof useChatInputManager> | null = null;
  private _chatStore: ReturnType<typeof useLlmChatStore> | null = null;

  /**
   * 获取输入管理器实例（惰性初始化）
   */
  private get inputManager() {
    if (!this._inputManager) {
      this._inputManager = useChatInputManager();
    }
    return this._inputManager;
  }

  /**
   * 获取聊天 Store（惰性初始化）
   */
  private get chatStore() {
    if (!this._chatStore) {
      this._chatStore = useLlmChatStore();
    }
    return this._chatStore;
  }

  /**
   * 向输入框添加内容
   * @param content 要添加的内容
   * @param options 添加选项
   */
  public addContentToInput(
    content: string,
    options: AddContentOptions = {}
  ): InputOperationResult | null {
    return addContentToInput(content, options);
  }

  /**
   * 批量添加附件（来自 Asset 对象）
   * @param assets 要添加的资产列表
   * @returns 成功添加的附件数量
   */
  public addAssets(assets: Asset[]): number {
    return errorHandler.wrapSync(
      () => {
        logger.info("批量添加 Assets", { count: assets.length });
        const addedCount = this.inputManager.addAssets(assets);
        if (addedCount < assets.length) {
          logger.warn("部分附件添加失败（可能是重复或已满）", {
            requested: assets.length,
            added: addedCount,
            currentCount: this.inputManager.attachmentCount.value,
          });
        }
        return addedCount;
      },
      {
        level: ErrorLevel.WARNING,
        userMessage: "添加附件失败",
        context: { assets },
      }
    )!;
  }

  /**
   * 批量添加附件（从文件路径）
   * @param paths 文件路径列表
   */
  public async addAttachmentsFromPaths(paths: string[]): Promise<void> {
    await errorHandler.wrapAsync(
      async () => {
        logger.info("从路径批量添加附件", { count: paths.length });
        await this.inputManager.addAttachments(paths);
      },
      {
        level: ErrorLevel.ERROR,
        userMessage: "批量添加附件失败",
        context: { paths },
      }
    );
  }

  public getInputState(sessionId?: string): {
    content: string;
    contentLength: number;
    attachments: readonly Asset[];
    attachmentCount: number;
    hasContent: boolean;
    hasAttachments: boolean;
    temporaryModel?: ModelIdentifier | null;
  } {
    const draft = sessionId
      ? this.inputManager.getDraftSnapshot(sessionId)
      : undefined;
    const content = draft ? draft.text : this.inputManager.getContent();
    const attachments = draft
      ? draft.attachments
      : this.inputManager.getAttachments();

    return {
      content,
      contentLength: content.length,
      attachments,
      attachmentCount: attachments.length,
      hasContent: content.trim().length > 0,
      hasAttachments: attachments.length > 0,
      temporaryModel: draft
        ? (draft.temporaryModel ?? null)
        : this.inputManager.temporaryModel.value,
    };
  }

  /**
   * 发送消息
   * 注意：此方法直接通过 store 发送消息，不会修改输入框的内容，以免覆盖用户的正在输入的草稿。
   * 当前为空选择时创建新会话草稿；显式指定的会话必须存在。
   * @param content 要发送的内容
   * @param options 发送选项
   */
  public async sendMessage(
    content: string,
    options?: {
      parentId?: string;
      agentId?: string;
      sessionId?: string;
      attachments?: Asset[];
      temporaryModel?: ModelIdentifier | null;
      disableMacroParsing?: boolean;
      /** 子智能体派发深度：sub-agent 派发子会话时传 parent depth + 1 */
      delegationDepth?: number;
    }
  ): Promise<void> {
    await errorHandler.wrapAsync(
      async () => {
        logger.info("通过 Service 发送消息", { contentLength: content.length });

        const store = this.chatStore;

        let targetSessionId = options?.sessionId || store.currentSessionId;
        if (!targetSessionId || !store.sessionIndexMap.has(targetSessionId)) {
          if (options?.sessionId) {
            throw new Error("指定的会话不存在，请重新选择会话");
          }

          const { currentAgentId } = useLlmChatUiState();
          const agentId = options?.agentId || currentAgentId.value;
          if (!agentId) {
            throw new Error("请先选择一个智能体或创建一个会话");
          }

          logger.info("自动进入新会话草稿", { agentId });
          targetSessionId = await store.beginNewSession(agentId);
        }

        // 自动携带输入框中选择的临时模型
        const temporaryModel =
          options?.temporaryModel !== undefined
            ? options.temporaryModel
            : this.inputManager.temporaryModel.value;
        const sendOptions = {
          ...options,
          // 固定发送目标，避免保留的新会话草稿接管历史会话发送。
          sessionId: targetSessionId,
          temporaryModel,
        };

        await store.sendMessage(content, sendOptions);
      },
      {
        level: ErrorLevel.ERROR,
        userMessage: "发送消息失败",
        context: { contentLength: content.length },
      }
    );
  }
}

// 导出单例实例
export const llmChatService = new LlmChatService();
