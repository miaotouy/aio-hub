// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolMethodDescriptor } from "../../shared/runtime/tools";
export const builtinDescriptors = {
  "json-formatter": [
    {
      name: "formatJson",
      displayName: "JSON 格式化",
      agentCallable: true,
      description:
        "格式化 JSON 字符串或文件。支持通过 text 直接传入 JSON 文本，或通过 filePath 指定文件路径自动读取。两者至少提供一个，优先使用 filePath。",
      parameters: [
        {
          name: "text",
          type: "string",
          description: "要格式化的 JSON 字符串（与 filePath 二选一）",
          required: false,
        },
        {
          name: "filePath",
          type: "string",
          description:
            "要读取并格式化的 JSON 文件路径（与 text 二选一，优先使用）",
          required: false,
        },
        {
          name: "expandDepth",
          type: "number",
          description: "展开层级深度（1-10），默认 3",
          required: false,
          defaultValue: 3,
        },
        {
          name: "indentSize",
          type: "number",
          description: "每层缩进空格数，默认 2",
          required: false,
          defaultValue: 2,
        },
      ],
      returnType: "string",
    },
  ],
  "data-filter": [
    {
      name: "applyFilter",
      displayName: "数据筛选",
      agentCallable: true,
      description:
        "对文件中的 JSON/YAML 数组数据进行过滤。conditions 参数应为 JSON 字符串格式的数组。",
      parameters: [
        {
          name: "path",
          type: "string",
          description: "数据文件路径 (JSON 或 YAML)",
          required: true,
        },
        {
          name: "dataPath",
          type: "string",
          description:
            '目标数组在对象中的路径 (例如 "data.items")，如果文件本身就是数组则留空',
          required: false,
        },
        {
          name: "conditions",
          type: "string",
          description:
            '过滤条件列表的 JSON 字符串。每个条件包含 key（属性路径）、operator（仅支持 eq、ne、contains、truthy、falsy、gt、ge、lt、le）和可选 value。Agent 路径禁止 custom 与 customScript。示例: [{"key": "name", "operator": "contains", "value": "test"}]',
          required: false,
        },
        {
          name: "keepUnmatched",
          type: "string",
          description:
            "是否保留不匹配的项，传入 'true' 或 'false' (默认 'false')",
          required: false,
        },
      ],
      returnType: "string",
    },
  ],
  "text-diff": [
    {
      name: "loadFile",
      description: "加载指定路径的文件",
      parameters: [
        {
          name: "filePath",
          type: "string",
          description: "文件路径",
          required: true,
        },
      ],
      returnType: "Promise<FileReadResult>",
    },
    {
      name: "generatePatch",
      displayName: "生成 Diff 补丁",
      agentCallable: true,
      description: "生成统一 diff 补丁",
      parameters: [
        {
          name: "oldText",
          type: "string",
          description: "旧文本",
          required: true,
        },
        {
          name: "newText",
          type: "string",
          description: "新文本",
          required: true,
        },
        {
          name: "oldFileName",
          type: "string",
          description: "旧文件名",
          required: false,
          defaultValue: "original",
        },
        {
          name: "newFileName",
          type: "string",
          description: "新文件名",
          required: false,
          defaultValue: "modified",
        },
        {
          name: "ignoreWhitespace",
          type: "boolean",
          description: "是否忽略行尾空白",
          required: false,
          defaultValue: true,
        },
        {
          name: "context",
          type: "number",
          description: "上下文行数",
          required: false,
          defaultValue: 3,
        },
      ],
      returnType: "string",
    },
  ],
} satisfies Record<string, ToolMethodDescriptor[]>;
