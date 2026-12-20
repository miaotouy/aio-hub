// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_MAX_OUTPUT_TOKENS } from "@aiohub/llm-core";
import type { ChatGenerationSessionScope } from "./generation-session-runtime";
import type { ChatPipelineScope } from "./pipeline-runtime";
import type { PipelineContext } from "../../shared/chat/pipeline/types";
import type { LlmRequestOptions, LlmResponse } from "../../llm-apis/types";
import { getMessageText } from "../../shared/chat/content";
import { describeNativeHistory, matchesNativeExchange } from "../../shared/chat/native-tool-history";
import { recentUserIntent } from "../../shared/chat/user-intent";
import {
  compressionCoveredIds,
  effectiveChatHistory,
} from "../../shared/chat/effective-history";
import { ContextDependencyError } from "../../shared/chat/context-errors";
import { executionNodes } from "./execution-nodes";
import { insertCompressionCheckpoint } from "./execution/compression-checkpoint";
import { nativeReplayTokenText } from "./execution/native-tools";
import {
  ContextCompacted,
  CompactionUserHandoff,
  type ChatInputUsage,
} from "./execution/agent-compaction";
import type { SingleNodeExecuteParams } from "./execution/types";
import type { ChatSessionDetail } from "../../shared/chat/session";
import { groupCompressionMessages } from "../../shared/chat/context-compression-counting";
import { prepareTokenInput } from "./context-utils/token-input-runtime";
import { fromLocalMedia } from "../../shared/chat/pipeline-attachment";
import { chatMediaTokenOptions } from "./media-input";
import {
  buildCompressionSummaryRequest,
  completeSummary,
  SummaryBindingError,
} from "./execution/compression-summary";
import { compressionSourceVersion } from "./execution/summary-material";
import type { ChatMessageNode } from "../../shared/chat/types/message";
import { awaitWithSignal } from "../../shared/async/await-with-signal";
import { createModuleLogger } from "../logging";
import type { ChatCompressionSnapshot } from "../../shared/runtime/chat-compression";
import { resolveCompressionTokenThreshold } from "../../shared/chat/context-compression-threshold";

