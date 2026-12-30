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
  getMessageReasoning,
  getMessageText,
  textMessageParts,
} from "../../../shared/chat/content";
import { DEFAULT_TOOL_CALL_CONFIG } from "../../../shared/agents/types";
import type { ChatSessionDetail } from "../../../shared/chat/session";
import type {
  ChatMessageNode,
  NativeToolExchange,
} from "../../../shared/chat/types/message";
import type { ChatAgent } from "../../../shared/agents/types";
import type { ToolCallConfig } from "../../../shared/agents/types";
import type {
  ParsedToolRequest,
  ToolApprovalResult,
  ToolApprovalSecurityContext,
  ToolStatusObserver,
  ToolCallCycleResult,
} from "../../../shared/tool-calling/types";
import type { ToolContext } from "@/services/types";
import type {
  OrchestrateParams,
  SingleNodeExecuteParams,
  SingleNodeExecuteResult,
} from "./types";
import type { LlmToolCall } from "@aiohub/llm-core";
import type { LlmResponse } from "../../../llm-apis/types";
import { hasResponseMedia } from "./empty-response-diagnostics";
import { isLoadRequest, loadCallResult } from "./native-directory";
import { isBranchHistoryMethod } from "../../../shared/tool-calling/chat-runtime";
import { isUserIntentNode } from "../../../shared/chat/user-intent";
import { branchHistoryResult } from "./branch-history";
import { nativeToolReplay } from "./native-tools";
import { isNativeBatch, runNativeBatch } from "./native-batch";
import { createToolTextBudget } from "../../../shared/chat/request-budget";
import { createToolStatusCheckpoint } from "./tool-status-checkpoint";
import { waitForExecutionDelay } from "./wait-for-execution-delay";
import { cleanMetadataForClone } from "../../../shared/chat/treeMutations";
import type { ChatSettings } from "../../../shared/chat/types/settings";
import type { ToolReplySource } from "../../../shared/chat/tool-reply-recovery";
import {
  consumeReplyRetry,
  type ReplyAttempt,
  type ReplyRetryBudget,
} from "./tool-reply-recovery";
import { canRetryReplyError } from "./single-node-executor";
import {
  ContextCompacted,
  CompactionUserHandoff,
  isCompactionRequest,
  compactionCallResult,
} from "./agent-compaction";
export type { OrchestrateParams } from "./types";

/** Host ports for the existing Agent loop; no store, window, or UI ownership here. */
export interface ChatOrchestrationPorts {
  compactContext?(
    throughNodeId: string,
    summary: string,
    signal: AbortSignal
  ): Promise<ChatMessageNode>;
  getRequestSettings?(): ChatSettings["requestSettings"];
  resetReplyOutput?(nodeId: string): void;
  publishReplyOutput?(nodeId: string): Promise<void>;
  claimToolHandoff?(): Promise<boolean>;
  readHistorySession?(id: string): Promise<ChatSessionDetail | undefined>;
  readHistoryTags?(agentId: string): Promise<string[]>;
  readToolConfig?(): Promise<ToolCallConfig | undefined>;
  observeHistory?(observer?: (session: ChatSessionDetail) => void): void;
  isSilent?(): boolean;
  executeSingleNode(
    params: SingleNodeExecuteParams
  ): Promise<SingleNodeExecuteResult>;
  parseRequests(
    text: string,
    protocol: ToolCallConfig["protocol"]
  ): ParsedToolRequest[];
  processCycle(
    input: string | ParsedToolRequest[],
    config: ToolCallConfig,
    approve:
      | ((
          request: ParsedToolRequest,
          security?: ToolApprovalSecurityContext
        ) => Promise<ToolApprovalResult | boolean>)
      | undefined,
    status: ToolStatusObserver,
    agent: ToolContext["agent"],
    delegationDepth: number | undefined,
    modelBinding: ToolContext["modelBinding"],
    signal?: AbortSignal,
    mediaScope?: SingleNodeExecuteResult["mediaScope"],
    approvalNodeId?: string,
    childSignal?: AbortSignal
  ): Promise<ToolCallCycleResult>;
  formatCycleResults(
    results: ToolCallCycleResult["executionResults"],
    protocol: ToolCallConfig["protocol"]
  ): string;
  requestApproval?(input: {
    sessionId: string;
    request: ParsedToolRequest;
    security?: ToolApprovalSecurityContext;
    signal: AbortSignal;
    agent: ChatAgent;
  }): Promise<ToolApprovalResult>;
  waitForContextCompression(
    sessionId: string,
    signal: AbortSignal
  ): Promise<boolean>;
  adoptContextCompression?(
    tailId: string,
    signal: AbortSignal
  ): Promise<string | null>;
  getNodePath(session: ChatSessionDetail, nodeId: string): ChatMessageNode[];
  updateActiveLeaf(session: ChatSessionDetail, nodeId: string): void;
  persistSession(session: ChatSessionDetail): void | Promise<void>;
  generateSessionTopic(sessionId: string): void;
  handleNodeError(
    session: ChatSessionDetail,
    nodeId: string,
    error: unknown,
    context: string
  ): void;
  beforeToolNode?(): Promise<void>;
  logger: {
    info(message: string, details?: unknown): void;
    warn(message: string, details?: unknown): void;
  };
}
export interface ChatOrchestrationResult {
  status: "complete" | "cancelled" | "error";
  nodeId: string;
  iterations: number;
  stopReason?: "iteration-limit" | "denied" | "silent" | "handoff";
  error?: unknown;
}

function nativeFields(request: ParsedToolRequest, call?: NonNullable<LlmResponse["toolCalls"]>[number]) {
  const fields = {
    args: request.args,
    ...(request.toolId && { toolId: request.toolId, methodName: request.methodName }),
  };
  if (!call) return fields;
  return {
    ...fields,
    nativeFunctionName: call.function.name,
    nativeArguments: call.function.arguments,
  };
}

