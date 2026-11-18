// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  CHANNEL_OUTPUT_CHUNK_BYTES,
  CHANNEL_OUTPUT_MAX_BYTES,
} from "../background-runtime/channel-output-protocol";
import type {
  ChannelTaskRef,
  ChannelTaskSubmit,
} from "../background-runtime/channel-task-protocol";
import type { LlmMessage, LlmMessageContent } from "../llm-apis/types";

const encode = (bytes: Uint8Array) => {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192)
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  return btoa(parts.join(""));
};
function serializePart(part: LlmMessageContent): LlmMessageContent {
  if (part.type === "image" && typeof part.imageBase64 !== "string") {
    const data = part.imageBase64;
    return {
      ...part,
      imageBase64: encode(
        data instanceof Uint8Array ? data : new Uint8Array(data)
      ),
    };
  }
  if (
    part.type === "audio" ||
    part.type === "video" ||
    part.type === "document"
  ) {
    const { source } = part;
    if (source.type === "base64" && typeof source.data !== "string") {
      const bytes =
        source.data instanceof Uint8Array
          ? source.data
          : new Uint8Array(source.data);
      return { ...part, source: { ...source, data: encode(bytes) } };
    }
  }
  if (part.type === "tool_result" && Array.isArray(part.toolResultContent)) {
    return {
      ...part,
      toolResultContent: part.toolResultContent.map(serializePart),
    };
  }
  return part;
}

/** Preserve binary media before the JSON task handoff. */
export async function serializeMediaReferences<T extends object>(
  options: T
): Promise<T> {
  const media = options as T & {
    inputAttachments?: unknown[];
    mask?: unknown;
    messages?: LlmMessage[];
  };
  const attachment = async (value: unknown): Promise<unknown> =>
    value instanceof Blob
      ? {
          type: "image",
          b64: `data:${value.type || "image/png"};base64,${encode(new Uint8Array(await value.arrayBuffer()))}`,
        }
      : value;
  return {
    ...options,
    ...(media.messages
      ? {
          messages: media.messages.map((message) =>
            Array.isArray(message.content)
              ? { ...message, content: message.content.map(serializePart) }
              : message
          ),
        }
      : {}),
    ...(media.inputAttachments
      ? {
          inputAttachments: await Promise.all(
            media.inputAttachments.map(attachment)
          ),
        }
      : {}),
    ...(media.mask instanceof Blob
      ? {
          mask: `data:${media.mask.type || "image/png"};base64,${encode(new Uint8Array(await media.mask.arrayBuffer()))}`,
        }
      : {}),
  };
}
export async function sendChannelInput(
  call: <T>(method: string, payload: unknown) => Promise<T>,
  input: ChannelTaskSubmit,
  signal?: AbortSignal
): Promise<string | undefined> {
  if (input.request.kind !== "chat") return;
  const bytes = new TextEncoder().encode(JSON.stringify(input.request.options));
  if (bytes.length <= 512 * 1024) return;
  if (bytes.length > CHANNEL_OUTPUT_MAX_BYTES)
    throw Error("请求输入过大，请减少附件或上下文内容");
  const ref: ChannelTaskRef = {
    ownerId: input.ownerId,
    requestId: input.requestId,
  };
  signal?.throwIfAborted();
  const prepared = await call<{ inputId: string; chunkBytes: number }>(
    "channels.prepareInput",
    { ...ref, byteLength: bytes.length }
  );
  try {
    if (prepared.chunkBytes !== CHANNEL_OUTPUT_CHUNK_BYTES)
      throw Error("后台输入传输版本已变化，请重启应用");
    for (
      let offset = 0;
      offset < bytes.length;
      offset += CHANNEL_OUTPUT_CHUNK_BYTES
    ) {
      signal?.throwIfAborted();
      const chunk = bytes.subarray(offset, offset + CHANNEL_OUTPUT_CHUNK_BYTES);
      let result: { nextOffset: number };
      const payload = {
        ...ref,
        inputId: prepared.inputId,
        offset,
        base64: encode(chunk),
      };
      try {
        result = await call("channels.writeInput", payload);
      } catch (error) {
        signal?.throwIfAborted();
        result = await call("channels.writeInput", payload);
      }
      if (result.nextOffset !== offset + chunk.length)
        throw Error("后台输入传输位置无效，请重新发起请求");
    }
    signal?.throwIfAborted();
    input.inputId = prepared.inputId;
    input.request.options = {
      profileId: input.request.options.profileId,
      modelId: input.request.options.modelId,
    };
    return prepared.inputId;
  } catch (error) {
    void call("channels.releaseInput", {
      ...ref,
      inputId: prepared.inputId,
    }).catch(() => {});
    throw error;
  }
}
