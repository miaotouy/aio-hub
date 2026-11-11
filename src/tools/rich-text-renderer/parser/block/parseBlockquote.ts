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

import { Token, ParserContext } from "../types";
import { AstNode } from "../../../../shared/rich-text/types";
import { isBlockStart } from "../utils/block-utils";

/**
 * 解析引用块
 */
export function parseBlockquote(
  ctx: ParserContext,
  tokens: Token[],
  start: number
): { node: AstNode | null; nextIndex: number } {
  let i = start;
  const quoteLines: Token[][] = [];
  let currentLine: Token[] = [];

  let isLineStart = true;

  // 收集所有引用行
  while (i < tokens.length) {
    const t = tokens[i];

    // 换行
    if (t.type === "newline") {
      if (currentLine.length > 0) {
        quoteLines.push(currentLine);
        currentLine = [];
      }

      // 双换行结束引用
      if (t.count >= 2) {
        i++;
        break;
      }

      i++;
      isLineStart = true;
      continue;
    }

    if (isLineStart) {
      // 引用标记：这是引用行，消耗标记
      if (t.type === "blockquote_marker") {
        i++;
        isLineStart = false;
        continue;
      }

      // 非引用标记的行首：检查是否是其他块级标记
      // 如果是，说明引用结束（除非是懒惰延续，但这里简化处理，遇到新块即结束）
      if (isBlockStart(t)) {
        break;
      }

      // 如果是普通文本或其他内联元素，视为懒惰延续或引用内容的一部分
      // 标记不再是行首，继续收集
      isLineStart = false;
    }

    // 收集内容
    currentLine.push(t);
    i++;
  }

  // 保存最后一行
  if (currentLine.length > 0) {
    quoteLines.push(currentLine);
  }

  if (quoteLines.length === 0) {
    return { node: null, nextIndex: i };
  }

  // 将所有行合并，用单换行分隔
  const allTokens: Token[] = [];

  // 检查是否是 GitHub 风格的 Alert
  // 格式: > [!NOTE]
  // Token 序列: link_text_open([), text(!), text(NOTE), link_text_close(])
  let alertType: "note" | "tip" | "important" | "warning" | "caution" | null =
    null;

  if (quoteLines.length > 0) {
    const firstLine = quoteLines[0];
    // 匹配 [!TYPE] 格式，允许 Token 分割差异
    if (firstLine.length >= 3 && firstLine[0].type === "link_text_open") {
      // 寻找闭合的 ]
      let closeIndex = -1;
      let contentText = "";

      // 限制搜索范围，避免过度搜索
      const searchLimit = Math.min(firstLine.length, 6);

      for (let k = 1; k < searchLimit; k++) {
        const t = firstLine[k];
        if (t.type === "link_text_close") {
          closeIndex = k;
          break;
        }
        if (t.type === "text") {
          contentText += t.content;
        } else {
          // 如果遇到非文本节点（如加粗等），则不是标准的 Alert 格式
          break;
        }
      }

      if (closeIndex !== -1 && contentText.startsWith("!")) {
        const type = contentText.substring(1).toUpperCase(); // 去掉 !
        const validTypes = ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"];

        // GitHub 规范：[!NOTE] 必须独占首行（或者首行只有空白），不能有行内后缀
        const remainingFirstLineTokens = firstLine.slice(closeIndex + 1);
        const hasInlineSuffix = remainingFirstLineTokens.some(
          (t) => t.type !== "newline" && (t.type !== "text" || t.content.trim() !== "")
        );

        if (validTypes.includes(type) && !hasInlineSuffix) {
          alertType = type.toLowerCase() as
            "note" | "tip" | "important" | "warning" | "caution";
          // 移除 Alert 标记 tokens (从 [ 到 ])
          firstLine.splice(0, closeIndex + 1);
        }
      }
    }
  }

  for (let j = 0; j < quoteLines.length; j++) {
    allTokens.push(...quoteLines[j]);
    if (j < quoteLines.length - 1) {
      allTokens.push({ type: "newline", count: 1 });
    }
  }

  const children = ctx.parseBlocks(allTokens);

  if (alertType) {
    return {
      node: {
        id: "",
        type: "alert",
        props: {
          alertType,
        },
        children,
        meta: { range: { start: 0, end: 0 }, status: "stable" },
      },
      nextIndex: i,
    };
  }

  return {
    node: {
      id: "",
      type: "blockquote",
      props: {},
      children,
      meta: { range: { start: 0, end: 0 }, status: "stable" },
    },
    nextIndex: i,
  };
}
