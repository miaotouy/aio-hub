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
import type { ParsedToolRequest } from "../../../shared/tool-calling/types";
import type { MethodMetadata } from "../../../services/types";
import {
  LOAD_TOOLS,
  PATCH,
  ORCHESTRATE,
  nativeBatchTools,
  supportsScriptCall,
  SCRIPT_CALL_OPTIONS,
  nativeDirectory,
} from "../../../shared/tool-calling/native-directory";
import {
  createDirectoryLoader,
  type DeclaredDirectoryMethod,
  type LoadGroup,
} from "./native-directory";
import {
  projectNativeTool,
  nativeActionRoutes,
  bindAction,
} from "../../../shared/tool-calling/native-actions";
import {
  COMPACTION_TOOL_ID,
  COMPACTION_METHOD,
  isBranchHistoryMethod,
} from "../../../shared/tool-calling/chat-runtime";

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
  loadGroup?: LoadGroup;
  bindChild?(name: string, args: ToolArguments): Promise<ParsedToolRequest>;
  parseCalls(
    calls: readonly NativeCall[],
    history?: boolean
  ): Promise<ParsedToolRequest[]>;
}

export { resolveNativeToolAdapter } from "../../../shared/chat/native-tool-adapter";

function functionName(toolId: string, method: string): string {
  if (
    toolId === COMPACTION_TOOL_ID &&
    (isBranchHistoryMethod(method) ||
      [COMPACTION_METHOD, LOAD_TOOLS, PATCH, ORCHESTRATE].includes(method))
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
  searchContext?: SearchContext,
  hasMentions = false
): NativeToolPlan {
  const targets = new Map<
    string,
    { toolId: string; label: string; method: MethodMetadata }
  >();
  let declarations: NativeDefinitions = [];
  let methodSources: NativeToolMethodSource[] = [];
  const { primary, deferred } = nativeDirectory(
    definitions,
    config,
    searchContext?.access
  );
  const search = projectSearch(primary, config, searchContext?.access);
  const declared: DeclaredDirectoryMethod[] = [];
  function addDirectoryMethod(
    tool: ToolDefinitionInput,
    method: MethodMetadata,
    callableName: string,
    authorization?: DeclaredDirectoryMethod["authorization"]
  ) {
    if (deferred.size && method.name !== LOAD_TOOLS)
      declared.push({
        toolId: tool.toolId,
        toolName: tool.toolName,
        method,
        callableName,
        authorization,
      });
  }
  // Direct-only declarations also participate in short-name disambiguation.
  const children = new Map<
    string,
    { name: string; script: boolean; label: string }[]
  >();
  if (search.targets.size) {
    declarations.push(
      searchDeclaration(search.targets, adapterId === "openai-responses")
    );
    methodSources.push(searchSource(search.targets));
    for (const { tool, method } of search.targets.values())
      addDirectoryMethod(tool, method, SEARCH_FUNCTION);
  }

  const actionRoutes = new Map<
    string,
    { route: Parameters<typeof bindAction>[0]; toolName: string }
  >();
  const historyTargets = new Map<
    string,
    { toolId: string; label: string; method: MethodMetadata }
  >();
  let contentSearch: MethodMetadata | undefined;
  function register(tool: ToolDefinitionInput, onDemand = false) {
    const projection = projectNativeTool(tool, config, onDemand);
    if (projection.content) contentSearch = projection.content;
    const declarationTool = projection.tool;
    if (projection.routes.size)
      for (const method of tool.methods) {
        if (isNativeToolMethod(method))
          historyTargets.set(functionName(tool.toolId, method.name), {
            toolId: tool.toolId,
            label: tool.toolName + " / " + (method.displayName || method.name),
            method,
          });
      }
    const routedNames = new Map<string, string>();
    for (const shown of declarationTool.methods) {
      const method =
        projection.originals.find((m) => m.name === shown.name) ?? shown;
      if (!isNativeToolMethod(method)) continue;
      const name = functionName(tool.toolId, method.name);
      const route = projection.routes.get(method.name);
      if (!onDemand) {
        const originals = route ? [...route.methods.values()] : [];
        const authorization =
          name === PATCH
            ? { toolId: "aio-file-operator", methods: ["apply_diff"] }
            : route
              ? {
                  toolId: tool.toolId,
                  methods: originals.map((original) => original.name),
                }
              : undefined;
        addDirectoryMethod(tool, shown, name, authorization);
        for (const original of originals)
          addDirectoryMethod(tool, original, name);
        if (method.name === "search_files" && projection.content)
          addDirectoryMethod(tool, projection.content, name);
      }
      if (route) {
        actionRoutes.set(name, { route, toolName: tool.toolName });
        for (const original of route.methods.values())
          routedNames.set(original.name, name);
      } else routedNames.set(method.name, name);
      const label = `${tool.toolName} / ${method.displayName || method.name}`;
      const candidate = {
        name,
        label,
        script: supportsScriptCall(tool, method),
      };
      for (const key of new Set([
        method.name,
        tool.toolId + ":" + method.name,
        name,
      ])) {
        const matches = children.get(key) ?? [];
        matches.push(candidate);
        children.set(key, matches);
      }
      targets.set(name, { toolId: tool.toolId, label, method });
      methodSources.push(nativeMethodSource(tool, method, name));
      declarations.push(
        createNativeToolDeclaration(declarationTool, shown, name, adapterId)
      );
    }
    return routedNames;
  }
  for (const tool of search.definitions) register(tool);
  const delivered = primary.slice();
  function registerBatchTools() {
    for (const tool of nativeBatchTools(delivered, config)) {
      for (const method of tool.methods) {
        if (!targets.has(method.name)) {
          register({ ...tool, methods: [method] });
        } else if (method.name === PATCH) {
          // A later load can add an action such as move. Keep earlier request snapshots intact.
          const index = declarations.findIndex(
            (d) => d.function.name === PATCH
          );
          declarations[index] = createNativeToolDeclaration(
            tool,
            method,
            PATCH,
            adapterId
          );
        }
      }
    }
  }
  registerBatchTools();
  const loadGroup = createDirectoryLoader(
    deferred,
    (tool) => {
      declarations = declarations.slice();
      methodSources = methodSources.slice();
      delivered.push(tool);
      const routed = register(tool, true);
      registerBatchTools();
      return routed;
    },
    declared,
    hasMentions
  );
  return {
    adapterId,
    get declarations() {
      return declarations;
    },
    get methodSources() {
      return methodSources;
    },
    loadGroup,
    async bindChild(name, args) {
      let fn = SEARCH_FUNCTION;
      if (name !== SEARCH_FUNCTION || !search.targets.size) {
        const matches = children.get(name);
        if (!matches?.length)
          throw new Error("本轮未声明该方法，请核对已提供的工具或先按需加载。");
        if (matches.length > 1)
          throw new Error(
            "多个工具使用了相同的方法名，请按来源选择完整函数名。" +
              SCRIPT_CALL_OPTIONS +
              matches
                .map(
                  (m) =>
                    `${m.label}（${m.script ? "可编排" : "仅脚本外直调"}）${m.name}`
                )
                .join("\n")
          );
        const [match] = matches;
        if (!match.script)
          throw new Error(
            `${match.label} 仅支持在编排脚本外直接调用，请单独发起原生工具请求。` +
              SCRIPT_CALL_OPTIONS +
              match.name
          );
        fn = match.name;
      }
      const [request] = await this.parseCalls([
        {
          id: crypto.randomUUID(),
          type: "function",
          function: { name: fn, arguments: JSON.stringify(args) },
        },
      ]);
      if (request.validation?.isValid === false)
        throw new Error(request.validation.reason);
      return request;
    },
    async parseCalls(calls, history = false) {
      let routes = actionRoutes;
      if (history) {
        // Reparse uses today's authorized methods, including those normally loaded on demand.
        for (const group of deferred.keys()) this.loadGroup?.(group);
        // A saved alias can cover fewer actions today. Keep it out of live declarations.
        routes = new Map(actionRoutes);
        for (const tool of definitions) {
          for (const route of nativeActionRoutes(tool, config)) {
            const name = functionName(tool.toolId, route.family.name);
            if (!routes.has(name))
              routes.set(name, { route, toolName: tool.toolName });
          }
        }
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
            (history ? historyTargets.get(name) : undefined) ??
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
          const route = routes.get(name);
          if (!target && !route && !searching)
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
          if (route) {
            try {
              const bound = bindAction(route.route, args);
              args = bound.args;
              if (bound.resolveWorkflow && actionRoutes.has(name))
                request.resolveUniqueWorkflow = true;
              request.toolId = route.route.family.toolId;
              request.methodName = bound.method.name;
              request.methodDisplayName = bound.method.displayName;
              request.toolName =
                route.toolName +
                " / " +
                (bound.method.displayName || bound.method.name);
            } catch (error) {
              return reject(
                error instanceof Error ? error.message : "参数无效"
              );
            }
          } else if (target) {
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
            if (args.source === undefined && search.targets.size === 1)
              args.source = [...search.targets.keys()][0];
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

export { nativeToolReplay } from "../../../shared/chat/native-tool-replay";
