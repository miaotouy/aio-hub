import {
  executeChannelRequest,
  resolveChannelReplayTarget,
  resolveModelExecution,
  type ChannelExecution,
  type ChannelCandidateResolution,
  type LlmOperation,
} from "@aiohub/llm-core";
import {
  observeModelAttempt,
  snapshotTarget,
  type CallObservation,
  type AttemptTiming,
} from "./callObservation";
import { validateVirtualChatTools } from "../../utils/llm-virtual-profile";
import { resolveChannelToolHandling } from "../../shared/chat/channel-tool-handling";
import type { LlmProfile } from "../../types/llm-profiles";
import type {
  LlmRequestOptions,
  MediaGenerationOptions,
  LlmResponse,
} from "../types";

export function getRequestOperation(
  options: LlmRequestOptions | MediaGenerationOptions,
  profile?: LlmProfile
): LlmOperation {
  const model = profile?.models.find((m) => m.id === options.modelId);
  if (options.musicAction !== undefined) return "music";
  if (options.decisionInput !== undefined) return "decision";
  if (options.transcriptionInput !== undefined) return "transcription";
  if (options.embeddingInput !== undefined) return "embedding";
  if (options.rerankQuery !== undefined) return "rerank";
  if (options.textResult || options.jsonResult) return "chat";
  const media = (options as MediaGenerationOptions).mediaOperation;
  if (media)
    return media === "image" &&
      profile?.type !== "virtual" &&
      model?.capabilities?.preferChat
      ? "chat"
      : media;
  if (profile?.type === "virtual" && model?.virtualBindings?.chat)
    return "chat";
  if (
    (options as LlmRequestOptions & { _forceChatMode?: boolean })
      ._forceChatMode ||
    model?.capabilities?.preferChat
  )
    return "chat";
  const c = model?.capabilities;
  return c?.videoGeneration
    ? "video"
    : c?.imageGeneration
      ? "image"
      : c?.musicGeneration
        ? "music"
        : c?.audioGeneration
          ? "audio"
          : "chat";
}

export function getRequestCapabilities(
  options: LlmRequestOptions | MediaGenerationOptions
): string[] {
  const required = new Set<string>();
  if (options.tools?.length) required.add("toolUse");
  if (
    typeof options.responseFormat === "object" &&
    options.responseFormat.type !== "text"
  )
    required.add("jsonOutput");
  if (options.thinkingEnabled) required.add("thinking");
  if (options.webSearchEnabled) required.add("webSearch");
  for (const message of options.messages ?? []) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part.type === "image") required.add("vision");
      if (part.type === "audio") required.add("audio");
      if (part.type === "video") required.add("video");
      if (part.type === "document") required.add("document");
    }
  }
  return [...required];
}

