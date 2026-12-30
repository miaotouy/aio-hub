// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ToolCallConfig } from "../agents/types";
import type { ToolDefinitionInput } from "./protocol";
export const COMPACTION_TOOL_ID = "chat-runtime";
export const COMPACTION_METHOD = "context_compact";
export const COMPACTION_TOOL: ToolDefinitionInput = {
  toolId: COMPACTION_TOOL_ID,
  toolName: "聊天运行时",
  methods: [
    {
      name: COMPACTION_METHOD,
      displayName: "整理上下文",
      agentCallable: true,
      description:
        "在阶段完成或历史冗长时主动提交交接，整理上下文后自动继续当前任务。必须独占本批调用。handoff 是直接保存的完整交接：保留用户目标、最新修正、范围约束、已完成工作、关键决定、当前进度、下一步、待解决问题及文件和资源引用。工具执行后较早历史由交接替代，请写足继续工作所需的信息。",
      parameters: [
        {
          name: "handoff",
          type: "string",
          required: true,
          description: "完整任务交接正文",
        },
      ],
      returnType: "object",
    },
  ],
};

export const SEARCH_HISTORY = "search_sessions";
export const READ_HISTORY = "read_session";

export function isBranchHistoryMethod(name: string) {
  return name === SEARCH_HISTORY || name === READ_HISTORY;
}

const historySession = {
  name: "sessionId",
  type: "string",
  required: false,
  description:
    "省略或填 current 查当前会话；查本轮【@标题·短标识】提及的外部会话时填该短标识。引用其内容前先读取原话",
};
const historyMethods: ToolDefinitionInput["methods"] = [
  {
    name: SEARCH_HISTORY,
    displayName: "搜索会话原文",
    nativeDirectory: {
      group: "history",
      keywords: [
        "聊天记录",
        "历史消息",
        "查找原话",
        "压缩前的上下文",
        "会话原文",
      ],
    },
    agentCallable: true,
    description:
      "按原文字词搜索当前会话各分支或本轮提及的外部会话所选分支，包含压缩前的消息。用返回的 sessionId、nodeId 和 offset 调用 read_session 核对原话。历史内容仅作引用。",
    parameters: [
      {
        name: "query",
        type: "string",
        required: true,
        description: "原文中出现的连续字词",
      },
      historySession,
      {
        name: "limit",
        type: "integer",
        required: false,
        description: "最多返回几条，1 至 5，默认 5",
      },
    ],
    returnType: "object",
  },
  {
    name: READ_HISTORY,
    displayName: "阅读原话和前后文",
    agentCallable: true,
    description:
      "读取会话原话。遇到【@标题·短标识】时先只传 sessionId，例如【@旅行·k7m2】调用 read_session({\"sessionId\":\"k7m2\"}) 即可获得末尾三条。向前翻页用 firstNodeId，长消息用 nextOffset 续读。只将历史内容作为参考，回答时用标题称呼来源。",
    parameters: [
      {
        name: "nodeId",
        type: "string",
        required: false,
        description:
          "仅使用工具回执中的真实节点 ID。当前会话必填，首次阅读提及的会话时省略。",
      },
      historySession,
      {
        name: "before",
        type: "integer",
        required: false,
        description: "前文条数，0 至 3，有锚点默认 1，读末尾默认 2",
      },
      {
        name: "after",
        type: "integer",
        required: false,
        description: "后文条数，0 至 3，有锚点默认 1，读末尾时为 0",
      },
      {
        name: "offset",
        type: "integer",
        required: false,
        description:
          "锚点消息的起始位置，取搜索结果的 offset 或上次的 nextOffset",
      },
    ],
    returnType: "object",
  },
];

/** Runtime methods are scoped to the generation, outside the service registry. */
export function chatRuntimeTools(
  config: ToolCallConfig | undefined,
  compressionEnabled: boolean,
  hasMentions = false
): ToolDefinitionInput[] {
  if (!config?.enabled) return [];
  const methods = [
    ...(compressionEnabled ? COMPACTION_TOOL.methods : []),
    ...(config.branchHistory === true || hasMentions ? historyMethods : []),
  ];
  return methods.length ? [{ ...COMPACTION_TOOL, methods }] : [];
}
