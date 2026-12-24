// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { ToolCallConfig } from "../../../shared/agents/types";
import type { AgentKnowledgeAccess } from "../../../shared/knowledge/types";
import {
  SEARCH_FUNCTION,
  projectSearch,
  searchDeclaration,
  searchSource,
  bindSearch,
} from "../../../shared/tool-calling/semantic-search";
import { createHash } from "node:crypto";
import {
  createNativeToolDeclaration,
  isNativeToolMethod,
  nativeFunctionName,
  nativeMethodSource,
  type NativeToolMethodSource,
} from "../../../shared/tool-calling/native-declarations";
import type {
  LlmMessage,
  LlmRequestOptions,
  LlmResponse,
} from "../../../llm-apis/types";
import type { ToolArguments } from "../../../shared/runtime/tools";
import type { ToolDefinitionInput } from "../../../shared/tool-calling/protocol";
import type {
  ParsedToolRequest,
  ToolExecutionResult,
} from "../../../shared/tool-calling/types";
import type { MethodMetadata } from "../../../services/types";
import {
  LOAD_TOOLS,
  nativeDirectory,
  projectFileSearch,
} from "./native-directory";
import { COMPACTION_TOOL_ID, COMPACTION_METHOD } from "./agent-compaction";

type NativeCall = NonNullable<LlmResponse["toolCalls"]>[number];
type NativeDefinitions = NonNullable<LlmRequestOptions["tools"]>;

export interface SearchContext {
  access?: AgentKnowledgeAccess;
  resolveScope(names?: string[]): Promise<string[]>;
}
export interface NativeToolPlan {
  adapterId: NonNullable<LlmRequestOptions["managedNativeTools"]>;
  declarations: NativeDefinitions;
  methodSources?: NativeToolMethodSource[];
  loadGroup?(group: string): boolean;
  parseCalls(
    calls: readonly NativeCall[],
    history?: boolean
  ): Promise<ParsedToolRequest[]>;
}

export { resolveNativeToolAdapter } from "../../../shared/chat/native-tool-adapter";

function functionName(toolId: string, method: string): string {
  if (
    toolId === COMPACTION_TOOL_ID &&
    (method === COMPACTION_METHOD || method === LOAD_TOOLS)
  )
    return method;
  const hash = createHash("sha256")
    .update(JSON.stringify([toolId, method]))
    .digest("hex")
    .slice(0, 12);
  return nativeFunctionName(toolId, method, hash);
}

export function createNativeToolPlan(
  adapterId: NativeToolPlan["adapterId"],
  definitions: ToolDefinitionInput[],
  config?: ToolCallConfig,
  searchContext?: SearchContext
): NativeToolPlan {
  const targets = new Map<
    string,
    { toolId: string; label: string; method: MethodMetadata }
  >();
  let declarations: NativeDefinitions = [];
  let methodSources: NativeToolMethodSource[] = [];
  const search = projectSearch(definitions, config, searchContext?.access);
  if (search.targets.size) {
    declarations.push(
      searchDeclaration(search.targets, adapterId === "openai-responses")
    );
    methodSources.push(searchSource(search.targets));
  }
  const { primary, deferred } = nativeDirectory(search.definitions, config);
  const loaded = new Set<string>();
  let contentSearch: MethodMetadata | undefined;
  function register(tool: ToolDefinitionInput) {
    const projected = projectFileSearch(tool, config);
    if (projected.content) contentSearch = projected.content;
    tool = projected.tool;
    for (const method of tool.methods) {
      if (!isNativeToolMethod(method)) continue;
      const name = functionName(tool.toolId, method.name);
      const label = `${tool.toolName} / ${method.displayName || method.name}`;
      targets.set(name, { toolId: tool.toolId, label, method });
      methodSources.push(nativeMethodSource(tool, method, name));
      declarations.push(
        createNativeToolDeclaration(tool, method, name, adapterId)
      );
    }
  }
  for (const tool of primary) register(tool);
  return {
    adapterId,
    get declarations() {
      return declarations;
    },
    get methodSources() {
      return methodSources;
    },
    loadGroup(group) {
      const tools = deferred.get(group);
      if (!tools) return false;
      if (!loaded.has(group)) {
        loaded.add(group);
        // Keep earlier request snapshots intact and append to the stable prefix.
        declarations = declarations.slice();
        methodSources = methodSources.slice();
        for (const tool of tools) register(tool);
      }
      return true;
    },
    async parseCalls(calls, history = false) {
      if (history) {
        // Reparse uses today's authorized methods, including those normally loaded on demand.
        for (const group of deferred.keys()) this.loadGroup?.(group);
      }
      const ids = new Set<string>();
      for (const call of calls) {
        if (!call.id?.trim() || ids.has(call.id))
          throw new Error(
            "模型返回了缺失或重复的工具调用 ID。请重试或更换模型。"
          );
        ids.add(call.id);
      }
      return Promise.all(
        calls.map(async (call) => {
          const { name, arguments: rawBlock } = call.function;
          const target =
            targets.get(name) ??
            (history &&
            contentSearch &&
            name === functionName("aio-file-operator", "search_content")
              ? {
                  toolId: "aio-file-operator",
                  label: "文件交互工具 / 搜索文件内容",
                  method: contentSearch,
                }
              : undefined);
          const request: ParsedToolRequest = {
            requestId: call.id,
            toolId: target?.toolId ?? "",
            methodName: target?.method.name ?? "",
            toolName: target?.label ?? name,
            methodDisplayName: target?.method.displayName,
            rawBlock,
            args: {},
          };
          const reject = (reason: string): ParsedToolRequest => ({
            ...request,
            validation: { isValid: false, reason },
          });
          const searching = name === SEARCH_FUNCTION && search.targets.size > 0;
          if (!target && !searching)
            return reject("模型请求了本轮未声明的工具方法");
          let args: ToolArguments;
          try {
            const value: unknown = JSON.parse(rawBlock);
            if (!value || typeof value !== "object" || Array.isArray(value))
              return reject("工具参数须为 JSON 对象");
            args = value as ToolArguments;
          } catch {
            return reject("工具参数不是有效的 JSON");
          }
          if (target) {
            const allowed = new Set(
              target.method.parameters.map((param) => param.name)
            );
            if (Object.keys(args).some((key) => !allowed.has(key)))
              return reject("工具请求包含未声明的参数");
            if (
              contentSearch &&
              target.toolId === "aio-file-operator" &&
              target.method.name === "search_files"
            ) {
              if (args.query !== undefined) {
                request.methodName = contentSearch.name;
                request.methodDisplayName = contentSearch.displayName;
              } else if (
                args.pattern === undefined ||
                args.extensions !== undefined ||
                args.includeHidden !== undefined ||
                args.caseSensitive !== undefined
              )
                return reject(
                  "请提供文件名 pattern；正文过滤选项需同时传 query"
                );
            }
          } else {
            const match =
              typeof args.source === "string" &&
              search.targets.get(args.source);
            if (!match)
              return reject(
                `请指定本轮可用的搜索来源：${[...search.targets.keys()].join("、")}`
              );
            request.toolId = match.tool.toolId;
            request.methodName = match.method.name;
            request.toolName = `${match.tool.toolName} / ${match.method.displayName || match.method.name}`;
            request.methodDisplayName = match.method.displayName;
            try {
              args = await bindSearch(match, args, searchContext?.resolveScope);
            } catch (error) {
              return reject(
                error instanceof Error ? error.message : "搜索范围解析失败"
              );
            }
          }
          request.nativeArgs = args;
          request.args = Object.fromEntries(
            Object.entries(args).map(([key, value]) => [
              key,
              typeof value === "string" ? value : JSON.stringify(value),
            ])
          );
          return request;
        })
      );
    },
  };
}

