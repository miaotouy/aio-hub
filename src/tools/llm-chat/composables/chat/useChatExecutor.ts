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
 * 聊天执行器 Composable
 * 负责核心的 LLM 请求执行逻辑，消除重复代码
 */

import { useLlmChatUiState } from "@/tools/llm-chat/composables/ui/useLlmChatUiState";
import type {
  ChatSessionDetail,
  ChatMessageNode,
  LlmParameters,
  ChatAgent,
} from "../../types";
import type { Asset } from "@/types/asset-management";
import type { LlmModelInfo } from "@/types/llm-profiles";
import { useAgentStore } from "@/tools/agent-manager/stores/agentStore";
import { useUserProfileStore } from "../../stores/userProfileStore";
import { useChatSettings } from "../settings/useChatSettings";
import { useLlmProfiles } from "@/composables/useLlmProfiles";
import { createModuleLogger } from "@/utils/logger";
import { createModuleErrorHandler } from "@/utils/errorHandler";
import { tokenCalculatorService } from "@/tools/token-calculator/token-calculator.registry";
import { backendChatContextClient } from "@/services/backend-chat-context-client";
import { useChatStorageSeparated } from "../storage/useChatStorageSeparated";
import type { PendingInputData } from "../../types/context";
import type { ContextPreviewData } from "../../types/context";
import { resolveAttachmentsBatch } from "../../core/context-utils/attachment-resolver";
import { formatVirtualAttachments } from "../../utils/virtualAttachments";
import { resolveEffectiveImageMaxDimension } from "../../utils/chatTokenUtils";
import { useVcpStore } from "@/tools/vcp-connector/stores/vcpConnectorStore";
import { resolveChannelToolHandling } from "@/tools/llm-chat/core/tool-calling/channel-tool-handling";
import { useToolCallOrchestrator } from "./useToolCallOrchestrator";

import { calculateTokensWithImageSlicing } from "../../core/context-utils/image-slicing";

const logger = createModuleLogger("llm-chat/executor");
const errorHandler = createModuleErrorHandler("llm-chat/executor");

/**
 * 请求执行参数
 */
interface ExecuteRequestParams {
  /** 会话对象 */
  session: ChatSessionDetail;
  /** 请求上下文的末节点，可为任意消息角色 */
  userNode: ChatMessageNode;
  /** 助手响应节点 */
  assistantNode: ChatMessageNode;
  /** 到请求上下文末节点的完整路径（包含末节点） */
  pathToUserNode: ChatMessageNode[];
  /** 是否为续写模式 */
  isContinuation?: boolean;
  /** AbortController 集合 */
  abortControllers: Map<string, AbortController>;
  /** 正在生成的节点集合 */
  generatingNodes: Set<string>;
  /** Agent 配置（可选） */
  agentConfig?: {
    profileId: string;
    modelId: string;
    parameters: LlmParameters;
  };
  /** 执行所使用的 Agent ID（可选，默认回退当前 UI Agent） */
  agentId?: string;
  /** 子智能体派发深度（透传至工具调用链 ToolContext.delegationDepth） */
  delegationDepth?: number;
}

