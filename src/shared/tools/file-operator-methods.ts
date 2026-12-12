// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolMethodDescriptor } from "../runtime/tools";
export const fileOperatorMethods: ToolMethodDescriptor[] = [
  {
    name: "get_working_directory",
    displayName: "获取任务工作目录",
    description:
      "获取并创建工作目录，返回绝对路径。聊天中默认使用当前会话工作区，其他任务默认使用全局工作区。",
    parameters: [
      {
        name: "scope",
        type: "string",
        description: "session：当前会话，global：全局共享。省略时按任务选择。",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "read_file",
    displayName: "读取文件",
    description:
      "读取本地文件。文本和文档返回有大小上限的正文，可按行读取或使用返回的偏移续读。音视频默认只返回文件信息；需要原媒体时用 includeMedia。读取遵循路径规则和文件大小限制。",
    parameters: [
      {
        name: "path",
        type: "string",
        required: true,
        description: "本地文件的绝对路径",
      },
      {
        name: "startLine",
        type: "number",
        required: false,
        description: "读取起始行（1-based，包含该行），默认第 1 行",
      },
      {
        name: "endLine",
        type: "number",
        required: false,
        description:
          "读取结束行（包含该行），默认文件末尾；文本及文档提取结果支持行范围",
      },
      {
        name: "offset",
        type: "number",
        description: "正文续读位置，使用上一次结果给出的值，并保持相同的行范围",
      },
      {
        name: "includeMedia",
        type: "boolean",
        description: "是否把媒体附给模型；图片默认开启，音视频默认关闭",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "write_file",
    displayName: "安全写入文件",
    description:
      "安全地将内容写入本地文件。如果文件已存在，会根据覆盖策略或 allowOverwrite 参数决定是覆盖还是自动在文件名后累加序号（如 report(1).txt）。",
    parameters: [
      {
        name: "path",
        type: "string",
        required: true,
        description: "本地文件的绝对路径",
      },
      {
        name: "content",
        type: "string",
        required: true,
        description: "要写入的文件内容",
      },
      {
        name: "allowOverwrite",
        type: "boolean",
        required: false,
        description:
          "是否允许覆盖已有文件。若为 false，文件已存在时会自动累加序号（如 report(1).txt）",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "append_file",
    displayName: "追加内容到文件",
    description: "将文本内容追加到已有文件的末尾。如果文件不存在则会自动创建。",
    parameters: [
      {
        name: "path",
        type: "string",
        required: true,
        description: "本地文件的绝对路径",
      },
      {
        name: "content",
        type: "string",
        required: true,
        description: "要追加的文本内容",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "delete_file",
    displayName: "安全删除文件",
    description:
      "安全地删除本地文件。文件不会被物理粉碎，而是会被移入系统回收站，给用户留有恢复余地。",
    parameters: [
      {
        name: "path",
        type: "string",
        required: true,
        description: "本地文件的绝对路径",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "list_directory",
    displayName: "列出目录内容",
    description:
      "获取指定目录下的文件和子目录列表，包含每个条目的详细元数据（大小、修改时间、是否为目录等）。",
    parameters: [
      {
        name: "path",
        type: "string",
        required: true,
        description: "本地目录的绝对路径",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "apply_diff",
    displayName: "应用差异修改 (Diff)",
    description:
      "使用 Search/Replace 块模式对本地文件进行精确的局部修改。支持换行符智能归一化、缩进自动修复和模糊匹配。",
    parameters: [
      {
        name: "path",
        type: "string",
        required: true,
        description: "本地文件的绝对路径",
      },
      {
        name: "search",
        type: "string",
        required: true,
        description: "要查找的原始代码/文本块（必须与原文件内容逻辑一致）",
      },
      {
        name: "replace",
        type: "string",
        required: true,
        description: "要替换成的新代码/文本块",
      },
      {
        name: "startLine",
        type: "number",
        required: false,
        description:
          "搜索起始行号提示（1-based），用于缩小搜索范围和重复消歧义",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "create_directory",
    displayName: "创建目录",
    description:
      "在本地创建新目录。如果父目录不存在，会自动递归创建所有父目录。",
    parameters: [
      {
        name: "path",
        type: "string",
        required: true,
        description: "本地目录的绝对路径",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "path_exists",
    displayName: "检查路径是否存在",
    description: "检查指定的本地文件或目录路径在物理磁盘上是否存在。",
    parameters: [
      {
        name: "path",
        type: "string",
        required: true,
        description: "本地路径的绝对路径",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "copy_file",
    displayName: "复制文件/目录",
    description:
      "在本地复制文件或整个目录（递归）。源路径与目标路径均会执行沙箱安全校验。已有目标按保存的覆盖策略处理；覆盖目录时整棵替换，旧目标中的额外条目会移除。",
    parameters: [
      {
        name: "sourcePath",
        type: "string",
        required: true,
        description: "源文件/目录的绝对路径",
      },
      {
        name: "targetPath",
        type: "string",
        required: true,
        description: "目标文件/目录的绝对路径",
      },
      {
        name: "allowOverwrite",
        type: "boolean",
        required: false,
        description:
          "保存策略为“遵循 Agent 传参”时决定是否覆盖，默认 false；“总是覆盖”和“从不覆盖”优先采用保存策略",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "move_file",
    displayName: "移动/重命名文件/目录",
    description:
      "移动或重命名本地文件/目录，跨盘符时使用复制后删源。源路径与目标路径均会执行沙箱安全校验；已有目标按保存的覆盖策略处理，目录覆盖采用整棵替换。",
    parameters: [
      {
        name: "sourcePath",
        type: "string",
        required: true,
        description: "源文件/目录的绝对路径",
      },
      {
        name: "targetPath",
        type: "string",
        required: true,
        description: "目标文件/目录的绝对路径",
      },
      {
        name: "allowOverwrite",
        type: "boolean",
        required: false,
        description:
          "保存策略为“遵循 Agent 传参”时决定是否覆盖，默认 false；“总是覆盖”和“从不覆盖”优先采用保存策略",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "get_file_info",
    displayName: "获取文件元数据",
    description:
      "查询文件或目录的元数据：类型（文件/目录）、精确字节大小、创建/修改时间戳。不读取文件内容。",
    parameters: [
      {
        name: "path",
        type: "string",
        required: true,
        description: "本地文件或目录的绝对路径",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
  {
    name: "search_files",
    displayName: "搜索文件",
    description:
      "在指定目录下按文件名搜索文件/目录。pattern 支持 * 与 ? 通配符；不含通配符时按子串包含匹配，不区分大小写。默认递归并遵循 .gitignore，跳过 .git 和 node_modules 子目录；需要查这些目录时可直接指定为搜索起点。扫描最多 20,000 个条目或约 10 秒，达到上限返回已有结果并提示缩小范围。",
    parameters: [
      {
        name: "directoryPath",
        type: "string",
        required: true,
        description: "搜索起始目录的绝对路径",
      },
      {
        name: "pattern",
        type: "string",
        required: true,
        description:
          "文件名匹配模式，如 *.log、report?.txt 或普通子串如 config",
      },
      {
        name: "recursive",
        type: "boolean",
        required: false,
        description: "是否递归搜索子目录，默认 true",
      },
      {
        name: "maxResults",
        type: "number",
        required: false,
        description: "最大返回结果数（1-1000），默认 100",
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
      "递归搜索目录内的 UTF-8 文本，按字面匹配并返回相对路径、行号和片段。默认遵循 .gitignore，跳过隐藏项、依赖目录和二进制。优先选择具体目录或扩展名；达到扫描或结果上限时会提示。",
    parameters: [
      {
        name: "directoryPath",
        type: "string",
        required: true,
        description: "搜索起始目录的绝对路径",
      },
      {
        name: "query",
        type: "string",
        required: true,
        description: "单行字面文本（1–256 字符），正则符号按原样匹配",
      },
      {
        name: "extensions",
        type: "array",
        description:
          '可选文件扩展名列表，例如 ["ts", "vue"]；省略时搜索所有文本类型',
      },
      {
        name: "caseSensitive",
        type: "boolean",
        description: "区分大小写，默认 false",
      },
      {
        name: "includeHidden",
        type: "boolean",
        description: "包含隐藏文件和目录，仍遵循忽略规则，默认 false",
      },
      {
        name: "maxResults",
        type: "number",
        description: "最大返回匹配行数（1–100），默认 40",
      },
    ],
    returnType: "Promise<FileOperationResult>",
    agentCallable: true,
  },
];