/** One compaction cycle belongs to one accepted generation, including cancellation and saves. */
export function createAgentCompactionRuntime({
  owner,
  pipeline,
  sendSummary,
  claimUserHandoff,
  persist,
  runCompression,
  registerBackground,
  withCommit,
}: {
  registerBackground?(
    count: number,
    ids: ReadonlySet<string>,
    cancel: () => void
  ): {
    update(patch: Partial<ChatCompressionSnapshot>): unknown;
    release(): void;
  };
  withCommit?<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T>;
  owner: ChatGenerationSessionScope;
  pipeline: ChatPipelineScope;
  sendSummary(request: LlmRequestOptions): Promise<LlmResponse>;
  claimUserHandoff(): Promise<boolean>;
  persist: ChatGenerationSessionScope["persistSession"];
  runCompression<T>(
    count: number,
    operation: (signal: AbortSignal) => Promise<T>
  ): Promise<T>;
}) {
  const logger = createModuleLogger("backend/chat/async-compaction");
  type Candidate = {
    through: string;
    selected: ChatMessageNode[];
    versions: string[];
    controller: AbortController;
    promise: Promise<void>;
    inputTokens: number;
    summary?: string;
    view?: ReturnType<NonNullable<typeof registerBackground>>;
  };
  let candidate: Candidate | undefined;
  let bindingFailure: SummaryBindingError | undefined;
  let lastAttempt = "";
  let retryAtTokens = 0;
  let managed = false;
  let lastTailId: string | undefined;
  const cancelCandidate = () => {
    const pending = candidate;
    if (!pending) return;
    candidate = undefined;
    pending.controller.abort();
    pending.view?.update({
      status: "cancelled",
      result: { success: false, failureReason: "cancelled" },
    });
    pending.view?.release();
  };
  const config = pipeline.agent.parameters?.contextCompression;
  const modelId = owner.snapshot.binding.modelId;
  const countTokens = async (text: string) =>
    (
      await pipeline.tokenPorts
        .getContextTokenCalculator()
        .calculateTokens(text, modelId)
    ).count;

  const commit = async (
    throughNodeId: string,
    summary: string,
    signal: AbortSignal,
    captured?: Candidate,
    tailId?: string
  ) => {
    signal.throwIfAborted();
    if (!config?.enabled || !summary.trim())
      throw new Error("请提供完整的上下文交接正文。");
    const path = executionNodes.getNodePath(owner.session, throughNodeId);
    const boundary = path[path.length - 1];
    if (
      !boundary ||
      boundary.id !== throughNodeId ||
      boundary.status !== "complete"
    )
      throw new Error("请等待本批工具完成后整理上下文。");
    const selected =
      captured?.selected ??
      effectiveChatHistory(path).filter((node) => !!node.parentId);
    const matches = () =>
      !captured ||
      selected.every(
        (node, i) =>
          compressionSourceVersion(owner.session.nodes[node.id]) ===
          captured.versions[i]
      );
    if (!matches()) return null;
    if (!selected.length) throw new Error("当前没有可整理的历史。");
    const task = recentUserIntent(path);
    const content = [
      summary.trim(),
      task ? "\n当前用户要求原文：\n" + JSON.stringify(task) : "",
    ].join("\n");
    const model = pipeline.profile.models.find((entry) => entry.id === modelId);
    const mediaOptions = chatMediaTokenOptions(
      pipeline.profile,
      modelId,
      model?.capabilities,
      pipeline.agent.parameters?.imageCompression
    );
    const [tokens, originalCounts] = await Promise.all([
      countTokens(content),
      Promise.all(
        selected.map(async (node, index) => {
          const previous = selected[index - 1];
          const next = selected[index + 1];
          const exchange = node.metadata?.nativeToolExchange;
          const replay = exchange && previous?.id === node.parentId &&
            matchesNativeExchange(previous, node);
          const requestInReplay = next?.parentId === node.id &&
            next.metadata?.nativeToolExchange && matchesNativeExchange(node, next);
          const prepared = await prepareTokenInput(
            {
              text: replay
                ? nativeReplayTokenText(exchange.messages)
                : [
                    getMessageText(node),
                    requestInReplay ? "" : describeNativeHistory(node, owner.session.nodes, next),
                  ].filter(Boolean).join("\n\n"),
              assets: node.attachments ?? [],
              virtualAttachments: node.virtualAttachments,
              modelId,
              profileId: owner.snapshot.binding.profileId,
              hasVision: model?.capabilities?.vision === true,
            },
            pipeline.attachments
          );
          const local = await pipeline.attachments.resolveAttachmentsBatch(
            (node.localMedia ?? []).map(fromLocalMedia),
            modelId,
            owner.snapshot.binding.profileId,
            { silent: true }
          );
          for (const item of local) {
            if (item.type === "text" && item.content)
              prepared.combinedText += item.content;
            else prepared.mediaAttachments.push(item.asset);
          }
          return pipeline.tokens.calculateMessageTokens(
            prepared.combinedText,
            modelId,
            prepared.mediaAttachments,
            mediaOptions
          );
        })
      ),
    ]);
    const before = originalCounts.reduce((sum, item) => sum + item.count, 0);
    signal.throwIfAborted();
    if (captured && tokens >= before) {
      retryAtTokens = captured.inputTokens + (tokens - before) + 1;
      return null;
    }
    if (captured && !matches()) return null;
    if (tokens >= before)
      throw new Error("交接仍然过长，请精简已完成工作的细节后重新整理上下文。");
    const draft = JSON.parse(
      JSON.stringify(owner.session)
    ) as ChatSessionDetail;
    const currentTail = tailId ?? lastTailId;
    const branchPath = currentTail
      ? executionNodes.getNodePath(owner.session, currentTail)
      : [];
    const cutIndex = branchPath.findIndex((node) => node.id === throughNodeId);
    if (captured && cutIndex < 0) return null;
    const successorId =
      cutIndex >= 0
        ? branchPath[cutIndex + 1]?.id
        : owner.session.nodes[throughNodeId].childrenIds.find(
            (id) => id === currentTail
          );
    const node = executionNodes.createNode({
      role: config.summaryRole ?? "system",
      content,
      parentId: throughNodeId,
      status: "complete",
      metadata: {
        isCompressionNode: true,
        ...(currentTail ? { compressionBranch: { successorId } } : {}),
        compressedNodeIds: compressionCoveredIds(selected),
        compressionTimestamp: Date.now(),
        originalTokenCount: before,
        originalMessageCount: selected.reduce(
          (sum, item) => sum + (item.metadata?.originalMessageCount ?? 1),
          0
        ),
        tokenCount: tokens,
        contentTokens: tokens,
      },
    });
    insertCompressionCheckpoint(draft, node);
    signal.throwIfAborted();
    await persist(draft);
    // Publish only after the owner's atomic checkpoint accepted the new tree.
    for (const [id, incoming] of Object.entries(draft.nodes)) {
      const current = owner.session.nodes[id];
      if (current) {
        for (const key of Object.keys(current))
          if (!(key in incoming))
            delete (current as unknown as Record<string, unknown>)[key];
        Object.assign(current, incoming);
      } else owner.session.nodes[id] = incoming;
    }
    owner.session.activeLeafId = draft.activeLeafId;
    lastAttempt = "";
    retryAtTokens = 0;
    return owner.session.nodes[node.id];
  };

  const adoptReady = async (tailId: string, signal: AbortSignal) => {
    lastTailId = tailId;
    const ready = candidate;
    if (!ready?.summary || ready.controller.signal.aborted) return null;
    // Clear before entering the write lock, so no late completion can publish twice.
    candidate = undefined;
    const adopt = async (commitSignal: AbortSignal) => {
      const combined = AbortSignal.any([
        signal,
        commitSignal,
        ready.controller.signal,
      ]);
      ready.view?.update({ phase: "committing" });
      try {
        const node = await commit(
          ready.through,
          ready.summary!,
          combined,
          ready,
          tailId
        );
        ready.view?.update({
          status: "completed",
          sessionRevision: owner.snapshot.sessionRevision,
          result: node
            ? { success: true, messageCount: ready.selected.length }
            : { success: false, failureReason: "not-needed" },
        });
        return node?.id ?? null;
      } catch (error) {
        if (signal.aborted) throw error;
        const changed =
          (error as { code?: string })?.code === "COMPRESSION_SOURCE_CHANGED";
        ready.view?.update({
          status: changed
            ? "completed"
            : combined.aborted
              ? "cancelled"
              : "failed",
          result: {
            success: false,
            failureReason: changed
              ? "not-needed"
              : combined.aborted
                ? "cancelled"
                : "request-failed",
          },
        });
        logger.warn("异步摘要已跳过", error);
        return null;
      }
    };
    try {
      return await (withCommit ? withCommit(adopt) : adopt(signal));
    } catch (error) {
      ready.view?.update({
        status:
          signal.aborted || ready.controller.signal.aborted
            ? "cancelled"
            : "failed",
        result: {
          success: false,
          failureReason:
            signal.aborted || ready.controller.signal.aborted
              ? "cancelled"
              : "request-failed",
        },
      });
      if (signal.aborted) throw error;
      logger.warn("异步摘要提交已跳过", error);
      return null;
    } finally {
      ready.view?.release();
    }
  };

  const selectedHistory = (params: SingleNodeExecuteParams) => {
    const parentId = params.assistantNode?.parentId;
    const path = parentId
      ? executionNodes.getNodePath(owner.session, parentId)
      : params.currentPathToUserNode;
    let end = path.length;
    while (end > 0) {
      const node = path[end - 1];
      if (
        node.status === "complete" &&
        !(
          node.role === "assistant" && node.metadata?.toolCallsRequested?.length
        )
      )
        break;
      end--;
    }
    return effectiveChatHistory(path.slice(0, end)).filter(
      (node) => !!node.parentId
    );
  };

  const summaryRequest = (
    params: SingleNodeExecuteParams,
    context: PipelineContext,
    selected: ChatMessageNode[],
    signal: AbortSignal
  ) =>
    buildCompressionSummaryRequest({
      pipeline,
      config: config!,
      selected,
      binding: owner.snapshot.binding,
      currentBinding: owner.snapshot.binding,
      index: context.index,
      detail: structuredClone(owner.session),
      parameters: pipeline.agent.parameters,
      signal,
      previousSummary: selected.find((node) => node.metadata?.isCompressionNode)
        ? getMessageText(
            selected.find((node) => node.metadata?.isCompressionNode)!
          )
        : undefined,
      snapshot: {
        messages: structuredClone(context.messages),
        nativeTools: params.nativeTools && structuredClone(params.nativeTools),
        isVcpTextChannel: params.splitVcpResponses,
      },
    });

  const startCandidate = (
    params: SingleNodeExecuteParams,
    context: PipelineContext,
    inputTokens: number
  ) => {
    if (candidate || bindingFailure) return;
    const selected = structuredClone(selectedHistory(params));
    const through = selected[selected.length - 1]?.id;
    if (!through) return;
    const versions = selected.map(compressionSourceVersion);
    const signature = JSON.stringify(versions);
    if (lastAttempt === signature) return;
    lastAttempt = signature;
    managed = true;
    const controller = new AbortController();
    const combined = AbortSignal.any([
      params.abortController.signal,
      controller.signal,
    ]);
    const pending: Candidate = {
      through,
      selected,
      versions,
      controller,
      promise: Promise.resolve(),
      inputTokens,
    };
    candidate = pending;
    pending.view = registerBackground?.(
      selected.length,
      new Set(selected.map((node) => node.id)),
      () => {
        pending.controller.abort();
        if (candidate === pending) cancelCandidate();
      }
    );
    // Capture now; all later preparation works on isolated input.
    const request = summaryRequest(params, context, selected, combined);
    pending.promise = (async () => {
      try {
        const response = await awaitWithSignal(
          sendSummary(await request),
          combined
        );
        combined.throwIfAborted();
        if (candidate !== pending) return;
        pending.summary = completeSummary(response);
        pending.view?.update({ phase: "ready" });
      } catch (error) {
        if (candidate === pending) {
          candidate = undefined;
          if (!combined.aborted && error instanceof SummaryBindingError)
            bindingFailure = error;
        }
        pending.view?.update({
          status: combined.aborted ? "cancelled" : "failed",
          result: {
            success: false,
            failureReason: combined.aborted ? "cancelled" : "request-failed",
          },
          error: combined.aborted
            ? undefined
            : error instanceof Error
              ? error.message
              : String(error),
        });
        pending.view?.release();
        if (!combined.aborted) logger.warn("后台上下文整理未完成", error);
      }
    })();
  };

  const beforeLimit =
    (params: SingleNodeExecuteParams) =>
    async (context: PipelineContext, usage: ChatInputUsage) => {
      lastTailId = params.assistantNode?.id ?? lastTailId;
      const model = pipeline.profile.models.find(
        (entry) => entry.id === modelId
      );
      const output = Math.max(
        1,
        pipeline.agent.parameters?.maxCompletionTokens ??
          pipeline.agent.parameters?.maxTokens ??
          config?.summaryMaxTokens ??
          DEFAULT_MAX_OUTPUT_TOKENS
      );
      const limit = Math.min(
        usage.limit,
        // Without a known total context window, usage.limit is an input-only budget.
        model?.tokenLimits?.contextLength
          ? Math.max(1, model.tokenLimits.contextLength - output)
          : usage.limit
      );
      const threshold = resolveCompressionTokenThreshold(config, usage.limit);
      const hard = Math.min(
        threshold,
        config?.tokenThresholdMode === "percentage"
          ? limit
          : Math.floor(limit * 0.85)
      );
      context.sharedData.set("compactionBudget", {
        limit,
        tokens: usage.tokens,
        threshold: hard,
      });
      if (!config?.enabled || config.autoTrigger === false) return;
      const count = groupCompressionMessages(
        effectiveChatHistory(params.currentPathToUserNode).filter(
          (node) => !!node.parentId && !node.metadata?.isCompressionNode
        ),
        config.countUnit ?? "message"
      ).length;
      const countTriggered =
        (config.triggerMode === "count" || config.triggerMode === "both") &&
        count > (config.countThreshold ?? 50) &&
        count >= (config.minHistoryCount ?? 15);
      if (usage.tokens < limit && !params.forceCompaction) {
        // Mixed native turns are owned locally. Hosted VCP receipts can omit server evidence,
        // so those paths retain the complete-batch interruption and summary flow.
        const localTurn =
          !params.splitVcpResponses ||
          (params.nativeTools &&
            !params.currentPathToUserNode.some(
              (node) =>
                node.metadata?.hostedVcpBatches?.length ||
                node.metadata?.vcpResponse
            ));
        if (
          localTurn &&
          (usage.tokens >= hard ||
            (countTriggered && usage.tokens >= retryAtTokens))
        )
          startCandidate(params, context, usage.tokens);
        if (localTurn || usage.tokens < hard) return;
      }
      if (await claimUserHandoff()) throw new CompactionUserHandoff();
      params.abortController.signal.throwIfAborted();
      const pending = candidate;
      if (pending) {
        const latestBoundary = selectedHistory(params).slice(-1)[0]?.id;
        await awaitWithSignal(pending.promise, params.abortController.signal);
        const adoptedId = await adoptReady(
          lastTailId ?? pending.through,
          params.abortController.signal
        );
        if (adoptedId)
          throw new ContextCompacted(
            adoptedId,
            latestBoundary === pending.through
          );
      }
      if (bindingFailure) throw bindingFailure;
      if (params.automaticCompactionAttempted)
        throw new ContextDependencyError(
          "整理后上下文仍接近容量上限，请进一步压缩历史或缩小输入后继续。"
        );
      const selected = selectedHistory(params);
      const boundary = selected[selected.length - 1];
      if (!boundary) return;
      const summary = await runCompression(
        selected.length,
        async (compressionSignal) => {
          const requestSignal = AbortSignal.any([
            params.abortController.signal,
            compressionSignal,
          ]);
          const request = await summaryRequest(
            params,
            context,
            selected,
            requestSignal
          );
          const response = await awaitWithSignal(
            sendSummary(request),
            requestSignal
          );
          requestSignal.throwIfAborted();
          return commit(
            boundary.id,
            completeSummary(response),
            requestSignal,
            undefined,
            lastTailId
          );
        }
      );
      if (summary) {
        managed = true;
        throw new ContextCompacted(summary.id);
      }
    };

  return {
    commit: (throughNodeId: string, summary: string, signal: AbortSignal) => {
      cancelCandidate();
      return runCompression(
        executionNodes.getNodePath(owner.session, throughNodeId).length,
        async (compressionSignal) => {
          const node = await commit(
            throughNodeId,
            summary,
            AbortSignal.any([signal, compressionSignal])
          );
          if (!node)
            throw new Error("摘要覆盖的历史已变化，请重新整理上下文。");
          return node;
        }
      );
    },
    beforeLimit,
    adoptReady,
    hasManagedCycle: () => managed,
    cancel: cancelCandidate,
    finish: async (tailId: string, signal: AbortSignal) => {
      if (candidate?.summary) await adoptReady(tailId, signal);
      cancelCandidate();
    },
  };
}
