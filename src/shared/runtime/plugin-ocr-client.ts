// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { createBackendToolsClient } from "./tool-client";
import {
  PLUGIN_OCR_TOOL_ID,
  createPendingResults,
  replaceUnfinishedResults,
  jsonData,
  type OcrImageInput,
  type OcrResult,
  type PluginOcrEngineConfig,
} from "./plugin-ocr";
import type { ToolArguments, ToolTaskSnapshot } from "./tools";
export interface PluginOcrOptions {
  signal?: AbortSignal;
  onProgress?(results: OcrResult[]): void;
}
export type PluginOcrRunner = (
  images: OcrImageInput[],
  config: PluginOcrEngineConfig,
  options?: PluginOcrOptions
) => Promise<OcrResult[]>;
async function confirm<T>(action: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await action();
    } catch (error) {
      const failure = error as { code?: unknown; retryable?: boolean };
      if (
        error instanceof TypeError ||
        (failure?.code && failure.retryable !== true)
      )
        throw error;
      // An uncertain transport reply can still own input files. Retry the same receipt/command.
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}
export function createPluginOcrClient(
  tools: Pick<
    ReturnType<typeof createBackendToolsClient>,
    "submit" | "query" | "waitForTask" | "cancelAndDrain"
  >
) {
  const recognize: PluginOcrRunner = async (images, config, options = {}) => {
    options.signal?.throwIfAborted();
    const command = {
      operationId: crypto.randomUUID(),
      toolId: PLUGIN_OCR_TOOL_ID,
      method: "recognize",
      args: jsonData({ ...config, images }) as ToolArguments,
    };
    const receipt = await confirm(() => tools.submit(command));
    let cancellation: Promise<ToolTaskSnapshot> | undefined;
    const cancel = () => {
      cancellation ??= confirm(() => tools.cancelAndDrain(receipt.id));
      void cancellation.catch(() => {});
    };
    options.signal?.addEventListener("abort", cancel, { once: true });
    let last = createPendingResults(images);
    try {
      if (options.signal?.aborted) cancel();
      let task = await tools.waitForTask(receipt.id, {
        onProgress(snapshot) {
          const data = snapshot.progress?.data;
          if (Array.isArray(data)) {
            last = data as unknown as OcrResult[];
            options.onProgress?.(last);
          }
        },
      });
      if (task.status === "cancelled") {
        cancel();
        task = await cancellation!;
      }
      if (cancellation) task = await cancellation;
      if (task.error?.code === "PLUGIN_JOB_CLEANUP_FAILED")
        throw Object.assign(new Error(task.error.message), {
          code: task.error.code,
        });
      if (Array.isArray(task.result))
        last = task.result as unknown as OcrResult[];
      else if (task.status !== "completed")
        last = replaceUnfinishedResults(
          last,
          task.status === "cancelled" ? "cancelled" : "error",
          task.error?.message ?? "OCR 任务已结束，请重试"
        );
      options.onProgress?.(last);
      return last;
    } catch (error) {
      // The synchronous recognizer API releases its input buffers on return; drain first.
      cancel();
      await cancellation;
      throw error;
    } finally {
      options.signal?.removeEventListener("abort", cancel);
    }
  };
  return {
    list: () =>
      tools.query<
        import("../../tools/smart-ocr/platform/types").OcrExtension[]
      >(PLUGIN_OCR_TOOL_ID, "list", {}),
    recognize,
    check: (config: PluginOcrEngineConfig) =>
      tools.query(
        PLUGIN_OCR_TOOL_ID,
        "check",
        jsonData(config) as ToolArguments
      ),
  };
}
