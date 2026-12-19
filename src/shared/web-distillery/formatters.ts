// Copyright 2025-2026 miaotouy(Github@miaotouy)
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import type { FetchResult, ExtractResult } from "./types";

/**
 * 格式化网页提取结果为 Markdown 文本（Agent 专用）
 */
export function formatFetchResult(
  result: FetchResult | ExtractResult,
  {
    findText,
    startOffset = 0,
  }: { findText?: string; startOffset?: number } = {}
): string {
  if (!result) return "错误: 无效的提取结果。";
  const lines = [
    [result.title, result.metadata?.author, result.metadata?.publishDate]
      .filter(Boolean)
      .join(" · "),
    result.url,
    ...(result.warnings ?? []).map((warning) => `注意：${warning}`),
    "",
  ];

  if (result.content.trim()) {
    const text = result.content;
    const match = findText ? text.indexOf(findText, startOffset) : startOffset;
    if (match < 0)
      lines.push(
        `从位置 ${startOffset} 起未找到指定短语，可缩短短语或调整起点。`
      );
    else if (match >= text.length) lines.push("已到正文末尾。");
    else {
      const start = findText ? Math.max(startOffset, match - 300) : startOffset;
      let end = Math.min(text.length, start + 12000);
      // Keep the next offset on a character boundary for pages containing emoji.
      if (end < text.length && /[\udc00-\udfff]/.test(text[end])) end--;
      if (start || end < text.length)
        lines.push(`正文范围 [${start}, ${end}) / ${text.length} 字符。`);
      lines.push(text.slice(start, end));
      if (end < text.length)
        lines.push(`续读 startOffset=${end}，或用 findText 定位。`);
    }
  } else {
    lines.push("*未提取到正文内容。*");
  }

  return lines.join("\n").trim();
}

/** 搜索来源与给模型阅读的摘要保持对应。 */
export function formatSearchResults(
  results: import("../../llm-apis/adapters/deepseek/tool-protocol").WebSearchItem[],
  needContent = false
): string {
  if (!results.length) return "搜索完成，未找到匹配网页。";
  const entries = results.map((item, index) => {
    const source = [item.title, item.siteName, item.date]
      .filter(Boolean)
      .join(" · ");
    const summary = item.summary.trim() || item.snippet.trim() || item.content;
    const body = needContent && item.content.trim() ? item.content : summary;
    return [
      `[${index + 1}] ${source}`,
      item.url,
      !needContent && body.length > 600
        ? body.slice(0, 600).replace(/[\ud800-\udbff]$/, "") + "…"
        : body,
    ].join("\n");
  });
  return entries.join("\n\n");
}
