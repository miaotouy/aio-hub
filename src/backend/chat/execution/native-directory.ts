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
import { LOAD_TOOLS } from "../../../shared/tool-calling/native-directory";

export type LoadGroup = (
  selection: string | ToolArguments,
  current?: ToolCallConfig
) => string[] | undefined;

export function createDirectoryLoader(
  deferred: Map<string, ToolDefinitionInput[]>,
  register: (tool: ToolDefinitionInput) => Map<string, string>
): LoadGroup {
  const catalog = Array.from(deferred, ([group, tools]) =>
    tools.flatMap((tool) =>
      tool.methods.map((method) => ({
        group,
        tool,
        method,
        key: tool.toolId + ":" + method.name,
      }))
    )
  ).flat();
  const loaded = new Map<string, string>();
  return (selection, current) => {
    const entries = current
      ? catalog.filter(
          ({ tool, method }) =>
            current.enabled &&
            (current.toolToggles?.[tool.toolId] ??
              current.defaultToolEnabled) &&
            isAgentMethodEnabled(current, tool.toolId, method.name)
        )
      : catalog;
    if (!entries.length) return;
    const {
      group,
      groups = [],
      methods = [],
      query,
    } = typeof selection === "string" ? { group: selection } : selection;
    if (!Array.isArray(groups) || !Array.isArray(methods)) return;
    const wanted = new Set<string>();
    for (const g of group === undefined ? groups : [...groups, group]) {
      if (typeof g !== "string" || !deferred.has(g)) return;
      for (const e of entries) if (e.group === g) wanted.add(e.key);
    }
    for (const name of methods) {
      if (typeof name !== "string" || !name.trim()) return;
      const matches = entries.filter(
        (e) =>
          e.key === name ||
          e.method.name === name ||
          e.method.displayName === name
      );
      if (matches.length !== 1) return;
      wanted.add(matches[0].key);
    }
    if (query !== undefined) {
      if (typeof query !== "string" || !query.trim()) return;
      const q = query.trim().toLowerCase();
      const words = [
        ...q.matchAll(/[a-z0-9_-]+|(?=([\p{Script=Han}]{2}))/gu),
      ].map((m) => m[1] || m[0]);
      const scores = entries.map(({ group, method, tool, key }) => {
        const label = [
          key,
          method.displayName,
          tool.toolName,
          group,
          ...(method.nativeDirectory?.keywords ?? []),
        ]
          .join(" ")
          .toLowerCase();
        if (label.includes(q)) return 100;
        return words.filter((w) => label.includes(w)).length;
      });
      const best = Math.max(...scores);
      if (!(best > 0)) return;
      entries.forEach((e, i) => {
        if (scores[i] === best) wanted.add(e.key);
      });
    }
    if (!wanted.size) return;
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
    return [...keys];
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
      ? "已加载 " + keys.join("、") + "，请直接调用。"
      : "请用目录中的组名、唯一方法名或关键词。遇到同名方法时请按组加载。",
    durationMs: 0,
  };
}
