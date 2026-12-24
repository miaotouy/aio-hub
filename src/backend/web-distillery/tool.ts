// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import {
  fetchEngineCatalog,
  getFetchEngine,
  type FetchEngineId,
} from "../../shared/web-distillery/catalog";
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
import { JsonDocumentError } from "../storage/json-document";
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
      cause instanceof JsonDocumentError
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
  const preview = Object.fromEntries(
    ["url", "engine", "format", "query", "count", "fileName"].flatMap((k) =>
      typeof v[k] === "string" || typeof v[k] === "number" ? [[k, v[k]!]] : []
    )
  );
  // Keep the task summary within 16 KiB while sending the full search to DeepSeek.
  if (typeof preview.query === "string" && preview.query.length > 512)
    preview.query =
      preview.query.slice(0, 512).replace(/[\ud800-\udbff]$/, "") + "…";
  return preview;
}
function allowedEngines(value: unknown): FetchEngineId[] | undefined {
  if (value === undefined) return;
  if (
    !Array.isArray(value) ||
    value.some((id) => typeof id !== "string" || !getFetchEngine(id))
  )
    throw new ToolRuntimeError(
      "INVALID_AGENT_POLICY",
      "请检查该智能体允许的网页提取引擎"
    );
  return value as FetchEngineId[];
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
    timeoutPolicy: "domain" as const,
    completionBound: true,
    summarizeRequest: summary,
    invoke: (args, ctx) =>
      mapped(ctx, async () => {
        const request = { ...args };
        delete request.allowedEngines;
        if (metadata.name === "searchWeb") {
          delete request.saveResult;
          const { results } = await execution.searchWeb(request, context(ctx));
          if (args.saveResult === true && ctx.chatSessionId) {
            return json({
              results:
                request.needContent === true
                  ? results
                  : results.map(({ content: _content, ...summary }) => summary),
            });
          }
          return formatSearchResults(results, request.needContent === true);
        }
        const { findText, startOffset = 0, ...fetchOptions } = request;
        if (
          (findText !== undefined &&
            (typeof findText !== "string" || !findText.trim())) ||
          typeof startOffset !== "number" ||
          !Number.isSafeInteger(startOffset) ||
          startOffset < 0
        )
          throw new DistilleryError(
            "INVALID_ARGUMENTS",
            "请输入原文短语或非负整数阅读位置"
          );
        return formatFetchResult(
          await execution.fetchPage(
            fetchOptions,
            context(ctx),
            ctx.agent ? allowedEngines(ctx.settings.allowedEngines) : undefined
          ),
          { findText, startOffset }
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
    timeoutPolicy: "domain" as const,
    completionBound: true,
    summarizeRequest: summary,
    invoke: (args, ctx) =>
      mapped(ctx, async () => {
        const request = { ...args };
        delete request.allowedEngines;
        const input = distilleryObject(request, [parameter]);
        return json(await invoke(input[parameter], ctx));
      }),
  });
  return {
    id: "web-distillery",
    name: "网页蒸馏室",
    description: "网页正文提取与来源搜索",
    settingsFields: [
      {
        name: "allowedEngines",
        label: "允许的提取引擎",
        type: "array",
        defaultValue: fetchEngineCatalog.map(({ id }) => id),
        options: fetchEngineCatalog.map(({ id, name, cloud, browser }) => ({
          value: id,
          label: `${name}（${cloud ? "云端" : browser ? "本地浏览器" : "本地 HTTP"}）`,
        })),
        description:
          "选择此智能体可使用的引擎。清空所选引擎会停用网页正文提取。",
      },
    ],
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
