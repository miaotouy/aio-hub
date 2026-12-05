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
import {
  ActionButtonNode,
  AstNode,
  GenericHtmlNode,
  SessionVariableNode,
} from "../../../../shared/rich-text/types";

/**
 * 从 AST 节点数组中提取纯文本内容
 */
function extractTextFromNodes(nodes: AstNode[]): string {
  return nodes
    .map((node) => {
      if (node.type === "text") {
        return node.props.content;
      }
      if (node.children) {
        return extractTextFromNodes(node.children);
      }
      return "";
    })
    .join("");
}

/**
 * 解析内联HTML标签(在HTML块内部使用)
 */
export function parseInlineHtmlTag(
  ctx: ParserContext,
  tokens: Token[],
  start: number
): {
  node: GenericHtmlNode | ActionButtonNode | SessionVariableNode | null;
  nextIndex: number;
} {
  const openToken = tokens[start];
  if (openToken.type !== "html_open") {
    return { node: null, nextIndex: start + 1 };
  }

  const tagName = openToken.tagName.toLowerCase();

  // --- 特殊处理：<button> 标签可能是 ActionButton ---
  if (tagName === "button") {
    const action = openToken.attributes.type as
      "send" | "input" | "copy" | undefined;

    // 安全性检查：只处理白名单内的 action 类型
    if (action && ["send", "input", "copy"].includes(action)) {
      let label = "";
      let content = openToken.attributes.value || "";
      const style = openToken.attributes.style;
      let complete = !!openToken.selfClosing;
      let i = start + 1;

      if (openToken.selfClosing) {
        // 自闭合标签: label 和 content 都来自 value
        label = openToken.attributes.value || "";
        if (!content) {
          content = label;
        }
      } else {
        // 非自闭合标签: 收集内部 tokens
        const innerTokens: Token[] = [];
        let depth = 1;

        while (i < tokens.length && depth > 0) {
          const t = tokens[i];

          if (
            t.type === "html_open" &&
            t.tagName.toLowerCase() === "button" &&
            !t.selfClosing
          ) {
            depth++;
            innerTokens.push(t);
          } else if (
            t.type === "html_close" &&
            t.tagName.toLowerCase() === "button"
          ) {
            depth--;
            if (depth === 0) {
              complete = true;
              i++; // 跳过闭合标签
              break;
            }
            innerTokens.push(t);
          } else {
            innerTokens.push(t);
          }
          i++;
        }

        const childNodes = ctx.parseInlines(innerTokens);
        label = extractTextFromNodes(childNodes);
        if (!content) {
          content = label;
        }
      }

      const buttonNode: ActionButtonNode = {
        id: "",
        type: "action_button",
        props: { action, label, content, style },
        meta: {
          range: { start: 0, end: 0 },
          status: complete ? "stable" : "pending",
        },
      };

      return { node: buttonNode, nextIndex: i };
    }
  }

  // --- 特殊处理：<svar> 标签 ---
  if (tagName === "svar") {
    const name = openToken.attributes.name || openToken.attributes.path || "";
    const op = openToken.attributes.op || "=";
    const value = openToken.attributes.value || "";

    const svarNode: SessionVariableNode = {
      id: "",
      type: "session_variable",
      props: { name, op, value },
      meta: { range: { start: 0, end: 0 }, status: "stable" },
    };

    return { node: svarNode, nextIndex: start + 1 };
  }
  // --- 结束特殊处理 ---

  const htmlNode: GenericHtmlNode = {
    id: "",
    type: "generic_html",
    props: { tagName, attributes: openToken.attributes },
    children: [],
    meta: { range: { start: 0, end: 0 }, status: "stable" },
  };

  if (openToken.selfClosing) {
    return { node: htmlNode, nextIndex: start + 1 };
  }

  let i = start + 1;
  const innerTokens: Token[] = [];
  let depth = 1;

  while (i < tokens.length && depth > 0) {
    const t = tokens[i];

    if (t.type === "html_open" && t.tagName === tagName && !t.selfClosing) {
      depth++;
      innerTokens.push(t);
    } else if (t.type === "html_close" && t.tagName === tagName) {
      depth--;
      if (depth === 0) {
        i++;
        break;
      }
      innerTokens.push(t);
    } else {
      innerTokens.push(t);
    }
    i++;
  }

  // 递归解析内部内容(使用parseInlines保持内联特性)
  if (innerTokens.length > 0) {
    htmlNode.children = ctx.parseInlines(innerTokens);
  }

  return { node: htmlNode, nextIndex: i };
}
