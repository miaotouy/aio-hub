// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  prepareProviderWireRequest,
  executeProviderWireRequest,
  OPENAI_RESPONSES_OUTPUT_METADATA_KEY,
  OPENAI_RESPONSES_ID_METADATA_KEY,
  parseResponsesUsage,
  projectMessageText,
  type ExecuteProviderRequestOptions,
  type JsonValue,
  type LlmResponse,
  type MessagePart,
  type OpenAiResponsesBody,
} from "@aiohub/llm-core";
import type { VideoContent } from "../../types";
import { MAX_INLINE_MEDIA_TOTAL_BYTES } from "../../../shared/chat/request-budget";

type Item = Record<string, JsonValue>;
export type VideoSources = Map<string, VideoContent["source"]>;
export type VideoSegment = {
  frames?: { timestamp_seconds: number; image_url: string }[];
  audio?: { start_seconds: number; audio_url: string };
};
export type OpenVideo = (
  source: VideoContent["source"],
  signal?: AbortSignal
) => Promise<{
  metadata: Item;
  read(call: Item, remaining: number): Promise<string | VideoSegment>;
  dispose(): Promise<void>;
}>;

function isVideoCall(item: JsonValue): item is Item {
  return (
    !!item &&
    typeof item === "object" &&
    !Array.isArray(item) &&
    (item.type === "video_metadata_call" || item.type === "video_read_call")
  );
}

// Each response reports a separate bill, including the history replayed in that round.
function addUsage(previous: LlmResponse["usage"], next: LlmResponse["usage"]) {
  if (!previous || !next) return next ?? previous;
  const fields = { ...previous.reportedUsageFields };
  for (const [key, n] of Object.entries(next.reportedUsageFields ?? {}))
    fields[key] = (fields[key] ?? 0) + n;
  return parseResponsesUsage({
    ...fields,
    input_tokens_details: {
      cached_tokens: fields["input_tokens_details.cached_tokens"],
      cache_write_tokens: fields["input_tokens_details.cache_write_tokens"],
      cache_write_tokens_details: {
        ttl_30m_tokens:
          fields[
            "input_tokens_details.cache_write_tokens_details.ttl_30m_tokens"
          ],
        ttl_12h_tokens:
          fields[
            "input_tokens_details.cache_write_tokens_details.ttl_12h_tokens"
          ],
      },
    },
    output_tokens_details: {
      reasoning_tokens: fields["output_tokens_details.reasoning_tokens"],
    },
  });
}

/** Video reads are native Responses items, independent of the chat function-call loop. */
export async function executeVideoResponses(
  options: ExecuteProviderRequestOptions,
  videos: VideoSources,
  open: OpenVideo | undefined
): Promise<LlmResponse> {
  if (!open) throw new Error("视频理解需要桌面后台的本地视频读取服务");
  const { signal } = options.transportOptions;
  const readers = new Map<string, Awaited<ReturnType<OpenVideo>>>();
  const wire = await prepareProviderWireRequest(options);
  if (wire.body?.kind !== "json")
    throw new Error("视频理解需要 Responses JSON 请求");
  const body = wire.body.value as OpenAiResponsesBody;
  if (
    !Array.isArray(body.input) ||
    body.background ||
    body.conversation ||
    body.previous_response_id
  )
    throw new Error("本地视频理解需要前台请求和完整的消息历史");
  let input = body.input;
  let remaining = MAX_INLINE_MEDIA_TOTAL_BYTES;
  let usage: LlmResponse["usage"];
  const parts: MessagePart[] = [];
  try {
    let response = await executeProviderWireRequest({
      ...options,
      wireRequest: wire,
    });
    for (let round = 1; ; round++) {
      signal?.throwIfAborted();
      usage = addUsage(usage, response.usage);
      const output = response.metadata?.[OPENAI_RESPONSES_OUTPUT_METADATA_KEY];
      const calls = Array.isArray(output) ? output.filter(isVideoCall) : [];
      if (!calls.length || !Array.isArray(output)) {
        if (!parts.length) return { ...response, usage };
        parts.push(...(response.parts ?? []));
        return {
          ...response,
          usage,
          parts,
          content: projectMessageText(parts, "text"),
          reasoningContent: projectMessageText(parts, "reasoning") || undefined,
        };
      }
      if (round > 16)
        throw new Error("视频读取轮次过多，请缩小要分析的时间范围");
      if (response.finishReason !== "stop" || response.toolCalls?.length)
        throw new Error("视频读取请求未独立完成，请重试或关闭并行工具调用");
      parts.push(...(response.parts ?? []));
      const results: Item[] = [];
      for (const call of calls) {
        const { video_id, call_id, execution } = call;
        const read = call.type === "video_read_call";
        const source = typeof video_id === "string" && videos.get(video_id);
        if (
          !source ||
          typeof call_id !== "string" ||
          !call_id ||
          call.file_id != null ||
          (execution !== "client" && !(read && execution == null)) ||
          (read && call.status !== "completed")
        )
          throw new Error("模型请求了无效的视频引用或未完成的读取操作");
        signal?.throwIfAborted();
        let reader = readers.get(video_id);
        if (!reader) {
          reader = await open(source, signal);
          readers.set(video_id, reader);
        }
        const segment = read ? await reader.read(call, remaining) : undefined;
        if (segment && typeof segment !== "string") {
          remaining -= segment.audio?.audio_url.length ?? 0;
          for (const frame of segment.frames ?? [])
            remaining -= frame.image_url.length;
        }
        results.push({
          type: `${call.type}_output`,
          execution: "client",
          call_id,
          ...(read && { status: "completed" }),
          output: segment ?? reader.metadata,
        });
      }
      const id = response.metadata?.[OPENAI_RESPONSES_ID_METADATA_KEY];
      if (body.store === true) {
        if (typeof id !== "string" || !id)
          throw new Error("视频续传缺少上游响应 ID");
        input = results;
        remaining = MAX_INLINE_MEDIA_TOTAL_BYTES;
      } else {
        const replay = output.map((item) =>
          isVideoCall(item) ? { ...item, execution: "client" } : item
        );
        input = [...input, ...replay, ...results];
      }
      signal?.throwIfAborted();
      const prefix = `video-${round}:`;
      response = await executeProviderWireRequest({
        ...options,
        wireRequest: {
          ...wire,
          // Follow-up inputs include generated items outside the original source map.
          sourceMap: undefined,
          body: {
            kind: "json",
            value: {
              ...body,
              input,
              ...(body.store === true && {
                previous_response_id: id as string,
              }),
            },
          },
        },
        onEvent(event) {
          if (event.type === "part-start")
            event = {
              ...event,
              index: parts.length + event.index,
              part: { ...event.part, id: prefix + event.part.id },
            };
          if (event.type === "part-delta" || event.type === "part-end")
            event = { ...event, partId: prefix + event.partId };
          options.onEvent?.(event);
        },
      });
      response.parts = response.parts?.map((part) => ({
        ...part,
        id: prefix + part.id,
      }));
    }
  } finally {
    await Promise.all([...readers.values()].map((reader) => reader.dispose()));
  }
}
