import type { ToolMethodDescriptor } from "../runtime/tools";
export const knowledgeToolMethods = [
  {
    name: "listLibraries",
    displayName: "列出授权资料库",
    description: "返回库 ID、来源数、索引状态和检索能力。",
    parameters: [],
    returnType: "Promise<KnowledgeLibrarySummary[]>",
    agentCallable: true,
  },
  {
    name: "search",
    searchBinding: {
      source: "资料库",
      options: "library",
      query: "query",
      limit: "topK",
      scope: "libraryIds",
      hint: "查授权资料片段，默认 8 条。已知库名直接填 scope，重名再用 ID。仅允许搜全部授权库时可省略 scope。",
    },
    displayName: "搜索资料库",
    description: "返回授权库的命中片段、分数、检索信号、实际策略和降级原因。",
    parameters: [
      { name: "query", type: "string", required: true },
      {
        name: "libraryIds",
        type: "string[]",
        description: "仅允许跨全部授权库搜索时可省略",
        required: false,
      },
      {
        name: "strategy",
        type: "'auto' | 'keyword' | 'semantic' | 'hybrid'",
        required: false,
        defaultValue: "auto",
      },
      {
        name: "topK",
        type: "number",
        description: "1–50 条",
        required: false,
        defaultValue: 8,
      },
      {
        name: "filters",
        type: "object",
        description:
          "documentIds、sourceTypes、pathPrefixes、tags 均为字符串数组",
        required: false,
      },
      {
        name: "includeAdjacent",
        type: "boolean",
        description: "补充相邻片段",
        required: false,
        defaultValue: false,
      },
      {
        name: "maxChars",
        type: "number",
        description: "合计 1000–50000 字符",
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
      "用 chunkId 直读，或用 documentId 搭配 chunkIndex、heading 或 startOffset 定位。",
    parameters: [
      { name: "libraryId", type: "string", required: true },
      { name: "chunkId", type: "string", required: false },
      { name: "documentId", type: "string", required: false },
      { name: "chunkIndex", type: "number", required: false },
      {
        name: "neighborCount",
        type: "number",
        description: "chunkIndex 前后各补 0–3 段",
        required: false,
        defaultValue: 0,
      },
      {
        name: "heading",
        type: "string",
        description: "完整标题，忽略大小写",
        required: false,
      },
      {
        name: "startOffset",
        type: "number",
        description: "起始字符，从 0 开始",
        required: false,
      },
      {
        name: "endOffset",
        type: "number",
        description: "结束字符（开区间）",
        required: false,
      },
      {
        name: "maxChars",
        type: "number",
        description: "1–50000 字符",
        required: true,
      },
    ],
    returnType: "Promise<KnowledgeToolReadResponse>",
    agentCallable: true,
  },
] satisfies ToolMethodDescriptor[];
