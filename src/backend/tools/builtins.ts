// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import yaml from "js-yaml";
import { formatJson, formatForAgent } from "../../shared/tools/json-formatter";
import {
  applyFilter,
  applyPlainTextFilter,
  parseFilterOptions,
  formatFilterResult,
} from "../../shared/tools/data-filter";
import {
  generatePatch,
  formatPatchResult,
  inferLanguage,
} from "../../shared/tools/text-diff";
import type {
  FilterOptions,
  PlainTextFilterOptions,
} from "../../shared/tools/data-filter";
import type {
  JsonValue,
  ToolArguments,
  ToolMethodDescriptor,
} from "../../shared/runtime/tools";
import type { ToolService } from "./types";
import type { ToolFileAccess } from "./files";
import { ToolRuntimeError, assertArguments } from "./types";
import { builtinDescriptors } from "./builtin-descriptors";
function text(value: JsonValue | undefined, fallback = "") {
  if (value === undefined) return fallback;
  if (typeof value !== "string")
    throw new ToolRuntimeError("INVALID_ARGUMENTS", "需要文本参数");
  return value;
}
function integer(
  value: JsonValue | undefined,
  fallback: number,
  min: number,
  max: number
) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max)
    throw new ToolRuntimeError("INVALID_ARGUMENTS", "数字参数超出范围");
  return number;
}
function boolean(value: JsonValue | undefined, fallback: boolean) {
  if (value === undefined) return fallback;
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  throw new ToolRuntimeError("INVALID_ARGUMENTS", "需要布尔参数");
}
const object = (value: JsonValue | undefined): ToolArguments => {
  if (value === undefined) return {};
  assertArguments(value);
  return value;
};
// Expressions previously ran in the Renderer. They must not gain Bun filesystem/process privileges.
function filter(data: JsonValue, options: ToolArguments) {
  const conditions = options.conditions;
  if (conditions !== undefined && !Array.isArray(conditions))
    throw new ToolRuntimeError("INVALID_ARGUMENTS", "筛选条件需要数组");
  for (const condition of (conditions as ToolArguments[]) ?? []) {
    assertArguments(condition);
    if (condition.operator === "custom" || condition.customScript !== undefined)
      throw new ToolRuntimeError(
        "SCRIPT_RUNTIME_PENDING",
        "自定义筛选脚本正在迁移，请使用内置条件"
      );
  }
  return applyFilter(data, options as unknown as FilterOptions);
}
const metadata = (
  id: keyof typeof builtinDescriptors,
  name: string
): ToolMethodDescriptor => {
  const found = builtinDescriptors[id].find((method) => method.name === name);
  if (!found) throw new Error("Missing builtin method: " + name);
  return found;
};
const userMethod = (
  name: string,
  parameters: ToolMethodDescriptor["parameters"]
): ToolMethodDescriptor => ({ name, parameters, returnType: "object" });
export function createBuiltinTools(files: ToolFileAccess): ToolService[] {
  return [
    {
      id: "json-formatter",
      name: "JSON 格式化",
      defaultSettings: { indentSize: 2, expandDepth: 3, sortKeys: false },
      methods: [
        {
          metadata: metadata("json-formatter", "formatJson"),
          async invoke(args, context) {
            const source = args.filePath
              ? await files.readText(text(args.filePath), context.signal)
              : text(args.text);
            return formatForAgent(
              formatJson(source, {
                expandDepth: integer(args.expandDepth, 3, 1, 10),
                indentSize: integer(args.indentSize, 2, 1, 8),
              })
            );
          },
        },
        {
          kind: "query",
          metadata: userMethod("format", [
            { name: "text", type: "string", required: true },
            { name: "options", type: "object" },
          ]),
          invoke(args, context) {
            const options = object(args.options);
            return formatJson(text(args.text), {
              expandDepth: integer(
                options.expandDepth,
                Number(context.settings.expandDepth ?? 3),
                1,
                10
              ),
              indentSize: integer(
                options.indentSize,
                Number(context.settings.indentSize ?? 2),
                1,
                8
              ),
            }) as unknown as JsonValue;
          },
        },
      ],
    },
    {
      id: "data-filter",
      name: "数据筛选工具",
      methods: [
        {
          metadata: metadata("data-filter", "applyFilter"),
          async invoke(args, context) {
            const file = text(args.path);
            if (!file)
              throw new ToolRuntimeError("MISSING_ARGUMENT", "请选择数据文件");
            const source = await files.readText(file, context.signal);
            const data = yaml.load(source) as JsonValue;
            const options = parseFilterOptions(args as Record<string, string>);
            if (options.error)
              throw new ToolRuntimeError("INVALID_ARGUMENTS", options.error);
            return formatFilterResult(
              filter(data, {
                dataPath: options.dataPath ?? "",
                conditions: options.conditions ?? [],
                keepUnmatched: options.keepUnmatched ?? false,
              } as unknown as ToolArguments)
            );
          },
        },
        {
          kind: "query",
          metadata: userMethod("filter", [
            { name: "data", type: "object", required: true },
            { name: "options", type: "object", required: true },
          ]),
          invoke: (args) =>
            filter(args.data!, object(args.options)) as unknown as JsonValue,
        },
        {
          kind: "query",
          metadata: userMethod("filterText", [
            { name: "text", type: "string", required: true },
            { name: "options", type: "object", required: true },
          ]),
          invoke: (args) =>
            applyPlainTextFilter(
              text(args.text),
              object(args.options) as unknown as PlainTextFilterOptions
            ) as unknown as JsonValue,
        },
      ],
    },
    {
      id: "text-diff",
      name: "文本差异对比",
      methods: [
        {
          metadata: metadata("text-diff", "loadFile"),
          async invoke(args, context) {
            const filename = text(args.filePath);
            const content = await files.readText(filename, context.signal);
            return {
              content,
              filePath: filename,
              fileName: filename.split(/[/\\]/).pop() ?? "",
              language: inferLanguage(filename),
              success: true,
            };
          },
        },
        {
          metadata: metadata("text-diff", "generatePatch"),
          invoke: (args) =>
            formatPatchResult(
              generatePatch(text(args.oldText), text(args.newText), {
                oldFileName: text(args.oldFileName, "original"),
                newFileName: text(args.newFileName, "modified"),
                ignoreWhitespace: boolean(args.ignoreWhitespace, true),
                context: integer(args.context, 3, 0, 10000),
              })
            ),
        },
        {
          kind: "query",
          metadata: userMethod("patch", [
            { name: "oldText", type: "string", required: true },
            { name: "newText", type: "string", required: true },
            { name: "options", type: "object" },
          ]),
          invoke(args) {
            const options = object(args.options);
            return generatePatch(text(args.oldText), text(args.newText), {
              oldFileName: text(options.oldFileName, "original"),
              newFileName: text(options.newFileName, "modified"),
              ignoreWhitespace: boolean(options.ignoreWhitespace, true),
              context: integer(options.context, 3, 0, 10000),
            }) as unknown as JsonValue;
          },
        },
      ],
    },
  ];
}