function toolInput(call: NativeCall): ToolArguments {
  try {
    const input = JSON.parse(call.function.arguments);
    if (input && typeof input === "object" && !Array.isArray(input))
      return input;
  } catch {
    // The tool cycle already records malformed arguments as an error result.
  }
  return {};
}

/** The same paired replay is used in the live loop and from a saved branch. */
export function nativeReplayTokenText(messages: readonly LlmMessage[]): string {
  return messages
    .map((message) => {
      const body =
        typeof message.content === "string"
          ? message.content
          : message.content
              .map((part) => {
                switch (part.type) {
                  case "text":
                  case "reasoning":
                    return part.text;
                  case "tool_use":
                    return (
                      part.toolName +
                      "\n" +
                      (part.rawArguments ?? JSON.stringify(part.toolInput))
                    );
                  case "tool_result":
                    return (
                      (part.toolName ?? "") +
                      "\n" +
                      (typeof part.toolResultContent === "string"
                        ? part.toolResultContent
                        : nativeReplayTokenText([
                            { role: "tool", content: part.toolResultContent },
                          ]))
                    );
                  default:
                    return "";
                }
              })
              .join("\n");
      return body + (message.reasoningContent ?? "");
    })
    .join("\n");
}

export function nativeToolReplay(
  adapterId: NativeToolPlan["adapterId"],
  response: LlmResponse,
  calls: readonly NativeCall[],
  results: readonly ToolExecutionResult[]
): LlmMessage[] {
  const byId = new Map(results.map((result) => [result.requestId, result]));
  const assistant: LlmMessage = {
    role: "assistant",
    content: [
      ...(response.content
        ? [{ type: "text" as const, text: response.content }]
        : []),
      ...calls.map((call) => ({
        type: "tool_use" as const,
        toolUseId: call.syntheticId ? "" : call.id,
        toolName: call.function.name,
        toolInput: toolInput(call),
        rawArguments: call.function.arguments,
      })),
    ],
    reasoningContent: response.reasoningContent,
    reasoningArtifacts: response.reasoningArtifacts,
  };
  const outputs = calls.map((call) => {
    const result = byId.get(call.id);
    if (!result)
      throw new Error("工具执行结果缺失，请检查本次对话的工具状态。");
    return {
      type: "tool_result" as const,
      toolResultId: call.syntheticId ? "" : call.id,
      toolName: call.function.name,
      toolResultContent:
        result.status === "success"
          ? result.result
          : JSON.stringify({ status: result.status, error: result.result }),
      isError: result.status !== "success" || undefined,
    };
  });
  if (
    adapterId === "anthropic-messages" ||
    adapterId === "gemini-generate-content"
  ) {
    return [assistant, { role: "tool", content: outputs }];
  }
  return [
    assistant,
    ...outputs.map((output): LlmMessage => ({
      role: "tool",
      toolCallId: output.toolResultId,
      content: output.toolResultContent,
    })),
  ];
}
