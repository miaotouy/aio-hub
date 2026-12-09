// Copyright 2025-2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { ContextPreviewData } from "@/shared/chat/context";

export type ChartMode = "token" | "char";
export type ContextChartCategory =
  "preset" | "worldbook" | "history" | "tools" | "processing";
export interface ContextChartItem {
  id: string;
  name: string;
  category: ContextChartCategory;
  value: number;
  children?: ContextChartItem[];
  members?: ContextChartItem[];
}
export interface ContextChartGroup extends ContextChartItem {
  tokens?: number;
  chars?: number;
  estimated?: boolean;
}

/** Keep preview totals authoritative; subdivide only when item counts reconcile. */
export function buildContextChartGroups(
  data: ContextPreviewData,
  mode: ChartMode
): ContextChartGroup[] {
  const stats = data.statistics;
  const definitions: Array<{
    category: ContextChartCategory;
    name: string;
    tokens?: number;
    chars?: number;
    estimated?: boolean;
    items?: Array<{ name: string; tokenCount?: number; charCount: number }>;
  }> = [
    {
      category: "preset",
      name: "预设消息",
      tokens: stats.presetMessagesTokenCount,
      chars: stats.presetMessagesCharCount,
      items: data.presetMessages.map((message, index) => ({
        ...message,
        name: message.name || `预设消息 ${index + 1}`,
      })),
    },
    {
      category: "worldbook",
      name: "世界书",
      tokens: stats.worldbookTokenCount,
      chars: stats.worldbookCharCount,
      items: data.worldbookEntries?.map((entry) => ({
        ...entry,
        name: entry.comment || entry.worldbookName,
      })),
    },
    {
      category: "tools",
      name: "原生工具声明",
      tokens: stats.nativeToolTokenCount,
      chars: stats.nativeToolCharCount,
      estimated: stats.nativeToolTokenIsEstimated,
    },
    {
      category: "history",
      name: "会话历史",
      tokens: stats.chatHistoryTokenCount,
      chars: stats.chatHistoryCharCount,
    },
    {
      category: "processing",
      name: "后处理变化",
      tokens: stats.postProcessingTokenCount,
      chars: stats.postProcessingCharCount,
    },
  ];
  return definitions
    .map(({ items, ...group }) => {
      const value = (mode === "token" ? group.tokens : group.chars) ?? 0;
      const children = items
        ?.map((item, index) => ({
          id: `${group.category}-${index}`,
          name: item.name,
          category: group.category,
          value: (mode === "token" ? item.tokenCount : item.charCount) ?? 0,
        }))
        .filter((item) => item.value > 0);
      return {
        ...group,
        id: group.category,
        value,
        children:
          children &&
          children.length > 1 &&
          children.reduce((sum, item) => sum + item.value, 0) === value
            ? children
            : undefined,
      };
    })
    .filter((group) => group.value !== 0 || !!group.tokens || !!group.chars);
}