function receiptFields(request: ParsedToolRequest | undefined, call?: NonNullable<LlmResponse["toolCalls"]>[number]) {
  if (!request) return {};
  const { args, ...fields } = nativeFields(request, call);
  return { ...fields, rawArgs: args };
}

export async function runChatOrchestration(
  params: OrchestrateParams,
  ports: ChatOrchestrationPorts
): Promise<ChatOrchestrationResult> {
  const {
    session,
    assistantNode,
    pathToUserNode,
    isContinuation,
    agentConfig,
    executionAgent,
    effectiveUserProfile,
    abortControllers,
    generatingNodes,
    toolPlan,
    isReparse = false,
    delegationDepth,
  } = params;

  const {
    executeSingleNode,
    processCycle,
    formatCycleResults,
    handleNodeError,
    logger,
  } = ports;

  // 1. 创建共享的 AbortController
  const abortController = params.abortController ?? new AbortController();

  // 跟踪所有在该次执行中注册过的节点 ID，用于最后统一清理
  const trackedNodeIds = new Set<string>();

  const registerNode = (nodeId: string) => {
    trackedNodeIds.add(nodeId);
    generatingNodes.add(nodeId);
    abortControllers.set(nodeId, abortController);
  };

  // 重新解析模式下，只在需要新请求时才标记为生成中
  if (!isReparse) {
    registerNode(assistantNode.id);
  }

  let currentAssistantNode = assistantNode;
  let currentPathToUserNode = [...pathToUserNode];
  // Keep the original turn boundary even after tool replies or a new checkpoint.
  const historyBoundary = toolPlan?.branchHistory
    ? (params.firstInputNodeId ??
      [...pathToUserNode].reverse().find(isUserIntentNode)?.id ??
      assistantNode.id)
    : undefined;
  const isHistoryRequest = (request: ParsedToolRequest) =>
    request.toolId === "chat-runtime" &&
    isBranchHistoryMethod(request.methodName);
  let iterationCount = 0;
  // Upstream batches can complete inside a request or a recovery attempt.
  let completedToolRounds = 0;
  let activeToolNodeId: string | undefined;
  let stopReason: ChatOrchestrationResult["stopReason"];
  const requestSettings = ports.getRequestSettings?.();
  let replySource: ToolReplySource | undefined =
    params.toolReplySource ??
    (pathToUserNode[pathToUserNode.length - 1]?.role === "tool"
      ? { nodeId: pathToUserNode[pathToUserNode.length - 1].id }
      : undefined);
  const retryBudget: ReplyRetryBudget = {
    limit: requestSettings?.maxRetries ?? 0,
    used: 0,
  };
  const prepareRecoveryNode = async (source: ToolReplySource) => {
    if (
      currentAssistantNode.id === source.nodeId ||
      currentAssistantNode.role !== "assistant"
    ) {
      const prior = currentAssistantNode;
      const next: ChatMessageNode = {
        id: `assistant-${crypto.randomUUID()}`,
        parentId: source.nodeId,
        childrenIds: [],
        role: "assistant",
        content: [],
        status: "waiting",
        timestamp: new Date().toISOString(),
        metadata: cleanMetadataForClone(prior.metadata),
      };
      // Tool/call metadata belongs to the source, never to the new model reply.
      next.metadata = {
        ...next.metadata,
        hostedVcpBatches: undefined,
        vcpResponse: undefined,
        toolCalls: undefined,
        toolCallsRequested: undefined,
        reasoningArtifacts: undefined,
      };
      session.nodes[next.id] = next;
      session.nodes[source.nodeId].childrenIds.push(next.id);
      const parent = session.nodes[source.nodeId];
      const queued = parent.childrenIds.filter(
        (id) =>
          id !== next.id &&
          (session.nodes[id]?.status === "queued" ||
            (session.nodes[id]?.role === "user" &&
              session.nodes[id].childrenIds.some(
                (child) => session.nodes[child]?.status === "queued"
              )))
      );
      for (const id of queued) {
        parent.childrenIds = parent.childrenIds.filter((child) => child !== id);
        session.nodes[id].parentId = next.id;
        next.childrenIds.push(id);
      }
      if (
        parent.lastSelectedChildId &&
        queued.includes(parent.lastSelectedChildId)
      ) {
        next.lastSelectedChildId = parent.lastSelectedChildId;
        parent.lastSelectedChildId = next.id;
      }
      if (prior.id === source.nodeId) prior.status = "complete";
      currentAssistantNode = next;
      registerNode(next.id);
      if (session.activeLeafId === parent.id)
        ports.updateActiveLeaf(session, next.id);
      else if (
        ports
          .getNodePath(session, session.activeLeafId)
          .some((node) => node.id === next.id)
      )
        ports.updateActiveLeaf(session, session.activeLeafId);
    }
    if (source.textEnd !== undefined)
      currentAssistantNode.metadata = {
        ...currentAssistantNode.metadata,
        toolReplySource: source,
      };
    currentPathToUserNode = ports.getNodePath(session, source.nodeId);
  };
  const stopAtToolIterationLimit = async (
    source: ToolReplySource,
    message = "已达到工具调用轮次上限，可从现有结果重新回复。"
  ) => {
    stopReason = "iteration-limit";
    replySource = source;
    await prepareRecoveryNode(source);
    currentAssistantNode.status = "complete";
    currentAssistantNode.metadata = {
      ...currentAssistantNode.metadata,
      toolReplyRecovery: {
        source,
        state: "failed",
        retries: retryBudget.used,
        limit: retryBudget.limit,
        message,
      },
    };
    await ports.persistSession(session);
  };
  const readToolConfig = async () =>
    (ports.readToolConfig
      ? await ports.readToolConfig()
      : executionAgent.toolCallConfig) ?? DEFAULT_TOOL_CALL_CONFIG;

  const tags = new Map<string, readonly string[]>();
  async function readHistory(
    request: ParsedToolRequest,
    history: ChatSessionDetail
  ) {
    const current = await readToolConfig();
    const key = (request.nativeArgs ?? request.args).sessionId;
    const external = key !== undefined && key !== "current";
    const error = (message: string) => ({
      requestId: request.requestId,
      toolName: request.toolName,
      status: "error" as const,
      result: JSON.stringify({ sessionId: key ?? "current", error: message }),
      durationMs: 0,
    });
    if (!current.enabled || request.validation?.isValid === false)
      return error(request.validation?.reason ?? "当前角色已关闭工具调用");
    let path: ChatMessageNode[];
    if (external) {
      const entry =
        typeof key === "string" &&
        Object.hasOwn(params.sessionMentions ?? {}, key)
          ? params.sessionMentions?.[key]
          : undefined;
      if (!entry?.leafId || entry.sessionId === session.id)
        return error("若要继续查阅，请用户再次提及该会话");
      const source = await ports.readHistorySession?.(entry.sessionId);
      if (!source || !Object.hasOwn(source.nodes, entry.leafId))
        return error("该引用来源已失效");
      path = ports.getNodePath(source, entry.leafId);
      if (path[0]?.id !== source.rootNodeId) return error("该引用来源已失效");
      path = path.slice(1);
    } else {
      if (!historyBoundary || current.branchHistory !== true)
        return error("当前角色已关闭会话历史回读");
      path = ports.getNodePath(history, currentAssistantNode.id);
      const end = path.findIndex((node) => node.id === historyBoundary);
      if (
        end < 0 ||
        path[0]?.id !== history.rootNodeId ||
        history.rootNodeId !== session.rootNodeId
      )
        return error("当前会话的消息路径已变化，请重新选择");
      path = path.slice(1, end);
    }
    const nodes = external ? path : Object.values(history.nodes);
    const authors = new Set(
      nodes.flatMap((node) =>
        node.role === "assistant" && node.metadata?.agentId
          ? [node.metadata.agentId]
          : []
      )
    );
    for (const id of authors) {
      if (!tags.has(id))
        tags.set(id, (await ports.readHistoryTags?.(id)) ?? []);
    }
    const ownTags =
      executionAgent.llmThinkRules?.map((rule) => rule.tagName) ?? [];
    return branchHistoryResult(request, path, [], {
      ...(external
        ? { sessionId: key as string }
        : { nodes: history.nodes, firstInputNodeId: historyBoundary }),
      tagsForNode: (node) =>
        node.metadata?.agentId
          ? (tags.get(node.metadata.agentId) ?? [])
          : external
            ? []
            : ownTags,
    });
  }

  // 速率限制状态
  let lastRequestStartTime = 0;
  let lastStreamEndTime = 0;

  try {
    const delivery = toolPlan?.delivery;
    if (delivery?.conflict) throw new Error(delivery.conflict);
    let toolConfig = await readToolConfig();
    while (
      iterationCount <
      (toolConfig.maxIterations ?? DEFAULT_TOOL_CALL_CONFIG.maxIterations)
    ) {
      abortController.signal.throwIfAborted();
      iterationCount++;
      const requestToolConfig = toolConfig;
      // Historical text is explicitly replayed locally; subsequent requests keep
      // the accepted channel plan, including VCP's ownership of upstream calls.
      const reparseNative = iterationCount === 1 ? params.nativeReparse : undefined;
      const reparseText = isReparse && iterationCount === 1 && !reparseNative;
      const replyOnly = !reparseNative && (
        !!params.nativeReparse || (!!params.toolReplySource &&
          session.nodes[params.toolReplySource.nodeId]?.metadata?.toolCallFormat === "native")
      );
      const consumeTextCallsLocally =
        reparseText ||
        (delivery
          ? delivery.transport === "local_text"
          : params.consumeTextCallsLocally);
      const nativePlan = reparseText ? undefined : toolPlan?.native;

      let responseContent: string;
      let nativeResponse: LlmResponse | undefined;
      let mediaScope: SingleNodeExecuteResult["mediaScope"];

      // 压缩等内部准备阶段与真正的模型请求使用不同的等待标签。
      currentAssistantNode.metadata ??= {};
      currentAssistantNode.metadata.waitingPhase = "preparing";

      // 2. 执行单次请求（重新解析模式下第一轮跳过）
      if (isReparse && iterationCount === 1) {
        // 重新解析模式：直接使用现有内容
        logger.info(`🔄 重新解析模式：使用现有内容进行工具调用检测`);
        responseContent = getMessageText(currentAssistantNode);
        if (reparseNative)
          nativeResponse = { content: responseContent, toolCalls: reparseNative.calls };
      } else {
        if (iterationCount > 1) {
          logger.info(`🔄 开始第 ${iterationCount} 轮工具调用迭代...`);
        }

        // --- 速率限制等待逻辑 ---
        const rateLimitEnabled = requestToolConfig.rateLimitEnabled ?? false;
        const rateLimitInterval = requestToolConfig.rateLimitInterval ?? 0;

        if (rateLimitInterval > 0) {
          let delayMs = 0;
          const now = Date.now();
          if (rateLimitEnabled) {
            // 在结束时速率限制：从上一次流结束（即上一次请求完成）开始算起
            if (lastStreamEndTime > 0) {
              delayMs = rateLimitInterval * 1000 - (now - lastStreamEndTime);
            }
          } else {
            // 默认速率限制：从上一次请求开始算起
            if (lastRequestStartTime > 0) {
              delayMs = rateLimitInterval * 1000 - (now - lastRequestStartTime);
            }
          }

          if (delayMs > 0) {
            logger.info(
              `⏳ 触发速率限制，等待 ${Math.ceil(delayMs / 1000)} 秒...`
            );
            await waitForExecutionDelay(delayMs, abortController.signal);
          }
        }

        // 确保节点已注册
        if (!generatingNodes.has(currentAssistantNode.id)) {
          registerNode(currentAssistantNode.id);
        }

        lastRequestStartTime = Date.now();

        let result: SingleNodeExecuteResult | undefined;
        let recovering = false;
        let automaticCompactionAttempted = false;
        let forceCompaction = false;
        for (;;) {
          const waitedForCompression = await ports.waitForContextCompression(
            session.id,
            abortController.signal
          );
          const adoptedCompression = await ports.adoptContextCompression?.(
            currentAssistantNode.id,
            abortController.signal
          );
          if (waitedForCompression || adoptedCompression) {
            const pathEnd =
              currentPathToUserNode[currentPathToUserNode.length - 1]?.id;
            currentPathToUserNode = ports.getNodePath(
              session,
              currentAssistantNode.parentId || pathEnd || ""
            );
            const sourceId = currentPathToUserNode.slice(-1)[0]?.id;
            if (
              sourceId &&
              (adoptedCompression || replySource) &&
              sourceId !== replySource?.nodeId
            )
              replySource = { nodeId: sourceId };
          }

          abortController.signal.throwIfAborted();
          let attempt: ReplyAttempt | undefined;
          let requestError: unknown;
          try {
            result = await executeSingleNode({
              session,
              compaction: toolPlan?.compaction,
              automaticCompactionAttempted,
              forceCompaction,
              assistantNode: currentAssistantNode,
              currentPathToUserNode,
              toolFollowup:
                !!replySource || iterationCount > 1 || params.isReparse,
              retryBudget,
              toolReplySource: replySource,
              onReplyAttempt: (value) => {
                attempt = value;
              },
              isContinuation:
                iterationCount === 1 && !recovering ? isContinuation : false,
              agentConfig,
              executionAgent,
              effectiveUserProfile,
              abortController,
              splitVcpResponses:
                toolPlan?.isVcpTextChannel ?? params.splitVcpResponses,
              toolDelivery: delivery,
              toolMethods: toolPlan?.methods,
              replyOnly,
              nativeTools: nativePlan && {
                adapterId: nativePlan.adapterId,
                declarations: replyOnly ? [] : nativePlan.declarations,
                methodSources: nativePlan.methodSources,
              },
              onResponseNode: (node) => {
                generatingNodes.delete(currentAssistantNode.id);
                currentAssistantNode = node;
                registerNode(node.id);
              },
            });
          } catch (error) {
            requestError = error;
          }
          abortController.signal.throwIfAborted();
          if (requestError instanceof CompactionUserHandoff) {
            stopReason = "handoff";
            break;
          }
          if (requestError instanceof ContextCompacted) {
            forceCompaction &&= !requestError.recoveryAttempted;
            automaticCompactionAttempted ||= requestError.recoveryAttempted;
            if (await ports.claimToolHandoff?.()) {
              stopReason = "handoff";
              break;
            }
            currentPathToUserNode = ports.getNodePath(
              session,
              currentAssistantNode.parentId || requestError.summaryNodeId
            );
            replySource = {
              nodeId:
                currentPathToUserNode.slice(-1)[0]?.id ??
                requestError.summaryNodeId,
            };
            result = undefined;
            continue;
          }
          const observed = attempt as ReplyAttempt | undefined;
          if (observed?.handoff) {
            stopReason = "handoff";
            break;
          }
          if (observed?.source && observed.batch !== retryBudget.batch) {
            replySource = observed.source;
            retryBudget.batch = observed.batch;
            retryBudget.used = 0;
            completedToolRounds += observed.completedToolBatches ?? 1;
          }
          if (observed?.contextCompaction && !requestError) {
            if (await ports.claimToolHandoff?.()) {
              stopReason = "handoff";
              break;
            }
            if (
              replySource &&
              completedToolRounds >=
                (toolConfig.maxIterations ??
                  DEFAULT_TOOL_CALL_CONFIG.maxIterations)
            ) {
              await stopAtToolIterationLimit(replySource);
              break;
            }
            automaticCompactionAttempted = false;
            await prepareRecoveryNode({ nodeId: currentAssistantNode.id });
            forceCompaction = true;
            result = undefined;
            continue;
          }
          const response = observed?.response ?? result?.response;
          const text =
            observed?.text ??
            response?.content ??
            getMessageText(currentAssistantNode);
          const pending =
            observed?.pendingTools ||
            !!response?.toolCalls?.length ||
            (consumeTextCallsLocally &&
              ports.parseRequests(text, requestToolConfig.protocol).length > 0);
          const media =
            (currentAssistantNode.id !== replySource?.nodeId &&
              (currentAssistantNode.localMedia?.length ||
                currentAssistantNode.attachments?.length)) ||
            hasResponseMedia(response ?? {});
          const limited =
            response?.finishReason === "length" ||
            response?.finishReason === "max_tokens";
          const blocked =
            limited ||
            response?.refusal ||
            response?.finishReason === "content_filter";
          const errorText =
            requestError instanceof Error
              ? requestError.message
              : requestError
                ? String(requestError)
                : undefined;
          if (observed?.pendingTools && !response?.toolCalls?.length) {
            // An incomplete upstream call has no safe recovery boundary.
            await prepareRecoveryNode({ nodeId: currentAssistantNode.id });
            const message = "回复连接已中断，请核对工具执行结果后重试。";
            currentAssistantNode.metadata = {
              ...currentAssistantNode.metadata,
              toolReplyRecovery: {
                state: "failed",
                retries: retryBudget.used,
                limit: retryBudget.limit,
                message,
              },
            };
            throw new Error(message);
          }
          if (observed?.upstreamIterationLimit && replySource) {
            await stopAtToolIterationLimit(
              replySource,
              "VCP 工具循环已达到轮次上限，工具结果已保存，可从现有结果重新回复。"
            );
            break;
          }
          const noReply = !!replySource && !pending && !text.trim() && !media;
          const processedEmpty =
            !!replySource &&
            !pending &&
            !!text.trim() &&
            currentAssistantNode.id !== replySource.nodeId &&
            !getMessageText(currentAssistantNode).trim() &&
            !media;
          const eligibleError =
            !requestError ||
            (!!attempt &&
              canRetryReplyError(
                requestError,
                requestSettings?.retryStatusCodes
              ));
          if (!noReply && !processedEmpty) {
            if (requestError && replySource && text.trim()) {
              currentAssistantNode.metadata = {
                ...currentAssistantNode.metadata,
                toolReplyRecovery: {
                  source: replySource,
                  state: "failed",
                  retries: retryBudget.used,
                  limit: retryBudget.limit,
                  message: errorText || "回复中断，可继续回复或重新回复。",
                },
              };
            }
            if (requestError) throw requestError;
            if (currentAssistantNode.metadata?.toolReplyRecovery)
              delete currentAssistantNode.metadata.toolReplyRecovery;
            break;
          }
          const reasoningOnly =
            !!getMessageReasoning(currentAssistantNode).trim();
          await prepareRecoveryNode(replySource!);
          if (noReply) {
            toolConfig = await readToolConfig();
            abortController.signal.throwIfAborted();
            if (
              completedToolRounds >=
              (toolConfig.maxIterations ??
                DEFAULT_TOOL_CALL_CONFIG.maxIterations)
            ) {
              await stopAtToolIterationLimit(replySource!);
              break;
            }
          }
          const retry =
            noReply &&
            !blocked &&
            eligibleError &&
            requestSettings?.toolReplyAutoRetry !== false &&
            consumeReplyRetry(retryBudget);
          const message = processedEmpty
            ? "模型已返回正文，内容处理规则将其清空，请检查规则后重新回复。"
            : limited
              ? reasoningOnly
                ? "模型在思考阶段用完了输出额度，请提高最大输出 Token 后重新回复。"
                : "模型达到输出长度限制，尚未生成回复。请调整最大输出 Token 后重新回复。"
              : response?.refusal ||
                (response?.finishReason === "content_filter"
                  ? "模型回复被内容过滤，请调整请求后重新回复。"
                  : retry
                    ? `未收到有效回复，正在重试（${retryBudget.used}/${retryBudget.limit}）`
                    : errorText ||
                      `未收到有效回复，请重新回复或更换模型。${retryBudget.used ? `已自动重试 ${retryBudget.used} 次。` : ""}`);
          const recovery = {
            source: replySource,
            state: retry ? ("retrying" as const) : ("failed" as const),
            retries: retryBudget.used,
            limit: retryBudget.limit,
            message,
          };
          currentAssistantNode.metadata = {
            ...currentAssistantNode.metadata,
            toolReplyRecovery: recovery,
          };
          if (!retry) throw new Error(message);
          ports.resetReplyOutput?.(currentAssistantNode.id);
          currentAssistantNode.content = [];
          currentAssistantNode.metadata = {
            ...cleanMetadataForClone(currentAssistantNode.metadata),
            toolReplyRecovery: recovery,
            hostedVcpBatches: undefined,
            vcpResponse: undefined,
            reasoningArtifacts: undefined,
            toolCalls: undefined,
            toolCallsRequested: undefined,
            waitingPhase: "preparing",
          };
          currentAssistantNode.status = "waiting";
          await ports.publishReplyOutput?.(currentAssistantNode.id);
          await ports.persistSession(session);
          const delay =
            (requestSettings?.retryInterval ?? 3000) *
            (requestSettings?.retryMode === "exponential"
              ? 2 ** Math.max(0, retryBudget.used - 1)
              : 1);
          await waitForExecutionDelay(delay, abortController.signal);
          recovering = true;
          result = undefined;
        }

        lastStreamEndTime = Date.now();

        // 节点完成后立即从生成集合中移除
        generatingNodes.delete(currentAssistantNode.id);

        if (stopReason || !result?.response) break;
        const response: LlmResponse = result.response;
        // A reasoning-only final turn is visible in the thinking panel but delivers no answer.
        // Check after finalization so the retained stream and usage are still available on error.
        if (
          getMessageReasoning(currentAssistantNode).trim() &&
          !getMessageText(currentAssistantNode).trim() &&
          !currentAssistantNode.metadata?.translation?.content?.trim() &&
          !response.toolCalls?.length &&
          !currentAssistantNode.metadata?.hostedVcpBatches?.length &&
          !currentAssistantNode.localMedia?.length &&
          !currentAssistantNode.attachments?.length &&
          !hasResponseMedia(response)
        ) {
          const limited =
            response.finishReason === "length" ||
            response.finishReason === "max_tokens";
          throw new Error(
            limited
              ? "模型在思考阶段用完了输出额度，尚未生成正文。请提高最大输出 Token，或缩小任务范围后重试。"
              : "模型只返回了思考内容，尚未生成正文。请重试或更换模型。"
          );
        }
        responseContent = result.response.content;
        if (nativePlan) {
          if (nativePlan.declarations.length > 0)
            nativeResponse = result.response;
          if (
            delivery?.transport !== "vcp_mixed" &&
            responseContent.includes("<<<[TOOL_REQUEST]>>>")
          )
            logger.warn("原生工具回复包含 VCP 文本调用标记");
        } else if (
          consumeTextCallsLocally &&
          result.response.toolCalls?.length
        ) {
          logger.warn("VCP 文本工具回复包含结构化调用");
        }
        mediaScope = result.mediaScope;
      }

      abortController.signal.throwIfAborted();
      // 3. 工具调用检测与执行
      const nativeCalls: LlmToolCall[] = nativeResponse?.toolCalls ?? [];
      if (!replyOnly && (nativePlan ? nativeCalls.length > 0 : consumeTextCallsLocally))
        toolConfig = await readToolConfig();
      abortController.signal.throwIfAborted();
      if (
        !replyOnly && (nativePlan
          ? nativeCalls.length > 0
          : consumeTextCallsLocally &&
            (toolConfig.enabled || requestToolConfig.enabled))
      ) {
        let toolNode: ChatMessageNode | null = null;
        const statusCheckpoints = createToolStatusCheckpoint(() =>
          ports.persistSession(session)
        );

        const ensureNodesCreated = async (
          parsedRequests: typeof preParsedRequests
        ) => {
          if (toolNode) return;

          // 💡 逻辑延迟：避开上一个助手节点结束时的 UI 测量高峰。
          // AI 消息结束瞬间立即插入工具节点会导致虚拟列表高度计算竞争，引起滚动位置跳动或列表错乱。
          // 这里延迟一些给 UI 留出足够的缓冲时间。
          await ports.beforeToolNode?.();
          abortController.signal.throwIfAborted();
          if (toolNode) return;

          const logPrefix = isReparse ? "🛠️ 重新解析：" : "🛠️";
          logger.info(
            `${logPrefix}检测到 ${parsedRequests.length} 个工具请求，准备执行...`
          );

          // 1. 更新助手节点的元数据，记录请求
          currentAssistantNode.metadata = {
            ...currentAssistantNode.metadata,
            ...(nativePlan ? { toolCallFormat: "native" as const } : {}),
            toolCallsRequested: parsedRequests.map((req) => {
              const call = nativeCalls.find((item) => item.id === req.requestId);
              return {
                requestId: req.requestId,
                toolName: req.toolName,
                ...nativeFields(req, call),
                ...(call?.previewIndex !== undefined && { previewIndex: call.previewIndex }),
                status: "pending",
              };
            }),
          };
          if (reparseNative) {
            currentAssistantNode.status = "complete";
            currentAssistantNode.metadata.isReparse = true;
            delete currentAssistantNode.metadata.isQueued;
            delete currentAssistantNode.metadata.waitingPhase;
          }

          // 2. 创建工具节点
          const newNode: ChatMessageNode = {
            id: `tool-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
            parentId: currentAssistantNode.id,
            childrenIds: [],
            role: "tool",
            content: [],
            status: "generating",
            timestamp: new Date().toISOString(),
            metadata: {
              agentId: executionAgent.id,
              isReparse: isReparse || undefined,
              ...(nativePlan ? { toolCallFormat: "native" as const } : {}),
              // 后台提交前保持排队，审批状态由真实任务回执更新。
              toolCalls: parsedRequests.map((req) => ({
                requestId: req.requestId,
                toolName: req.toolName,
                status: "pending",
                ...receiptFields(req, nativeCalls.find((call) => call.id === req.requestId)),
              })),
            },
          };
          toolNode = newNode;

          // 3. 挂载到会话树
          if (session.nodes) session.nodes[newNode.id] = newNode;
          currentAssistantNode.childrenIds.push(newNode.id);
          activeToolNodeId = newNode.id;
          registerNode(newNode.id);

          // 4. 切换到新分支
          ports.updateActiveLeaf(session, newNode.id);
          await ports.persistSession(session);
        };

        // --- 提前解析并创建节点 ---
        const preParsedRequests = reparseNative?.requests ?? (nativePlan
          ? await nativePlan.parseCalls(nativeCalls)
          : ports.parseRequests(
              responseContent,
              requestToolConfig.protocol || "vcp"
            ));

        // The tool checkpoint already merges concurrent edits. Keep its read
        // view through any approvals without replacing the generation draft.
        let history = session;
        const readingHistory =
          historyBoundary && preParsedRequests.some(isHistoryRequest);
        if (readingHistory)
          ports.observeHistory?.((committed) => {
            history = committed;
          });
        if (preParsedRequests.length > 0) {
          await ensureNodesCreated(preParsedRequests);
        }

        abortController.signal.throwIfAborted();
        const controlRequests = preParsedRequests.filter(
          (request) =>
            (toolPlan?.compaction && isCompactionRequest(request)) ||
            isHistoryRequest(request) ||
            (nativePlan?.loadGroup && isLoadRequest(request)) ||
            (nativePlan && isNativeBatch(request))
        );
        const businessRequests = preParsedRequests.filter(
          (request) => !controlRequests.includes(request)
        );
        const execute = (
          input: string | ParsedToolRequest[],
          parent?: ParsedToolRequest,
          childSignal?: AbortSignal
        ) =>
          processCycle(
            input,
            toolConfig,
            ports.requestApproval
              ? async (request, security) => {
                  abortController.signal.throwIfAborted();
                  return ports.requestApproval!({
                    sessionId: session.id,
                    request,
                    security,
                    signal: security?.signal ?? abortController.signal,
                    agent: executionAgent,
                  });
                }
              : undefined,
            (requestId, status, dispatch, callIndex, timing) => {
              if (parent) {
                callIndex = preParsedRequests.indexOf(parent);
                if (status === "completed" || status === "error")
                  status = "executing";
              } else if (controlRequests.length && callIndex !== undefined)
                callIndex = preParsedRequests.indexOf(
                  businessRequests[callIndex]
                );
              // 简化回调：仅更新已有节点的元数据状态
              if (toolNode && session.nodes?.[toolNode.id]) {
                const node = session.nodes[toolNode.id];
                if (node.metadata?.toolCalls) {
                  const index =
                    callIndex ??
                    node.metadata.toolCalls.findIndex(
                      (t) => t.requestId === requestId
                    );
                  const tc = node.metadata.toolCalls[index];
                  if (tc) {
                    const backgroundTask = tc.resultMetadata?.backgroundTask as
                      { taskId?: string; childSessionId?: string } | undefined;
                    if (
                      tc.status === status &&
                      (!dispatch ||
                        (backgroundTask?.taskId === dispatch.taskId &&
                          backgroundTask?.childSessionId ===
                            dispatch.childSessionId))
                    )
                      return;
                    tc.status = status;
                    if (timing) Object.assign(tc, timing);
                    if (dispatch)
                      tc.resultMetadata = {
                        ...tc.resultMetadata,
                        backgroundTask: dispatch,
                      };

                    // 工具节点在审批期间展示等待，审批通过进入执行态。
                    const hasPendingApproval = node.metadata.toolCalls.some(
                      (toolCall) => toolCall.status === "awaiting_approval"
                    );
                    if (hasPendingApproval) {
                      node.status = "waiting";
                    } else {
                      node.status = "generating";
                    }

                    // 同步更新助手节点的请求状态
                    const req =
                      currentAssistantNode.metadata?.toolCallsRequested?.[
                        index
                      ];
                    if (req) req.status = status;

                    statusCheckpoints.schedule();
                  }
                }
              }
            },
            {
              id: executionAgent.id,
              knowledgeAccess: executionAgent.knowledgeAccess,
            },
            delegationDepth,
            { profileId: agentConfig.profileId, modelId: agentConfig.modelId },
            abortController.signal,
            mediaScope,
            currentAssistantNode.id,
            childSignal
          ).finally(() => statusCheckpoints.flush());
        const businessCycle = await execute(
          controlRequests.length || nativePlan
            ? businessRequests
            : responseContent
        );
        const controlResults: ToolCallCycleResult["executionResults"] = [];
        for (const request of controlRequests) {
          if (isHistoryRequest(request)) {
            controlResults.push(await readHistory(request, history));
          } else if (nativePlan && isNativeBatch(request)) {
            controlResults.push(
              await runNativeBatch(
                request,
                nativePlan,
                async (child, signal) => {
                  const childCycle = await execute([child], request, signal);
                  return childCycle.executionResults[0];
                },
                abortController.signal,
                toolConfig
              )
            );
          } else {
            controlResults.push(
              isLoadRequest(request) && nativePlan?.loadGroup
                ? loadCallResult(request, nativePlan.loadGroup, toolConfig)
                : compactionCallResult(request, preParsedRequests.length === 1)
            );
          }
        }
        if (readingHistory) ports.observeHistory?.();
        const cycleResult: ToolCallCycleResult = controlRequests.length
          ? {
              hasToolRequests: true,
              parsedRequests: preParsedRequests,
              executionResults: preParsedRequests.map((request) =>
                controlRequests.includes(request)
                  ? controlResults[controlRequests.indexOf(request)]
                  : businessCycle.executionResults[
                      businessRequests.indexOf(request)
                    ]
              ),
            }
          : businessCycle;
        const controlRequest =
          controlRequests.length === 1 &&
          isCompactionRequest(controlRequests[0]) &&
          preParsedRequests.length === 1 &&
          controlResults[0].status === "success"
            ? controlRequests[0]
            : undefined;
        let compactionSummary: ChatMessageNode | undefined;

        if (cycleResult.hasToolRequests) {
          completedToolRounds++;
          const fitToolResult = createToolTextBudget();
          const modelResults = cycleResult.executionResults.map((result) => ({
            ...result,
            result:
              fitToolResult(result.result) ||
              (result.result ? "[本批工具输出已达上限]" : ""),
          }));
          const toolResultText = nativePlan
            ? modelResults
                .map((result) => `${result.toolName}\n${result.result}`)
                .join("\n\n")
            : formatCycleResults(modelResults, requestToolConfig.protocol);

          const localMedia = cycleResult.executionResults.flatMap(
            (result) => result.localMedia ?? []
          );
          const nativeExchange: NativeToolExchange | undefined =
            nativePlan && nativeResponse && toolNode
              ? {
                  target: {
                    adapterId: nativePlan.adapterId,
                    profileId: agentConfig.profileId,
                    modelId: agentConfig.modelId,
                  },
                  display: {
                    assistant: getMessageText(currentAssistantNode),
                    reasoning: getMessageReasoning(currentAssistantNode),
                    result: toolResultText,
                  },
                  messages: nativeToolReplay(
                    nativePlan.adapterId,
                    nativeResponse,
                    nativeCalls,
                    modelResults
                  ),
                }
              : undefined;

          if (toolNode) {
            const node = toolNode as ChatMessageNode;
            logger.info(`🛠️ 更新工具节点状态（正常完成）`, {
              nodeId: node.id,
              executionResultsCount: cycleResult.executionResults.length,
              contentLength: toolResultText.length,
            });

            // 强制触发响应式更新：替换整个节点对象
            const updatedNode: ChatMessageNode = {
              ...node,
              content: textMessageParts(toolResultText),
              localMedia,
              status: "complete",
              metadata: {
                ...node.metadata,
                ...(nativeExchange
                  ? { nativeToolExchange: nativeExchange }
                  : {}),
                toolCalls: cycleResult.executionResults.map((res, idx) => ({
                  requestId: res.requestId,
                  toolName: res.toolName,
                  status: res.status,
                  durationMs: res.durationMs,
                  ...receiptFields(cycleResult.parsedRequests[idx], nativeCalls.find((call) => call.id === res.requestId)),
                  resultMetadata: {
                    ...node.metadata?.toolCalls?.[idx]?.resultMetadata,
                    ...res.metadata,
                  },
                })),
              },
            };

            // 替换 session.nodes 中的节点引用
            if (session.nodes) {
              session.nodes[node.id] = updatedNode;
            }
            toolNode = updatedNode;

            generatingNodes.delete(node.id);

            // 确保更新被持久化并触发响应式
            if (!controlRequest) await ports.persistSession(session);
          } else {
            logger.warn(`🛠️ 正常完成时工具节点为 null`);
          }

          if (currentAssistantNode.metadata?.toolCallsRequested) {
            currentAssistantNode.metadata.toolCallsRequested.forEach((req, index) => {
              const status = cycleResult.executionResults[index]?.status;
              req.status = nativePlan && (status === "denied" || status === "error")
                ? status : "completed";
            });
          }

          // Approval cancellation can settle as a denied result. Keep that audit,
          // then classify the run using its owner's cancellation signal.
          abortController.signal.throwIfAborted();
          if (controlRequest && toolNode) {
            try {
              if (!ports.compactContext)
                throw new Error("当前生成未绑定上下文整理能力。");
              compactionSummary = await ports.compactContext(
                toolNode.id,
                String(
                  controlRequest.nativeArgs?.handoff ??
                    controlRequest.args.handoff
                ),
                abortController.signal
              );
            } catch (error) {
              const failure = abortController.signal.aborted
                ? "上下文整理已取消，原始历史已保留。"
                : error instanceof Error
                  ? error.message
                  : String(error);
              const result = cycleResult.executionResults[0];
              result.status = "error";
              result.result = failure;
              toolNode.content = textMessageParts(
                nativePlan
                  ? `${result.toolName}\n${failure}`
                  : formatCycleResults([result], requestToolConfig.protocol)
              );
              toolNode.metadata!.toolCalls![0].status = "error";
              if (nativeExchange && nativeResponse) {
                nativeExchange.display.result = getMessageText(toolNode);
                nativeExchange.messages = nativeToolReplay(
                  nativePlan!.adapterId,
                  nativeResponse,
                  nativeCalls,
                  [result]
                );
              }
              abortController.signal.throwIfAborted();
              await ports.persistSession(session);
            }
          }

          // Results have been saved before consulting the generation's stop choice.
          const isSilent = ports.isSilent?.() ?? toolNode?.metadata?.isSilent;
          const isAllDenied = cycleResult.executionResults.every(
            (r) => r.status === "denied"
          );

          if (isSilent || isAllDenied) {
            stopReason = isSilent ? "silent" : "denied";
            logger.info(`🛠️ 停止工具调用循环`, { isSilent, isAllDenied });
            break;
          }

          toolConfig = await readToolConfig();
          abortController.signal.throwIfAborted();
          if (
            completedToolRounds >=
            (toolConfig.maxIterations ?? DEFAULT_TOOL_CALL_CONFIG.maxIterations)
          ) {
            currentAssistantNode = toolNode!;
            retryBudget.used = 0;
            await stopAtToolIterationLimit({
              nodeId: compactionSummary?.id ?? toolNode!.id,
            });
            break;
          }
          if (await ports.claimToolHandoff?.()) {
            stopReason = "handoff";
            break;
          }
          // Completed exchanges re-enter through session-loader so injections see
          // the same branch and protected call/result groups as saved-history replay.
          // 创建下一个助手节点
          const nextAssistantNode: ChatMessageNode = {
            id: `assistant-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
            parentId: compactionSummary?.id ?? toolNode!.id,
            childrenIds: [],
            role: "assistant",
            content: [],
            status: "waiting",
            timestamp: new Date().toISOString(),
            metadata: {
              agentId: executionAgent.id,
              ...currentAssistantNode.metadata,
              // A tool result starts a new response with its own reasoning.
              reasoningArtifacts: undefined,
              reasoningStateStatus: undefined,
              reasoningStateWarning: undefined,
              reasoningStartTime: undefined,
              reasoningEndTime: undefined,
              reasoningActive: undefined,
              reasoningActiveSince: undefined,
              reasoningDurationMs: undefined,
              firstTokenTime: undefined,
              requestStartTime: undefined,
              waitingPhase: "preparing",
              requestEndTime: undefined,
              usage: undefined,
              contentTokens: undefined,
              vcpResponse: undefined,
              toolCalls: undefined,
              toolCallsRequested: undefined,
              toolCallFormat: undefined,
              ...(params.nativeReparse && { toolReplySource: { nodeId: toolNode!.id } }),
            },
          };

          if (session.nodes)
            session.nodes[nextAssistantNode.id] = nextAssistantNode;
          session.nodes[nextAssistantNode.parentId!].childrenIds.push(
            nextAssistantNode.id
          );
          registerNode(nextAssistantNode.id);

          ports.updateActiveLeaf(session, nextAssistantNode.id);
          await ports.persistSession(session);

          currentPathToUserNode = ports.getNodePath(
            session,
            nextAssistantNode.parentId!
          );
          currentAssistantNode = nextAssistantNode;
          replySource = { nodeId: compactionSummary?.id ?? toolNode!.id };
          retryBudget.used = 0;
          retryBudget.batch = toolNode!.id;
          continue;
        }
      }
      abortController.signal.throwIfAborted();
      break;
    }

    // 4. 自动命名
    ports.generateSessionTopic(session.id);
    return {
      status: "complete",
      nodeId: currentAssistantNode.id,
      iterations: iterationCount,
      stopReason,
    };
  } catch (error) {
    if (
      abortController.signal.aborted &&
      currentAssistantNode.metadata?.toolReplyRecovery
    ) {
      currentAssistantNode.metadata.toolReplyRecovery = {
        ...currentAssistantNode.metadata.toolReplyRecovery,
        state: "failed",
        message: "已停止回复，工具结果已保存。",
      };
    }
    handleNodeError(
      session,
      currentAssistantNode.id,
      error,
      isReparse ? "重新解析执行" : "请求执行"
    );
    const toolNode = activeToolNodeId
      ? session.nodes?.[activeToolNodeId]
      : undefined;
    if (
      toolNode &&
      (toolNode.status === "waiting" || toolNode.status === "generating")
    ) {
      toolNode.status = "error";
      toolNode.metadata = {
        ...toolNode.metadata,
        error: abortController.signal.aborted
          ? "已取消"
          : error instanceof Error
            ? error.message
            : String(error),
      };
    }
    await ports.persistSession(session);
    return {
      status: abortController.signal.aborted ? "cancelled" : "error",
      nodeId: currentAssistantNode.id,
      iterations: iterationCount,
      error,
    };
  } finally {
    // 5. 清理状态
    if (historyBoundary) ports.observeHistory?.();
    for (const nodeId of trackedNodeIds) {
      abortControllers.delete(nodeId);
      generatingNodes.delete(nodeId);
    }
  }
}
