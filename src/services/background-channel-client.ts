// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  callTaskContext,
  type CallTaskContext,
} from "../shared/runtime/call-logs";
import {
  sendChannelInput,
  serializeMediaReferences,
} from "./channel-input-sender";
import {
  receiveChannelOutputs,
  receiveChannelPartialImage,
} from "./channel-output-receiver";
import { serializeTranscriptionInput } from "../llm-apis/transcription-input";
import type {
  ChannelTaskInfo,
  ChannelTaskRef,
  ChannelTaskSubmit,
  ChannelTaskRead,
  ChannelTaskEvent,
  ChannelTaskSnapshot,
} from "../background-runtime/channel-task-protocol";
import type { ChannelDiagnosticRead } from "../background-runtime/channel-diagnostic-protocol";
import type {
  EmbeddingRequestOptions,
  EmbeddingResponse,
} from "../llm-apis/embedding-types";
import type {
  LlmRequestOptions,
  MediaGenerationOptions,
  LlmResponse,
} from "../llm-apis/types";
import {
  appendResponseFrame,
  type ChannelResponseFrame,
} from "../background-runtime/channel-response-frames";
import { LlmApiError, LlmProxyError, TimeoutError } from "../llm-apis/errors";
import type {
  InspectorHooks,
  InspectorToolDiagnostics,
} from "../tools/llm-inspector/types/hooks";
import type { LlmProfile } from "../types/llm-profiles";
import { hashApiKey } from "../utils/llm-secret/apiKeyHash";
import { createChannelDiagnosticReceiver } from "./channel-diagnostic-receiver";
import {
  MediaAssetImportError,
  type MediaAssetOutput,
} from "../shared/runtime/media-generation";

export interface BackgroundChannelClientPorts {
  call<T>(method: string, payload: unknown): Promise<T>;
  getScope(): ChannelTaskSubmit["scope"] | Promise<ChannelTaskSubmit["scope"]>;
  inspector?: {
    enabled(): boolean;
    hooks: InspectorHooks;
    makeToolDiagnostics?(
      value: InspectorToolDiagnostics
    ): InspectorToolDiagnostics;
  };
  warn?(error: unknown): void;
  delay?(signal?: AbortSignal): Promise<void>;
}
function delay(signal?: AbortSignal) {
  // Cancellation still polls for the terminal receipt; yield to transport cleanup even after abort.
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, 40);
    signal?.addEventListener("abort", done, { once: true });
  });
}
const code = (error: unknown) =>
  error && typeof error === "object" && "code" in error
    ? error.code
    : undefined;
