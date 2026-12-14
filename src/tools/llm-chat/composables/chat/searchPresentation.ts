// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatSearchMatch as MatchDetail } from "@/shared/runtime/chat-search";

export interface HighlightPart {
  text: string;
  isMatch: boolean;
}

/**
 * 获取字段的友好名称
 */
export const getFieldLabel = (field: MatchDetail["field"]): string => {
  const labels: Record<MatchDetail["field"], string> = {
    name: "名称",
    displayName: "显示名称",
    description: "描述",
    presetMessage: "预设消息",
    presetMessageName: "预设消息名称",
    content: "消息内容",
    reasoningContent: "推理内容",
  };
  return labels[field] || field;
};

/**
 * 获取角色的友好名称
 */
export const getRoleLabel = (role?: string): string => {
  if (!role) return "";
  const labels: Record<string, string> = {
    user: "用户",
    assistant: "助手",
    system: "系统",
  };
  return labels[role] || role;
};

/**
 * 格式化搜索结果的上下文，进行智能截断和高亮标记
 * @param match 匹配详情
 * @param maxChars 最大显示字符数
 */
export const formatMatchContext = (
  match: MatchDetail,
  maxChars: number = 40
): HighlightPart[] => {
  const { context, match_offsets } = match;
  if (!match_offsets || match_offsets.length === 0) {
    return [{ text: context, isMatch: false }];
  }

  // 1. 确定"窗口"。以第一个匹配项为准
  const firstMatch = match_offsets[0];
  const matchStart = firstMatch[0];
  const matchEnd = firstMatch[1];
  const matchLen = matchEnd - matchStart;

  // 2. 计算截断范围
  // 侧边栏空间有限，前缀预留少一点，让高亮更靠前 (约 1/4 处)
  const prefixChars = Math.max(0, Math.floor(maxChars * 0.25));
  const suffixChars = Math.max(0, maxChars - matchLen - prefixChars);

  let startIdx = 0;
  let endIdx = context.length;
  let prefix = "";
  let suffix = "";

  // 向前截断
  if (matchStart > prefixChars) {
    startIdx = matchStart - prefixChars;
    prefix = "...";
  }

  // 向后截断
  if (context.length - matchEnd > suffixChars) {
    endIdx = matchEnd + suffixChars;
    suffix = "...";
  }

  const parts: HighlightPart[] = [];

  // 添加前缀
  if (prefix) {
    parts.push({ text: prefix, isMatch: false });
  }

  // 3. 在窗口内拆分高亮部分

  let lastPos = startIdx;

  // 过滤出在窗口内的偏移量
  const relevantOffsets = match_offsets
    .filter(([s, e]) => !(e <= startIdx || s >= endIdx))
    .map(([s, e]) => [Math.max(s, startIdx), Math.min(e, endIdx)]);

  for (const [s, e] of relevantOffsets) {
    if (s > lastPos) {
      parts.push({ text: context.substring(lastPos, s), isMatch: false });
    }
    parts.push({ text: context.substring(s, e), isMatch: true });
    lastPos = e;
  }

  if (lastPos < endIdx) {
    parts.push({ text: context.substring(lastPos, endIdx), isMatch: false });
  }

  // 添加后缀
  if (suffix) {
    parts.push({ text: suffix, isMatch: false });
  }

  return parts;
};
