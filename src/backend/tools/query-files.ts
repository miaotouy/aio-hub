// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { JsonValue, ToolArguments } from "../../shared/runtime/tools";
import type { BackendToolRegistry } from "./registry";
import { ToolRuntimeError, type ToolService } from "./types";

const collections = new Map([
  ["aio-file-operator:search_files", "hits"],
  ["aio-file-operator:search_content", "matches"],
  ["aio-file-operator:inspect", "entries"],
  ["agent-assets:query_assets", "items"],
  ["web-distillery:searchWeb", "results"],
]);

/** Combined requests require both original grants and approval rules. */
export function companionMethod(
  tool: string,
  method: string,
  args: ToolArguments
) {
  if (
    tool === "sub-agent" &&
    method === "get_task_status" &&
    args.activity !== undefined
  )
    return [tool, "get_task_activity"] as const;
  if (args.saveResult === true && collections.has(`${tool}:${method}`))
    return ["aio-file-operator", "write"] as const;
}

/** Keep the normal receipt by default. Run the write after the read has released its directory lane. */
export function enableQueryFiles(
  tool: ToolService,
  registry: BackendToolRegistry
) {
  for (const method of tool.methods) {
    const { name } = method.metadata;
    const key = collections.get(`${tool.id}:${name}`);
    if (!key) continue;
    method.metadata = {
      ...method.metadata,
      parameters: [
        ...method.metadata.parameters,
        {
          name: "saveResult",
          type: "boolean",
          required: false,
          description: `${name === "inspect" ? "仅 list。" : ""}批量处理时保存本页 JSON，脚本直接读 relativePath 的 ${key} 数组，回执给出字段名`,
        },
      ],
    };
    const invoke = method.invoke;
    method.invoke = async (args, context) => {
      if (args.saveResult !== true) return invoke(args, context);
      if (!context.chatSessionId || !context.agent)
        throw new ToolRuntimeError(
          "INVALID_ARGUMENTS",
          "保存查询结果需要当前聊天工作区"
        );
      if (name === "inspect" && args.mode !== "list")
        throw new ToolRuntimeError(
          "INVALID_ARGUMENTS",
          "保存目录清单请使用 mode=list"
        );
      const result = await invoke(args, context);
      if (!result || typeof result !== "object" || Array.isArray(result))
        return result;
      const data = tool.id === "aio-file-operator" ? result.data : result;
      if (!data || typeof data !== "object" || Array.isArray(data))
        return result;
      const rows = data[key];
      if (!Array.isArray(rows)) return result;
      const target = `.results/${randomUUID()}.json`;
      // The parent invocation checked both method grants. File policy and path approval still apply.
      const saved = (await registry.execute(
        "aio-file-operator",
        "write",
        {
          mode: "write",
          path: target,
          content: JSON.stringify(data),
        },
        { ...context, settings: {}, beforeInvoke: undefined },
        "protocol"
      )) as { data: { path: string } };
      const relativePath = `.results/${path.basename(saved.data.path)}`;
      const first = rows[0];
      const receipt: Record<string, JsonValue> = {
        result: `workspace:${relativePath}`,
        relativePath,
        count: rows.length,
        key,
        ...(first && typeof first === "object" && !Array.isArray(first)
          ? {
              fields: Object.keys(first),
              // Log formats vary. One bounded search snippet lets scripts parse the actual format.
              ...(key === "matches" ? { sample: first } : {}),
            }
          : {}),
      };
      for (const field of [
        "total",
        "next_offset",
        "stopReason",
        "truncated",
        "warnings",
        "usage",
      ]) {
        if (data[field] !== undefined) receipt[field] = data[field];
      }
      return receipt;
    };
  }
  return tool;
}
