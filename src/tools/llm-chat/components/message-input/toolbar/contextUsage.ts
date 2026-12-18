// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ContextPreviewData } from "@/shared/chat/context";
import type {
  InputCategory,
  InputBreakdown,
  RequestContextUsage,
} from "@/shared/chat/context-usage";
export type ToolbarUsage = RequestContextUsage & { live: boolean };
export function describeContext(
  request: ToolbarUsage | undefined,
  stats: ContextPreviewData["statistics"] | null
) {
  if (!request)
    return {
      label: "上下文",
      total: stats?.totalTokenCount,
      estimated: stats?.isEstimated,
    };
  return {
    label: request.live ? "本次请求" : "上次请求",
    total: request.input + request.output,
    estimated:
      !request.inputReported || (request.output > 0 && !request.outputReported),
  };
}
const labels: Record<InputCategory, string> = {
  preset: "角色与预设",
  memory: "VCP 记忆",
  environment: "VCP 环境",
  recall: "思绪召回",
  worldbook: "世界书",
  summary: "压缩摘要",
  user: "用户消息",
  assistant: "助手历史",
  tools: "工具声明与说明",
  exchange: "工具调用与回执",
  media: "媒体附件",
  other: "其他注入",
};
const groups = {
  conversation: "对话记录",
  knowledge: "记忆与知识",
  setup: "预设与环境",
  tools: labels.tools,
  exchange: labels.exchange,
  media: "媒体附件",
};
const groupOf: Record<InputCategory, keyof typeof groups> = {
  user: "conversation",
  assistant: "conversation",
  summary: "conversation",
  memory: "knowledge",
  recall: "knowledge",
  worldbook: "knowledge",
  preset: "setup",
  environment: "setup",
  other: "setup",
  tools: "tools",
  exchange: "exchange",
  media: "media",
};

export function inputShares(breakdown?: InputBreakdown, simple = false) {
  const counts: Record<string, number> = {};
  for (const key of Object.keys(labels) as InputCategory[]) {
    const target = simple ? groupOf[key] : key;
    counts[target] = (counts[target] ?? 0) + (breakdown?.[key] ?? 0);
  }
  const entries = Object.entries(simple ? groups : labels)
    .map(([key, label]) => ({ key, label, count: counts[key] }))
    .filter((item) => item.count > 0);
  const total = entries.reduce((sum, item) => sum + item.count, 0);
  return {
    total,
    rows: entries.map((item) => ({
      ...item,
      percent: (item.count * 100) / total,
    })),
  };
}

/** Show real overflow even though the progress indicator stops at the edge. */
export function formatShare(percent: number) {
  if (percent > 0 && percent < 0.1) return "<0.1%";
  return percent.toFixed(1) + "%";
}
