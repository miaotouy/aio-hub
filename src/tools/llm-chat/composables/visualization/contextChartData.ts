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
  tokens?: number;
  chars?: number;
  estimated?: boolean;
  content?: string;
  attachments?: Array<{
    name: string;
    tokenCount?: number;
    isEstimated: boolean;
  }>;
  children?: ContextChartItem[];
  members?: ContextChartItem[];
  details?: ContextChartItem[];
}
export interface ContextChartGroup extends ContextChartItem {
  tokens?: number;
  chars?: number;
  estimated?: boolean;
}

export function contextChartTotal(groups: ContextChartItem[]) {
  return groups.reduce((sum, group) => sum + Math.max(0, group.value), 0);
}

/** Keep preview totals authoritative; subdivide only when item counts reconcile. */
export function buildContextChartGroups(
  data: ContextPreviewData,
  mode: ChartMode,
  { includeDetails = true } = {}
): ContextChartGroup[] {
  const stats = data.statistics;
  const roleNames = {
    system: "系统",
    user: "用户",
    assistant: "助手",
    tool: "工具",
  };
  const definitions: Array<{
    category: ContextChartCategory;
    name: string;
    tokens?: number;
    chars?: number;
    estimated?: boolean;
    items?: () =>
      | Array<{
          name: string;
          tokenCount?: number;
          charCount: number;
          content?: string;
          attachments?: ContextChartItem["attachments"];
        }>
      | undefined;
  }> = [
    {
      category: "preset",
      name: "预设消息",
      tokens: stats.presetMessagesTokenCount,
      chars: stats.presetMessagesCharCount,
      items: () =>
        data.presetMessages.map((message, index) => ({
          ...message,
          name: message.name || `预设消息 ${index + 1}`,
        })),
    },
    {
      category: "worldbook",
      name: "世界书",
      tokens: stats.worldbookTokenCount,
      chars: stats.worldbookCharCount,
      items: () =>
        data.worldbookEntries?.map((entry) => ({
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
      items: () =>
        data.nativeToolDetails?.map((item) => {
          const declaration = data.nativeToolDeclarations?.find(
            (entry) => entry.function.name === item.name
          );
          return {
            ...item,
            name:
              declaration?.function.description?.split("\n")[0] || item.name,
            content: declaration
              ? `${item.name}\n\n${declaration.function.description || ""}\n\n参数定义\n${JSON.stringify(declaration.function.parameters ?? {}, null, 2)}`
              : item.name,
          };
        }),
    },
    {
      category: "history",
      name: "会话历史",
      tokens: stats.chatHistoryTokenCount,
      chars: stats.chatHistoryCharCount,
      items: () =>
        data.chatHistory.map((message, index) => ({
          ...message,
          name: `第 ${index + 1} 条 · ${roleNames[message.role]}${
            message.isCompressionNode ? " · 压缩摘要" : ""
          }`,
        })),
    },
    {
      category: "processing",
      name: "后处理变化",
      tokens: stats.postProcessingTokenCount,
      chars: stats.postProcessingCharCount,
    },
  ];
  return definitions
    .map(({ items: getItems, ...group }) => {
      const items = includeDetails ? getItems?.() : undefined;
      const value = (mode === "token" ? group.tokens : group.chars) ?? 0;
      const details = items?.map((item, index) => ({
        id: `${group.category}-${index}`,
        name: item.name,
        category: group.category,
        value: (mode === "token" ? item.tokenCount : item.charCount) ?? 0,
        tokens: item.tokenCount,
        chars: item.charCount,
        estimated:
          group.estimated ||
          item.attachments?.some((attachment) => attachment.isEstimated),
        content: item.content,
        attachments: item.attachments,
      }));
      const children = details?.filter((item) => item.value > 0);
      const complete = items?.every((item) =>
        mode === "token" ? item.tokenCount !== undefined : true
      );
      return {
        ...group,
        id: group.category,
        value,
        details: details?.length ? details : undefined,
        children:
          complete &&
          children &&
          children.length > 0 &&
          children.reduce((sum, item) => sum + item.value, 0) === value
            ? children
            : undefined,
      };
    })
    .filter((group) => group.value !== 0 || !!group.tokens || !!group.chars);
}
