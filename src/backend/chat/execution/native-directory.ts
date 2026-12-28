// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolCallConfig } from "../../../shared/agents/types";
import { isAgentMethodEnabled } from "../../../shared/tool-calling/method-policy";
import type { ToolDefinitionInput } from "../../../shared/tool-calling/protocol";
import type {
  ParsedToolRequest,
  ToolExecutionResult,
} from "../../../shared/tool-calling/types";
import type { ToolArguments } from "../../../shared/runtime/tools";
import type { MethodMetadata } from "../../../services/types";
import {
  LOAD_TOOLS,
  ORCHESTRATE,
} from "../../../shared/tool-calling/native-directory";

export type LoadGroup = (
  selection: string | ToolArguments,
  current?: ToolCallConfig
) => string[] | undefined;

export interface DeclaredDirectoryMethod {
  toolId: string;
  toolName: string;
  method: MethodMetadata;
  callableName: string;
  authorization?: { toolId: string; methods: string[] };
}

const genericQueryWords = new Set([
  "创建",
  "工具",
  "搜索",
  "查询",
  "获取",
  "执行",
  "调用",
  "加载",
  "操作",
  "添加",
  "更新",
  "删除",
  "管理",
  "查看",
  "列出",
  "使用",
  "create",
  "tool",
  "tools",
  "search",
  "query",
  "get",
  "run",
  "call",
  "load",
  "add",
  "update",
  "delete",
  "manage",
  "list",
  "use",
  "the",
  "for",
  "to",
]);

function queryWords(value: string) {
  return Array.from(
    value.matchAll(/[a-z0-9]+|(?=([\p{Script=Han}]{2}))/gu),
    (match) => match[1] || match[0]
  );
}

function scoreQuery(
  query: string,
  words: string[],
  { toolId, toolName, method }: DeclaredDirectoryMethod,
  group: string,
  identities: string[]
) {
  if (identities.some((name) => name.toLowerCase() === query)) return Infinity;
  if (!words.length) return 0;
  const fields = [
    method.name,
    method.displayName,
    toolId,
    toolName,
    group,
    ...(method.nativeDirectory?.keywords ?? []),
  ].map((field) => field?.toLowerCase() ?? "");
  const phrase = query.replace(/[_-]/g, " ");
  if (
    fields.some(
      (field) =>
        field.includes(query) || field.replace(/[_-]/g, " ").includes(phrase)
    )
  )
    return words.length + 1;
  const tokens = new Set(fields.flatMap(queryWords));
  const hits = words.filter((word) => tokens.has(word));
  // A single partial hit often names the domain while missing the requested action.
  return hits.length >= 2 ? hits.length : 0;
}

export function createDirectoryLoader(
  deferred: Map<string, ToolDefinitionInput[]>,
  register: (tool: ToolDefinitionInput) => Map<string, string>,
  declared: DeclaredDirectoryMethod[] = []
): LoadGroup {
  const catalog = Array.from(deferred, ([group, tools]) =>
    tools.flatMap((tool) =>
      tool.methods.map((method) => ({
        group,
        toolId: tool.toolId,
        toolName: tool.toolName,
        method,
        callableName: "",
        authorization: undefined,
      }))
    )
  ).flat();
  const loaded = new Map<string, string>();
  return (selection, current) => {
    const entries = [
      ...catalog,
      ...declared.map((entry) => ({
        ...entry,
        group: entry.method.nativeDirectory?.group ?? entry.toolId,
      })),
    ]
      .filter(({ toolId, method, authorization }) => {
        if (!current) return true;
        if (!current.enabled) return false;
        if (!authorization && toolId === "chat-runtime")
          return (
            method.name !== ORCHESTRATE || current.nativeOrchestration === true
          );
        const owner = authorization?.toolId ?? toolId;
        return (
          (current.toolToggles?.[owner] ?? current.defaultToolEnabled) &&
          (authorization?.methods ?? [method.name]).every((name) =>
            isAgentMethodEnabled(current, owner, name)
          )
        );
      })
      .map((entry) => {
        const key = entry.toolId + ":" + entry.method.name;
        const identities = [
          key,
          entry.method.name,
          entry.method.displayName,
          entry.callableName,
        ].filter((name): name is string => !!name);
        return { ...entry, key, identities };
      });
    if (!entries.length) return;
    const {
      group,
      groups = [],
      methods = [],
      query,
    } = typeof selection === "string" ? { group: selection } : selection;
    if (!Array.isArray(groups) || !Array.isArray(methods)) return;
    const wanted = new Set<string>();
    const direct = new Set<string>();
    const select = (entry: (typeof entries)[number]) => {
      if (entry.callableName) direct.add(entry.callableName);
      else wanted.add(entry.key);
    };
    for (const g of group === undefined ? groups : [...groups, group]) {
      if (typeof g !== "string" || !deferred.has(g)) return;
      for (const entry of entries)
        if (entry.group === g && !entry.callableName) select(entry);
    }
    for (const name of methods) {
      if (typeof name !== "string" || !name.trim()) return;
      const matches = entries.filter((entry) =>
        entry.identities.includes(name)
      );
      if (
        !matches.length ||
        (matches.length > 1 && !matches.every((m) => m.callableName === name))
      )
        return;
      select(matches[0]);
    }
    if (query !== undefined) {
      if (typeof query !== "string" || !query.trim()) return;
      const q = query.trim().toLowerCase();
      const words = [...new Set(queryWords(q))].filter(
        (word) => !genericQueryWords.has(word)
      );
      const scores = entries.map((entry) =>
        scoreQuery(q, words, entry, entry.group, entry.identities)
      );
      const best = Math.max(...scores);
      if (!(best > 0)) return;
      entries.forEach((e, i) => {
        if (scores[i] === best) select(e);
      });
    }
    if (!wanted.size && !direct.size) return;
    const keys = new Set<string>();
    for (const tools of deferred.values())
      for (const tool of tools) {
        const selected = tool.methods.filter((m) =>
          wanted.has(tool.toolId + ":" + m.name)
        );
        const next = selected.filter(
          (m) => !loaded.has(tool.toolId + ":" + m.name)
        );
        if (next.length) {
          const routed = register({ ...tool, methods: next });
          for (const m of next)
            loaded.set(
              tool.toolId + ":" + m.name,
              tool.toolId + ":" + (routed.get(m.name) ?? m.name)
            );
        }
        for (const m of selected)
          keys.add(loaded.get(tool.toolId + ":" + m.name)!);
      }
    return [...keys, ...direct];
  };
}

export function isLoadRequest(request: ParsedToolRequest) {
  return request.toolId === "chat-runtime" && request.methodName === LOAD_TOOLS;
}
export function loadCallResult(
  request: ParsedToolRequest,
  load: LoadGroup,
  current?: ToolCallConfig
): ToolExecutionResult {
  const keys =
    request.validation?.isValid !== false &&
    request.nativeArgs &&
    load(request.nativeArgs, current);
  return {
    requestId: request.requestId,
    toolName: request.toolName,
    status: keys ? "success" : "error",
    result: keys
      ? "后续步骤请直接调用：" + keys.join("、") + "。"
      : "未匹配可用方法。请用目录中的组名、唯一方法名、工具ID:方法名，或更具体的用途。",
    durationMs: 0,
  };
}
