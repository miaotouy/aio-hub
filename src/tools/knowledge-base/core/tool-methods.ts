import type { ToolMethodDescriptor } from "../../../shared/runtime/tools";
export const knowledgeToolMethods = [
  {
    name: "listLibraries",
    displayName: "列出授权资料库",
    description:
      "列出当前 Agent 获授权的资料库、来源数量、索引状态和检索能力。授权不等于自动查询。",
    parameters: [],
    returnType: "Promise<KnowledgeLibrarySummary[]>",
    agentCallable: true,
  },
  {
    name: "search",
    displayName: "搜索资料库",
    description:
      "在当前 Agent 获授权的资料库中执行快速检索，返回结构化 chunk 命中、原始分数、信号、实际策略和降级原因。",
    parameters: [
      {
        name: "query",
        type: "string",
        description: "非空查询文本",
        required: true,
      },
      {
        name: "libraryIds",
        type: "string[]",
        description:
          "稳定资料库 ID；省略时仅在 allowSearchAll 开启后搜索全部授权库",
        required: false,
      },
      {
        name: "strategy",
        type: "string",
        description: "auto、keyword、semantic 或 hybrid",
        required: false,
        defaultValue: "auto",
      },
      {
        name: "topK",
        type: "number",
        description: "最终命中数量，1 到 50",
        required: false,
        defaultValue: 8,
      },
      {
        name: "filters",
        type: "object",
        description: "可选 JSON 过滤：documentIds、sourceTypes、pathPrefixes",
        required: false,
      },
      {
        name: "includeAdjacent",
        type: "boolean",
        description: "是否补充命中 chunk 的相邻分块",
        required: false,
        defaultValue: false,
      },
      {
        name: "maxChars",
        type: "number",
        description: "结果总字符预算，1000 到 50000",
        required: false,
        defaultValue: 12000,
      },
    ],
    returnType: "Promise<KnowledgeToolSearchResponse>",
    agentCallable: true,
  },
  {
    name: "read",
    displayName: "继续读取资料",
    description:
      "按 chunk、chunk 邻域、heading 或字符范围继续读取已授权资料，必须提供字符预算。",
    parameters: [
      {
        name: "libraryId",
        type: "string",
        description: "稳定资料库 ID",
        required: true,
      },
      {
        name: "chunkId",
        type: "string",
        description: "直接读取指定 chunk",
        required: false,
      },
      {
        name: "documentId",
        type: "string",
        description: "按位置读取时的文档 ID",
        required: false,
      },
      {
        name: "chunkIndex",
        type: "number",
        description: "文档内 chunk 索引",
        required: false,
      },
      {
        name: "neighborCount",
        type: "number",
        description: "chunkIndex 两侧补充数量，0 到 3",
        required: false,
        defaultValue: 0,
      },
      {
        name: "heading",
        type: "string",
        description: "精确匹配的章节标题",
        required: false,
      },
      {
        name: "startOffset",
        type: "number",
        description: "文档字符范围起点",
        required: false,
      },
      {
        name: "endOffset",
        type: "number",
        description: "文档字符范围终点",
        required: false,
      },
      {
        name: "maxChars",
        type: "number",
        description: "强制读取字符预算，1 到 50000",
        required: true,
      },
    ],
    returnType: "Promise<KnowledgeToolReadResponse>",
    agentCallable: true,
  },
] satisfies ToolMethodDescriptor[];
