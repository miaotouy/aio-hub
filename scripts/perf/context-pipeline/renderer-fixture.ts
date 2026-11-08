// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { getContextProcessorList } from "../../../src/tools/llm-chat/core/pipeline/processor-list";
import { executeContextPipeline } from "../../../src/tools/llm-chat/core/pipeline/executeContextPipeline";
import type {
  ContextProcessor,
  PipelineContext,
} from "../../../src/tools/llm-chat/types/pipeline";
const base = "/src/";
const { createModuleLogger } = await import(base + "utils/logger.ts");
const logger = createModuleLogger("perf/context-pipeline");
/** Renderer-only synthetic comparison fixture; production scopes are assembled by the backend. */
export async function getProbeProcessors(): Promise<ContextProcessor[]> {
  const {
    sessionLoader,
    regexProcessor,
    injectionAssembler,
    recallProcessor,
    transcriptionProcessor,
    worldbookProcessor,
    tokenLimiter,
    asyncTaskProcessor,
    variableProcessor,
    messageFormatter,
    assetResolver,
  } = await import(base + "tools/llm-chat/core/context-processors/index.ts");
  return getContextProcessorList({
    sessionLoader,
    regexProcessor,
    injectionAssembler,
    recallProcessor,
    transcriptionProcessor,
    worldbookProcessor,
    tokenLimiter,
    asyncTaskProcessor,
    variableProcessor,
    messageFormatter,
    assetResolver,
  });
}
export function executeProbePipeline(
  context: PipelineContext,
  processors: ContextProcessor[]
) {
  return executeContextPipeline(context, processors, {
    logger,
    reportProcessorError: async (error, processor) =>
      logger.error("Synthetic context processor failed", {
        processorId: processor.id,
        error,
      }),
  });
}
