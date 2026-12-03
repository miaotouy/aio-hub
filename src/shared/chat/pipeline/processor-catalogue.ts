// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ContextProcessorDescriptor } from "./types";
/** Shared serializable metadata; executable processors are assembled by the backend. */
export const BUILTIN_CONTEXT_PROCESSORS = {
  assetResolver: {
    id: "asset-resolver",
    name: "Base64 资源解析器",
    description:
      "将消息中的二进制附件引用转换为最终发送给 LLM 的 Base64 格式。",
    priority: 10000,
    defaultEnabled: true,
  },
  asyncTaskProcessor: {
    id: "async-task-processor",
    name: "异步任务处理器",
    description: "检测工具调用节点中的异步任务，并注入最新状态到上下文中",
    priority: 110,
    isCore: true,
    defaultEnabled: true,
  },
  injectionAssembler: {
    id: "primary:injection-assembler",
    name: "注入组装器",
    description: "处理预设、注入、宏，并与历史消息组装。",
    priority: 400,
  },
  messageFormatter: {
    id: "message-formatter",
    name: "消息格式化",
    description: "应用一系列消息格式化规则（合并 System、合并连续角色等）",
    priority: 800,
    defaultEnabled: true,
  },
  recallProcessor: {
    id: "primary:recall-processor",
    name: "思绪处理器",
    description: "执行 Recall 检索并替换【recall】占位符",
    priority: 450,
  },
  vcpContextProcessor: {
    id: "primary:vcp-context-processor",
    name: "VCP 记忆上下文",
    description:
      "预设含日记本、知识库等记忆指令时，通过上下文桥调用 VCP 的 RAG 检索。",
    priority: 10100,
    defaultEnabled: true,
  },
  regexProcessor: {
    id: "primary:regex-processor",
    name: "正则处理器",
    description: "对历史消息应用正则规则。",
    priority: 200,
  },
  sessionLoader: {
    id: "primary:session-loader",
    name: "会话加载器",
    description: "加载会话历史记录并将其转换为可处理的消息格式。",
    priority: 100,
  },
  tokenLimiter: {
    id: "primary:token-limiter",
    name: "Token 限制器",
    description: "按输入预算检查本轮消息并裁剪历史。",
    priority: 600,
    isCore: true,
  },
  transcriptionProcessor: {
    id: "transcription-processor",
    name: "转写与文本提取器",
    description:
      "处理音频/视频转写及文本附件读取，将其转换为消息文本以便参与 Token 计算。支持资产占位符【file::assetId】替换。",
    priority: 250,
    defaultEnabled: true,
  },
  variableProcessor: {
    id: "primary:variable-processor",
    name: "会话变量处理器",
    description: "处理消息中的 <svar> 标签并维护变量状态。",
    priority: 500,
  },
  worldbookProcessor: {
    id: "primary:worldbook-processor",
    name: "世界书处理器",
    description: "执行 SillyTavern 风格的世界书关键词匹配与注入",
    priority: 300,
  },
} satisfies Record<string, ContextProcessorDescriptor>;
export function getBuiltinContextProcessorCatalogue(): ContextProcessorDescriptor[] {
  return structuredClone(Object.values(BUILTIN_CONTEXT_PROCESSORS)).sort(
    (a, b) => a.priority - b.priority
  );
}
