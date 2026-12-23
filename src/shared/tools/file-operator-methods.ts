// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolMethodDescriptor } from "../runtime/tools";
const filePath = "可用绝对路径，聊天中也可用相对路径或 workspace:相对路径";
export const fileOperatorMethods: ToolMethodDescriptor[] = [
  {
    name: "get_working_directory",
    displayName: "获取工作目录",
    description: "返回工作区绝对路径，缺失时创建。",
    parameters: [
      {
        name: "scope",
        type: "'session' | 'global'",
        required: false,
        description: "聊天默认 session，其他任务默认 global（共享）。",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "read_file",
    displayName: "读取文件",
    description: "按行读取文本或文档；媒体请省略行号和偏移。",
    parameters: [
      {
        name: "path",
        type: "string",
        required: true,
        description: filePath,
      },
      {
        name: "startLine",
        type: "number",
        required: false,
        description: "从 1 开始，默认首行",
      },
      {
        name: "endLine",
        type: "number",
        required: false,
        description: "含该行，默认末行",
      },
      {
        name: "offset",
        type: "number",
        required: false,
        description: "续读填上次的 nextOffset，保持原行范围",
      },
      {
        name: "includeMedia",
        type: "boolean",
        required: false,
        description: "附原媒体：图片默认开，音视频默认关",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "write",
    displayName: "写入或追加文本",
    description:
      "write 写全文，同名时按策略覆盖或加序号，回执给出实际保存路径；append 追加，缺失时新建。",
    parameters: [
      { name: "mode", type: "'write' | 'append'", required: true },
      {
        name: "path",
        type: "string",
        required: true,
        description: filePath,
      },
      { name: "content", type: "string", required: true },
      {
        name: "allowOverwrite",
        type: "boolean",
        required: false,
        description: "仅 write，默认 false，保存策略优先",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "delete_file",
    displayName: "删除文件",
    description: "移入系统回收站。",
    parameters: [
      {
        name: "path",
        type: "string",
        required: true,
        description: filePath,
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "inspect",
    displayName: "检查文件或目录",
    description:
      "默认 stat 查属性，list 列出子项及属性，exists 仅查存在性。路径缺失返回 exists: false。",
    parameters: [
      {
        name: "path",
        type: "string",
        required: true,
        description: filePath,
      },
      { name: "mode", type: "'stat' | 'list' | 'exists'", required: false },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "apply_diff",
    displayName: "局部替换文本",
    description: "替换一处，支持模糊匹配和缩进修正。",
    parameters: [
      {
        name: "path",
        type: "string",
        required: true,
        description: filePath,
      },
      {
        name: "search",
        type: "string",
        required: true,
        description: "原文块，尽量唯一",
      },
      { name: "replace", type: "string", required: true },
      {
        name: "startLine",
        type: "number",
        required: false,
        description: "同文多处时选最近的匹配，行号从 1 开始",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "create_directory",
    displayName: "创建目录",
    description: "一并创建缺失的父目录。",
    parameters: [
      {
        name: "path",
        type: "string",
        required: true,
        description: filePath,
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "transfer",
    displayName: "复制或移动文件和目录",
    description:
      "move 可改名，跨盘先复制再删源。覆盖目录会整棵替换，旧目标多余条目会被删除。角色图片可复制到当前会话工作区。",
    parameters: [
      { name: "mode", type: "'copy' | 'move'", required: true },
      {
        name: "sourcePath",
        type: "string",
        required: true,
        description: `${filePath}；copy 也接受 query_assets 返回的角色图片 ref`,
      },
      {
        name: "targetPath",
        type: "string",
        required: true,
        description: filePath,
      },
      {
        name: "allowOverwrite",
        type: "boolean",
        required: false,
        description: "默认 false，保存策略优先",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "search_files",
    displayName: "搜索文件",
    description:
      "按名称查文件和目录。遵循 .gitignore，跳过 .git 和 node_modules 子目录，可直接从其内搜索。扫描上限 2 万项或约 10 秒，超限返回部分结果。",
    parameters: [
      {
        name: "directoryPath",
        type: "string",
        required: true,
        description: filePath,
      },
      {
        name: "pattern",
        type: "string",
        required: true,
        description: "*、? 通配或普通子串，忽略大小写",
      },
      {
        name: "recursive",
        type: "boolean",
        required: false,
        description: "默认 true",
      },
      {
        name: "maxResults",
        type: "number",
        required: false,
        description: "1–1000，默认 100",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
] satisfies ToolMethodDescriptor[];

/** Methods available from the shared desktop backend, beyond the compatibility registry. */
export const backendFileOperatorMethods: ToolMethodDescriptor[] = [
  ...fileOperatorMethods,
  {
    name: "search_content",
    displayName: "搜索文件内容",
    description:
      "递归查 UTF-8 文本，返回相对路径、行号和片段。遵循 .gitignore，跳过依赖目录和二进制。",
    parameters: [
      {
        name: "directoryPath",
        type: "string",
        required: true,
        description: filePath,
      },
      {
        name: "query",
        type: "string",
        required: true,
        description: "单行字面量，1–256 字符",
      },
      {
        name: "extensions",
        type: "array",
        required: false,
        description: '如 ["ts","vue"]，默认全部',
      },
      {
        name: "caseSensitive",
        type: "boolean",
        required: false,
        description: "默认 false",
      },
      {
        name: "includeHidden",
        type: "boolean",
        required: false,
        description: "默认 false，开启后仍遵循忽略规则",
      },
      {
        name: "maxResults",
        type: "number",
        required: false,
        description: "1–100 行，默认 40",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
];
