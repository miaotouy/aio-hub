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

/**
 * LLM Chat 核心业务服务
 *
 * 包含输入框管理、消息发送、会话管理等核心业务逻辑。
 * 从 llm-chat.registry.ts 中抽离，以便于维护和复用。
 */

import { useChatInputSettings } from "../composables/input/useChatInputSettings";
import {
  createVirtualTextAttachment,
  textCharacterCount,
  MAX_TEXT_ATTACHMENT_BYTES,
  MAX_TEXT_ATTACHMENTS,
} from "../../../shared/chat/virtual-attachments";
import { customMessage } from "@/utils/customMessage";
import { useChatInputManager } from "../composables/input/useChatInputManager";
import { useLlmChatStore } from "../stores/llmChatStore";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useUserProfileStore } from "../stores/userProfileStore";
import { useLlmChatUiState } from "../composables/ui/useLlmChatUiState";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler, ErrorLevel } from "@/utils/errorHandler";
import type { Asset } from "@/types/asset-management";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../../shared/chat/session";
import type { ChatAgent } from "../../../shared/agents/types";
import type { ModelIdentifier } from "../../../shared/chat/llm";
import type { UserProfile } from "../../../shared/user-profiles/types";

const logger = createModuleLogger("services/llm-chat-service");
const errorHandler = createModuleErrorHandler("services/llm-chat-service");

// ==================== 类型定义 ====================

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

// ==================== 服务类 ====================

export class LlmChatService {
  private _inputManager: ReturnType<typeof useChatInputManager> | null = null;
  private _chatStore: ReturnType<typeof useLlmChatStore> | null = null;
  private _agentStore: ReturnType<typeof useAgentStore> | null = null;
  private _userProfileStore: ReturnType<typeof useUserProfileStore> | null =
    null;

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
   * 获取智能体 Store（惰性初始化）
   */
  private get agentStore() {
    if (!this._agentStore) {
      this._agentStore = useAgentStore();
    }
    return this._agentStore;
  }

  /**
   * 获取用户档案 Store（惰性初始化）
   */
  private get userProfileStore() {
    if (!this._userProfileStore) {
      this._userProfileStore = useUserProfileStore();
    }
    return this._userProfileStore;
  }

  // ==================== 核心业务方法 ====================

