// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import { ContextDependencyError } from "../../../shared/chat/context-errors";
import { ContextAttachmentError } from "../context-attachment-error";
import { PresetConfigurationError } from "@aiohub/agent-preset-core";
import type {
  ContextProcessor,
  PipelineContext,
} from "../../../shared/chat/pipeline/types";
import type { ContextLogger } from "../../../shared/chat/pipeline/ports";
import {
  captureSummaryMaterial,
  markSummaryTail,
} from "../execution/summary-material";

export interface ContextPipelinePorts {
  logger: ContextLogger;
  reportProcessorError(
    error: unknown,
    processor: ContextProcessor
  ): Promise<unknown>;
}

/** Execute the selected, ordered processors using the current execution lifetime. */
export async function executeContextPipeline(
  context: PipelineContext,
  processors: ContextProcessor[],
  ports: ContextPipelinePorts
): Promise<PipelineContext> {
  const { logger } = ports;
  context.signal?.throwIfAborted();
  logger.info("开始执行上下文管道", {
    processorCount: processors.length,
    processors: processors.map((p) => p.id),
  });

  for (const processor of processors) {
    context.signal?.throwIfAborted();
    if (context.purpose === "compression") {
      if (
        [
          "primary:recall-processor",
          "primary:vcp-context-processor",
          "async-task-processor",
          "primary:token-limiter",
        ].includes(processor.id)
      )
        continue;
      if (processor.id === "message-formatter") {
        markSummaryTail(context.messages);
        const material = captureSummaryMaterial(
          context.messages,
          context.sharedData.get("compressionSelectedIds"),
          true
        );
        if (!material)
          throw new ContextDependencyError(
            "摘要材料的来源已变化，请重新发起压缩"
          );
        context.messages = material;
      }
    }
    context.onProcessorStart?.(processor);
    let trace: ((messages: PipelineContext["messages"]) => void) | undefined;
    try {
      trace = context.traceProcessor?.(processor.name, context.messages);
    } catch {
      /* diagnostic only */
    }
    try {
      logger.debug("执行处理器", { id: processor.id });
      await processor.execute(context);
    } catch (error) {
      // A cancelled owner cannot continue to another processor or dispatch a model.
      context.signal?.throwIfAborted();
      if (error instanceof Error && error.name === "AbortError") throw error;
      context.logs.push({
        processorId: processor.id,
        level: "error",
        message: error instanceof Error ? error.message : String(error),
        details:
          error instanceof ContextAttachmentError ? error.details : undefined,
      });
      await ports.reportProcessorError(error, processor);
      if (error instanceof ContextDependencyError) throw error;
      if (error instanceof PresetConfigurationError) throw error;
    } finally {
      try {
        trace?.(context.messages);
      } catch {
        /* diagnostic only */
      }
    }
    context.signal?.throwIfAborted();
  }

  logger.info("上下文管道执行完毕");
  return context;
}
