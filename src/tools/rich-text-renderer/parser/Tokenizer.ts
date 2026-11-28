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

import { Token, type TokenizerOptions } from "./types";
import {
  findVcpToolBatch,
  findVcpRoleEnd,
  hideIncompleteVcpBatchStart,
} from "@/utils/vcpToolBatch";
import { restoreVcpEscapedLiterals } from "@/utils/vcpEscapedLiterals";
import { readCodeFenceOpening } from "./utils/code-fence";
import {
  decodeMarkdownEntities,
  readReferenceDefinition,
} from "./utils/markdown-reference";
import {
  readVcpCitationNumber,
  readVcpCitationSource,
} from "./utils/vcp-citation";
import {
  findRenderableVcpBlockBoundary,
  repairVcpContentForRendering,
} from "./vcpFenceRecovery";

// ============ 分词器 (性能优化版) ============

/**
 * 辅助函数：使用 sticky 正则匹配
 * Sticky 模式允许正则直接从指定位置开始匹配，避免了创建字符串切片的开销。
 */
function stickyMatch(
  regex: RegExp,
  text: string,
  pos: number
): RegExpExecArray | null {
  regex.lastIndex = pos;
  return regex.exec(text);
}

// 预编译正则表达式（带 sticky 标志，提升匹配性能）
const RE_HTML_TAG =
  /<(\/?)([a-zA-Z][a-zA-Z0-9_-]*)\s*((?:"[^"]*"|'[^']*'|[^>/"'])*)\s*(\/?)\>/y;
const RE_MATHJAX_INLINE = /\\\((.*?)\\\)/y;
const RE_ESCAPE_PUNCT = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
const RE_AUTOLINK = /<((?:https?|ftps?|mailto):[^\s>]+)>/y;
const RE_URL = /(https?:\/\/[^\s<"“'”]+)/y;
const RE_HTML_COMMENT = /<!--[\s\S]*?-->/y;
const RE_INDENT = /( *)/y;
const RE_HEADING = /(#{1,6})\s/y;
const RE_HR = /(---+|\*\*\*+|___+)(\s*)(?=\n|$)/y;
const RE_LIST = /([*+-]|\d+\.)\s/y;
const RE_BLOCKQUOTE = />[ \t]?/y;
const RE_ATTR = /([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
const RE_ENTITY =
  /&(?:#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/y;
const RE_SPECIAL_CHARS = /[&<`*_~^!\[\]()#>\n$“"”\\]/g;
// VCP (Variable & Command Protocol) 协议相关正则: https://github.com/lioensky/VCPToolBox
// 变体优先级: ESCAPE > exp > 标准，ESCAPE/exp 内容中可包含标准 VCP 协议字符（如 「始」/「末」）
// 冒号后允许可选空格（VCPToolBox _scanFields 会跳过冒号后空白）
const RE_VCP_ARG_ESCAPE =
  /([a-zA-Z0-9_-]+):\s*「始ESCAPE」([\s\S]*?)「末ESCAPE」/g;
const RE_VCP_ARG_EXP = /([a-zA-Z0-9_-]+):\s*「始exp」([\s\S]*?)「末exp」/g;
const VCP_STANDARD_ARG_PATTERN =
  /([a-zA-Z0-9_-]+):\s*「始」([\s\S]*?)「末」(?=\s*(?:,\s*(?:[a-zA-Z0-9_-]+\s*:\s*「始(?:ESCAPE|exp)?」|$)|[a-zA-Z0-9_-]+\s*:\s*「始(?:ESCAPE|exp)?」|$))/;
const RE_VCP_ARG = new RegExp(VCP_STANDARD_ARG_PATTERN.source, "g");
const RE_VCP_ARG_SINGLE = new RegExp(VCP_STANDARD_ARG_PATTERN.source);
const RE_VCP_PENDING = /([a-zA-Z0-9_-]+):\s*「始(?:ESCAPE|exp)?」([\s\S]*)$/y;
const RE_VCP_PENDING_MARKER = /:\s*「始(?:ESCAPE|exp)?」/g;
const RE_VCP_RESULT_FIELD =
  /-\s*(工具名称|执行状态|返回内容):\s*([\s\S]*?)(?=\n-\s*(?:工具名称|执行状态|返回内容):|\nVCP调用结果结束\]\]|$)/g;
const RE_VCP_ROLE_OPEN = /<<<\[ROLE_DIVIDE_(USER|ASSISTANT|SYSTEM)\]>>>/y;
const RE_VCP_DAILY_NOTE_OPEN = /<<<DailyNoteStart>>>/y;
const VCP_TOOL_SUMMARY_START = "[本轮工具调用摘要:]";
const VCP_TOOL_SUMMARY_END = "[本轮工具调用摘要结束]";

/** Find a delimiter first so long non-matching key runs are scanned only once. */
function findVcpPendingField(source: string): RegExpExecArray | null {
  RE_VCP_PENDING_MARKER.lastIndex = 0;
  let marker: RegExpExecArray | null;
  while ((marker = RE_VCP_PENDING_MARKER.exec(source)) !== null) {
    let keyStart = marker.index;
    while (keyStart > 0) {
      const char = source.charCodeAt(keyStart - 1);
      if (
        (char >= 48 && char <= 57) ||
        (char >= 65 && char <= 90) ||
        (char >= 97 && char <= 122) ||
        char === 95 ||
        char === 45
      )
        keyStart--;
      else break;
    }
    if (keyStart === marker.index) continue;
    RE_VCP_PENDING.lastIndex = keyStart;
    return RE_VCP_PENDING.exec(source);
  }
  return null;
}

// Single-dollar math stays within a text run; HTML must reach its own tokenizer branch.
function matchInlineMath(
  text: string,
  start: number
): { content: string; end: number } | null {
  if (start + 1 >= text.length || /\s/.test(text[start + 1])) return null;

  for (let end = start + 1; end < text.length; end++) {
    const char = text[end];
    if (char === "\n" || char === "\r") return null;
    if (
      char === "<" &&
      (text.startsWith("<!--", end) || stickyMatch(RE_HTML_TAG, text, end))
    ) {
      return null;
    }
    // Skip escaped delimiters, preserving the LaTeX source (including \$).
    if (
      char === "\\" &&
      end + 1 < text.length &&
      text[end + 1] !== "\n" &&
      text[end + 1] !== "\r"
    ) {
      end++;
      continue;
    }
    if (char === "$") {
      // A price's next dollar sign often starts a second amount, e.g. $5 and $10.
      if (
        end === start + 1 ||
        /\s/.test(text[end - 1]) ||
        /[0-9]/.test(text[end + 1] ?? "")
      )
        return null;
      return { content: text.slice(start + 1, end), end: end + 1 };
    }
  }
  return null;
}

/** Optional source coordinates for splitting a document at out-of-band anchors. */
export interface TokenSourceRange {
  start: number;
  end: number;
  code?: {
    start: number;
    end: number;
    indent: number;
    marker: string;
    language: string;
  };
}

export class Tokenizer {
  private readonly vcpFuzzyModeEnabled: boolean;

  constructor(options: TokenizerOptions = {}) {
    this.vcpFuzzyModeEnabled = options.vcpFuzzyModeEnabled !== false;
  }

  // HTML void elements (不需要闭合标签的元素)
  private static readonly voidElements = new Set([
    "area",
    "base",
    "br",
    "col",
    "embed",
    "hr",
    "img",
    "input",
    "link",
    "meta",
    "param",
    "source",
    "track",
    "wbr",
  ]);

  private static readonly rawElements = new Set(["script", "style"]);

  /**
   * 将完整文本转换为令牌序列
   */
  public tokenize(text: string, ranges?: TokenSourceRange[]): Token[] {
    const tokens: Token[] = [];
    const addText = (start: number, value: string) => {
      for (const token of this.tokenizeText(value, ranges, start))
        tokens.push(token);
    };
    let cursor = 0;
    let batch = findVcpToolBatch(text);
    // Frame batches before Markdown/HTML can consume or reinterpret the payload.
    while (batch) {
      const roles = /<<<\[ROLE_DIVIDE_(USER|ASSISTANT|SYSTEM)\]>>>/g;
      roles.lastIndex = cursor;
      let role: RegExpExecArray | null;
      let wrapped = false;
      while ((role = roles.exec(text)) && role.index < batch.start) {
        const endMarker = `<<<[END_ROLE_DIVIDE_${role[1]}]>>>`;
        const end = findVcpRoleEnd(text, endMarker, roles.lastIndex);
        if (end >= 0 && end < batch.start) {
          roles.lastIndex = end + endMarker.length;
          continue;
        }
        addText(cursor, text.slice(cursor, role.index));
        const next = end < 0 ? text.length : end + endMarker.length;
        tokens.push({
          type: "vcp_role",
          role: role[1].toLowerCase() as "user" | "assistant" | "system",
          content: text.slice(roles.lastIndex, end < 0 ? text.length : end),
          closed: end >= 0,
          raw: text.slice(role.index, next),
        });
        ranges?.push({ start: role.index, end: next });
        cursor = next;
        wrapped = true;
        break;
      }
      if (!wrapped) {
        addText(cursor, text.slice(cursor, batch.start));
        tokens.push({
          type: "vcp_role",
          role: "user",
          variant: "tool_batch",
          content: text.slice(batch.contentStart, batch.contentEnd),
          closed: batch.closed,
          raw: text.slice(batch.start, batch.end),
        });
        ranges?.push({ start: batch.start, end: batch.end });
        cursor = batch.end;
      }
      batch = findVcpToolBatch(text, cursor);
    }
    addText(cursor, hideIncompleteVcpBatchStart(text.slice(cursor)));
    return tokens;
  }

  private tokenizeText(
    text: string,
    ranges?: TokenSourceRange[],
    base = 0
  ): Token[] {
    const tokens: Token[] = [];
    const len = text.length;
    let i = 0;
    let atLineStart = true;
    let rawTagStack: string[] = [];
    let rangeStart = 0;
    let captured = 0;
    let code: TokenSourceRange["code"];
    const captureRanges = () => {
      while (captured < tokens.length) {
        ranges!.push({
          start: base + rangeStart,
          end: base + i,
          ...(code && { code }),
        });
        captured++;
      }
      code = undefined;
      rangeStart = i;
    };
    let htmlCodeDepth = 0;
    let htmlPreformattedDepth = 0;

    while (i < len) {
      if (ranges) captureRanges();
      const char = text.charCodeAt(i);

      // --- 原始文本模式 (Raw Mode) 处理 ---
      if (rawTagStack.length > 0) {
        // 原始模式仅处理换行符、匹配的闭合标签及普通文本
        if (char === 10) {
          tokens.push({ type: "newline", count: 1 });
          i++;
          atLineStart = true;
          continue;
        }

        if (char === 60) {
          // '<'
          const htmlMatch = stickyMatch(RE_HTML_TAG, text, i);
          if (htmlMatch) {
            const isClosing = !!htmlMatch[1];
            const tagName = htmlMatch[2].toLowerCase();
            const targetTagName = rawTagStack[rawTagStack.length - 1];

            // 仅当匹配栈顶标签名时退出原始模式
            if (isClosing && tagName === targetTagName) {
              rawTagStack.pop();
              tokens.push({ type: "html_close", tagName, raw: htmlMatch[0] });
              i += htmlMatch[0].length;
              atLineStart = false;
              continue;
            }
          }
        }

        // 贪婪匹配普通文本，直至遇到 '<' 或 '\n'
        RE_SPECIAL_CHARS.lastIndex = i;
        let match = RE_SPECIAL_CHARS.exec(text);
        let textEnd = len;
        if (match) {
          let searchIdx = match.index;
          while (searchIdx < len) {
            const c = text.charCodeAt(searchIdx);
            if (c === 60 || c === 10) {
              textEnd = searchIdx;
              break;
            }
            RE_SPECIAL_CHARS.lastIndex = searchIdx + 1;
            match = RE_SPECIAL_CHARS.exec(text);
            if (!match) {
              textEnd = len;
              break;
            }
            searchIdx = match.index;
          }
        }

        if (textEnd > i) {
          tokens.push({ type: "text", content: text.slice(i, textEnd) });
          i = textEnd;
        } else {
          tokens.push({ type: "text", content: text[i] });
          i++;
        }
        atLineStart = false;
        continue;
      }

      // --- 正常解析模式 ---

      // 1. 换行符
      if (char === 10) {
        let count = 1;
        while (i + count < len && text.charCodeAt(i + count) === 10) {
          count++;
        }
        let nextPos = i + count;
        let nextIndent = 0;
        while (text[nextPos] === " " || text[nextPos] === "\t") {
          nextIndent += text[nextPos] === "\t" ? 4 - (nextIndent % 4) : 1;
          nextPos++;
        }
        tokens.push({ type: "newline", count, nextIndent });
        i += count;
        atLineStart = true;
        continue;
      }

      if (char === 38) {
        const entity = stickyMatch(RE_ENTITY, text, i);
        tokens.push({
          type: "text",
          content: entity ? decodeMarkdownEntities(entity[0]) : "&",
          raw: entity?.[0],
          entityDecoded: true,
        });
        i += entity ? entity[0].length : 1;
        atLineStart = false;
        continue;
      }

      // 4. 转义字符 (优先级调高，以防 Windows 路径中的 \[ 被误认为 MathJax)
      if (char === 92) {
        // 先检查是否是转义标点
        if (i + 1 < len && RE_ESCAPE_PUNCT.test(text[i + 1])) {
          // 在转义之前，我们先尝试匹配 MathJax
          // 只有在不是常见的转义场景（如 \[ \] \( \)）或者 MathJax 匹配失败时，才走转义

          // 尝试 MathJax 块级公式 \[...\]
          if (text.charCodeAt(i + 1) === 91) {
            const startIdx = i + 2;
            let endIdx = startIdx;
            let found = false;
            while (endIdx < len) {
              if (
                text.charCodeAt(endIdx) === 92 &&
                endIdx + 1 < len &&
                text.charCodeAt(endIdx + 1) === 93
              ) {
                found = true;
                break;
              }
              endIdx++;
            }
            // 只有当公式内容不包含明显的路径特征（如反斜杠，且长度合理）时才认为是公式
            const formulaContent = text.slice(startIdx, endIdx);
            // 启发式判断：如果包含盘符特征（如 G:\ 或 C:/），则极大概率是 Windows 路径而不是公式
            const isWindowsPath = /^[a-zA-Z]:[\\/]/.test(formulaContent);
            // 如果包含大量的反斜杠且没有 LaTeX 关键字，也倾向于是路径
            const hasLatexKeywords =
              /\\(?:frac|sum|sqrt|alpha|beta|gamma|delta|theta|pi|infty|int)/.test(
                formulaContent
              );

            if (
              found &&
              formulaContent.length < 2000 &&
              !isWindowsPath &&
              (hasLatexKeywords || !formulaContent.includes("\\"))
            ) {
              i = endIdx + 2;
              tokens.push({
                type: "katex_block",
                content: formulaContent.trim(),
              });
              atLineStart = false;
              continue;
            }
          }

          // 尝试 MathJax 行内公式 \(...\)
          if (text.charCodeAt(i + 1) === 40) {
            const mathjaxMatch = stickyMatch(RE_MATHJAX_INLINE, text, i);
            if (mathjaxMatch) {
              const formulaContent = mathjaxMatch[1];
              if (
                !formulaContent.includes("\n") &&
                !formulaContent.includes("\\") &&
                formulaContent.length < 500
              ) {
                tokens.push({ type: "katex_inline", content: formulaContent });
                i += mathjaxMatch[0].length;
                atLineStart = false;
                continue;
              }
            }
          }

          // 否则，作为普通转义字符
          // 启发式：如果后面跟着 [ 且前面看起来像 Windows 盘符，则不转义，保留反斜杠
          // 这样可以保护像 G:\[... 这样的路径
          const isWindowsPathEscape =
            text[i + 1] === "[" && i > 1 && text[i - 1] === ":";
          if (isWindowsPathEscape) {
            tokens.push({ type: "text", content: "\\" });
            i += 1;
          } else {
            tokens.push({
              type: "text",
              content: text[i + 1],
              ...(text[i + 1] === "|" ? { raw: "\\|" } : {}),
            });
            i += 2;
          }
        } else {
          tokens.push({ type: "text", content: "\\" });
          i += 1;
        }
        atLineStart = false;
        continue;
      }

      // 5. URL, Autolink, Comment, HTML Tag
      if (char === 104) {
        // 'h'
        const urlMatch = stickyMatch(RE_URL, text, i);
        if (urlMatch) {
          let url = urlMatch[1];
          // 移除末尾可能被误匹配的标点符号
          const trailingPunct = /[.,!?;:]+$/;
          const punctMatch = url.match(trailingPunct);
          if (punctMatch) {
            url = url.slice(0, -punctMatch[0].length);
          }
          tokens.push({ type: "autolink", url, raw: url });
          i += url.length;
          atLineStart = false;
          continue;
        }
      }

      if (char === 60) {
        // '<'
        const autolinkMatch = stickyMatch(RE_AUTOLINK, text, i);
        if (autolinkMatch) {
          tokens.push({
            type: "autolink",
            url: autolinkMatch[1],
            raw: autolinkMatch[0],
          });
          i += autolinkMatch[0].length;
          atLineStart = false;
          continue;
        }

        const commentMatch = stickyMatch(RE_HTML_COMMENT, text, i);
        if (commentMatch) {
          tokens.push({
            type: "html_comment",
            content: commentMatch[0].slice(4, -3),
            raw: commentMatch[0],
          });
          i += commentMatch[0].length;
          atLineStart = false;
          continue;
        }

        const htmlMatch = stickyMatch(RE_HTML_TAG, text, i);
        if (htmlMatch) {
          const rawTag = htmlMatch[0];
          const isClosing = !!htmlMatch[1];
          const tagName = htmlMatch[2].toLowerCase();
          const attributes = this.parseAttributes(htmlMatch[3]);
          const isSelfClosing =
            !!htmlMatch[4] || Tokenizer.voidElements.has(tagName);

          // Code examples keep request delimiters literal, including while streaming.
          if (tagName === "code") {
            if (isClosing) htmlCodeDepth = Math.max(0, htmlCodeDepth - 1);
            else if (!isSelfClosing) htmlCodeDepth++;
          } else if (tagName === "pre" || tagName === "textarea") {
            if (isClosing)
              htmlPreformattedDepth = Math.max(0, htmlPreformattedDepth - 1);
            else if (!isSelfClosing) htmlPreformattedDepth++;
          }

          if (isClosing) {
            tokens.push({ type: "html_close", tagName, raw: rawTag });
          } else {
            // 只有当存在对应的闭合标签时，才进入 raw 模式
            // 这可以防止孤立的 <style> 标签吞噬掉后续的所有 Markdown 内容
            if (!isSelfClosing && Tokenizer.rawElements.has(tagName)) {
              const closeTag = `</${tagName}>`;
              if (
                text.toLowerCase().indexOf(closeTag, i + rawTag.length) !== -1
              ) {
                rawTagStack.push(tagName);
              }
            }
            tokens.push({
              type: "html_open",
              tagName,
              attributes,
              selfClosing: isSelfClosing,
              raw: rawTag,
            });
          }
          i += rawTag.length;
          atLineStart = false;
          continue;
        }
      }

      // 6. 块级标记通常位于行首；VCP 请求也允许紧接思考标签或正文。
      const atToolRequest = text.startsWith("<<<[TOOL_REQUEST]>>>", i);
      if (atLineStart || atToolRequest) {
        const indentMatch = stickyMatch(RE_INDENT, text, i);
        const indent = indentMatch ? indentMatch[1].length : 0;
        const posAfterIndent = i + indent;

        if (posAfterIndent < len) {
          const charAfterIndent = text.charCodeAt(posAfterIndent);

          // KaTeX 块级公式 $$
          if (
            indent < 4 &&
            charAfterIndent === 36 &&
            posAfterIndent + 1 < len &&
            text.charCodeAt(posAfterIndent + 1) === 36
          ) {
            // 启发式：如果后面紧跟数字（如 $$1.85），极大概率是金额而非公式起始
            const nextChar =
              posAfterIndent + 2 < len
                ? text.charCodeAt(posAfterIndent + 2)
                : -1;
            const isMoneyPattern = nextChar >= 48 && nextChar <= 57;

            if (!isMoneyPattern) {
              let startIdx = posAfterIndent + 2;
              let endIdx = startIdx;
              let found = false;

              // 寻找闭合的 $$，但不能跨越段落或 VCP 边界
              while (endIdx < len) {
                // 检查闭合标记
                if (
                  text.charCodeAt(endIdx) === 36 &&
                  endIdx + 1 < len &&
                  text.charCodeAt(endIdx + 1) === 36
                ) {
                  found = true;
                  break;
                }
                // 检查边界：段落分隔、VCP 角色切换、工具请求
                if (text.charCodeAt(endIdx) === 10) {
                  if (endIdx + 1 < len && text.charCodeAt(endIdx + 1) === 10)
                    break; // \n\n
                }
                if (
                  text.startsWith("<<<", endIdx) ||
                  text.startsWith("[[VCP", endIdx)
                ) {
                  break;
                }
                endIdx++;
              }

              if (found) {
                const formulaContent = text.slice(startIdx, endIdx).trim();
                i = endIdx + 2;
                tokens.push({ type: "katex_block", content: formulaContent });
                atLineStart = true;
                continue;
              }
            }
            // 如果没找到闭合或被判定为金额，则回退，让后续逻辑处理（可能会被识别为 text 或内联公式）
          }

          // Match complete fence lines; shorter inner fences remain code content.
          if (
            indent < 20 &&
            (charAfterIndent === 96 || charAfterIndent === 126)
          ) {
            const openingEndAt = text.indexOf("\n", posAfterIndent);
            const openingEnd = openingEndAt < 0 ? len : openingEndAt;
            const fence = readCodeFenceOpening(
              text.slice(posAfterIndent, openingEnd)
            );
            if (fence) {
              const contentStart = openingEnd < len ? openingEnd + 1 : len;
              // Search LF-delimited closing lines without allocating each intervening line.
              const closing = new RegExp(
                "(?:^|\\n) {0," +
                  (indent + 3) +
                  "}" +
                  fence.marker +
                  "{" +
                  fence.length +
                  ",}[ \\t\\r]*(?=\\n|$)",
                "g"
              );
              closing.lastIndex = Math.max(0, contentStart - 1);
              const match = closing.exec(text);
              const closed = !!match;
              let contentEnd = match
                ? match.index + (text[match.index] === "\n" ? 1 : 0)
                : len;
              const currentPos = match ? match.index + match[0].length : len;
              if (
                closed &&
                contentEnd > contentStart &&
                text[contentEnd - 1] === "\n"
              )
                contentEnd--;
              let codeContent = text.slice(contentStart, contentEnd);
              if (indent > 0)
                codeContent = codeContent.replace(
                  new RegExp("^ {0," + indent + "}", "gm"),
                  ""
                );
              tokens.push({
                type: "code_fence",
                language: decodeMarkdownEntities(fence.language),
                raw: codeContent,
                closed,
              });
              if (ranges)
                code = {
                  start: base + contentStart,
                  end: base + Math.max(contentStart, contentEnd),
                  indent,
                  marker: fence.marker,
                  language: fence.language,
                };
              i = currentPos;
              atLineStart = true;
              continue;
            }
          }

          const previous = tokens[tokens.length - 1];
          const definitionBoundary =
            !previous ||
            previous.type === "reference_definition" ||
            (previous.type === "newline" &&
              (previous.count >= 2 ||
                tokens[tokens.length - 2]?.type === "reference_definition"));
          if (indent < 4 && charAfterIndent === 91 && definitionBoundary) {
            const definition = readReferenceDefinition(text, posAfterIndent);
            const isCitation =
              definition && readVcpCitationNumber(definition.token.label);
            const visibleCitation =
              isCitation &&
              definition.token.href.startsWith("[") &&
              readVcpCitationSource(text, posAfterIndent);
            if (
              definition &&
              !visibleCitation &&
              !(isCitation && (htmlCodeDepth || htmlPreformattedDepth))
            ) {
              tokens.push(definition.token);
              i = definition.end;
              atLineStart = true;
              continue;
            }
          }

          // 标题 #
          if (indent < 4 && charAfterIndent === 35) {
            const headingMatch = stickyMatch(RE_HEADING, text, posAfterIndent);
            if (headingMatch) {
              tokens.push({
                type: "heading_marker",
                level: headingMatch[1].length,
                raw: headingMatch[0],
              });
              i = posAfterIndent + headingMatch[0].length;
              atLineStart = false;
              continue;
            }
          }

          // 水平线 ---, ***, ___
          if (
            indent < 4 &&
            (charAfterIndent === 45 ||
              charAfterIndent === 42 ||
              charAfterIndent === 95)
          ) {
            const hrMatch = stickyMatch(RE_HR, text, posAfterIndent);
            if (hrMatch) {
              tokens.push({ type: "hr_marker", raw: hrMatch[0] });
              i = posAfterIndent + hrMatch[0].length;
              atLineStart = false;
              continue;
            }
          }

          // 列表标记
          const listMatch = stickyMatch(RE_LIST, text, posAfterIndent);
          if (listMatch) {
            tokens.push({
              type: "list_marker",
              ordered: /\d+\./.test(listMatch[1]),
              ...(/^\d/.test(listMatch[1])
                ? { start: parseInt(listMatch[1], 10) }
                : {}),
              raw: listMatch[0],
              indent: indent,
            });
            i = posAfterIndent + listMatch[0].length;
            atLineStart = false;
            continue;
          }

          // 引用标记 >
          if (indent < 4 && charAfterIndent === 62) {
            const bqMatch = stickyMatch(RE_BLOCKQUOTE, text, posAfterIndent);
            if (bqMatch) {
              tokens.push({ type: "blockquote_marker", raw: bqMatch[0] });
              i = posAfterIndent + bqMatch[0].length;
              atLineStart = true;
              continue;
            }
          }

          // VCP 角色分割围栏 <<<[ROLE_DIVIDE_XXX]>>> / <<<[END_ROLE_DIVIDE_XXX]>>>
          if (
            charAfterIndent === 60 &&
            text.startsWith("<<<[ROLE_DIVIDE_", posAfterIndent)
          ) {
            const roleMatch = stickyMatch(
              RE_VCP_ROLE_OPEN,
              text,
              posAfterIndent
            );
            if (roleMatch) {
              const role = roleMatch[1].toLowerCase() as
                "user" | "assistant" | "system";
              const startMarker = roleMatch[0];
              const endMarker = `<<<[END_ROLE_DIVIDE_${roleMatch[1]}]>>>`;

              let currentPos = posAfterIndent + startMarker.length;
              const endIdx = text.indexOf(endMarker, currentPos);
              let content = "";
              let closed = false;

              if (endIdx !== -1) {
                content = text.slice(currentPos, endIdx);
                currentPos = endIdx + endMarker.length;
                closed = true;
              } else {
                content = text.slice(currentPos);
                currentPos = len;
                closed = false;
              }

              tokens.push({
                type: "vcp_role",
                role,
                content,
                closed,
                raw: startMarker + content + (closed ? endMarker : ""),
              });
              i = currentPos;
              atLineStart = true;
              continue;
            }
          }

          // TOOL_REQUEST_ESCAPE 是字面量；仅标准请求创建工具节点。
          if (
            htmlCodeDepth === 0 &&
            text.startsWith("<<<[TOOL_REQUEST]>>>", posAfterIndent)
          ) {
            const startMarker = "<<<[TOOL_REQUEST]>>>";
            const endMarker = "<<<[END_TOOL_REQUEST]>>>";
            let currentPos = posAfterIndent + startMarker.length;

            const boundary = findRenderableVcpBlockBoundary(
              text,
              currentPos,
              {
                endMarker,
                recoveryStartMarkers: ["<<<[TOOL_REQUEST]>>>"],
              },
              this.vcpFuzzyModeEnabled
            );

            if (boundary.status === "interrupted") {
              // 将损坏块按普通文本保留，随后从新的请求起始标记恢复，
              // 防止渲染器把两个独立请求合并成一个工具调用节点。
              tokens.push({
                type: "text",
                content: text.slice(i, boundary.nextStartIndex),
              });
              i = boundary.nextStartIndex;
              atLineStart = true;
              continue;
            }

            let vcpContent = "";
            let vcpContentForParsing = "";
            let closed = false;
            let fenceError: string | undefined;

            if (boundary.status === "complete") {
              vcpContent = text.slice(currentPos, boundary.endIndex);
              vcpContentForParsing = repairVcpContentForRendering(
                vcpContent,
                currentPos,
                "recovery" in boundary ? boundary.recovery : undefined
              );
              fenceError =
                "recovery" in boundary ? boundary.recovery.message : undefined;
              currentPos = boundary.endIndex + endMarker.length;
              closed = true;
            } else if (boundary.status === "recovered") {
              vcpContent = text.slice(currentPos, boundary.endIndex);
              vcpContentForParsing = vcpContent;
              currentPos = boundary.nextIndex;
              fenceError = boundary.message;
              // 显示范围已确定；原始协议是否闭合仍由执行侧严格判断。
              closed = true;
            } else {
              vcpContent = text.slice(currentPos);
              vcpContentForParsing = vcpContent;
              currentPos = len;
            }

            const args: Record<string, string> = {};
            let tool_name = "";
            let command = "";
            let maid = "";

            // 第一步：优先解析 ESCAPE/exp 变体（内容可含标准 VCP 字符，必须先处理）
            // 记录已匹配的字符范围，防止后续标准正则重复处理
            const matchedRanges: Array<[number, number]> = [];
            const matchedValueRanges: Array<[number, number]> = [];

            const parseEscapeVariant = (
              regex: RegExp,
              opening: string,
              closing: string
            ) => {
              // Missing delimiters make these unanchored field scans fail across the whole body.
              if (
                !vcpContentForParsing.includes(opening) ||
                !vcpContentForParsing.includes(closing)
              )
                return;
              let match;
              regex.lastIndex = 0;
              while ((match = regex.exec(vcpContentForParsing)) !== null) {
                const key = match[1];
                const value =
                  opening === "「始ESCAPE」"
                    ? restoreVcpEscapedLiterals(match[2])
                    : match[2];
                matchedRanges.push([match.index, regex.lastIndex]);
                const valueStart = match.index + match[0].indexOf("」") + 1;
                matchedValueRanges.push([
                  valueStart,
                  valueStart + match[2].length,
                ]);
                if (key === "tool_name") tool_name = value;
                else if (key === "command") command = value;
                else if (key === "maid") maid = value;
                else args[key] = value;
              }
            };

            parseEscapeVariant(
              RE_VCP_ARG_ESCAPE,
              "「始ESCAPE」",
              "「末ESCAPE」"
            );
            parseEscapeVariant(RE_VCP_ARG_EXP, "「始exp」", "「末exp」");

            // 第二步：构建去除已匹配范围的内容，再用标准正则扫描
            matchedRanges.sort((a, b) => a[0] - b[0]);
            matchedValueRanges.sort((a, b) => a[0] - b[0]);
            // 完整屏蔽用于 pending 检查；扫描标准字段时保留 ESCAPE/exp
            // 的字段外壳，让前一个标准字段仍能看到下一个字段边界。
            const maskRanges = (
              source: string,
              ranges: Array<[number, number]>
            ) => {
              let result = source;
              for (let ri = ranges.length - 1; ri >= 0; ri--) {
                const [start, end] = ranges[ri];
                result =
                  result.slice(0, start) +
                  " ".repeat(end - start) +
                  result.slice(end);
              }
              return result;
            };
            const maskedContent = maskRanges(
              vcpContentForParsing,
              matchedRanges
            );
            const scanContent = maskRanges(
              vcpContentForParsing,
              matchedValueRanges
            );

            let match;
            RE_VCP_ARG.lastIndex = 0;
            let lastMatchEnd = 0;
            if (
              scanContent.includes("「始」") &&
              scanContent.includes("「末」")
            ) {
              while ((match = RE_VCP_ARG.exec(scanContent)) !== null) {
                const key = match[1];
                const value = match[2];
                // 使用原始 vcpContent 中对应位置的真实值
                const realValue = vcpContentForParsing
                  .slice(match.index)
                  .match(RE_VCP_ARG_SINGLE);
                const actualValue = realValue ? realValue[2] : value;
                if (key === "tool_name") tool_name = tool_name || actualValue;
                else if (key === "command") command = command || actualValue;
                else if (key === "maid") maid = maid || actualValue;
                else if (!args[key]) args[key] = actualValue;
                lastMatchEnd = RE_VCP_ARG.lastIndex;
              }
            }

            const remainingVcp = maskedContent.slice(lastMatchEnd).trim();
            const pendingMatch = findVcpPendingField(remainingVcp);
            if (pendingMatch) {
              const key = pendingMatch[1];
              // pending 情形取原始内容中对应的值
              const pendingStart = maskedContent.lastIndexOf(
                pendingMatch[0].trim()
              );
              const rawPendingMatch =
                pendingStart >= 0
                  ? findVcpPendingField(
                      vcpContentForParsing.slice(pendingStart)
                    )
                  : null;
              const value = rawPendingMatch
                ? rawPendingMatch[2]
                : pendingMatch[2];
              if (key === "tool_name") tool_name = tool_name || value;
              else if (key === "command") command = command || value;
              else if (key === "maid") maid = maid || value;
              else if (!args[key]) args[key] = value;
            }

            // JEV 自然语言工具调用：块内以 JEV 前缀键携带自然语言指令，没有 tool_name 字段，
            // 仅识别 JEV 前缀作为工具名展示，指令内容不做二次解析、原样保留在 args 中
            if (!tool_name && args.JEV) {
              tool_name = "JEV";
            }

            tokens.push({
              type: "vcp_tool",
              raw: text.slice(posAfterIndent, currentPos),
              closed,
              tool_name,
              command,
              maid,
              args,
              fenceError,
            });
            i = currentPos;
            atLineStart = true;
            continue;
          }

          // 日记围栏 <<<DailyNoteStart>>> / <<<DailyNoteEnd>>>
          const dailyNoteMatch = stickyMatch(
            RE_VCP_DAILY_NOTE_OPEN,
            text,
            posAfterIndent
          );
          if (dailyNoteMatch) {
            const startMarker = dailyNoteMatch[0];
            const endMarker = "<<<DailyNoteEnd>>>";
            let currentPos = posAfterIndent + startMarker.length;

            const endIdx = text.indexOf(endMarker, currentPos);
            let content = "";
            let closed = false;

            if (endIdx !== -1) {
              content = text.slice(currentPos, endIdx);
              currentPos = endIdx + endMarker.length;
              closed = true;
            } else {
              content = text.slice(currentPos);
              currentPos = len;
              closed = false;
            }

            tokens.push({
              type: "vcp_daily_note",
              content,
              closed,
              raw: startMarker + content + (closed ? endMarker : ""),
            });
            i = currentPos;
            atLineStart = true;
            continue;
          }

          // VCP 本轮工具调用摘要 [本轮工具调用摘要:] ... [本轮工具调用摘要结束]
          if (text.startsWith(VCP_TOOL_SUMMARY_START, posAfterIndent)) {
            let currentPos = posAfterIndent + VCP_TOOL_SUMMARY_START.length;
            const endIdx = text.indexOf(VCP_TOOL_SUMMARY_END, currentPos);
            let content = "";
            let closed = false;

            if (endIdx !== -1) {
              content = text.slice(currentPos, endIdx);
              currentPos = endIdx + VCP_TOOL_SUMMARY_END.length;
              closed = true;
            } else {
              content = text.slice(currentPos);
              currentPos = len;
              closed = false;
            }

            tokens.push({
              type: "vcp_role",
              role: "user",
              variant: "tool_summary",
              content,
              closed,
              raw:
                VCP_TOOL_SUMMARY_START +
                content +
                (closed ? VCP_TOOL_SUMMARY_END : ""),
            });
            i = currentPos;
            atLineStart = true;
            continue;
          }

          // VCP 调用结果信息汇总 [[VCP调用结果信息汇总:
          if (text.startsWith("[[VCP调用结果信息汇总:", posAfterIndent)) {
            const startMarker = "[[VCP调用结果信息汇总:";
            const endMarker = "VCP调用结果结束]]";
            let currentPos = posAfterIndent + startMarker.length;

            const endIdx = text.indexOf(endMarker, currentPos);
            let vcpContent = "";
            let closed = false;

            if (endIdx !== -1) {
              vcpContent = text.slice(currentPos, endIdx);
              currentPos = endIdx + endMarker.length;
              closed = true;
            } else {
              vcpContent = text.slice(currentPos);
              currentPos = len;
              closed = false;
            }

            let tool_name = "";
            let status = "";
            let resultContent = "";

            let match;
            RE_VCP_RESULT_FIELD.lastIndex = 0;
            while ((match = RE_VCP_RESULT_FIELD.exec(vcpContent)) !== null) {
              const key = match[1] as string;
              const value = match[2].trim();
              if (key === "工具名称") tool_name = value;
              else if (key === "执行状态") status = value;
              else if (key === "返回内容") resultContent = value;
            }

            tokens.push({
              type: "vcp_tool",
              raw: startMarker + vcpContent + (closed ? endMarker : ""),
              closed,
              isResult: true,
              tool_name,
              command: "",
              status,
              resultContent,
              args: {},
            });
            i = currentPos;
            atLineStart = true;
            continue;
          }
        }
      }

      // 7. Markdown 内联定界符
      if (char === 8220) {
        // “
        tokens.push({ type: "quote_delimiter", marker: "“", raw: "“" });
        i += 1;
        atLineStart = false;
        continue;
      }
      if (char === 8221) {
        // ”
        tokens.push({ type: "quote_delimiter", marker: "”", raw: "”" });
        i += 1;
        atLineStart = false;
        continue;
      }
      if (char === 34) {
        // "
        tokens.push({ type: "quote_delimiter", marker: '"', raw: '"' });
        i += 1;
        atLineStart = false;
        continue;
      }

      if (char === 126) {
        // ~ (下标或删除线)
        const isWordCharacter = (code: number) =>
          (code >= 48 && code <= 57) || // 0-9
          (code >= 65 && code <= 90) || // A-Z
          (code >= 97 && code <= 122) || // a-z
          code > 127; // 中文等非 ASCII 字符

        const isWhitespace = (code: number) => code <= 32;

        // 标点符号判断 (包含中文标点)
        const isPunctuation = (code: number) => {
          // 常见标点：! " # $ % & ' ( ) * + , - . / : ; < = > ? @ [ \ ] ^ _ ` { | } ~
          if (code >= 33 && code <= 47) return true;
          if (code >= 58 && code <= 64) return true;
          if (code >= 91 && code <= 96) return true;
          if (code >= 123 && code <= 126) return true;
          // 中文标点范围 (部分常用)
          if (code >= 0x3000 && code <= 0x303f) return true; // 句号、逗号等
          if (code >= 0xff00 && code <= 0xffef) return true; // 全角标点
          return false;
        };

        const prevChar = i > 0 ? text.charCodeAt(i - 1) : -1;
        const nextChar = i + 1 < len ? text.charCodeAt(i + 1) : -1;

        if (nextChar === 126) {
          // ~~ (删除线)
          const nextNextChar = i + 2 < len ? text.charCodeAt(i + 2) : -1;
          // 如果两侧都是词内字符，则不视为删除线
          if (isWordCharacter(prevChar) && isWordCharacter(nextNextChar)) {
            tokens.push({ type: "text", content: "~~" });
          } else {
            tokens.push({
              type: "strikethrough_delimiter",
              marker: "~~",
              raw: "~~",
            });
          }
          i += 2;
        } else {
          // ~ (下标)
          // 语气助词保护：如果 ~ 右侧是标点符号或空白，或者两侧都是词内字符，则不视为下标
          if (
            (isWordCharacter(prevChar) && isWordCharacter(nextChar)) ||
            (isWhitespace(prevChar) && isWhitespace(nextChar)) ||
            isPunctuation(nextChar) ||
            isWhitespace(nextChar) ||
            nextChar === -1 // 文本末尾
          ) {
            tokens.push({ type: "text", content: "~" });
          } else {
            tokens.push({ type: "subscript_delimiter", marker: "~", raw: "~" });
          }
          i += 1;
        }
        atLineStart = false;
        continue;
      }

      if (char === 94) {
        // ^
        tokens.push({ type: "superscript_delimiter", marker: "^", raw: "^" });
        i += 1;
        atLineStart = false;
        continue;
      }

      if (char === 42) {
        // *
        if (
          i + 2 < len &&
          text.charCodeAt(i + 1) === 42 &&
          text.charCodeAt(i + 2) === 42
        ) {
          tokens.push({ type: "triple_delimiter", marker: "***", raw: "***" });
          i += 3;
        } else if (i + 1 < len && text.charCodeAt(i + 1) === 42) {
          tokens.push({ type: "strong_delimiter", marker: "**", raw: "**" });
          i += 2;
        } else {
          tokens.push({ type: "em_delimiter", marker: "*", raw: "*" });
          i += 1;
        }
        atLineStart = false;
        continue;
      }

      if (char === 95) {
        // _
        if (i + 1 < len && text.charCodeAt(i + 1) === 95) {
          tokens.push({ type: "strong_delimiter", marker: "__", raw: "__" });
          i += 2;
        } else {
          // GFM 风格的词内强调限制 (Intra-word emphasis restriction)
          // 如果下划线两侧都是字母或数字，则不视为强调标记，而是作为普通文本
          const prevChar = i > 0 ? text.charCodeAt(i - 1) : -1;
          const nextChar = i + 1 < len ? text.charCodeAt(i + 1) : -1;

          const isAlphanumeric = (code: number) =>
            (code >= 48 && code <= 57) || // 0-9
            (code >= 65 && code <= 90) || // A-Z
            (code >= 97 && code <= 122); // a-z

          if (isAlphanumeric(prevChar) && isAlphanumeric(nextChar)) {
            tokens.push({ type: "text", content: "_" });
          } else {
            tokens.push({ type: "em_delimiter", marker: "_", raw: "_" });
          }
          i += 1;
        }
        atLineStart = false;
        continue;
      }

      // 8. 行内代码 `
      if (char === 96) {
        let tickCount = 0;
        while (i + tickCount < len && text.charCodeAt(i + tickCount) === 96) {
          tickCount++;
        }

        let contentEndIndex = -1;
        let searchIndex = i + tickCount;
        let searchBoundary = len;
        const paragraphBreakIndex = text.indexOf("\n\n", searchIndex);
        if (paragraphBreakIndex !== -1) searchBoundary = paragraphBreakIndex;

        while (searchIndex < searchBoundary) {
          const nextTickIndex = text.indexOf("`", searchIndex);
          if (nextTickIndex === -1 || nextTickIndex >= searchBoundary) break;

          let currentTickCount = 0;
          let k = nextTickIndex;
          while (k < len && text.charCodeAt(k) === 96) {
            currentTickCount++;
            k++;
          }

          if (currentTickCount === tickCount) {
            contentEndIndex = nextTickIndex;
            break;
          }
          searchIndex = k;
        }

        if (contentEndIndex !== -1) {
          let content = text.slice(i + tickCount, contentEndIndex);
          if (
            content.length >= 2 &&
            content.startsWith(" ") &&
            content.endsWith(" ") &&
            content.trim().length > 0
          ) {
            content = content.slice(1, -1);
          }
          tokens.push({ type: "inline_code", content });
          i = contentEndIndex + tickCount;
          atLineStart = false;
          continue;
        } else {
          tokens.push({ type: "text", content: "`" });
          i += 1;
          atLineStart = false;
          continue;
        }
      }

      // 9. KaTeX 公式 $
      if (char === 36) {
        // $$
        if (i + 1 < len && text.charCodeAt(i + 1) === 36) {
          // 启发式：如果后面紧跟数字（如 $$1.85），极大概率是金额而非公式起始
          const nextChar = i + 2 < len ? text.charCodeAt(i + 2) : -1;
          const isMoneyPattern = nextChar >= 48 && nextChar <= 57;

          if (!isMoneyPattern) {
            const startIdx = i + 2;
            let endIdx = startIdx;
            let found = false;

            // 寻找闭合的 $$，但不能跨越段落或 VCP 边界
            while (endIdx < len) {
              if (
                text.charCodeAt(endIdx) === 36 &&
                endIdx + 1 < len &&
                text.charCodeAt(endIdx + 1) === 36
              ) {
                found = true;
                break;
              }
              // 检查边界
              if (text.charCodeAt(endIdx) === 10) {
                if (endIdx + 1 < len && text.charCodeAt(endIdx + 1) === 10)
                  break; // \n\n
              }
              if (
                text.startsWith("<<<", endIdx) ||
                text.startsWith("[[VCP", endIdx)
              ) {
                break;
              }
              endIdx++;
            }

            if (found) {
              const formulaContent = text.slice(startIdx, endIdx).trim();
              i = endIdx + 2;
              tokens.push({ type: "katex_block", content: formulaContent });
              atLineStart = false;
              continue;
            }
          }
          // 如果没找到闭合或判定为金额，则作为普通文本处理第一个 $，循环继续会处理第二个 $
        }
        // $
        const formulaMatch = matchInlineMath(text, i);
        if (formulaMatch) {
          tokens.push({ type: "katex_inline", content: formulaMatch.content });
          i = formulaMatch.end;
          atLineStart = false;
          continue;
        }
        tokens.push({ type: "text", content: "$" });
        i += 1;
        atLineStart = false;
        continue;
      }

      // 10. 图片与链接 ![, [, ], (, )
      if (char === 33 && i + 1 < len && text.charCodeAt(i + 1) === 91) {
        tokens.push({ type: "image_marker", raw: "!" });
        i += 1;
        atLineStart = false;
        continue;
      }
      if (char === 91) {
        const source =
          htmlCodeDepth || htmlPreformattedDepth
            ? undefined
            : readVcpCitationSource(text, i);
        tokens.push(
          source
            ? { type: "link_text_open", raw: "[", vcpCitationSource: source }
            : { type: "link_text_open", raw: "[" }
        );
        i += 1;
        atLineStart = false;
        continue;
      }
      if (char === 93) {
        tokens.push({ type: "link_text_close", raw: "]" });
        i += 1;
        atLineStart = false;
        continue;
      }
      if (char === 40) {
        // 优化：如果是链接或图片的 URL 部分 (紧跟在 ] 之后)
        // 我们贪婪地匹配到闭合括号，以保护其中的 Windows 路径不被转义逻辑破坏
        const prevToken = tokens[tokens.length - 1];
        if (prevToken && prevToken.type === "link_text_close") {
          let depth = 1;
          let j = i + 1;
          while (j < len && depth > 0) {
            if (text.charCodeAt(j) === 40)
              depth++; // (
            else if (text.charCodeAt(j) === 41) depth--; // )
            j++;
          }
          if (depth === 0) {
            const urlContent = text.slice(i + 1, j - 1);
            tokens.push({ type: "link_url_open", raw: "(" });
            tokens.push({ type: "text", content: urlContent });
            tokens.push({ type: "link_url_close", raw: ")" });
            i = j;
            atLineStart = false;
            continue;
          }
        }

        tokens.push({ type: "link_url_open", raw: "(" });
        i += 1;
        atLineStart = false;
        continue;
      }
      if (char === 41) {
        tokens.push({ type: "link_url_close", raw: ")" });
        i += 1;
        atLineStart = false;
        continue;
      }

      // 11. 普通文本收集
      RE_SPECIAL_CHARS.lastIndex = i;
      const match = RE_SPECIAL_CHARS.exec(text);

      if (!match) {
        tokens.push({ type: "text", content: text.slice(i) });
        i = len;
      } else if (match.index > i) {
        tokens.push({ type: "text", content: text.slice(i, match.index) });
        i = match.index;
        atLineStart = false;
      } else {
        tokens.push({ type: "text", content: text[i] });
        i++;
        atLineStart = false;
      }
    }

    if (ranges) captureRanges();
    return tokens;
  }

  private parseAttributes(attrString: string): Record<string, string> {
    const attributes: Record<string, string> = {};
    RE_ATTR.lastIndex = 0;
    let match;
    while ((match = RE_ATTR.exec(attrString)) !== null) {
      const key = match[1];
      const value = match[2] || match[3] || match[4] || "";
      attributes[key] = value;
    }
    return attributes;
  }
}
