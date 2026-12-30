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
  COMPACTION_METHOD,
  isBranchHistoryMethod,
} from "../../../shared/tool-calling/chat-runtime";
import {
  LOAD_TOOLS,
  ORCHESTRATE,
} from "../../../shared/tool-calling/native-directory";

type DirectoryMatch =
  | { state: "candidate"; selector: string; label: string }
  | { state: "loaded" | "declared"; name: string; label: string };

export type LoadGroup = (
  selection: string | ToolArguments,
  current?: ToolCallConfig
) => DirectoryMatch[] | undefined;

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
  const keywords = (method.nativeDirectory?.keywords ?? []).map((k) =>
    k.toLowerCase()
  );
  const fields = [method.name, method.displayName, ...keywords].map(
    (field) => field?.toLowerCase() ?? ""
  );
  const phrase = query.replace(/[_-]/g, " ");
  if (fields.some((field) => field.replace(/[_-]/g, " ") === phrase))
    return words.length + 2;
  if (
    keywords.some((keyword) => keyword.length >= 4 && query.includes(keyword))
  )
    return words.length + 1;
  // Keep short, contiguous terms discoverable without loading broad matches.
  if (fields.some((field) => field.includes(query))) return words.length;
  const tokens = new Set(
    [
      ...fields,
      toolId.toLowerCase(),
      toolName.toLowerCase(),
      group.toLowerCase(),
    ].flatMap(queryWords)
  );
  const hits = words.filter((word) => tokens.has(word));
  // A single partial hit often names the domain while missing the requested action.
  return hits.length >= 2 ? hits.length : 0;
}

export function createDirectoryLoader(
  deferred: Map<string, ToolDefinitionInput[]>,
  register: (tool: ToolDefinitionInput) => Map<string, string>,
  declared: DeclaredDirectoryMethod[] = [],
  hasMentions = false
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
        if (!authorization && toolId === "chat-runtime") {
          if (isBranchHistoryMethod(method.name))
            return hasMentions || current.branchHistory === true;
          return (
            method.name !== ORCHESTRATE || current.nativeOrchestration === true
          );
        }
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
          loaded.get(key),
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
    type Entry = (typeof entries)[number];
    const results: DirectoryMatch[] = [];
    const names = new Set<string>();
    const label = (e: Entry) =>
      e.toolId === "chat-runtime" && e.method.name === COMPACTION_METHOD
        ? "压缩当前对话，用交接摘要替代早期上下文"
        : e.toolName + " / " + (e.method.displayName || e.method.name);
    const candidates = new Map<string, Entry>();
    const suggest = (items: Entry[]) => {
      for (const item of items) candidates.set(item.key, item);
    };
    const add = (e: Entry, name: string, state: "loaded" | "declared") => {
      if (names.has(name)) return;
      names.add(name);
      results.push({ state, name, label: label(e) });
    };
    const select = (entry: Entry) => {
      if (entry.callableName) add(entry, entry.callableName, "declared");
      else wanted.add(entry.key);
    };
    const queryGroup =
      typeof query === "string" &&
      deferred.has(query.trim()) &&
      !entries.some((entry) => entry.identities.includes(query.trim()))
        ? query.trim()
        : undefined;
    const requestedGroups =
      group === undefined ? [...groups] : [...groups, group];
    if (queryGroup) requestedGroups.push(queryGroup);
    for (const g of requestedGroups) {
      if (typeof g !== "string" || !deferred.has(g)) return;
      for (const entry of entries)
        if (entry.group === g && !entry.callableName) select(entry);
    }
    for (const name of methods) {
      if (typeof name !== "string" || !name.trim()) return;
      const matches = entries.filter((entry) =>
        entry.identities.includes(name)
      );
      if (!matches.length) return;
      if (
        matches.length > 1 &&
        !matches.every((m) => (m.callableName || loaded.get(m.key)) === name)
      )
        suggest(matches);
      else select(matches[0]);
    }
    if (query !== undefined && !queryGroup) {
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
      const top = entries.filter((_, i) => scores[i] === best);
      // Overlapping bigrams and tool names establish a topic, not an action.
      const sameFunction = top.every(
        (entry) =>
          (entry.callableName || loaded.get(entry.key))?.toLowerCase() === q
      );
      if (best <= words.length || (top.length > 1 && !sameFunction))
        suggest(top);
      else select(top[0]);
    }
    const byKey = new Map(entries.map((entry) => [entry.key, entry]));
    for (const tools of deferred.values())
      for (const tool of tools) {
        const selected = tool.methods.filter((m) =>
          wanted.has(tool.toolId + ":" + m.name)
        );
        const next = selected.filter(
          (m) => !loaded.has(tool.toolId + ":" + m.name)
        );
        const routed = next.length
          ? register({ ...tool, methods: next })
          : undefined;
        for (const m of selected) {
          const key = tool.toolId + ":" + m.name;
          const name = routed?.get(m.name) ?? loaded.get(key);
          if (!name) continue;
          add(byKey.get(key)!, name, loaded.has(key) ? "declared" : "loaded");
          loaded.set(key, name);
        }
      }
    for (const entry of candidates.values()) {
      const name = entry.callableName || loaded.get(entry.key);
      if (name && names.has(name)) continue;
      results.push({
        state: "candidate",
        selector: entry.key,
        label: label(entry),
      });
    }
    return results.length ? results : undefined;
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
  const matches =
    request.validation?.isValid !== false &&
    request.nativeArgs &&
    load(request.nativeArgs, current);
  const lines: string[] = [];
  const choices: string[] = [];
  for (const match of matches || []) {
    if (match.state === "candidate")
      choices.push(match.selector + " · " + match.label);
    else
      lines.push(
        (match.state === "loaded" ? "已加载 " : "已声明 ") +
          match.name +
          " · " +
          match.label
      );
  }
  if (choices.length)
    lines.push(
      "以下为候选方法，请核对用途后将所需标识传给 load_tools 的 methods。",
      ...choices
    );
  return {
    requestId: request.requestId,
    toolName: request.toolName,
    status: matches ? "success" : "error",
    result:
      lines.join("\n") ||
      "未匹配可用方法。请用目录中的组名、唯一方法名、工具ID:方法名，或更具体的用途。",
    durationMs: 0,
  };
}
