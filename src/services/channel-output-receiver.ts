// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  CHANNEL_OUTPUT_MAX_BYTES,
  CHANNEL_OUTPUT_CHUNK_BYTES,
  type ChannelOutputRef,
  type ChannelOutputChunk,
} from "../background-runtime/channel-output-protocol";
import type { LlmResponse } from "../llm-apis/types";
import type { EmbeddingResponse } from "../llm-apis/embedding-types";
/** Pull media before releasing the task; public model consumers keep their original base64/binary contract. */
export async function receiveChannelOutputs<
  T extends LlmResponse | EmbeddingResponse,
>(
  response: T,
  read: (assetId: string, offset: number) => Promise<ChannelOutputChunk>,
  signal?: AbortSignal
): Promise<T> {
  if (!("content" in response)) return response;
  const load = createChannelOutputLoader(read, signal);
  if (response.outputEnvelopeRef) {
    const json = await load(response.outputEnvelopeRef);
    if (typeof json !== "string") throw Error("后台媒体结果格式无效");
    const expanded = JSON.parse(json) as LlmResponse;
    if (
      !expanded ||
      typeof expanded.content !== "string" ||
      expanded.outputEnvelopeRef
    )
      throw Error("后台媒体结果格式无效");
    return receiveChannelOutputs(expanded, read, signal) as Promise<T>;
  }
  const items = async <
    TItem extends {
      outputRef?: ChannelOutputRef;
      b64_json?: string | ArrayBuffer;
    },
  >(
    values: TItem[] | undefined
  ) => {
    if (!values) return undefined;
    const result: TItem[] = [];
    // Sequential delivery keeps temporary transport allocations bounded for multi-image batches.
    for (const item of values) {
      if (!item.outputRef) result.push(item);
      else {
        const { outputRef, ...metadata } = item;
        result.push({ ...metadata, b64_json: await load(outputRef) } as TItem);
      }
    }
    return result;
  };
  const result: LlmResponse = { ...response };
  if (response.images) result.images = await items(response.images);
  if (response.videos) result.videos = await items(response.videos);
  if (response.audios) result.audios = await items(response.audios);
  if (response.audioDataRef) {
    result.audioData = await load(response.audioDataRef);
    delete result.audioDataRef;
  }
  if (response.chatAudioDataRef && response.audio) {
    result.audio = {
      ...response.audio,
      data: await load(response.chatAudioDataRef),
    };
    delete result.chatAudioDataRef;
  }
  return result as T;
}

function createChannelOutputLoader(
  read: (assetId: string, offset: number) => Promise<ChannelOutputChunk>,
  signal?: AbortSignal
) {
  const pending = new Map<string, Promise<string | ArrayBuffer>>();
  const load = (ref: ChannelOutputRef): Promise<string | ArrayBuffer> => {
    if (
      !ref ||
      typeof ref.id !== "string" ||
      !["base64", "binary", "json"].includes(ref.encoding) ||
      !Number.isSafeInteger(ref.byteLength) ||
      ref.byteLength < 0 ||
      ref.byteLength > CHANNEL_OUTPUT_MAX_BYTES
    )
      throw Error("后台媒体引用无效，请查询原请求记录");
    const key = `${ref.id}:${ref.encoding}:${ref.byteLength}`;
    const old = pending.get(key);
    if (old) return old;
    const operation = (async () => {
      const output =
        ref.encoding === "binary" ? new Uint8Array(ref.byteLength) : undefined;
      const text: string[] = [],
        decoder = new TextDecoder();
      let offset = 0;
      do {
        signal?.throwIfAborted();
        const chunk = await read(ref.id, offset);
        signal?.throwIfAborted();
        if (
          chunk.offset !== offset ||
          chunk.totalBytes !== ref.byteLength ||
          !Number.isSafeInteger(chunk.nextOffset) ||
          chunk.nextOffset < offset ||
          chunk.nextOffset > ref.byteLength ||
          chunk.nextOffset - offset > CHANNEL_OUTPUT_CHUNK_BYTES ||
          (offset < ref.byteLength && chunk.nextOffset === offset) ||
          typeof chunk.base64 !== "string" ||
          chunk.base64.length > (CHANNEL_OUTPUT_CHUNK_BYTES * 4) / 3 + 4
        )
          throw Error("后台媒体分块无效，请重新查询原请求记录");
        const raw = atob(chunk.base64),
          bytes = Uint8Array.from(raw, (char) => char.charCodeAt(0));
        if (bytes.length !== chunk.nextOffset - offset)
          throw Error("后台媒体分块长度无效，请重新查询原请求记录");
        if (output) output.set(bytes, offset);
        else text.push(decoder.decode(bytes, { stream: true }));
        offset = chunk.nextOffset;
      } while (offset < ref.byteLength);
      return output
        ? (output.buffer as ArrayBuffer)
        : text.join("") + decoder.decode();
    })();
    pending.set(key, operation);
    return operation;
  };
  return load;
}

export async function receiveChannelPartialImage(
  image: import("../background-runtime/channel-task-protocol").ChannelTaskPartialImage,
  read: (assetId: string, offset: number) => Promise<ChannelOutputChunk>,
  signal?: AbortSignal
): Promise<string> {
  signal?.throwIfAborted();
  if (typeof image.base64 === "string") return image.base64;
  if (image.outputRef.encoding !== "base64")
    throw Error("后台预览图片格式无效");
  return (await createChannelOutputLoader(
    read,
    signal
  )(image.outputRef)) as string;
}
