// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import MarkdownIt from "markdown-it";
import DOMPurify from "dompurify";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

const markdown = new MarkdownIt({ html: true });

function messageHtml(source: string): string {
  return DOMPurify.sanitize(markdown.render(source));
}

export function messageToMarkdown(source: string): string {
  const converter = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
  });
  converter.use(gfm);
  return converter.turndown(messageHtml(source));
}

/** 遍历渲染后的正文，按段落、列表、表格和代码块的阅读顺序输出。 */
export function messageToPlainText(source: string): string {
  const body = new DOMParser().parseFromString(
    messageHtml(source),
    "text/html"
  ).body;
  const codeBlocks: string[] = [];
  // 占位符只用于保留代码中的空行和缩进，使用本次唯一前缀避免与正文冲突。
  const prefix = `\u0000${crypto.randomUUID()}:`;
  function read(node: Node, depth = 0): string {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? "";
      if (
        !text.trim() &&
        ["BODY", "TABLE", "THEAD", "TBODY", "TFOOT", "UL", "OL"].includes(
          node.parentElement?.tagName ?? ""
        )
      )
        return "";
      return text.replace(/\s+/g, " ");
    }
    if (!(node instanceof Element)) return "";
    const children = () =>
      Array.from(node.childNodes)
        .map((child) => read(child, depth))
        .join("");
    switch (node.tagName) {
      case "PRE": {
        const id = codeBlocks.push(node.textContent ?? "") - 1;
        return `\n\n${prefix}${id}\u0000\n\n`;
      }
      case "BR":
        return "\n";
      case "IMG":
        return node.getAttribute("alt") ?? "";
      case "INPUT":
        return node.getAttribute("type") === "checkbox"
          ? node.hasAttribute("checked")
            ? "[x] "
            : "[ ] "
          : "";
      case "A": {
        const text = children();
        const href = node.getAttribute("href");
        return href && href !== text ? `${text} (${href})` : text;
      }
      case "UL":
      case "OL":
        return (
          "\n" +
          Array.from(node.children)
            .map((child) => read(child, depth + 1))
            .join("") +
          "\n"
        );
      case "LI": {
        const parent = node.parentElement;
        const index = parent ? Array.from(parent.children).indexOf(node) : 0;
        const marker =
          parent?.tagName === "OL"
            ? `${Number(parent.getAttribute("start") ?? 1) + index}.`
            : "-";
        return `${"  ".repeat(Math.max(0, depth - 1))}${marker} ${children().trim()}\n`;
      }
      case "TR":
        return (
          Array.from(node.children)
            .map((cell) => read(cell, depth).trim())
            .join("\t") + "\n"
        );
      case "TABLE":
        return `\n\n${children().trim()}\n\n`;
      case "P":
      case "DIV":
      case "SECTION":
      case "ARTICLE":
      case "BLOCKQUOTE":
      case "H1":
      case "H2":
      case "H3":
      case "H4":
      case "H5":
      case "H6":
        return `\n\n${children().trim()}\n\n`;
      case "HR":
        return "\n\n";
      default:
        return children();
    }
  }
  return Array.from(body.childNodes)
    .map((node) => read(node))
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .replace(
      new RegExp(`${prefix}(\\d+)\u0000`, "g"),
      (_match, index: string) => codeBlocks[Number(index)]
    );
}
