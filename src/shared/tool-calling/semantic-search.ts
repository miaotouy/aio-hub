// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { MethodMetadata } from "../../services/types";
import type { ToolCallConfig } from "../agents/types";
import type { AgentKnowledgeAccess } from "../knowledge/types";
import type { SearchBinding, ToolArguments } from "../runtime/tools";
import {
  parameterSchema,
  isNativeToolMethod,
  type NativeToolDeclaration,
  type NativeToolMethodSource,
} from "./native-declarations";
import type { ToolDefinitionInput } from "./protocol";

export const SEARCH_FUNCTION = "search";
interface SearchTarget {
  tool: ToolDefinitionInput;
  method: MethodMetadata;
  binding: SearchBinding;
  extra: MethodMetadata["parameters"];
}

/** Apply after method selection. Custom instructions may use the original wire keys. */
export function projectSearch(
  definitions: ToolDefinitionInput[],
  config?: ToolCallConfig,
  access?: AgentKnowledgeAccess
) {
  const targets = new Map<string, SearchTarget>();
  if (config?.semanticSearch !== true) return { definitions, targets };
  const remaining = definitions.map((tool) => ({
    ...tool,
    methods: tool.methods.filter((method) => {
      const binding = method.searchBinding;
      if (!binding || !isNativeToolMethod(method)) return true;
      if (
        binding.scope &&
        (!access?.enabled || !access.allowedLibraryIds?.length)
      )
        return false;
      if (
        config.overrides?.[tool.toolId]?.enabled ||
        config.overrides?.[`${tool.toolId}:${method.name}`]?.enabled
      )
        return true;
      const mapped = [binding.query, binding.limit, binding.scope];
      const extra = method.parameters.filter((p) => !mapped.includes(p.name));
      targets.set(binding.source, { tool, method, binding, extra });
      return false;
    }),
  }));
  return { definitions: remaining, targets };
}

export function searchSource(
  targets: Map<string, SearchTarget>
): NativeToolMethodSource {
  return {
    name: SEARCH_FUNCTION,
    toolId: "semantic-search",
    toolName: "合并搜索",
    methodName: [...targets.keys()].join("、"),
  };
}

export function searchDeclaration(
  targets: Map<string, SearchTarget>,
  responses: boolean
): NativeToolDeclaration {
  const sources = [...targets.values()];
  const description = sources
    .map(({ binding, extra }) => {
      return `${binding.source}：${binding.hint}${extra.length ? `高级选项用 ${binding.options}。` : ""}`;
    })
    .join("\n");
  return {
    type: "function",
    function: {
      name: SEARCH_FUNCTION,
      ...(responses ? { strict: false } : {}),
      description,
      parameters: {
        type: "object",
        additionalProperties: false,
        required: sources.length === 1 ? ["query"] : ["source", "query"],
        properties: {
          ...(sources.length > 1
            ? { source: { type: "string", enum: [...targets.keys()] } }
            : {}),
          query: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 50 },
          ...(sources.some((t) => t.binding.scope)
            ? { scope: { type: "array", items: { type: "string" } } }
            : {}),
          ...Object.fromEntries(
            sources
              .filter((t) => t.extra.length)
              .map(({ binding, extra }) => [
                binding.options,
                {
                  type: "object",
                  additionalProperties: false,
                  properties: Object.fromEntries(
                    extra.map((p) => [p.name, parameterSchema(p)])
                  ),
                },
              ])
          ),
        },
      },
    },
  };
}

export async function bindSearch(
  target: SearchTarget,
  input: ToolArguments,
  resolveScope?: (names?: string[]) => Promise<string[]>
): Promise<ToolArguments> {
  const { binding, extra } = target;
  const {
    source,
    query,
    limit,
    scope,
    [binding.options]: options,
    ...other
  } = input;
  if (Object.keys(other).length)
    throw new Error(
      `${source}搜索请用 ${binding.options} 指定该来源的高级选项`
    );
  if (typeof query !== "string" || !query.trim())
    throw new Error("请提供搜索词 query");
  const args: ToolArguments = { [binding.query]: query };
  if (limit !== undefined) {
    if (
      typeof limit !== "number" ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50
    )
      throw new Error("limit 应为 1–50 的整数");
    args[binding.limit] = limit;
  }
  if (
    options !== undefined &&
    (!options || typeof options !== "object" || Array.isArray(options))
  )
    throw new Error(`${binding.options} 应为对象`);
  for (const [key, value] of Object.entries(options ?? {})) {
    if (!extra.some((p) => p.name === key))
      throw new Error(`${source}搜索没有 ${key} 参数`);
    args[key] = value;
  }
  if (binding.scope) {
    if (!resolveScope) throw new Error("资料库目录暂时不可用");
    if (
      scope !== undefined &&
      (!Array.isArray(scope) ||
        !scope.length ||
        !scope.every((v): v is string => typeof v === "string" && !!v.trim()))
    )
      throw new Error("scope 请填写非空的资料库名称或 ID 数组");
    args[binding.scope] = await resolveScope(scope);
  } else if (scope !== undefined)
    throw new Error(`${source}搜索不接受 scope，请确认搜索范围`);
  return args;
}
