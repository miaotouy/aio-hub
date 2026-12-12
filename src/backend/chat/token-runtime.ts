// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getToolWorkDirectory } from "../../background-runtime/host/tool-work-directory";
import { takeChatTheme } from "./context-command";
import type { BackendServices } from "../services";
import type { BackgroundContextServices } from "../../background-runtime/context/services";
import type { LlmConfiguration } from "../../llm-apis/configuration/configurationRuntime";
import type {
  ChatInputTokensCommand,
  ChatTokenEstimate,
} from "../../shared/runtime/chat-tokens";
import { stripLlmSecrets } from "../../utils/llm-secret/profiles";
import { resolveEffectiveImageMaxDimension } from "../../shared/chat/image-dimensions";
import { ChatContextConfiguration } from "./context-configuration";
import { createContextAttachments } from "./context-attachments";
import { createBackendMacroScope } from "./macros";
import { prepareTokenInput } from "./context-utils/token-input-runtime";
import { updateSessionTokenMetadata } from "./token-metadata";
import { validateTokenMetadata, validateInputTokens } from "./token-command";
import { ChatContextError, contextRequestId } from "./context-command";
import { ContextDependencyError } from "../../shared/chat/context-errors";
import { createModuleLogger } from "../logging";
import { AsyncOperationOwner } from "../../utils/asyncOperationOwner";
import { waitForOwnerOperation } from "../../utils/waitForOwnerOperation";
const logger = createModuleLogger("backend/chat/tokens");
/** Measurements own snapshots/cancellation; explicit metadata commands persist accepted counts. */
export class ChatTokenRuntime {
  private configuration: ChatContextConfiguration;
  private active = new Map<
    string,
    { abort: AbortController; result: Promise<unknown> }
  >();
  private stopping?: Promise<void>;
  constructor(
    private root: string,
    private backend: BackendServices,
    private resources: BackgroundContextServices,
    private llm: Pick<LlmConfiguration, "load">,
    private listKnowledgeLibraries?: import("../../background-runtime/host/capabilities").BackgroundContextHostCapabilities["listKnowledgeLibraries"]
  ) {
    this.configuration = new ChatContextConfiguration(root);
  }
  measureInput(value: unknown): Promise<ChatTokenEstimate> {
    const { command: input, themeVariables } = takeChatTheme(value);
    const command = validateInputTokens(input);
    return this.start(command.requestId, (signal) =>
      this.measure({ ...command, themeVariables }, signal)
    );
  }
  updateMetadata(value: unknown) {
    const command = validateTokenMetadata(value);
    return this.start(command.requestId, (signal) =>
      updateSessionTokenMetadata(
        command,
        this.backend,
        this.resources,
        this.llm,
        this.configuration,
        signal
      )
    );
  }
  private start<T>(
    requestId: string,
    operation: (signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    if (this.stopping)
      throw new ChatContextError("RUNTIME_STOPPED", "Token 统计服务正在退出");
    if (this.active.has(requestId))
      throw new ChatContextError(
        "TOKEN_MEASUREMENT_CONFLICT",
        "该统计请求仍在处理中"
      );
    if (this.active.size >= 8)
      throw new ChatContextError(
        "TOKEN_MEASUREMENT_BUSY",
        "正在统计的请求较多，请稍后重试"
      );
    const abort = new AbortController();
    const timer = setTimeout(
      () =>
        abort.abort(
          new ChatContextError(
            "TOKEN_MEASUREMENT_TIMEOUT",
            "Token 统计超时，请检查附件后重试"
          )
        ),
      90000
    );
    timer.unref();
    const result = operation(abort.signal)
      .catch((error) => {
        if (abort.signal.aborted) throw abort.signal.reason;
        throw error;
      })
      .finally(() => {
        clearTimeout(timer);
        this.active.delete(requestId);
      });
    this.active.set(requestId, { abort, result });
    return waitForOwnerOperation(() => result, abort.signal);
  }
  cancel(value: unknown) {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).some((key) => key !== "requestId")
    )
      throw new ChatContextError(
        "INVALID_ARGUMENTS",
        "请选择需要取消的统计请求"
      );
    const id = contextRequestId((value as { requestId?: unknown }).requestId),
      active = this.active.get(id);
    if (!active) return false;
    active.abort.abort(
      new ChatContextError("TOKEN_MEASUREMENT_CANCELLED", "Token 统计已取消")
    );
    return true;
  }
  private async measure(
    command: ChatInputTokensCommand & {
      themeVariables?: Record<string, string>;
    },
    signal: AbortSignal
  ): Promise<ChatTokenEstimate> {
    const work = new AsyncOperationOwner(signal);
    try {
      return await this.measureOwned(command, work);
    } finally {
      await work.dispose();
    }
  }
  private async measureOwned(
    command: ChatInputTokensCommand & {
      themeVariables?: Record<string, string>;
    },
    work: AsyncOperationOwner
  ): Promise<ChatTokenEstimate> {
    const signal = work.signal;
    const run = <T>(operation: () => T | Promise<T>) => work.observe(operation);
    const session = command.sessionId
      ? await run(() => this.backend.sessions.get(command.sessionId!))
      : null;
    if (command.sessionId && !session)
      throw new ChatContextError(
        "SESSION_NOT_FOUND",
        "会话已删除，请重新选择会话"
      );
    const agent =
      command.agent ??
      (session?.index.displayAgentId
        ? { id: session.index.displayAgentId }
        : undefined);
    const agentMacros = agent
      ? await this.backend.createAgentMacroScope(
          agent,
          signal,
          command.themeVariables
        )
      : undefined;
    const macros =
      agentMacros ??
      createBackendMacroScope({
        workspacePath: (id) => getToolWorkDirectory(this.root, id),
        themeVariables: command.themeVariables,
        userProfile: await run(() => this.backend.userProfiles.resolve()),
        listKnowledgeLibraries: this.listKnowledgeLibraries,
        signal,
        logger,
        errorHandler: {
          handle(error) {
            logger.warn("统计输入宏展开失败", error);
          },
        },
      });
    let scope:
      Awaited<ReturnType<BackgroundContextServices["createScope"]>> | undefined;
    try {
      const reads = [
        this.configuration.load(signal),
        run(() => this.llm.load()),
      ] as const;
      const [{ settings }, saved] = await Promise.all(reads).catch(
        async (error) => {
          await Promise.allSettled(reads);
          throw error;
        }
      );
      const profiles = stripLlmSecrets(saved.profiles);
      const savedAgent = agentMacros?.agent;
      const modelId = command.modelId || savedAgent?.modelId;
      const profileId = command.profileId || savedAgent?.profileId;
      const profile = profileId
        ? profiles.find((profile) => profile.id === profileId)
        : profiles.find((profile) =>
            profile.models.some((model) => model.id === modelId)
          );
      const model = profile?.models.find((model) => model.id === modelId);
      if (!profile || !model)
        throw new ContextDependencyError(
          "统计使用的模型或渠道已变化，请重新选择模型"
        );
      scope = await this.resources.createScope({
        models: profile.models,
        signal,
        slicing: settings.requestSettings.longImageSlicing,
        statistics: true,
        logger,
      });
      signal.throwIfAborted();
      const attachments = createContextAttachments(
        scope,
        settings,
        profiles,
        logger
      );
      const assets = await Promise.all(
        (command.assetIds ?? []).map(async (id) => {
          const asset = await run(() => attachments.getAssetById(id));
          if (!asset)
            throw new ContextDependencyError(
              "附件已删除或尚未导入，请检查附件后重试"
            );
          return asset;
        })
      );
      let text = command.text;
      if (command.enableMacroParsing !== false && text.includes("{{"))
        text = await run(() =>
          macros.processText(text, {
            index: session?.index,
            detail: session?.detail,
            input: text,
            modelId: model.id,
            modelName: model.name,
            profileId: profile.id,
            profileName: profile.name,
          })
        );
      const prepared = await run(() =>
        prepareTokenInput(
          {
            text,
            assets,
            modelId: model.id,
            profileId: profile.id,
            hasVision: model.capabilities?.vision === true,
            virtualAttachments: command.virtualAttachments,
          },
          attachments
        )
      );
      const maxImageDimension = resolveEffectiveImageMaxDimension(
        model.capabilities,
        savedAgent?.parameters?.imageCompression
      );
      const result = await run(() =>
        scope!.tokens.calculateMessageTokens(
          prepared.combinedText,
          model.id,
          prepared.mediaAttachments,
          maxImageDimension === undefined ? undefined : { maxImageDimension }
        )
      );
      return {
        count: result.count,
        isEstimated: result.isEstimated ?? false,
      };
    } finally {
      await Promise.allSettled([scope?.dispose(), macros.dispose()]);
    }
  }

  shutdown() {
    if (this.stopping) return this.stopping;
    for (const active of this.active.values())
      active.abort.abort(
        new ChatContextError("RUNTIME_STOPPED", "Token 统计服务已退出")
      );
    return (this.stopping = Promise.allSettled(
      [...this.active.values()].map((active) => active.result)
    ).then(() => {}));
  }
}