export function useChatExecutor() {
  const { currentAgentId } = useLlmChatUiState();

  /**
   * 执行 LLM 请求的核心逻辑
   */
  const executeRequest = async ({
    session,
    userNode: _userNode,
    assistantNode,
    pathToUserNode,
    isContinuation,
    abortControllers,
    generatingNodes,
    agentConfig: providedAgentConfig,
    agentId,
    delegationDepth,
  }: ExecuteRequestParams): Promise<void> => {
    const agentStore = useAgentStore();
    const effectiveAgentId = agentId || currentAgentId.value;

    // 获取当前 Agent 配置片段
    const agentConfigSnippet =
      providedAgentConfig ||
      (effectiveAgentId
        ? agentStore.getAgentConfig(effectiveAgentId, {
            parameterOverrides: session.parameterOverrides,
          })
        : null);

    const currentAgent = effectiveAgentId
      ? agentStore.getAgentById(effectiveAgentId)
      : null;

    if (!agentConfigSnippet || !currentAgent) {
      errorHandler.handle(new Error("Agent config not found"), {
        userMessage: "执行请求失败：无法获取智能体配置",
        showToUser: false,
      });
      throw new Error("无法获取智能体配置");
    }

    const executionAgent: ChatAgent = {
      ...currentAgent,
      ...agentConfigSnippet,
    };
    agentStore.updateLastUsed(currentAgent.id);

    const userProfileStore = useUserProfileStore();
    const effectiveUserProfile = userProfileStore.getEffectiveProfile(
      currentAgent?.userProfileId
    );

    const { getProfileById } = useLlmProfiles();
    const profile = getProfileById(agentConfigSnippet.profileId);
    const model: LlmModelInfo | undefined = profile?.models.find(
      (m) => m.id === agentConfigSnippet.modelId
    );

    assistantNode.metadata = {
      ...assistantNode.metadata,
      requestStartTime: Date.now(),
      isContinuation: isContinuation || undefined,
      profileName: profile?.name,
      providerType: profile?.type,
      modelName: model?.name || agentConfigSnippet.modelId,
      modelIcon: model?.icon,
    };

    const vcpStore = useVcpStore();
    const channelToolHandling = resolveChannelToolHandling(
      profile,
      vcpStore.config.wsUrl
    );
    const consumeTextCallsLocally =
      channelToolHandling.handling.callConsumer === "aio";

    // 委托给 Orchestrator
    const { orchestrate } = useToolCallOrchestrator();
    await orchestrate({
      session,
      assistantNode,
      pathToUserNode,
      isContinuation,
      agentConfig: agentConfigSnippet,
      executionAgent,
      effectiveUserProfile,
      abortControllers,
      generatingNodes,
      consumeTextCallsLocally,
      splitVcpResponses: channelToolHandling.isVcpTextChannel,
      delegationDepth,
    });
  };

  const waitForAssetsImport = async (
    assets: Asset[],
    timeout: number = 30000
  ): Promise<boolean> => {
    const startTime = Date.now();
    const pendingAssets = assets.filter(
      (asset) =>
        asset.importStatus === "pending" || asset.importStatus === "importing"
    );

    if (pendingAssets.length === 0) return true;

    while (Date.now() - startTime < timeout) {
      const stillPending = assets.filter(
        (asset) =>
          asset.importStatus === "pending" || asset.importStatus === "importing"
      );
      if (stillPending.length === 0) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    errorHandler.handle(new Error("资产导入超时"), {
      userMessage: "资产导入超时",
      showToUser: false,
    });
    return false;
  };

  const processUserAttachments = async (
    userNode: ChatMessageNode,
    session: ChatSessionDetail,
    attachments: Asset[] | undefined,
    pathUserNode?: ChatMessageNode
  ): Promise<void> => {
    if (!attachments || attachments.length === 0) return;
    const allImported = await waitForAssetsImport(attachments);
    if (!allImported) throw new Error("附件导入超时，请稍后重试");
    if (session.nodes) {
      session.nodes[userNode.id].attachments = attachments;
    }
    if (pathUserNode) pathUserNode.attachments = attachments;
  };

  const calculateUserMessageTokens = async (
    userNode: ChatMessageNode,
    session: ChatSessionDetail,
    content: string,
    modelId: string,
    attachments?: Asset[],
    imageCompression?: LlmParameters["imageCompression"],
    isContinuation: boolean = false
  ): Promise<void> => {
    try {
      let combinedText = content;
      const mediaAttachments: Asset[] = [];
      const { profiles } = useLlmProfiles();
      const profile = profiles.value.find((p) =>
        p.models.some((m) => m.id === modelId)
      );
      const profileId = profile?.id || "";

      if (attachments && attachments.length > 0) {
        const resolvedResults = await resolveAttachmentsBatch(
          attachments,
          modelId,
          profileId
        );
        for (const result of resolvedResults) {
          if (result.type === "text" && result.content) {
            combinedText += result.content;
          } else {
            mediaAttachments.push(result.asset);
          }
        }
      }

      combinedText += formatVirtualAttachments(userNode.virtualAttachments);

      // 对齐发送管线的图片缩放（模型安全约束 + 用户压缩），避免图片 Token 高估
      const maxImageDimension = resolveEffectiveImageMaxDimension(
        profile?.models.find((m) => m.id === modelId)?.capabilities,
        imageCompression
      );

      const tokenResult = await calculateTokensWithImageSlicing(
        tokenCalculatorService,
        combinedText,
        modelId,
        mediaAttachments,
        useChatSettings().settings.value.requestSettings.longImageSlicing,
        maxImageDimension !== undefined ? { maxImageDimension } : undefined
      );
      const node = session.nodes ? session.nodes[userNode.id] : undefined;
      if (node) {
        if (!node.metadata) node.metadata = {};
        node.metadata.contentTokens = tokenResult.count;
        node.metadata.isContinuationPrefix = isContinuation || undefined;
      }
    } catch (error) {
      logger.warn("计算用户消息 token 失败", error);
    }
  };

  const saveUserProfileSnapshot = (
    userNode: ChatMessageNode,
    effectiveUserProfile: {
      id: string;
      name: string;
      displayName?: string;
      icon?: string;
    } | null
  ): void => {
    if (!effectiveUserProfile) return;
    userNode.metadata = {
      ...userNode.metadata,
      userProfileId: effectiveUserProfile.id,
      userProfileName: effectiveUserProfile.name,
      userProfileDisplayName:
        effectiveUserProfile.displayName || effectiveUserProfile.name,
      userProfileIcon: effectiveUserProfile.icon,
    };
    const userProfileStore = useUserProfileStore();
    userProfileStore.updateLastUsed(effectiveUserProfile.id);
  };

  let activePreview: string | undefined;
  const getContextForPreview = async (
    session: ChatSessionDetail,
    targetNodeId: string,
    agentId?: string,
    parameterOverrides?: LlmParameters,
    options?: { pendingInput?: PendingInputData; purpose?: "statistics" }
  ): Promise<ContextPreviewData | null> => {
    const requestId = crypto.randomUUID();
    const previous = activePreview;
    activePreview = requestId;
    if (previous)
      void backendChatContextClient.cancel(previous).catch(() => {});
    try {
      await useChatStorageSeparated().flushSession(session.id);
      if (activePreview !== requestId) return null;
      const selectedId =
        agentId ||
        session.nodes?.[targetNodeId]?.metadata?.agentId ||
        currentAgentId.value;
      if (!selectedId) return null;
      const agent = useAgentStore().getAgentById(selectedId);
      const preview = await backendChatContextClient.preview({
        requestId,
        sessionId: session.id,
        targetNodeId,
        expectedSessionRevision: session.repositoryRevision,
        agent: { id: selectedId, expectedRevision: agent?.repositoryRevision },
        parameterOverrides,
        pendingInput: options?.pendingInput,
        purpose: options?.purpose,
      });
      return activePreview === requestId ? preview : null;
    } catch (error) {
      if ((error as { code?: string })?.code === "CONTEXT_PREVIEW_CANCELED")
        return null;
      throw error;
    } finally {
      if (activePreview === requestId) activePreview = undefined;
    }
  };

  return {
    executeRequest,
    processUserAttachments,
    calculateUserMessageTokens,
    saveUserProfileSnapshot,
    getContextForPreview,
  };
}