export async function sendChannelRequest(
  options: LlmRequestOptions | MediaGenerationOptions,
  getProfiles: () => LlmProfile[],
  sendPhysical: (
    options: LlmRequestOptions | MediaGenerationOptions,
    timing?: AttemptTiming
  ) => Promise<LlmResponse>,
  getVcpWsUrl: () => string,
  resolveCandidates?: (input: {
    profile: LlmProfile;
    modelId: string;
    operation: LlmOperation;
    profiles: readonly LlmProfile[];
    requiredCapabilities?: readonly string[];
    allowDisabledProfile?: boolean;
  }) => Promise<ChannelCandidateResolution>,
  onExecution?: (execution: ChannelExecution) => void,
  observation?: CallObservation
): Promise<LlmResponse> {
  const profile = getProfiles().find((p) => p.id === options.profileId);
  if (!profile || profile.type !== "virtual") {
    if (!profile) return sendPhysical(options);
    const run = () =>
      observation &&
      (profile.enabled || options.allowDisabledProfile) &&
      profile.models.some(({ id }) => id === options.modelId)
        ? observeModelAttempt(
            observation,
            snapshotTarget(
              profile.id,
              options.modelId,
              profile,
              getRequestOperation(options, profile)
            ),
            options,
            sendPhysical
          )
        : sendPhysical(options);
    if (!onExecution) return run();
    const operation = getRequestOperation(options, profile);
    const model = profile.models.find(
      (item) => item.id === options.modelId
    ) ?? { id: options.modelId };
    const adapter = resolveModelExecution({ profile, model, operation });
    const startedAt = Date.now();
    const target = { profileId: profile.id, modelId: options.modelId };
    const execution: ChannelExecution = {
      requested: target,
      actual: target,
      operation,
      attempts: [],
    };
    const publish = (status: "success" | "error", error?: unknown) => {
      execution.attempts = [
        {
          ...target,
          adapterId: adapter.adapterId,
          startedAt,
          durationMs: Date.now() - startedAt,
          status,
          ...(error
            ? { error: error instanceof Error ? error.message : String(error) }
            : {}),
        },
      ];
      try {
        onExecution(structuredClone(execution));
      } catch {
        /* Keep diagnostics independent. */
      }
    };
    try {
      const response = await run();
      publish("success");
      return { ...response, channelExecution: execution };
    } catch (error) {
      publish("error", error);
      throw error;
    }
  }
  if (options.apiKey)
    throw new Error("虚拟渠道使用各成员自身的密钥，请在成员渠道中配置");
  const operation = getRequestOperation(options, profile);
  if (
    ![
      "chat",
      "embedding",
      "rerank",
      "transcription",
      "decision",
      "image",
      "audio",
      "video",
      "music",
    ].includes(operation)
  )
    throw new Error("该用途的虚拟渠道执行尚未开放，请选择对应的物理渠道");
  if (operation === "chat") {
    const wsUrl = getVcpWsUrl();
    validateVirtualChatTools(
      profile,
      options.modelId,
      getProfiles(),
      (member) => resolveChannelToolHandling(member, wsUrl).handling
    );
  }
  const pinnedTarget = resolveChannelReplayTarget(
    (options.messages ?? []).flatMap(
      (message) => message.reasoningArtifacts ?? []
    ),
    profile.models.find((model) => model.id === options.modelId)
      ?.virtualBindings?.[operation]?.length ?? 0
  );
  const logicalRequestId = options.requestId ?? crypto.randomUUID();
  const streamingChat = operation === "chat" && options.stream;
  const result = await executeChannelRequest({
    pinnedTarget,
    onExecution: observation
      ? (execution) => {
          observation.route(execution, options.signal);
          onExecution?.(execution);
        }
      : onExecution,
    profile,
    modelId: options.modelId,
    operation,
    getProfiles,
    signal: options.signal,
    timeoutMs: streamingChat ? undefined : options.timeout,
    allowDisabledProfile: options.allowDisabledProfile,
    requiredCapabilities: getRequestCapabilities(options),
    resolveCandidates,
    execute: ({
      profile: member,
      model,
      signal,
      timeoutMs,
      markOutput,
      attempt,
    }) => {
      const active = () => !signal.aborted;
      return observeModelAttempt(
        observation,
        snapshotTarget(member.id, model.id, member, operation),
        {
          ...options,
          _forceChatMode: operation === "chat",
          requestId: logicalRequestId + ":channel:" + attempt,
          profileId: member.id,
          modelId: model.id,
          signal,
          timeout:
            streamingChat && options.timeout && options.timeout > 0
              ? Math.min(options.timeout, timeoutMs)
              : timeoutMs,
          // Authentication and network policy always belong to the selected member.
          apiKey: undefined,
          forceProxy: undefined,
          relaxIdCerts: undefined,
          http1Only: undefined,
          networkStrategy: undefined,
          inspectorContext: {
            ...options.inspectorContext,
            logicalProfileId: options.profileId,
            logicalModelId: options.modelId,
            logicalRequestId,
            channelAttempt: attempt,
          },
          transportObserver: {
            ...options.transportObserver,
            onResponseChunk: (event) => {
              if (active()) {
                if (operation === "chat") markOutput();
                options.transportObserver?.onResponseChunk?.(event);
              }
            },
          },
          onStream: (chunk) => {
            if (active() && chunk) {
              markOutput();
              options.onStream?.(chunk);
            }
          },
          onReasoningStream: (chunk) => {
            if (active() && chunk) {
              markOutput();
              options.onReasoningStream?.(chunk);
            }
          },
          onMessagePart: options.onMessagePart
            ? (event) => {
                if (active()) {
                  // Once a part is published, its identity is bound to this attempt.
                  markOutput();
                  options.onMessagePart?.(event);
                }
              }
            : undefined,
          onResponseChunk: options.onResponseChunk
            ? (chunk) => {
                if (active()) {
                  if (
                    chunk.content ||
                    chunk.reasoningContent ||
                    chunk.toolCallDeltas?.length
                  )
                    markOutput();
                  options.onResponseChunk?.(chunk);
                }
              }
            : undefined,
          onPartialImage: (image, index) => {
            if (active()) {
              markOutput();
              options.onPartialImage?.(image, index);
            }
          },
          // A submitted asynchronous job stays on its physical channel.
          onMediaProgress: (progress) => {
            if (active()) {
              markOutput();
              options.onMediaProgress?.(progress);
            }
          },
        },
        sendPhysical
      );
    },
  });
  return {
    ...result.response,
    reasoningArtifacts: result.response.reasoningArtifacts?.map((artifact) => ({
      ...artifact,
      channelTarget: result.execution.actual,
    })),
    channelExecution: result.execution,
  };
}
