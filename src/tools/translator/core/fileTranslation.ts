// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  joinTranslatedChunks,
  withTranslationRetry,
  useLongTextTranslator,
  type LongTextTranslateOptions,
} from "../composables/useLongTextTranslator";
import {
  numberedInstruction,
  translateStructuredFile,
} from "./structuredTranslation";
import type { TranslateFile } from "./fileQueue";
import type { TranslationResult } from "../types";

export type FileOptions = Pick<
  LongTextTranslateOptions,
  | "channel"
  | "sourceLang"
  | "targetLang"
  | "basePrompt"
  | "temperature"
  | "thinking"
  | "getMaxTokens"
  | "translateChannel"
  | "chunkSize"
>;
function checked(result: TranslationResult) {
  if (
    /^(length|max_tokens|max_output_tokens|model_length)$/i.test(
      result.finishReason ?? ""
    )
  )
    throw new Error("译文被截断，请调小分片或提高输出上限后新建批次");
  if (!result.content.trim()) throw new Error("模型返回了空译文");
  return result.content.trim();
}

export function createFileTranslator(options: FileOptions): TranslateFile {
  const { translateLongText } = useLongTextTranslator();
  return async (row, source, signal) => {
    const ext = row.name.slice(row.name.lastIndexOf(".") + 1).toLowerCase();
    if (ext !== "txt") {
      const prompt =
        numberedInstruction +
        "\n" +
        (options.channel.prompt?.trim() || options.basePrompt);
      const channel = { ...options.channel, prompt };
      return translateStructuredFile(
        source,
        ext,
        options.chunkSize,
        (text) =>
          withTranslationRetry(signal, async () => {
            const result = await options.translateChannel(text, channel, {
              sourceLang: options.sourceLang,
              targetLang: options.targetLang,
              basePrompt: prompt,
              temperature: options.temperature,
              thinking: options.thinking,
              maxTokens: options.getMaxTokens(text),
              signal,
            });
            signal.throwIfAborted();
            return checked(result);
          }),
        (done, total) => {
          row.done = done;
          row.total = total;
        }
      );
    }
    const newline = source.match(/\r\n?|\n/)?.[0] ?? "\n";
    const task = await translateLongText({
      ...options,
      text: source,
      signal,
      mode: "sequential",
      maxConcurrentChunks: 1,
      streaming: false,
      onTaskUpdate(task) {
        row.total = task.chunks.length;
        row.done = task.chunks.filter(
          (chunk) => chunk.status === "completed"
        ).length;
      },
      async translateChannel(text, channel, params) {
        if (!text.trim())
          return {
            channelId: channel.id,
            channelName: channel.displayName,
            status: "completed",
            isStreaming: false,
            content: text,
          };
        const result = await options.translateChannel(text, channel, params);
        const leading = text.slice(0, text.length - text.trimStart().length);
        return {
          ...result,
          content:
            leading +
            checked(result).replace(/\r\n?|\n/g, newline) +
            text.slice(text.trimEnd().length),
        };
      },
    });
    if (task.status !== "completed") {
      const failed = task.chunks.find((chunk) => chunk.status === "failed");
      throw new Error(
        failed
          ? `第 ${failed.index + 1} 片：${failed.error}`
          : task.error || "翻译已中止"
      );
    }
    return joinTranslatedChunks(task.chunks);
  };
}
