// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { BackendDistilleryExecution } from "./execution";
import { distilleryToolMethods } from "../../shared/web-distillery/tool-methods";
import {
  formatFetchResult,
  formatSearchResults,
} from "../../shared/web-distillery/formatters";
import { distilleryObject } from "../../shared/web-distillery/operation";
import { DistilleryError } from "../../shared/web-distillery/errors";
import { BrowserCaptureError } from "../../background-runtime/host/browser";
import { HtmlExtractionError } from "../../shared/web-distillery/extraction";
import { DeepSeekToolsError } from "../../llm-apis/adapters/deepseek/tool-protocol";
import { DistilleryDataError } from "./document-file";
import { DistillerySettingsError } from "./settings";
import {
  ToolRuntimeError,
  type ToolCallContext,
  type ToolMethod,
  type ToolService,
} from "../tools/types";
import type {
  JsonValue,
  ToolArguments,
  ToolMethodDescriptor,
} from "../../shared/runtime/tools";
const context = (ctx: ToolCallContext) => ({
  signal: ctx.signal,
  reportStatus: (message: string) => ctx.reportProgress(message),
});
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value));
async function mapped<T>(
  ctx: ToolCallContext,
  action: () => Promise<T>
): Promise<T> {
  try {
    return await action();
  } catch (cause) {
    ctx.signal.throwIfAborted();
    if (cause instanceof ToolRuntimeError) throw cause;
    if (
      cause instanceof DistilleryError ||
      cause instanceof BrowserCaptureError ||
      cause instanceof HtmlExtractionError ||
      cause instanceof DeepSeekToolsError ||
      cause instanceof DistilleryDataError ||
      cause instanceof DistillerySettingsError
    )
      throw new ToolRuntimeError(cause.code, cause.message);
    throw new ToolRuntimeError(
      "DISTILLERY_FAILED",
      "网页任务执行失败，请检查地址、网络或渠道设置后重试"
    );
  }
}
function summary(args: ToolArguments): ToolArguments {
  const value = args.options ?? args.source ?? args;
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const v = value as ToolArguments;
  return Object.fromEntries(
    ["url", "engine", "format", "query", "count", "fileName"].flatMap((k) =>
      typeof v[k] === "string" || typeof v[k] === "number" ? [[k, v[k]!]] : []
    )
  );
}
/** Public Agent text methods and private workspace data methods share the same owned execution chain. */
export function createDistilleryTool(
  execution: BackendDistilleryExecution
): ToolService {
  const publicMethods: ToolMethod[] = distilleryToolMethods.map((metadata) => ({
    metadata: {
      ...structuredClone(metadata),
      executionMode: "async",
      asyncConfig: { hasProgress: true, cancellable: true },
    },
    timeoutMs: null,
    completionBound: true,
    summarizeRequest: summary,
    invoke: (args, ctx) =>
      mapped(ctx, async () => {
        if (metadata.name === "searchWeb")
          return formatSearchResults(
            (await execution.searchWeb(args, context(ctx))).results
          );
        const engines: Record<string, "fast" | "smart" | "jina"> = {
          quickFetch: "fast",
          smartExtract: "smart",
          jinaFetch: "jina",
        };
        return formatFetchResult(
          await execution.fetchPage(
            {
              ...args,
              ...(engines[metadata.name]
                ? { engine: engines[metadata.name] }
                : {}),
            },
            context(ctx)
          )
        );
      }),
  }));
  const method = (
    name: string,
    parameter: string,
    invoke: (value: unknown, ctx: ToolCallContext) => Promise<unknown>
  ): ToolMethod => ({
    metadata: {
      name,
      agentCallable: false,
      executionMode: "async",
      asyncConfig: { hasProgress: true, cancellable: true },
      parameters: [{ name: parameter, type: "object", required: true }],
      returnType: "object",
    } satisfies ToolMethodDescriptor,
    timeoutMs: null,
    completionBound: true,
    summarizeRequest: summary,
    invoke: (args, ctx) =>
      mapped(ctx, async () => {
        const input = distilleryObject(args, [parameter]);
        return json(await invoke(input[parameter], ctx));
      }),
  });
  return {
    id: "web-distillery",
    name: "网页蒸馏室",
    description: "网页正文提取与来源搜索",
    methods: [
      ...publicMethods,
      method("fetchPageData", "options", (v, ctx) =>
        execution.fetchPage(v, context(ctx))
      ),
      method("searchWebData", "options", (v, ctx) =>
        execution.searchWeb(v, context(ctx))
      ),
      method("extractContentData", "options", (v, ctx) =>
        execution.extractContent(v, context(ctx))
      ),
      method("fetchSourceData", "source", (v, ctx) =>
        execution.fetchSource(v, context(ctx))
      ),
    ],
  };
}
