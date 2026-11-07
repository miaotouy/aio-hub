// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { createBackendRecallScope } from "./recall";
import type { ContextRecallPort } from "../../background-runtime/host/context-recall";
import type { ChannelModelServices } from "../../llm-apis/execution/modelServices";
import type { BackendServices } from "../services";
import type { BackgroundContextServices } from "../../background-runtime/context/services";
import type { LlmConfiguration } from "../../llm-apis/configuration/configurationRuntime";
import type { ChatContextPreviewCommand } from "../../shared/runtime/chat-context";
import type { ContextPreviewData } from "../../tools/llm-chat/types/context";
import type { PipelineContext } from "../../tools/llm-chat/types/pipeline";
import type { ChatMessageNode } from "../../tools/llm-chat/types/message";
import { stripLlmSecrets } from "../../utils/llm-secret/profiles";
import { createModuleLogger } from "../logging";
import { ChatContextConfiguration } from "./context-configuration";
import {
  ChatContextError,
  contextRequestId,
  validateContextPreview,
} from "./context-command";
import {
  createContextAttachments,
  contextUnavailable,
} from "./context-attachments";
import { ContextDependencyError } from "../../tools/llm-chat/core/pipeline/errors";
import { createContextProcessors } from "../../tools/llm-chat/core/pipeline/createContextProcessors";
import { executeContextPipeline } from "../../tools/llm-chat/core/pipeline/executeContextPipeline";
import { createPresetAttachmentResolver } from "../../tools/llm-chat/core/pipeline/preset-attachments";
import { createPreviewBuilder } from "../../tools/llm-chat/core/context-utils/preview-runtime";
import { resolveEffectiveImageMaxDimension } from "../../tools/llm-chat/core/pipeline/image-dimensions";
import { freezeDatetimeDisplay } from "../../tools/llm-chat/macro-engine/macros/datetime";
import { resolveChannelToolHandling } from "../../tools/llm-chat/core/tool-calling/channel-tool-handling";
import { TokenCalculatorEngine } from "../../tools/token-calculator/core/tokenCalculatorEngine";
import { CONTEXT_ANCHORS } from "../../shared/chat/anchors";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
const logger = createModuleLogger("backend/chat/context");
/** One execution owner for previews; transient input never becomes saved chat state. */
export class ChatContextRuntime {
  private active = new Map<
    string,
    { abort: AbortController; result: Promise<ContextPreviewData | null> }
  >();
  private stopping?: Promise<void>;
  private configuration: ChatContextConfiguration;
  constructor(
    root: string,
    private backend: BackendServices,
    private resources: BackgroundContextServices,
    private llm: Pick<LlmConfiguration, "load">,
    private recallHost?: ContextRecallPort,
    private models: () => ChannelModelServices | undefined = () => undefined
  ) {
    this.configuration = new ChatContextConfiguration(root);
  }
  preview(value: unknown): Promise<ContextPreviewData | null> {
    if (this.stopping)
      throw new ChatContextError(
        "RUNTIME_STOPPED",
        "后台预览服务正在退出，请稍后重试"
      );
    const command = validateContextPreview(value);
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
    const result = this.assemble(command, abort.signal)
      .catch((error) => {
        if (abort.signal.aborted) throw abort.signal.reason;
        throw error;
      })
      .finally(() => {
        clearTimeout(timer);
        this.active.delete(command.requestId);
      });
    this.active.set(command.requestId, { abort, result });
    return result;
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
    signal: AbortSignal
  ): Promise<ContextPreviewData | null> {
    const run = <T>(operation: () => T | Promise<T>) =>
      waitForOwnerOperation(operation, signal);
    const session = await run(() =>
      this.backend.sessions.get(command.sessionId)
    );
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
    const agentId =
      command.agent?.id ??
      target.metadata?.agentId ??
      session.index.displayAgentId;
    if (!agentId) return null;
    const macros = await run(() =>
      this.backend.createAgentMacroScope(
        command.agent ?? { id: agentId },
        signal
      )
    );
    let scope:
      Awaited<ReturnType<BackgroundContextServices["createScope"]>> | undefined;
    const recall = createBackendRecallScope({
      configuration: this.configuration,
      invoke: this.recallHost,
      models: this.models,
      signal,
    });
    try {
      const [{ settings, pipeline }, saved, vcp] = await Promise.all([
        this.configuration.load(signal),
        run(() => this.llm.load()),
        this.configuration.read("vcp-connector/config.json", signal),
      ]);
      const profiles = stripLlmSecrets(saved.profiles);
      const agent = macros.agent;
      const pending = command.pendingInput;
      const profileId =
        pending?.temporaryModel?.profileId ||
        target.metadata?.profileId ||
        agent.profileId;
      const modelId =
        pending?.temporaryModel?.modelId ||
        target.metadata?.modelId ||
        agent.modelId;
      const profile = profiles.find((profile) => profile.id === profileId);
      const model = profile?.models.find((model) => model.id === modelId);
      if (!profile || !model)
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
        parameters: {
          ...base,
          ...override,
          custom: {
            enabled: override.custom?.enabled ?? base.custom?.enabled ?? false,
            params: { ...base.custom?.params, ...override.custom?.params },
          },
        },
      };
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
        messages: [],
        index: session.index,
        detail: session.detail,
        agentConfig: executionAgent,
        userProfile: macros.userProfile,
        settings,
        capabilities: model.capabilities ?? {},
        isVcpTextChannel: resolveChannelToolHandling(
          profile,
          typeof vcp?.wsUrl === "string" ? vcp.wsUrl : undefined
        ).isVcpTextChannel,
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
      const worldbooks = await this.configuration.worldbooks(
        [
          ...new Set([
            ...(settings.worldbookIds ?? []),
            ...(macros.userProfile?.worldbookIds ?? []),
            ...(agent.worldbookIds ?? []),
          ]),
        ],
        signal
      );
      context.sharedData.set("loadedWorldbooks", worldbooks);
      if (pending) {
        const input = pending.text ?? "";
        const text =
          input && pending.enableMacroParsing !== false
            ? await run(() =>
                macros.processText(input, {
                  index: session.index,
                  detail: session.detail,
                  input,
                  timestamp: Date.now(),
                  modelId,
                  modelName: model.name,
                  profileId,
                  profileName: profile.name,
                })
              )
            : input;
        context.sharedData.set("pendingInput", {
          ...pending,
          text,
          originalText: text !== input ? input : undefined,
        });
      }
      scope = await this.resources.createScope({
        models: profile.models,
        signal,
        slicing: settings.requestSettings.longImageSlicing,
        statistics: command.purpose === "statistics",
        logger,
      });
      const attachments = createContextAttachments(
        scope,
        settings,
        profiles,
        logger
      );
      const tokenPorts = {
        logger,
        getContextTokenCalculator: () => scope!.tokens,
      };
      const diagnostics = {
        logger,
        errorHandler: {
          handle(error: unknown) {
            logger.error("上下文处理失败", error);
          },
        },
      };
      const processors = createContextProcessors({
        sessionLoader: { logger },
        regexProcessor: { logger },
        worldbookProcessor: { logger },
        variableProcessor: { logger },
        tokenLimiter: tokenPorts,
        messageFormatter: tokenPorts,
        injectionAssembler: {
          ...macros,
          logger,
          freezeDatetimeDisplay,
          resolvePresetAttachments: createPresetAttachmentResolver({ logger }),
        },
        recallProcessor: {
          resolvePlaceholderRetrieval: recall.resolvePlaceholderRetrieval,
        },
        asyncTaskProcessor: {
          logger,
          getTasks: () => ({
            getTask: () => contextUnavailable("旧异步工具任务状态"),
          }),
        },
        transcriptionProcessor: {
          ...diagnostics,
          ...attachments,
          getTranscriptionManager: () => attachments.transcription,
        },
        assetResolver: {
          ...diagnostics,
          ...scope,
          getAttachmentBuffer: attachments.read,
          convertPdfToImages: async () => contextUnavailable("PDF 页面转换"),
        },
      });
      let enabled = processors
        .filter((p) => p.defaultEnabled !== false)
        .map((p) => p.id);
      const savedEnabled = pipeline?.enabledProcessorIds?.filter((id) =>
        processors.some((p) => p.id === id)
      );
      if (savedEnabled?.length) enabled = savedEnabled;
      if (pipeline?.orderedProcessorIds?.length) {
        const ids = [
          ...new Set([
            ...pipeline.orderedProcessorIds,
            ...processors.map((p) => p.id),
          ]),
        ];
        processors.forEach((p) => {
          p.priority = (ids.indexOf(p.id) + 1) * 100;
        });
      }
      await executeContextPipeline(
        context,
        processors
          .filter((p) => enabled.includes(p.id))
          .sort((a, b) => a.priority - b.priority),
        {
          logger,
          async reportProcessorError(error, processor) {
            logger.error("上下文处理器执行失败", { id: processor.id, error });
          },
        }
      );
      const preview = await createPreviewBuilder({
        ...tokenPorts,
        ...attachments,
        media: new TokenCalculatorEngine(),
      }).buildPreviewDataFromContext(context);
      const maxImageDimension = resolveEffectiveImageMaxDimension(
        context.capabilities,
        executionAgent.parameters.imageCompression
      );
      const totals = await Promise.all(
        context.messages.map((message) =>
          scope!.tokens.calculateMessageTokens(
            typeof message.content === "string"
              ? message.content
              : message.content
                  .filter((part) => part.type === "text")
                  .map((part) => part.text)
                  .filter(Boolean)
                  .join("\n"),
            modelId,
            message._attachments ?? [],
            maxImageDimension === undefined ? undefined : { maxImageDimension }
          )
        )
      );
      signal.throwIfAborted();
      return {
        ...preview,
        finalMessages: context.messages.filter(
          (
            message
          ): message is typeof message & {
            role: "system" | "user" | "assistant";
          } => message.role !== "tool"
        ),
        statistics: {
          ...preview.statistics,
          isEstimated:
            preview.statistics.isEstimated ||
            context.sharedData.get("hasDeferredMedia") === true,
          totalTokenCount: totals.reduce((sum, value) => sum + value.count, 0),
          postProcessingTokenCount:
            context.sharedData.get("postProcessingTokenDelta") || 0,
          postProcessingCharCount:
            context.sharedData.get("postProcessingCharDelta") || 0,
        },
        sessionIndex: context.index,
        sessionDetail: context.detail,
        ...(pending ? { hasPendingInputPreview: true } : {}),
      };
    } finally {
      try {
        await recall.dispose();
      } finally {
        scope?.dispose();
        macros.dispose();
      }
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
