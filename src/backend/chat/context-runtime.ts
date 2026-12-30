import { canDeliverPreviews, canvasBranchOwner } from "../visual-previews";
import { budgetMessageText } from "./pipeline/processors/token-limiter";
import { inputBreakdown } from "./context-utils/input-breakdown";
import { activeSessionMentions } from "../../shared/chat/session-mentions";
import { expandMentionText, turnInputIds, turnMentions, unavailableMentions } from "./session-mentions";
import { sessionIndex } from "./document";
// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { BackendServices } from "../services";
import type { ChatPipelineRuntime } from "./pipeline-runtime";
import type {
  ChatContextPreviewCommand,
  ChatContextProgress,
} from "../../shared/runtime/chat-context";
import type { ContextPreviewData } from "../../shared/chat/context";
import type { PipelineContext } from "../../shared/chat/pipeline/types";
import type { ChatMessageNode } from "../../shared/chat/types/message";
import {
  ChatContextError,
  contextRequestId,
  validateContextPreview,
  takeChatTheme,
} from "./context-command";
import { ContextDependencyError } from "../../shared/chat/context-errors";
import { createPreviewBuilder } from "./context-utils/preview-runtime";
import { apportionToolTokens } from "./context-utils/tool-preview-counts";
import { chatMediaTokenOptions } from "./media-input";
import { preparedChatMessages } from "./execution/agent-compaction";
import { resolveChatToolPlan } from "./execution/tool-plan";
import { suppressedToolMacros } from "../../shared/chat/tool-delivery";
import { TokenCalculatorEngine } from "../../shared/tokenizers/token-calculator-engine";
import { CONTEXT_ANCHORS } from "../../shared/chat/anchors";
import {
  waitForOwnerOperation,
  waitForOwnerTask,
} from "../../utils/waitForOwnerOperation";
const processorSteps: Record<string, string> = {
  "primary:session-loader": "正在整理历史消息…",
  "async-task-processor": "正在更新异步任务状态…",
  "primary:regex-processor": "正在应用正则规则…",
  "transcription-processor": "正在读取转写和附件文本…",
  "primary:worldbook-processor": "正在匹配世界书条目…",
  "primary:injection-assembler": "正在展开预设和宏…",
  "primary:recall-processor": "正在检索记忆…",
  "primary:variable-processor": "正在解析会话变量…",
  "primary:token-limiter": "正在核对上下文长度…",
  "message-formatter": "正在格式化消息…",
  "asset-resolver": "正在解析媒体附件…",
  // Remote loading and waiting are reported by the bridge only when needed.
  "primary:vcp-context-processor": "正在整理上下文…",
};

