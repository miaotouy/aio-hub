// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getMessageText } from "../../../shared/chat/content";
import { compressionCoveredIds } from "../../../shared/chat/effective-history";
import { insertCompressionCheckpoint } from "./compression-checkpoint";
import {
  DEFAULT_CONTEXT_COMPRESSION_CONFIG,
  DEFAULT_CONTEXT_COMPRESSION_PROMPT,
  CONTINUE_CONTEXT_COMPRESSION_PROMPT,
  resolveContextCompressionPromptTemplate,
  contextCompressionPromptFormat,
  type ContextCompressionConfig,
} from "../../../shared/chat/llm";
import type {
  ChatSessionIndex,
  ChatSessionDetail,
} from "../../../shared/chat/session";
import type { ChatMessageNode } from "../../../shared/chat/types/message";
import type { MessageRole } from "../../../shared/chat/types/common";
import { groupCompressionMessages } from "../../../shared/chat/context-compression-counting";
import { resolveCompressionTokenThreshold } from "../../../shared/chat/context-compression-threshold";
import { formatVirtualAttachments } from "../../../shared/chat/virtual-attachments";
import type { CompressionResult } from "../../../shared/chat/types/contextCompression";
import { compressionErrorMessage } from "../../../shared/chat/types/contextCompression";
import { awaitWithSignal } from "../../../shared/async/await-with-signal";
import type { LlmRequestOptions, LlmResponse } from "../../../llm-apis/common";
import type { CreateNodeConfig } from "./types";
import type { ContextLogger } from "../../../shared/chat/pipeline/ports";
import { completeSummary } from "./compression-summary";
export interface ContextCompressionPorts {
  getNodePath(detail: ChatSessionDetail, leaf: string): ChatMessageNode[];
  createNode(config: CreateNodeConfig): ChatMessageNode;
  addNodeToSession(detail: ChatSessionDetail, node: ChatMessageNode): void;
  sendRequest(
    options: LlmRequestOptions,
    context?: import("../../../shared/runtime/call-logs").CallContext
  ): Promise<LlmResponse>;
  getAgentBinding(
    agentId?: string
  ): { profileId: string; modelId: string } | undefined;
  getAgentCompressionConfig(): ContextCompressionConfig | undefined;
  prepareSummaryRequest?(input: {
    messages: ChatMessageNode[];
    config: ContextCompressionConfig;
    binding: { profileId: string; modelId: string };
    previousSummary?: string;
    signal: AbortSignal;
  }): Promise<LlmRequestOptions>;
  getInputBudget?(): number;
  getContextStats():
    { totalTokenCount?: number; savedTokenCount?: number } | null | undefined;
  calculateTokens(text: string, modelId: string): Promise<{ count: number }>;
  runContextCompression(
    sessionId: string,
    run: (
      signal: AbortSignal,
      showProgress: (messageCount: number) => void
    ) => Promise<CompressionResult>
  ): Promise<CompressionResult>;
  persistSession(
    index: ChatSessionIndex,
    detail: ChatSessionDetail
  ): void | Promise<void>;
  refreshContextStats(): void;
  reportError(error: unknown, message: string): void;
  logger: ContextLogger;
}
/** Production compression selection, summary prompts and tree rewrite, shared by both execution owners. */
export function createContextCompressor(ports: ContextCompressionPorts) {
  const { getNodePath, createNode, sendRequest, logger } = ports;
  /**
   * 压缩上下文信息
   */
  interface CompressionContext {
    totalTokens: number;
    messageCount: number;
    historyCount: number;
  }

  const resolveSummaryBinding = (
    config: ContextCompressionConfig,
    agentId?: string,
    callerBinding?: { profileId: string; modelId: string }
  ): { profileId: string; modelId: string } => {
    let profileId: string;
    let modelId: string;

    if (config.summaryModel) {
      profileId = config.summaryModel.profileId;
      modelId = config.summaryModel.modelId;
    } else {
      const binding = callerBinding ?? ports.getAgentBinding(agentId);
      if (!binding?.profileId || !binding.modelId)
        throw new Error("请配置摘要模型，或为当前会话绑定可用的渠道与模型");
      profileId = binding.profileId;
      modelId = binding.modelId;
    }

    return { profileId, modelId };
  };

  /**
   * 判断是否需要压缩
   */
  const shouldCompress = (
    context: CompressionContext,
    config: ContextCompressionConfig
  ): boolean => {
    // 检查最小历史条数
    if (context.historyCount < (config.minHistoryCount || 15)) {
      return false;
    }

    const mode = config.triggerMode || "token";
    const tokenThreshold = resolveCompressionTokenThreshold(
      config,
      ports.getInputBudget?.()
    );
    const countThreshold = config.countThreshold || 50;

    switch (mode) {
      case "token":
        return context.totalTokens > tokenThreshold;
      case "count":
        return context.messageCount > countThreshold;
      case "both":
        return (
          context.totalTokens > tokenThreshold ||
          context.messageCount > countThreshold
        );
      default:
        return false;
    }
  };
  /**
   * 计算当前有效路径的上下文统计信息
   * (优先使用调用方提供的 Pipeline 统计结果)
   */
  const calculateContextStats = (
    path: ChatMessageNode[],
    config: ContextCompressionConfig
  ): CompressionContext => {
    // 1. 找出所有启用的压缩节点及其隐藏的节点 ID
    const enabledCompressionNodes = path.filter(
      (node) => node.metadata?.isCompressionNode && node.isEnabled !== false
    );

    const hiddenNodeIds = new Set<string>();
    enabledCompressionNodes.forEach((node) => {
      (node.metadata?.compressedNodeIds || []).forEach((id) =>
        hiddenNodeIds.add(id)
      );
    });

    // 2. 过滤掉被隐藏的节点
    const effectiveNodes = path.filter((node) => !hiddenNodeIds.has(node.id));

    // 3. 回合模式统计可见的普通消息分组；消息模式沿用有效路径节点数。
    const historyCount =
      config.countUnit === "user-turn"
        ? groupCompressionMessages(
            effectiveNodes.filter(
              (node) =>
                !node.metadata?.isCompressionNode && node.role !== "system"
            ),
            "user-turn"
          ).length
        : effectiveNodes.length;
    // 数量阈值与最小历史数量使用同一单位。
    const messageCount = historyCount;

    // 4. Token 统计
    let totalTokens = 0;

    // 从调用方获取最新的上下文统计
    // 统计数据由 Pipeline (preview-builder) 生成，已经处理了隐藏节点、附件 Token 等复杂逻辑
    const contextStats = ports.getContextStats();

    if (contextStats && contextStats.totalTokenCount !== undefined) {
      // 使用管线的精确 Token 数
      totalTokens =
        contextStats.totalTokenCount + (contextStats.savedTokenCount ?? 0);
    } else {
      // 管线统计就绪前，使用节点缓存估算
      logger.debug("上下文管线统计未就绪，使用节点缓存估算");
      effectiveNodes.forEach((node) => {
        totalTokens += node.metadata?.tokenCount || 0;
      });
    }

    return { totalTokens, messageCount, historyCount };
  };

  /**
   * 生成摘要
   */
  const generateSummary = async (
    messages: ChatMessageNode[],
    config: ContextCompressionConfig,
    agentId?: string,
    previousSummary?: string,
    callerBinding?: { profileId: string; modelId: string },
    signal?: AbortSignal,
    sessionId?: string
  ): Promise<string> => {
    logger.info("开始生成摘要", {
      messageCount: messages.length,
      hasPreviousSummary: !!previousSummary,
    });

    // 1. 准备消息内容 - 使用更清晰的格式，优先使用元数据中的名称
    const getRoleLabel = (msg: ChatMessageNode): string => {
      const metadata = msg.metadata;
      switch (msg.role) {
        case "user":
          // 优先使用用户档案名称
          return metadata?.userProfileName
            ? `👤 ${metadata.userProfileName}`
            : "👤 用户";
        case "assistant":
          // 优先使用 Agent 名称
          return metadata?.agentName ? `🤖 ${metadata.agentName}` : "🤖 助手";
        case "system":
          return "⚙️ 系统";
        default:
          return msg.role;
      }
    };

    const contentText = messages
      .map((msg, index) => {
        const roleLabel = getRoleLabel(msg);
        const separator = "─".repeat(40);
        const content =
          getMessageText(msg) +
          formatVirtualAttachments(msg.virtualAttachments);
        return `${separator}\n【${index + 1}】${roleLabel}\n${separator}\n${content}`;
      })
      .join("\n\n");

    // 2. 准备提示词
    let prompt = "";
    if (previousSummary) {
      // 如果有前情提要，使用续写提示词
      const promptTemplate = resolveContextCompressionPromptTemplate(
        config.continueSummaryPrompt,
        CONTINUE_CONTEXT_COMPRESSION_PROMPT
      );
      prompt = promptTemplate
        .replace("{previous_summary}", previousSummary)
        .replace("{context}", contentText);
    } else {
      // 否则使用默认提示词
      const promptTemplate = resolveContextCompressionPromptTemplate(
        config.summaryPrompt,
        DEFAULT_CONTEXT_COMPRESSION_PROMPT
      );
      prompt = promptTemplate.replace("{context}", contentText);
    }

    const { profileId, modelId } = resolveSummaryBinding(
      config,
      agentId,
      callerBinding
    );

    // 4. 发送请求
    signal?.throwIfAborted();
    const prepared = ports.prepareSummaryRequest
      ? await ports.prepareSummaryRequest({
          messages,
          config,
          binding: { profileId, modelId },
          previousSummary,
          signal: signal ?? new AbortController().signal,
        })
      : undefined;
    const response = await awaitWithSignal(
      sendRequest(
        prepared ?? {
          signal,
          profileId,
          modelId,
          messages:
            contextCompressionPromptFormat(
              config,
              previousSummary ? "continueSummaryPrompt" : "summaryPrompt"
            ) === "legacy"
              ? [{ role: "user", content: prompt }]
              : [
                  ...(previousSummary
                    ? [{ role: "system" as const, content: previousSummary }]
                    : []),
                  ...messages.map((message) => ({
                    role:
                      message.role === "tool"
                        ? ("user" as const)
                        : message.role,
                    content:
                      getMessageText(message) +
                      formatVirtualAttachments(message.virtualAttachments),
                  })),
                  { role: "user", content: prompt },
                ],
          inspectorContext: {
            toolName: "llm-chat",
            purpose: "context-compress",
          },
          textResult: {
            name: "context_summary",
            field: "summary",
            description:
              "供继续当前任务使用的完整交接正文，保留任务要求的细节与格式",
          },
          temperature:
            config.summaryTemperature ??
            DEFAULT_CONTEXT_COMPRESSION_CONFIG.summaryTemperature,
          maxTokens:
            config.summaryMaxTokens ??
            DEFAULT_CONTEXT_COMPRESSION_CONFIG.summaryMaxTokens,
        },
        { toolId: "llm-chat", purpose: "context-compress", sessionId, agentId }
      ),
      signal
    );

    signal?.throwIfAborted();
    return completeSummary(response);
  };

  /**
   * 压缩指定的节点列表
   * 创建摘要节点并插入到树中
   */
  const compressNodes = async (
    _index: ChatSessionIndex,
    detail: ChatSessionDetail,
    nodesToCompress: ChatMessageNode[],
    summaryContent: string,
    config: ContextCompressionConfig,
    options?: {
      signal?: AbortSignal;
      binding?: { profileId: string; modelId: string };
      branch?: { successorId?: string };
    }
  ): Promise<ChatMessageNode | null> => {
    if (nodesToCompress.length === 0) return null;

    const lastNode = nodesToCompress[nodesToCompress.length - 1];

    // 统计原始信息。连续压缩时，旧摘要代表的原始消息数和 Token 数需要一并继承。
    let originalTokenCount = 0;
    let originalMessageCount = 0;
    nodesToCompress.forEach((node) => {
      const metadata = node.metadata;
      if (metadata?.isCompressionNode) {
        originalTokenCount +=
          metadata.originalTokenCount ?? metadata.tokenCount ?? 0;
        originalMessageCount += metadata.originalMessageCount ?? 1;
        return;
      }

      originalTokenCount += metadata?.tokenCount || 0;
      originalMessageCount += 1;
    });
    const compressedReasoningArtifactCount = nodesToCompress.reduce(
      (count, node) => count + (node.metadata?.reasoningArtifacts?.length || 0),
      0
    );

    // 1. 创建压缩节点
    const summaryNode = createNode({
      role: (config.summaryRole as MessageRole) || "system",
      content: summaryContent,
      parentId: lastNode.id, // 暂时设为 lastNode，稍后调整
      status: "complete",
      metadata: {
        isCompressionNode: true,
        ...(options?.branch ? { compressionBranch: options.branch } : {}),
        compressedNodeIds: compressionCoveredIds(nodesToCompress),
        compressionTimestamp: Date.now(),
        originalTokenCount,
        originalMessageCount,
        compressionConfig: {
          triggerMode: config.triggerMode || "token",
          thresholds: {
            tokenThreshold: config.tokenThreshold || 0,
            countThreshold: config.countThreshold || 0,
          },
          summaryRole: config.summaryRole || "system",
        },
        reasoningStateStatus:
          compressedReasoningArtifactCount > 0 ? "broken" : undefined,
        reasoningStateWarning:
          compressedReasoningArtifactCount > 0
            ? `上下文压缩隐藏了 ${compressedReasoningArtifactCount} 个 provider reasoning replay artifact，后续请求不会回放这些状态。`
            : undefined,
        // 估算摘要节点的 Token
        tokenCount: Math.ceil(summaryContent.length * 1.5), // 粗略估算
      },
    });
    // Token 统计完成后才提交树结构；取消、重载或删除会话时保持原树。
    try {
      const binding = resolveSummaryBinding(
        config,
        undefined,
        options?.binding
      );
      const tokenResult = await awaitWithSignal(
        ports.calculateTokens(summaryContent, binding.modelId),
        options?.signal
      );
      if (summaryNode.metadata)
        summaryNode.metadata.tokenCount = tokenResult.count;
    } catch (error) {
      options?.signal?.throwIfAborted();
      logger.warn("计算摘要节点 Token 失败，保留估算值", error);
    }
    options?.signal?.throwIfAborted();

    insertCompressionCheckpoint(detail, summaryNode);

    logger.info("压缩节点创建并插入成功", {
      summaryNodeId: summaryNode.id,
      compressedCount: nodesToCompress.length,
      compressedReasoningArtifactCount,
    });

    return summaryNode;
  };

  /**
   * 获取有效配置
   * 优先级：参数 config > Agent 配置 > 默认配置
   * 注意：Session 级别的压缩配置已移除，仅保留 Agent 配置和默认兜底
   */
  const getEffectiveConfig = (
    config?: ContextCompressionConfig
  ): ContextCompressionConfig => {
    let effectiveConfig: ContextCompressionConfig = {
      ...DEFAULT_CONTEXT_COMPRESSION_CONFIG,
    };

    // 1. 尝试获取当前 Agent 的配置覆盖
    const agentConfig = ports.getAgentCompressionConfig();
    if (agentConfig) effectiveConfig = { ...effectiveConfig, ...agentConfig };

    // 2. 如果传入了 config (通常是测试或手动触发)，优先级最高
    if (config) {
      effectiveConfig = { ...effectiveConfig, ...config };
    }

    return effectiveConfig;
  };

  /**
   * 检查并执行压缩
   * @returns 压缩执行结果
   */
  const compress = (
    index: ChatSessionIndex,
    detail: ChatSessionDetail,
    manual: boolean,
    config: ContextCompressionConfig | undefined,
    targetLeafId: string,
    compressThroughNodeId?: string
  ): Promise<CompressionResult> =>
    ports.runContextCompression(detail.id, async (signal, showProgress) => {
      const effectiveConfig = getEffectiveConfig(config);
      if (
        !effectiveConfig.enabled ||
        (!manual && effectiveConfig.autoTrigger === false)
      ) {
        return { success: false, failureReason: "not-needed" };
      }
      const path = getNodePath(detail, targetLeafId);
      if (
        !manual &&
        !shouldCompress(
          calculateContextStats(path, effectiveConfig),
          effectiveConfig
        )
      ) {
        return { success: false, failureReason: "not-needed" };
      }
      return executeCompression(
        index,
        detail,
        path,
        effectiveConfig,
        signal,
        showProgress,
        compressThroughNodeId,
        !manual
      );
    });

  const checkAndCompress = (
    index: ChatSessionIndex,
    detail: ChatSessionDetail,
    config?: ContextCompressionConfig,
    targetLeafId = detail.activeLeafId || ""
  ): Promise<CompressionResult> =>
    compress(index, detail, false, config, targetLeafId);

  const manualCompress = (
    index: ChatSessionIndex,
    detail: ChatSessionDetail,
    targetNodeId?: string
  ): Promise<CompressionResult> =>
    compress(
      index,
      detail,
      true,
      undefined,
      targetNodeId || detail.activeLeafId || "",
      targetNodeId
    );

  /**
   * 执行压缩核心逻辑
   */
  const executeCompression = async (
    index: ChatSessionIndex,
    detail: ChatSessionDetail,
    path: ChatMessageNode[],
    effectiveConfig: ContextCompressionConfig,
    signal: AbortSignal,
    showProgress: (messageCount: number) => void,
    compressThroughNodeId?: string,
    branchOnly = false
  ): Promise<CompressionResult> => {
    // 4. 确定压缩范围
    // 策略：保护最近 N 个计数单位，从之前最早的历史中压缩 M 个单位。
    // 过滤出有效节点（未被隐藏的）
    const enabledCompressionNodes = path.filter(
      (node) => node.metadata?.isCompressionNode && node.isEnabled !== false
    );
    const hiddenNodeIds = new Set<string>();
    enabledCompressionNodes.forEach((node) => {
      (node.metadata?.compressedNodeIds || []).forEach((id) =>
        hiddenNodeIds.add(id)
      );
    });

    // 获取所有“可见”的普通消息节点 (排除 system prompt? 通常 system prompt 不压缩)
    // 排除 System 角色
    const visibleCandidateNodes = path.filter(
      (node) =>
        !hiddenNodeIds.has(node.id) &&
        !node.metadata?.isCompressionNode &&
        node.role !== "system"
    );

    const boundaryIndex = compressThroughNodeId
      ? visibleCandidateNodes.findIndex(
          (node) => node.id === compressThroughNodeId
        )
      : -1;
    if (compressThroughNodeId && boundaryIndex < 0) {
      return { success: false, failureReason: "not-needed" };
    }
    const candidateNodes =
      boundaryIndex >= 0
        ? visibleCandidateNodes.slice(0, boundaryIndex + 1)
        : visibleCandidateNodes;

    const protectCount = effectiveConfig.protectRecentCount || 10;
    const compressCount = effectiveConfig.compressCount || 20;
    const units = groupCompressionMessages(
      candidateNodes,
      effectiveConfig.countUnit
    );

    if (!compressThroughNodeId && units.length <= protectCount) {
      logger.info("候选历史不足以触发压缩（受保护区限制）", {
        candidateCount: units.length,
        countUnit: effectiveConfig.countUnit,
        protectCount,
      });
      return { success: false, failureReason: "not-needed" };
    }

    // 按选中的单位保护末尾历史，再从最早处选取；用户回合保持完整。
    let nodesToCompress = compressThroughNodeId
      ? units.flat()
      : units
          .slice(0, units.length - protectCount)
          .slice(0, compressCount)
          .flat();
    while (nodesToCompress.length) {
      const last = nodesToCompress[nodesToCompress.length - 1];
      if (
        last.status === "complete" &&
        !(
          last.role === "assistant" && last.metadata?.toolCallsRequested?.length
        )
      )
        break;
      nodesToCompress = nodesToCompress.slice(0, -1);
    }

    if (nodesToCompress.length === 0) {
      return { success: false, failureReason: "not-needed" };
    }

    // 连续压缩时，最靠近本次压缩范围的已有摘要承载了更早的上下文。
    // 将其作为前情提要传给续写模板，并在新摘要创建后将其一并隐藏，避免上下文中累积多个摘要。
    const firstNodeIndex = path.findIndex(
      (node) => node.id === nodesToCompress[0].id
    );
    const previousCompressionNode = path
      .slice(0, firstNodeIndex)
      .reverse()
      .find(
        (node) =>
          node.metadata?.isCompressionNode &&
          node.isEnabled !== false &&
          !hiddenNodeIds.has(node.id)
      );
    const compressionNodes = previousCompressionNode
      ? [previousCompressionNode, ...nodesToCompress]
      : nodesToCompress;

    // 进度属于会话运行态，摘要完成后才创建正式消息节点。
    showProgress(nodesToCompress.length);
    try {
      signal.throwIfAborted();
      // 新增对话只放在 context 中；已有摘要作为 previous_summary 触发连续压缩模板。
      const callerBinding = ports.getAgentBinding();
      const summary = await generateSummary(
        nodesToCompress,
        effectiveConfig,
        undefined,
        previousCompressionNode
          ? getMessageText(previousCompressionNode)
          : undefined,
        callerBinding,
        signal,
        detail.id
      );
      signal.throwIfAborted();

      // 计算预计节省的 Token
      let originalTokenCount = 0;
      nodesToCompress.forEach(
        (n) => (originalTokenCount += n.metadata?.tokenCount || 0)
      );

      const summaryNode = await compressNodes(
        index,
        detail,
        compressionNodes,
        summary,
        effectiveConfig,
        {
          signal,
          binding: callerBinding,
          ...(branchOnly && {
            branch: {
              successorId:
                path[
                  path.findIndex(
                    (node) =>
                      node.id === nodesToCompress[nodesToCompress.length - 1].id
                  ) + 1
                ]?.id,
            },
          }),
        }
      );
      if (!summaryNode) return { success: false, failureReason: "cancelled" };

      // 持久化会话状态，防止压缩结果丢失
      await ports.persistSession(index, detail);

      // 通知调用方刷新上下文统计
      ports.refreshContextStats();

      return {
        success: true,
        messageCount: nodesToCompress.length,
        savedTokenCount: originalTokenCount,
      };
    } catch (error) {
      const cancelled = signal.aborted;
      if (!cancelled) {
        ports.reportError(error, "上下文压缩执行失败");
      }
      return {
        success: false,
        failureReason: cancelled ? "cancelled" : "request-failed",
        error: cancelled ? undefined : compressionErrorMessage(error),
      };
    }
  };

  return {
    checkAndCompress,
    manualCompress,
    compressNodes,
    generateSummary,
    shouldCompress,
    calculateContextStats,
  };
}
