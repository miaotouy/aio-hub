// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolMethodDescriptor } from "../runtime/tools";

const retryParameters = [
  {
    name: "ticket",
    type: "string",
    required: false,
    description: "失败回执中的票据，重试只传 ticket 和 fixes",
  },
  {
    name: "fixes",
    type: "array",
    required: false,
    description:
      "按回执修正，每项含 editIndex（从 1 起）和 candidate、定位参数或 draftEdits",
  },
];
export const fileOperatorMethods: ToolMethodDescriptor[] = [
  {
    name: "get_working_directory",
    nativeDirectory: { group: "workspace", delivery: "deferred" },
    displayName: "获取工作目录",
    description:
      "创建或查询工作区。选 global 获取公共工作区，可按需跨会话留存或复用文件。用绝对路径读写，留存时记下相对公共根目录的路径。聊天中用 workspace: 回贴当前会话的副本。",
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
      "默认写全文并创建父目录；同名按策略覆盖或另存，按回执路径使用。append 追加。",
    parameters: [
      {
        name: "mode",
        type: "'write' | 'append'",
        required: false,
      },
      {
        name: "path",
        type: "string",
        required: false,
        description: "首次必填",
      },
      {
        name: "content",
        type: "string",
        required: false,
        description: "首次必填",
      },
      ...retryParameters,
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
      },
      { name: "mode", type: "'stat' | 'list' | 'exists'", required: false },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "apply_diff",
    displayName: "局部替换文本",
    description:
      "单组用 search / replace，按原文行号或多处修改用 edits。同版定位，全部通过后写入。",
    parameters: [
      {
        name: "path",
        type: "string",
        required: false,
        description: "首次必填",
      },
      ...retryParameters,
      {
        name: "edits",
        type: "array",
        required: false,
        description:
          "每项 {search,replace,startLine?,replaceAll?} 或 {startLine,endLine,replace}。行范围从 1 起含两端，须附 expectedContentHash。整行替换保留行尾，空串删行。",
      },
      {
        name: "search",
        type: "string",
        required: false,
        description: "单组模式的原文字面量，保留空格和缩进，不能为空",
      },
      {
        name: "replace",
        type: "string",
        required: false,
        description: "单组模式的替换文本，传空字符串表示删除",
      },
      {
        name: "startLine",
        type: "number",
        required: false,
        description: "仅查找从该行开始的匹配，行号从 1 开始",
      },
      {
        name: "replaceAll",
        type: "boolean",
        required: false,
        description: "填 true 替换范围内全部命中，省略时要求唯一命中",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "create_directory",
    nativeDirectory: { group: "workspace", delivery: "deferred" },
    displayName: "创建目录",
    description: "一并创建缺失的父目录。",
    parameters: [
      {
        name: "path",
        type: "string",
        required: true,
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
        description: "copy 也接受角色图片 ref",
      },
      {
        name: "targetPath",
        type: "string",
        required: true,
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
        required: false,
        description: "聊天默认工作区",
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
        required: false,
        description: "聊天默认工作区",
      },
      {
        name: "query",
        type: "string",
        required: true,
        description: "单行字面量，1–256 字符",
      },
      {
        name: "pattern",
        type: "string",
        required: false,
        description: "按文件名过滤，支持 * 和 ?",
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
