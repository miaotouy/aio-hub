// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { LlmRequestOptions } from "./types";
type Input = NonNullable<LlmRequestOptions["transcriptionInput"]>;

/** Shared validation before task admission and direct adapter dispatch. */
export function getTranscriptionInput(
  options: Pick<LlmRequestOptions, "transcriptionInput">
): Input {
  const input = options.transcriptionInput;
  const audio = input?.audio;
  if (!input || !audio || typeof audio !== "object")
    throw new TypeError("语音转写需要有效的音频输入");
  if (
    (input.language !== undefined && typeof input.language !== "string") ||
    (input.prompt !== undefined && typeof input.prompt !== "string") ||
    (audio.filename !== undefined &&
      (typeof audio.filename !== "string" ||
        /[\r\n\0]/.test(audio.filename))) ||
    (audio.mediaType !== undefined &&
      (typeof audio.mediaType !== "string" || /[\r\n\0]/.test(audio.mediaType)))
  )
    throw new TypeError("语音转写输入参数无效");
  switch (audio.kind) {
    case "base64":
      if (typeof audio.data !== "string" || !audio.data.trim())
        throw new TypeError("语音转写需要音频数据");
      break;
    case "bytes":
      if (!(audio.data instanceof Uint8Array) || !audio.data.byteLength)
        throw new TypeError("语音转写需要有效音频字节");
      break;
    case "local-file":
      if (
        typeof audio.path !== "string" ||
        !audio.path.trim() ||
        /[\r\n\0]/.test(audio.path)
      )
        throw new TypeError("语音转写需要有效音频文件路径");
      break;
    default:
      throw new TypeError("语音转写音频类型无效");
  }
  return input;
}

/** Task DTOs are JSON; normalize binary inputs without serializing typed-array object keys. */
export function serializeTranscriptionInput(
  options: Pick<LlmRequestOptions, "transcriptionInput">
): Input {
  const input = getTranscriptionInput(options);
  if (input.audio.kind !== "bytes") return input;
  const parts: string[] = [];
  for (let offset = 0; offset < input.audio.data.length; offset += 8192)
    parts.push(
      String.fromCharCode(...input.audio.data.subarray(offset, offset + 8192))
    );
  return {
    ...input,
    audio: { ...input.audio, kind: "base64", data: btoa(parts.join("")) },
  };
}
