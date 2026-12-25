// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolCallConfig } from "../../../shared/agents/types";
import type { ToolDefinitionInput } from "../../../shared/tool-calling/protocol";
import type {
  ParsedToolRequest,
  ToolExecutionResult,
} from "../../../shared/tool-calling/types";
import { isNativeToolMethod } from "../../../shared/tool-calling/native-declarations";

export const LOAD_TOOLS = "load_tools";
const groups = new Map([
  ["aio-file-operator:get_working_directory", "workspace"],
  ["aio-file-operator:create_directory", "workspace"],
  ["aio-file-operator:get_media_path", "workspace"],
  ["process:shell_session", "shell_session"],
  ["sub-agent:get_task_status", "tasks"],
  ["sub-agent:get_task_activity", "tasks"],
  ["sub-agent:send_task_message", "tasks"],
  ["sub-agent:cancel_task", "tasks"],
  ["comfyui:list_workflows", "workflows"],
  ["comfyui:get_workflow_parameters", "workflows"],
  ["media-generator:agent:list_models", "models"],
  ["media-generator:agent:get_model_parameters", "models"],
  ["media-generator:agent:get_task_status", "models"],
]);

/** Partition the already authorized native catalog once. Custom descriptions stay visible. */
export function nativeDirectory(
  definitions: ToolDefinitionInput[],
  config?: ToolCallConfig
) {
  const deferred = new Map<string, ToolDefinitionInput[]>();
  const primary: ToolDefinitionInput[] = [];
  let count = 0;
  for (const tool of definitions) {
    const methods = [];
    const byGroup = new Map<string, ToolDefinitionInput>();
    for (const method of tool.methods) {
      const key = `${tool.toolId}:${method.name}`;
      const group = groups.get(key);
      if (
        !group ||
        !isNativeToolMethod(method) ||
        config?.overrides?.[tool.toolId]?.enabled ||
        config?.overrides?.[key]?.enabled
      ) {
        methods.push(method);
        continue;
      }
      let part = byGroup.get(group);
      if (!part) {
        part = { ...tool, methods: [] };
        byGroup.set(group, part);
        const batch = deferred.get(group) ?? [];
        batch.push(part);
        deferred.set(group, batch);
      }
      part.methods.push(method);
      count++;
    }
    if (methods.length) primary.push({ ...tool, methods });
  }
  // Tiny catalogs and single-step agents gain nothing from a discovery round.
  if (count < 3 || !primary.length || config?.maxIterations === 1)
    return {
      primary: definitions,
      deferred: new Map<string, ToolDefinitionInput[]>(),
    };
  const guide = Array.from(
    deferred,
    ([key, tools]) =>
      `${key}: ${tools.flatMap((t) => t.methods.map((m) => m.displayName || m.name)).join("、")}`
  ).join("；");
  primary.push({
    toolId: "chat-runtime",
    toolName: "按需工具",
    methods: [
      {
        name: LOAD_TOOLS,
        displayName: "加载工具",
        agentCallable: true,
        returnType: "object",
        description: `需要以下操作时先加载对应组，后续步骤直接调用。${guide}`,
        parameters: [
          {
            name: "group",
            type:
              deferred.size > 1
                ? Array.from(deferred.keys(), (g) => `'${g}'`).join(" | ")
                : "string",
            required: true,
          },
        ],
      },
    ],
  });
  return { primary, deferred };
}

export function isLoadRequest(request: ParsedToolRequest) {
  return request.toolId === "chat-runtime" && request.methodName === LOAD_TOOLS;
}
export function loadCallResult(
  request: ParsedToolRequest,
  load: (group: string) => boolean
): ToolExecutionResult {
  const group = request.nativeArgs?.group;
  const ok =
    request.validation?.isValid !== false &&
    typeof group === "string" &&
    load(group);
  return {
    requestId: request.requestId,
    toolName: request.toolName,
    status: ok ? "success" : "error",
    result: ok
      ? `已加载 ${group}，请直接调用所需工具。`
      : "请按工具目录提供可用的 group。",
    durationMs: 0,
  };
}

/** Route the native shortcut to the original method, keeping its permissions and audit identity. */
export function projectFileSearch(
  tool: ToolDefinitionInput,
  config?: ToolCallConfig
) {
  if (
    tool.toolId !== "aio-file-operator" ||
    [
      tool.toolId,
      `${tool.toolId}:search_files`,
      `${tool.toolId}:search_content`,
    ].some((key) => config?.overrides?.[key]?.enabled)
  )
    return { tool };
  const names = tool.methods.find(
    (m) => m.name === "search_files" && isNativeToolMethod(m)
  );
  const content = tool.methods.find(
    (m) => m.name === "search_content" && isNativeToolMethod(m)
  );
  if (!names || !content) return { tool };
  const parameters = new Map(
    [...names.parameters, ...content.parameters].map((p) => [p.name, p])
  );
  const merged = {
    ...names,
    displayName: "搜索文件或正文",
    description:
      "pattern 查文件名和目录，* 递归列全目录，支持 ? 或子串；填 query 时查 UTF-8 正文，可同时按文件名过滤。遵循 .gitignore。",
    parameters: Array.from(parameters.values(), (p) => {
      if (p.name === "maxResults")
        return {
          ...p,
          description: "文件名默认 100，最多 1000；正文默认 40，最多 100",
        };
      if (p.name === "saveResult")
        return {
          ...p,
          description:
            "批量处理时保存本页 JSON，脚本直接读 relativePath。文件名读 hits，正文读 matches",
        };
      return { ...p, required: false };
    }),
  };
  return {
    content,
    tool: {
      ...tool,
      methods: tool.methods
        .filter((m) => m !== content)
        .map((m) => (m === names ? merged : m)),
    },
  };
}