  /**
   * 向输入框添加内容
   * @param content 要添加的内容
   * @param options 添加选项
   */
  public addContentToInput(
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
        const manager = this.inputManager;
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

  /**
   * 获取当前输入框内容
   */
  public getInputContent(): string {
    return errorHandler.wrapSync(
      () => {
        const content = this.inputManager.getContent();
        logger.debug("获取输入框内容", { contentLength: content.length });
        return content;
      },
      {
        level: ErrorLevel.WARNING,
        userMessage: "获取输入框内容失败",
      }
    )!;
  }

  /**
   * 设置输入框内容（完全覆盖）
   * @param content 新内容
   */
  public setInputContent(content: string): InputOperationResult {
    return errorHandler.wrapSync(
      () => {
        logger.info("设置输入框内容", { contentLength: content.length });

        this.inputManager.setContent(content);

        return {
          success: true,
          currentContent: this.inputManager.getContent(),
          currentAttachmentCount: this.inputManager.attachmentCount.value,
        };
      },
      {
        level: ErrorLevel.ERROR,
        userMessage: "设置输入框内容失败",
        context: { content },
      }
    )!;
  }

  /**
   * 获取当前附件列表
   */
  public getAttachments(): readonly Asset[] {
    return errorHandler.wrapSync(
      () => {
        const attachments = this.inputManager.getAttachments();
        logger.debug("获取附件列表", { count: attachments.length });
        return attachments;
      },
      {
        level: ErrorLevel.WARNING,
        userMessage: "获取附件列表失败",
      }
    )!;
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

  /**
   * 移除单个附件
   * @param assetId 要移除的附件 ID
   * @returns 是否成功移除（附件不存在返回 false）
   */
  public removeAttachment(assetId: string): boolean {
    return errorHandler.wrapSync(
      () => {
        logger.info("移除附件", { assetId });
        const removed = this.inputManager.removeAttachment(assetId);
        if (!removed) {
          logger.warn("附件不存在", { assetId });
        }
        return removed;
      },
      {
        level: ErrorLevel.WARNING,
        userMessage: "移除附件失败",
        context: { assetId },
      }
    )!;
  }

  /**
   * 清空所有附件
   */
  public clearAttachments(): void {
    errorHandler.wrapSync(
      () => {
        logger.info("清空附件");
        this.inputManager.clearAttachments();
      },
      {
        level: ErrorLevel.WARNING,
        userMessage: "清空附件失败",
      }
    );
  }

  /**
   * 清空输入框和附件
   */
  public clearInput(): InputOperationResult {
    return errorHandler.wrapSync(
      () => {
        logger.info("清空输入框和附件");
        this.inputManager.clear();

        return {
          success: true,
          currentContent: "",
          currentAttachmentCount: 0,
        };
      },
      {
        level: ErrorLevel.WARNING,
        userMessage: "清空输入框失败",
      }
    )!;
  }

  // ==================== 高级封装方法（Agent 调用接口）====================

  /**
   * 获取输入框的完整状态（推荐 Agent 使用）
   */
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
    const content = draft ? draft.text : this.getInputContent();
    const attachments = draft ? draft.attachments : this.getAttachments();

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
   * 预处理工作流：获取内容 -> 处理 -> 写回
   * 这是一个便捷方法，用于实现"从输入框取内容 -> 处理 -> 写回"的工作流
   *
   * @param processor 处理函数，接收当前内容，返回处理后的内容
   */
  public async processContent(
    processor: (content: string) => string | Promise<string>
  ): Promise<InputOperationResult> {
    const result = await errorHandler.wrapAsync(
      async () => {
        const originalContent = this.getInputContent();
        logger.info("开始处理输入框内容", {
          originalLength: originalContent.length,
        });

        const processedContent = await processor(originalContent);

        logger.info("内容处理完成", {
          originalLength: originalContent.length,
          processedLength: processedContent.length,
        });

        return this.setInputContent(processedContent);
      },
      {
        level: ErrorLevel.ERROR,
        userMessage: "处理输入框内容失败",
      }
    );

    // 如果发生错误，返回当前状态
    return (
      result || {
        success: false,
        currentContent: this.getInputContent(),
        currentAttachmentCount: this.inputManager.attachmentCount.value,
      }
    );
  }

  /**
   * 确保所有相关的 Store 已初始化并加载数据
   */
  public async ensureInitialized(): Promise<void> {
    const tasks = [];

    if (this.agentStore.agents.length === 0) {
      tasks.push(this.agentStore.loadAgents());
    }

    if (this.userProfileStore.profiles.length === 0) {
      tasks.push(this.userProfileStore.loadProfiles());
    }

    if (this.chatStore.sessions.length === 0) {
      tasks.push(this.chatStore.loadSessions());
    }

    if (tasks.length > 0) {
      logger.info("正在惰性初始化 LlmChat 数据...");
      await Promise.all(tasks);
    }
  }

  /**
   * 获取所有会话
   */
  public getSessions(): ChatSessionIndex[] {
    if (this.chatStore.sessions.length === 0) {
      this.chatStore.loadSessions();
    }
    return this.chatStore.sessions;
  }

  /**
   * 获取当前活跃会话
   */
  public getCurrentSession(): ChatSessionIndex | null {
    return this.chatStore.currentSession;
  }

  /**
   * 获取当前活跃会话详情
   */
  public getCurrentSessionDetail(): ChatSessionDetail | null {
    return this.chatStore.currentSessionDetail;
  }

  /**
   * 获取所有智能体
   */
  public getAgents(): ChatAgent[] {
    if (this.agentStore.agents.length === 0) {
      this.agentStore.loadAgents();
    }
    return this.agentStore.agents;
  }

  /**
   * 获取当前选中的智能体
   */
  public getCurrentAgent(): ChatAgent | null {
    const { currentAgentId } = useLlmChatUiState();
    const agentId = currentAgentId.value;
    return agentId ? this.agentStore.getAgentById(agentId) || null : null;
  }

  /**
   * 获取所有用户档案
   */
  public getUserProfiles(): UserProfile[] {
    if (this.userProfileStore.profiles.length === 0) {
      this.userProfileStore.loadProfiles();
    }
    return this.userProfileStore.profiles;
  }

  /**
   * 获取当前生效的用户档案（优先使用智能体绑定的档案）
   * @param agentUserProfileId 智能体绑定的档案 ID
   */
  public getEffectiveUserProfile(
    agentUserProfileId?: string | null
  ): UserProfile | null {
    return this.userProfileStore.getEffectiveProfile(agentUserProfileId);
  }

  /**
   * 获取全局选中的用户档案
   */
  public getGlobalUserProfile(): UserProfile | null {
    return this.userProfileStore.globalProfile;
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