/** Renderer owns only callback delivery. Accepted tasks survive client/bridge disposal. */
export function createBackgroundChannelClient(
  ports: BackgroundChannelClientPorts
) {
  const tasks = {
    async execute(
      options: LlmRequestOptions | MediaGenerationOptions,
      embedding?: EmbeddingRequestOptions,
      probeId?: string,
      modelList = false,
      mediaOutput?: MediaAssetOutput,
      callContext?: CallTaskContext
    ): Promise<LlmResponse | EmbeddingResponse> {
      options.signal?.throwIfAborted();
      const [info, scope] = await Promise.all([
        ports.call<ChannelTaskInfo>("channels.getTaskInfo", null),
        ports.getScope(),
      ]);
      options.signal?.throwIfAborted();
      const {
        apiKey,
        signal,
        onStream,
        onReasoningStream,
        onResponseChunk,
        onPartialImage,
        onMediaProgress,
        transportObserver,
        requestCapture,
        ...request
      } = options;
      // Persisted message/options data may be Vue proxies. JSON unwraps them without serializing callbacks.
      const data = JSON.parse(
        JSON.stringify({
          ...(await serializeMediaReferences(request)),
          ...(request.transcriptionInput
            ? { transcriptionInput: serializeTranscriptionInput(request) }
            : {}),
        })
      ) as typeof request;
      const source = callTaskContext({
        toolId: options.inspectorContext?.toolName,
        purpose: options.inspectorContext?.purpose,
        sessionId: options.inspectorContext?.sessionId,
        ...callContext,
      });
      const input: ChannelTaskSubmit = {
        ...(Object.keys(source).length ? { callContext: source } : {}),
        ownerId: info.ownerId,
        requestId: `${info.serverTime}:${crypto.randomUUID()}`,
        scope: JSON.parse(JSON.stringify(scope)),
        keyId: apiKey ? hashApiKey(apiKey) : undefined,
        ...(probeId ? { probeId } : {}),
        ...(mediaOutput
          ? { mediaOutput: JSON.parse(JSON.stringify(mediaOutput)) }
          : {}),
        captureDiagnostics: !!(
          transportObserver ||
          requestCapture ||
          ports.inspector?.enabled()
        ),
        request: modelList
          ? {
              kind: "models",
              profileId: options.profileId,
              options: {
                requestId: options.requestId,
                timeout: options.timeout,
              },
            }
          : embedding
            ? {
                kind: "embedding",
                profileId: options.profileId,
                options: JSON.parse(
                  JSON.stringify({
                    ...embedding,
                    signal: undefined,
                    transportObserver: undefined,
                  })
                ),
              }
            : { kind: "chat", options: data },
      };
      const ref: ChannelTaskRef = {
        ownerId: input.ownerId,
        requestId: input.requestId,
      };
      const warn = (error: unknown) => {
        try {
          ports.warn?.(error);
        } catch {
          /* Diagnostics stay independent. */
        }
      };
      const diagnostics = createChannelDiagnosticReceiver(
        options,
        ports.inspector?.enabled() ? ports.inspector.hooks : undefined,
        warn,
        ports.inspector?.makeToolDiagnostics
      );
      let frames: ChannelResponseFrame[] = [];
      let cursor = 0,
        traceCursor = 0,
        cancellationSent = false,
        terminal = false,
        content = "",
        reasoning = "",
        traceTruncated = false,
        diagnosticsDisabled = false;
      const remember = (error: unknown): Error =>
        Object.assign(
          error instanceof Error || error instanceof DOMException
            ? error
            : Error("后台请求结果待确认，请查询请求记录"),
          { taskRef: ref }
        );
      const preview = async (
        image: NonNullable<ChannelTaskSnapshot["partialImage"]>
      ) => {
        if (!onPartialImage || signal?.aborted) return;
        let base64: string;
        try {
          base64 = await receiveChannelPartialImage(
            image,
            (assetId, offset) =>
              ports.call("channels.readOutput", { ...ref, assetId, offset }),
            signal
          );
        } catch (error) {
          // A stale/failed optional preview never interrupts the accepted generation task.
          if (!signal?.aborted) warn(error);
          return;
        }
        if (!signal?.aborted) onPartialImage(base64, image.index);
      };
      const event = async (item: ChannelTaskEvent) => {
        switch (item.type) {
          case "content":
            content += item.value;
            onStream?.(item.value);
            break;
          case "reasoning":
            reasoning += item.value;
            onReasoningStream?.(item.value);
            break;
          case "response-chunk":
            frames = appendResponseFrame(frames, item.value, item.sequence);
            onResponseChunk?.(item.value);
            break;
          case "partial-image":
            await preview(item.value);
            break;
          case "media-progress":
            onMediaProgress?.(item.value);
            break;
        }
      };
      const reset = async (snapshot: ChannelTaskSnapshot) => {
        if (
          !snapshot.content.startsWith(content) ||
          !snapshot.reasoningContent.startsWith(reasoning)
        )
          throw Error("后台流式快照与已显示内容不一致，请重新查询请求结果");
        const delta = snapshot.content.slice(content.length),
          thought = snapshot.reasoningContent.slice(reasoning.length);
        if (onResponseChunk) {
          if (frames.length && !snapshot.responseFrames?.length)
            throw Error("后台响应分段快照缺失，请重新查询请求结果");
          for (const [index, frame] of (
            snapshot.responseFrames ?? []
          ).entries()) {
            const previous = frames[index];
            if (
              previous &&
              (frame.firstSequence !== previous.firstSequence ||
                !(frame.chunk.content ?? "").startsWith(
                  previous.chunk.content ?? ""
                ) ||
                !(frame.chunk.reasoningContent ?? "").startsWith(
                  previous.chunk.reasoningContent ?? ""
                ))
            )
              throw Error("后台响应分段与已显示内容不一致");
            if (frame.lastSequence <= (previous?.lastSequence ?? 0)) continue;
            onResponseChunk({
              ...frame.chunk,
              content: (frame.chunk.content ?? "").slice(
                previous?.chunk.content?.length ?? 0
              ),
              reasoningContent: (frame.chunk.reasoningContent ?? "").slice(
                previous?.chunk.reasoningContent?.length ?? 0
              ),
              finishReason:
                frame.chunk.finishReason === previous?.chunk.finishReason
                  ? undefined
                  : frame.chunk.finishReason,
            });
          }
          frames = snapshot.responseFrames ?? [];
        }
        if (delta) {
          content += delta;
          onStream?.(delta);
        }
        if (thought) {
          reasoning += thought;
          onReasoningStream?.(thought);
        }
        if (snapshot.partialImage) await preview(snapshot.partialImage);
        if (snapshot.mediaProgress) onMediaProgress?.(snapshot.mediaProgress);
      };
      let inputId: string | undefined;
      try {
        inputId = await sendChannelInput(
          (method, payload) => ports.call(method, payload),
          input,
          signal
        );
        try {
          await ports.call("channels.submit", input);
        } catch (submitError) {
          // An uncertain acknowledgement never creates a new task or switches to a renderer execution path.
          try {
            await ports.call("channels.read", ref);
          } catch (readError) {
            if (code(readError) !== "TASK_NOT_FOUND") throw remember(readError);
            await ports.call("channels.submit", input);
          }
          warn(submitError);
        }
        while (true) {
          if (signal?.aborted && !cancellationSent) {
            await ports.call("channels.cancel", ref);
            cancellationSent = true;
          }
          const state = await ports.call<ChannelTaskRead>("channels.read", {
            ...ref,
            cursor,
          });
          if (
            state.task.ownerId !== ref.ownerId ||
            state.task.requestId !== ref.requestId
          )
            throw Error("后台返回了其他请求的结果，请重新查询请求记录");
          if (input.captureDiagnostics && !diagnosticsDisabled) {
            try {
              const trace = await ports.call<ChannelDiagnosticRead>(
                "channels.readDiagnostics",
                { ...ref, cursor: traceCursor }
              );
              traceCursor = diagnostics.consume(
                trace.events.filter(
                  (event) => event.sequence <= (state.diagnosticCursor ?? 0)
                )
              );
              if (
                trace.truncated &&
                !traceTruncated &&
                (state.diagnosticCursor ?? 0) >= trace.cursor
              ) {
                traceTruncated = true;
                const error = Error("请求诊断缓冲已达上限，部分抓取内容已省略");
                warn(error);
              }
            } catch (error) {
              diagnosticsDisabled = true;
              const failure =
                error instanceof Error ? error : Error("请求诊断暂时无法读取");
              diagnostics.close(failure);
              warn(failure);
            }
          }
          if (state.resetRequired) {
            if (!state.snapshot) throw Error("后台流式快照缺失");
            await reset(state.snapshot);
          } else
            for (const item of state.events)
              if (item.sequence > cursor) {
                await event(item);
                cursor = item.sequence;
              }
          cursor = state.cursor;
          diagnostics.flush();
          if (traceTruncated && !diagnosticsDisabled) {
            diagnosticsDisabled = true;
            diagnostics.close(
              Error("请求诊断缓冲已达上限，部分抓取内容已省略")
            );
          }
          if (!["preparing", "running"].includes(state.task.status)) {
            terminal = state.task.resultAvailable !== false;
            if (state.recordWarning)
              warn(
                Object.assign(Error(state.recordWarning.message), {
                  code: state.recordWarning.code,
                })
              );
            if (state.error) {
              const error =
                state.error.code === "MEDIA_IMPORT_FAILED"
                  ? new MediaAssetImportError(
                      state.error.message,
                      state.error.mediaAssetRetry
                    )
                  : state.error.code === "TASK_CANCELLED"
                    ? Object.assign(Error(state.error.message), {
                        name: "AbortError",
                      })
                    : state.error.code === "TASK_TIMEOUT"
                      ? new TimeoutError(state.error.message)
                      : state.error.status !== undefined
                        ? state.error.proxyGenerated
                          ? new LlmProxyError(
                              state.error.message,
                              state.error.status,
                              ""
                            )
                          : new LlmApiError(
                              state.error.message,
                              state.error.status,
                              ""
                            )
                        : Error(state.error.message);
              throw Object.assign(error, {
                ...(state.error.name &&
                state.error.code !== "TASK_TIMEOUT" &&
                state.error.code !== "TASK_CANCELLED"
                  ? { name: state.error.name }
                  : {}),
                reason: state.error.reason,
                profileId: state.error.profileId,
                retryAt: state.error.retryAt,
                code: state.error.code,
                channelExecution: state.error.channelExecution,
                retryable: state.error.retryable,
                taskRef: ref,
              });
            }
            if (
              state.task.status !== "succeeded" ||
              !state.result ||
              (embedding
                ? !("data" in state.result)
                : !("content" in state.result))
            )
              throw Error("后台请求结果已释放或格式无效，请重新查询请求记录");
            try {
              return await receiveChannelOutputs(
                state.result,
                (assetId, offset) =>
                  ports.call("channels.readOutput", {
                    ...ref,
                    assetId,
                    offset,
                  }),
                signal
              );
            } catch (error) {
              // A failed transfer keeps the original successful task available for reconciliation.
              terminal = false;
              throw error;
            }
          }
          await (ports.delay ?? delay)(signal);
        }
      } catch (error) {
        const failure = remember(error);
        diagnostics.close(failure);
        throw failure;
      } finally {
        if (inputId)
          void ports
            .call("channels.releaseInput", { ...ref, inputId })
            .catch(warn);
        if (terminal)
          void Promise.resolve()
            .then(() => ports.call("channels.release", ref))
            .catch(warn);
      }
    },
  };
  async function withProbe<T>(
    profile: LlmProfile,
    signal: AbortSignal | undefined,
    run: (id: string) => Promise<T>
  ) {
    signal?.throwIfAborted();
    const draft = await ports.call<{ probeId: string }>(
      "configuration.prepareProbe",
      { profile: JSON.parse(JSON.stringify(profile)) }
    );
    try {
      signal?.throwIfAborted();
      return await run(draft.probeId);
    } finally {
      void ports
        .call("configuration.releaseProbe", { probeId: draft.probeId })
        .catch((error) => {
          try {
            ports.warn?.(error);
          } catch {}
        });
    }
  }
  return {
    sendProbeModelList: (
      profile: LlmProfile,
      options: Pick<
        LlmRequestOptions,
        "requestId" | "timeout" | "signal" | "transportObserver"
      > = {}
    ) =>
      withProbe(profile, options.signal, async (id) => {
        const result = (await tasks.execute(
          { ...options, profileId: profile.id, modelId: "" },
          undefined,
          id,
          true
        )) as LlmResponse;
        if (!result.modelList) throw Error("模型列表服务未返回有效结果");
        return result.modelList;
      }),
    sendProbeRequest: (
      profile: LlmProfile,
      options: LlmRequestOptions | MediaGenerationOptions
    ) =>
      withProbe(
        options.apiKey ? { ...profile, apiKeys: [options.apiKey] } : profile,
        options.signal,
        (id) =>
          tasks.execute(
            { ...options, apiKey: undefined, allowDisabledProfile: true },
            undefined,
            id
          ) as Promise<LlmResponse>
      ),
    sendProbeEmbedding: (
      profile: LlmProfile,
      options: EmbeddingRequestOptions
    ) =>
      withProbe(
        profile,
        options.signal,
        (id) =>
          tasks.execute(
            {
              profileId: profile.id,
              modelId: options.modelId,
              signal: options.signal,
              requestId: options.requestId,
              transportObserver: options.transportObserver,
            },
            options,
            id
          ) as Promise<EmbeddingResponse>
      ),
    sendRequest: (
      options: LlmRequestOptions | MediaGenerationOptions,
      mediaOutput?: MediaAssetOutput,
      callContext?: CallTaskContext
    ) =>
      tasks.execute(
        options,
        undefined,
        undefined,
        false,
        mediaOutput,
        callContext
      ) as Promise<LlmResponse>,
    sendEmbedding: (
      profileId: string,
      options: EmbeddingRequestOptions,
      callContext?: CallTaskContext
    ) =>
      tasks.execute(
        {
          profileId,
          modelId: options.modelId,
          signal: options.signal,
          requestId: options.requestId,
          transportObserver: options.transportObserver,
        },
        options,
        undefined,
        false,
        undefined,
        callContext
      ) as Promise<EmbeddingResponse>,
  };
}