/** One execution owner for previews; transient input never becomes saved chat state. */
export class ChatContextRuntime {
  onProgress?: (event: ChatContextProgress) => void;
  private active = new Map<
    string,
    { abort: AbortController; result: Promise<ContextPreviewData | null> }
  >();
  private stopping?: Promise<void>;
  constructor(
    private backend: BackendServices,
    private pipelines: ChatPipelineRuntime
  ) {}
  preview(
    value: unknown,
    ownerSignal?: AbortSignal
  ): Promise<ContextPreviewData | null> {
    if (this.stopping)
      throw new ChatContextError(
        "RUNTIME_STOPPED",
        "后台预览服务正在退出，请稍后重试"
      );
    const { command: input, themeVariables } = takeChatTheme(value);
    const command = validateContextPreview(input);
    if (this.active.has(command.requestId))
      throw new ChatContextError(
        "CONTEXT_PREVIEW_CONFLICT",
        "该预览仍在处理中，请等待结果或取消"
      );
    if (this.active.size >= 8)
      throw new ChatContextError(
        "CONTEXT_PREVIEW_BUSY",
        "正在处理的预览较多，请稍后重试"
      );
    const abort = new AbortController();
    const cancelOwner = () => abort.abort(ownerSignal?.reason);
    if (ownerSignal?.aborted) cancelOwner();
    else ownerSignal?.addEventListener("abort", cancelOwner, { once: true });
    const timer = setTimeout(
      () =>
        abort.abort(
          new ChatContextError(
            "CONTEXT_PREVIEW_TIMEOUT",
            "上下文预览超时，请检查附件和上下文服务后重试"
          )
        ),
      90_000
    );
    timer.unref();
    const result = this.assemble(
      command,
      abort.signal,
      !!ownerSignal,
      themeVariables
    )
      .catch((error) => {
        if (abort.signal.aborted) throw abort.signal.reason;
        throw error;
      })
      .finally(() => {
        clearTimeout(timer);
        ownerSignal?.removeEventListener("abort", cancelOwner);
        this.active.delete(command.requestId);
      });
    this.active.set(command.requestId, { abort, result });
    return ownerSignal ? result : waitForOwnerTask(result, abort.signal);
  }
  cancel(value: unknown): boolean {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).some((key) => key !== "requestId")
    )
      throw new ChatContextError("INVALID_ARGUMENTS", "请选择需要取消的预览");
    const id = contextRequestId((value as { requestId?: unknown }).requestId);
    const entry = this.active.get(id);
    if (!entry) return false;
    entry.abort.abort(
      new ChatContextError("CONTEXT_PREVIEW_CANCELED", "预览已取消")
    );
    return true;
  }
  private async assemble(
    command: ChatContextPreviewCommand,
    signal: AbortSignal,
    owned: boolean,
    themeVariables?: Record<string, string>
  ): Promise<ContextPreviewData | null> {
    const run = async <T>(operation: () => T | Promise<T>) => {
      signal.throwIfAborted();
      const result = owned
        ? await operation()
        : await waitForOwnerOperation(operation, signal);
      signal.throwIfAborted();
      return result;
    };
    const report =
      !owned && command.purpose !== "statistics" && this.onProgress
        ? (message?: string) => {
            if (message && !signal.aborted)
              this.onProgress?.({ requestId: command.requestId, message });
          }
        : undefined;
    report?.("正在读取会话…");
    const saved = await run(() => this.backend.sessions.get(command.sessionId));
    const session =
      saved ??
      (command.draft
        ? { index: sessionIndex(command.draft, 0), detail: command.draft }
        : null);
    if (!session)
      throw new ChatContextError(
        "SESSION_NOT_FOUND",
        "会话已删除或尚未保存，请重新选择会话"
      );
    if (
      command.expectedSessionRevision !== undefined &&
      session.detail.repositoryRevision !== command.expectedSessionRevision
    )
      throw new ChatContextError(
        "SESSION_VERSION_CONFLICT",
        "会话已更新，请刷新后重新预览"
      );
    const target = session.detail.nodes[command.targetNodeId];
    if (!target)
      throw new ChatContextError(
        "SESSION_NODE_NOT_FOUND",
        "预览目标已变化，请重新选择消息"
      );
    const reply = command.replyNodeId
      ? session.detail.nodes[command.replyNodeId]
      : undefined;
    if (
      command.replyNodeId &&
      (target.role !== "user" ||
        reply?.role !== "assistant" ||
        reply.parentId !== target.id)
    )
      throw new ChatContextError(
        "SESSION_NODE_NOT_FOUND",
        "所选回复已变化，请重新打开预览"
      );
    const historical = command.pendingInput || command.purpose === "statistics"
      ? undefined
      : reply?.metadata ?? target.metadata;
    const agentId =
      command.agent?.id ?? historical?.agentId ?? session.index.displayAgentId;
    if (!agentId) return null;
    // Draft analysis and automatic counts both follow the next send.
    const statistics = command.purpose === "statistics";
    // Branch exports require complete content. Only the interactive analyzer can omit bytes.
    const attachmentLimits =
      !owned && !statistics ? new Map<string, string>() : undefined;
    const pending = command.pendingInput;
    const binding = pending?.temporaryModel ?? historical;
    report?.("正在加载智能体和模型配置…");
    const scope = await this.pipelines.createScope({
      sessionId: session.detail.id,
      agent: command.agent ?? { id: agentId },
      themeVariables,
      profileId: binding?.profileId,
      statistics,
      attachmentLimits,
      signal,
    });
    try {
      const { settings, profile, macros } = scope;
      const agent = macros.agent;
      const profileId = profile.id;
      const modelId = binding?.modelId || agent.modelId;
      const model = profile.models.find((model) => model.id === modelId);
      if (!model)
        throw new ContextDependencyError(
          "预览使用的模型或渠道已变化，请在智能体或消息中重新选择模型"
        );
      const override =
        command.parameterOverrides ?? session.detail.parameterOverrides ?? {};
      const base = agent.parameters ?? {};
      const executionAgent = {
        ...agent,
        profileId,
        modelId,
        parameters: applyThinkingOverride({
          agentParameters: base,
          sessionOverrides: override,
          thinkingOverride: pending?.thinkingOverride,
          model,
          profile,
        }),
      };
      macros.setVisualPreview(
        this.backend.visualPreviews.available &&
          canDeliverPreviews(scope, modelId),
        canvasBranchOwner(session.detail, target.id)
      );
      const mentions = pending
        ? activeSessionMentions(pending.text ?? "", pending.sessionMentions)
        : statistics
          ? {}
          : turnMentions(
              session.detail,
              turnInputIds(session.detail, target.id)
            );
      const hasMentions = Object.keys(mentions).length > 0;
      const planFor = (hasMentions: boolean) =>
        resolveChatToolPlan({
          hasMentions,
          profile,
          profiles: scope.profiles,
          modelId,
          config: executionAgent.toolCallConfig,
          compression: executionAgent.parameters?.contextCompression,
          vcpWsUrl: scope.vcpWsUrl,
          registration: this.backend.vcpRuntime.distributedRegistration,
          discover: macros.getToolDefinitions,
          searchContext: macros.searchContext,
        });
      const toolPlan = planFor(hasMentions);
      // VCP auto can choose a different transport when the first local method appears.
      const mentionPlan =
        statistics &&
        !hasMentions &&
        toolPlan.isVcpTextChannel &&
        executionAgent.toolCallConfig?.formatMode === "auto"
          ? planFor(true)
          : toolPlan;
      const path: ChatMessageNode[] = [];
      for (
        let node: ChatMessageNode | undefined = target;
        node;
        node = node.parentId ? session.detail.nodes[node.parentId] : undefined
      )
        if (node.isEnabled !== false) path.unshift(node);
      const time = target.timestamp ? Date.parse(target.timestamp) : NaN;
      const context: PipelineContext = {
        signal,
        previewPurpose: command.purpose,
        reportPreparation: report,
        onProcessorStart: report
          ? ({ id, name }) => report(processorSteps[id] ?? `正在处理${name}…`)
          : undefined,
        messages: [],
        index: session.index,
        detail: session.detail,
        agentConfig: executionAgent,
        userProfile: macros.userProfile,
        settings,
        capabilities: model.capabilities ?? {},
        isVcpTextChannel: toolPlan.isVcpTextChannel,
        toolDelivery: toolPlan.delivery,
        toolMethods: toolPlan.methods,
        nativeToolTurn: toolPlan.native && {
          target: { profileId, modelId, adapterId: toolPlan.native.adapterId },
        },
        timestamp: Number.isFinite(time) ? time : Date.now(),
        logs: [],
        sharedData: new Map([
          ["userMessageContent", target.content],
          ["model", model],
          ["profile", profile],
          ["transcriptionConfig", settings.transcription],
          ["pathToUserNode", path],
          ["contextPreviewTargetNodeId", command.targetNodeId],
          ["anchorDefinitions", structuredClone(CONTEXT_ANCHORS)],
          ["isPreviewMode", true],
        ] as [string, unknown][]),
      };
      report?.("正在读取世界书…");
      const worldbooks = await scope.loadWorldbooks([
        ...new Set([
          ...(settings.worldbookIds ?? []),
          ...(macros.userProfile?.worldbookIds ?? []),
          ...(agent.worldbookIds ?? []),
        ]),
      ]);
      context.sharedData.set("loadedWorldbooks", worldbooks);
      if (pending) {
        const input = pending.text ?? "";
        if (input && pending.enableMacroParsing !== false)
          report?.("正在解析输入中的宏…");
        const text =
          input && pending.enableMacroParsing !== false
            ? await run(() =>
                expandMentionText(input, mentions, (masked) =>
                  macros.processText(masked, {
                    index: session.index,
                    detail: session.detail,
                    input: masked,
                    timestamp: Date.now(),
                    modelId,
                    modelName: model.name,
                    profileId,
                    profileName: profile.name,
                    suppressTools: suppressedToolMacros(toolPlan.delivery),
                  })
                )
              )
            : input;
        context.sharedData.set("pendingInput", {
          ...pending,
          text,
          originalText: text !== input ? input : undefined,
        });
      }
      await scope.execute(context);
      const { tokenPorts, attachments } = scope;
      const preview = await createPreviewBuilder({
        ...tokenPorts,
        ...attachments,
        media: new TokenCalculatorEngine(),
      }).buildPreviewDataFromContext(context);
      const mediaOptions = chatMediaTokenOptions(
        profile,
        modelId,
        context.capabilities,
        executionAgent.parameters.imageCompression
      );
      report?.("正在计算请求的 Token 总数…");
      const totals = await Promise.all(
        context.messages.map((message) =>
          scope!.tokens.calculateMessageTokens(
            budgetMessageText(message),
            modelId,
            message._attachments ?? [],
            mediaOptions
          )
        )
      );
      const declarations = toolPlan.native?.declarations ?? [];
      // Match the send budget: tokenize normalized declarations separately from messages.
      if (declarations.length) report?.("正在统计工具声明的 Token…");
      const declarationText = declarations.length
        ? JSON.stringify(declarations)
        : "";
      const declarationTokens = declarationText
        ? await scope.tokens.calculateMessageTokens(declarationText, modelId)
        : undefined;
      // Detailed tokenization belongs to the analyzer; input-budget previews keep
      // their single aggregate calculation. Totals use the same send-budget input.
      const methodSources = new Map(
        toolPlan.native?.methodSources?.map((item) => [item.name, item])
      );
      const toolDetails =
        !statistics && declarations.length
          ? await Promise.all(
              declarations.map(async (declaration, index) => {
                const text = JSON.stringify(declaration);
                const tokens = await scope!.tokens.calculateMessageTokens(
                  text,
                  modelId
                );
                return {
                  ...methodSources.get(declaration.function.name),
                  name: declaration.function.name,
                  // Own the following comma, or both brackets for the last entry.
                  charCount:
                    text.length + (index === declarations.length - 1 ? 2 : 1),
                  tokenCount: tokens.count,
                };
              })
            )
          : undefined;
      if (toolDetails && declarationTokens) {
        const allocated = apportionToolTokens(
          toolDetails.map((item) => item.tokenCount),
          declarationTokens.count
        );
        toolDetails.forEach((item, index) => {
          item.tokenCount = allocated[index];
        });
      }
      signal.throwIfAborted();
      report?.("正在生成分析结果…");
      return {
        ...preview,
        ...(attachmentLimits?.size && {
          attachmentWarnings: [...attachmentLimits.values()],
        }),
        processorIds: scope.processorIds,
        ...(!statistics && {
          toolDelivery: toolPlan.delivery,
          nativeToolDetails: toolDetails,
          ...((toolPlan.native || toolPlan.delivery.hostedVcpCalls) && {
            nativeToolDeclarations: toolPlan.native?.declarations,
            nativeRequestMessages: preparedChatMessages(context),
          }),
        }),
        // 结构化预览保留全部角色；分支导出和输入框沿用原来的消息范围。
        finalMessages: owned || statistics
          ? preview.finalMessages.filter((message) => message.role !== "tool")
          : preview.finalMessages,
        statistics: {
          ...preview.statistics,
          ...(statistics && !["local_text","local_native","vcp_mixed"].includes(mentionPlan.delivery.transport) &&
            {sessionMentionUnavailable:mentionPlan.delivery.conflict ?? unavailableMentions}),
          isEstimated:
            preview.statistics.isEstimated ||
            !!attachmentLimits?.size ||
            context.sharedData.get("hasDeferredMedia") === true ||
            context.sharedData.get("hasDeferredVcpMemory") === true ||
            declarations.length > 0,
          inputBreakdown: inputBreakdown(
            context,
            totals,
            declarationTokens?.count ?? 0
          ),
          totalTokenCount:
            totals.reduce((sum, value) => sum + value.count, 0) +
            (declarationTokens?.count ?? 0),
          totalCharCount:
            preview.statistics.totalCharCount + declarationText.length,
          nativeToolTokenCount: declarationTokens?.count,
          nativeToolCharCount: declarationText.length || undefined,
          nativeToolTokenIsEstimated: declarations.length > 0 || undefined,
          tokenizerName:
            preview.statistics.tokenizerName ??
            declarationTokens?.tokenizerName,
          postProcessingTokenCount:
            context.sharedData.get("postProcessingTokenDelta") || 0,
          postProcessingCharCount:
            context.sharedData.get("postProcessingCharDelta") || 0,
        },
        // Only the explicit analyzer needs a full tree for macro inspection.
        sessionIndex: statistics ? undefined : context.index,
        sessionDetail: statistics ? undefined : context.detail,
        ...(pending ? { hasPendingInputPreview: true } : {}),
      };
    } finally {
      await scope.dispose();
    }
  }

  shutdown(): Promise<void> {
    return (this.stopping ??= (async () => {
      for (const entry of this.active.values())
        entry.abort.abort(
          new ChatContextError("CONTEXT_PREVIEW_CANCELED", "预览已取消")
        );
      await Promise.allSettled(
        [...this.active.values()].map((entry) => entry.result)
      );
    })());
  }
}
import { applyThinkingOverride } from "../../shared/chat/parameter-config";
