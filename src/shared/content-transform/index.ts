// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { ContentParser } from "../../tools/rich-text-renderer/core/ContentParser";
import {
  Tokenizer,
  type TokenSourceRange,
} from "../../tools/rich-text-renderer/parser/Tokenizer";
import type { AstNode, ActionButtonNode } from "../rich-text/types";
import { formatFencedText } from "../chat/fenced-text";
import { BLOCK_LEVEL_TAGS } from "../../tools/rich-text-renderer/parser/utils/block-utils";
import { htmlElementEnd } from "./source";

export interface ContentTransformOptions {
  format: "markdown" | "text";
  input?: "mixed" | "markdown";
  purpose?: "reading" | "context" | "summary";
  includeReasoning?: boolean;
  thinkTagNames?: string[];
  baseUrl?: string;
}
const THINK_TAGS = ["think", "guguthink", "thinking"];
const HIDDEN = new Set(["script", "style", "template", "head"]);
const BLOCKS = new Set([
  "html",
  "body",
  "main",
  "article",
  "section",
  "header",
  "footer",
  "div",
  "p",
  "figure",
  "figcaption",
  "details",
  "summary",
  "address",
]);
const escapeText = (value: string) => value.replace(/[\\`*_[\]<>]/g, "\\$&");
const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
function url(value: string, base?: string): string {
  if (
    /^(?:javascript|vbscript|data):/i.test(value.replace(/[\s\x00-\x1f]/g, ""))
  )
    return "";
  if (!base || !value) return value;
  try {
    return new URL(value, base).href;
  } catch {
    return value;
  }
}
function fence(value: string, language = ""): string {
  const wrapped = formatFencedText(value);
  return wrapped.replace("\n", `${language}\n`);
}
function inlineCode(value: string): string {
  const marker = "`".repeat(
    Math.max(1, ...(value.match(/`+/g) ?? []).map((s) => s.length + 1))
  );
  return marker + " " + value + " " + marker;
}

/** Serializes the renderer's parsed meaning without mounting components or running actions. */
function serializer(
  options: ContentTransformOptions,
  onAction?: (action: ActionButtonNode) => boolean
) {
  const markdown = options.format === "markdown";
  const summary = options.purpose === "summary";
  const thinkTags = new Set(
    (options.thinkTagNames ?? THINK_TAGS).map((tag) => tag.toLowerCase())
  );
  const nodes = (values: readonly AstNode[]): string =>
    values.map(node).reduce(joinFragments, "");
  const block = (value: string) => (value ? `\n\n${value.trim()}\n\n` : "");
  const link = (label: string, href: string, image = false) => {
    const target = url(href, options.baseUrl);
    if (summary) return label || (image ? "[图片]" : "");
    if (!target) return label;
    return markdown
      ? `${image ? "!" : ""}[${label}](${target.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/\s/g, "%20")})`
      : `${label}${label ? " " : ""}(${target})`;
  };
  const tagOf = (n: AstNode) =>
    n.type === "generic_html" ? n.props.tagName.toLowerCase() : n.type;
  const rowsOf = (n: AstNode): AstNode[] => {
    if (tagOf(n) === "tr" || n.type === "table_row") return [n];
    return (n.children ?? []).flatMap(rowsOf);
  };
  const hasNestedTable = (n: AstNode): boolean =>
    (n.children ?? []).some(
      (child) => tagOf(child) === "table" || hasNestedTable(child)
    );
  const tableHtml = (n: AstNode): string => {
    if (n.type === "text") return escapeHtml(n.props.content);
    const content = (n.children ?? []).map(tableHtml).join("");
    if (n.type === "inline_code")
      return `<code>${escapeHtml(n.props.content)}</code>`;
    if (n.type === "hard_break") return "<br>";
    if (n.type === "link")
      return `<a href="${escapeHtml(url(n.props.href, options.baseUrl))}">${content}</a>`;
    if (n.type === "image")
      return `<img src="${escapeHtml(url(n.props.src, options.baseUrl))}" alt="${escapeHtml(n.props.alt || "")}">`;
    const tags: Partial<Record<AstNode["type"], string>> = {
      paragraph: "p",
      strong: "strong",
      em: "em",
      strikethrough: "del",
      table: "table",
      table_row: "tr",
      list_item: "li",
      blockquote: "blockquote",
    };
    const normalizedTag =
      n.type === "table_cell"
        ? n.props.isHeader
          ? "th"
          : "td"
        : n.type === "list"
          ? n.props.ordered
            ? "ol"
            : "ul"
          : tags[n.type];
    if (normalizedTag) return `<${normalizedTag}>${content}</${normalizedTag}>`;
    if (n.type !== "generic_html") return escapeHtml(nodes([n]).trim());
    const tag = tagOf(n);
    if (HIDDEN.has(tag)) return "";
    if (thinkTags.has(tag)) return escapeHtml(node(n));
    const allowed = new Set([
      "table",
      "caption",
      "thead",
      "tbody",
      "tfoot",
      "tr",
      "th",
      "td",
      "p",
      "div",
      "span",
      "br",
      "strong",
      "b",
      "em",
      "i",
      "sup",
      "sub",
      "del",
      "ins",
      "s",
      "blockquote",
      "code",
      "pre",
      "a",
      "img",
      "ul",
      "ol",
      "li",
    ]);
    if (!allowed.has(tag)) return content;
    const attrs = Object.entries(n.props.attributes)
      .filter(([key]) =>
        [
          "rowspan",
          "colspan",
          "scope",
          "id",
          "name",
          "href",
          "src",
          "alt",
          "title",
          "start",
        ].includes(key)
      )
      .map(
        ([key, value]) =>
          ` ${key}="${escapeHtml(key === "href" || key === "src" ? url(value, options.baseUrl) : value)}"`
      )
      .join("");
    return `<${tag}${attrs}>${content}${tag === "br" || tag === "img" ? "" : `</${tag}>`}`;
  };
  const table = (n: AstNode): string => {
    const rows = rowsOf(n);
    if (
      markdown &&
      n.type === "generic_html" &&
      (hasNestedTable(n) ||
        rows.some((row) =>
          row.children?.some(
            (cell) =>
              cell.type === "generic_html" &&
              ["rowspan", "colspan"].some(
                (key) => Number(cell.props.attributes[key] ?? 1) !== 1
              )
          )
        ))
    )
      return block(tableHtml(n));
    const cells = rows.map((row) =>
      (row.children ?? []).filter(
        (cell) =>
          cell.type === "table_cell" || ["td", "th"].includes(tagOf(cell))
      )
    );
    const values = cells.map((row) =>
      row.map((cell) => nodes(cell.children ?? []).trim())
    );
    if (!values.length) return "";
    if (!markdown) {
      const grid: string[][] = values.map(() => []);
      // HTML limits colspan to 1000; bound expansion to that same public table limit.
      cells.forEach((row, y) => {
        let x = 0;
        row.forEach((cell, index) => {
          while (grid[y][x] !== undefined) x++;
          const attrs =
            cell.type === "generic_html" ? cell.props.attributes : {};
          const width = Math.min(
            1000,
            Math.max(1, Math.trunc(Number(attrs.colspan)) || 1)
          );
          const height =
            attrs.rowspan === "0"
              ? rows.length - y
              : Math.min(
                  rows.length - y,
                  Math.max(1, Math.trunc(Number(attrs.rowspan)) || 1)
                );
          for (let dy = 0; dy < height; dy++)
            for (let dx = 0; dx < width; dx++)
              grid[y + dy][x + dx] = values[y][index];
          x += width;
        });
      });
      return block(
        grid
          .map((row) =>
            row.map((cell) => cell.replace(/\n+/g, " / ")).join(" | ")
          )
          .join("\n")
      );
    }
    const first = rows[0]?.children?.[0];
    const hasHeader =
      first &&
      (tagOf(first) === "th" ||
        (first.type === "table_cell" && first.props.isHeader));
    const width = Math.max(...values.map((row) => row.length));
    if (!hasHeader) values.unshift(Array(width).fill(""));
    const line = (row: string[]) =>
      `| ${Array.from({ length: width }, (_, i) => (row[i] ?? "").replace(/\|/g, "\\|").replace(/[ \t]*\n+/g, "<br>")).join(" | ")} |`;
    return block(
      [
        line(values[0]),
        line(Array(width).fill("---")),
        ...values.slice(1).map(line),
      ].join("\n")
    );
  };
  function node(n: AstNode): string {
    switch (n.type) {
      case "text":
        return markdown ? escapeText(n.props.content) : n.props.content;
      case "paragraph":
        return block(nodes(n.children));
      case "heading":
        return block(
          `${markdown ? "#".repeat(n.props.level) + " " : ""}${nodes(n.children)}`
        );
      case "strong":
      case "em":
      case "strikethrough": {
        const marker =
          n.type === "strong" ? "**" : n.type === "em" ? "*" : "~~";
        return markdown
          ? marker + nodes(n.children) + marker
          : nodes(n.children);
      }
      case "quote":
        return n.props.startMarker + nodes(n.children) + n.props.endMarker;
      case "inline_code": {
        if (!markdown) return n.props.content;
        return inlineCode(n.props.content);
      }
      case "code_block":
      case "mermaid":
        return block(
          markdown
            ? fence(
                n.props.content,
                n.type === "mermaid" ? "mermaid" : n.props.language
              )
            : n.props.content
        );
      case "katex_inline":
        return markdown ? `$${n.props.content}$` : n.props.content;
      case "katex_block":
        return block(markdown ? `$$\n${n.props.content}\n$$` : n.props.content);
      case "hard_break":
        return markdown ? "  \n" : "\n";
      case "hr":
        return markdown ? "\n\n---\n\n" : "\n\n";
      case "link":
        return link(nodes(n.children), n.props.href);
      case "image":
        return link(n.props.alt || "[图片]", n.props.src, true);
      case "audio":
      case "video":
        return block(
          link(
            n.props.title || (n.type === "audio" ? "音频" : "视频"),
            n.props.src
          )
        );
      case "action_button":
        return onAction?.(n) ? "" : n.props.label;
      case "session_variable":
        return "";
      case "llm_think":
        return options.includeReasoning === false
          ? ""
          : block(`${markdown ? "**思考**" : "思考"}\n\n${nodes(n.children)}`);
      case "blockquote":
      case "alert": {
        const value = (
          onAction && n.type === "blockquote"
            ? serializer(options)(n.children)
            : nodes(n.children)
        ).trim();
        return block(
          markdown
            ? value
                .split("\n")
                .map((line) => "> " + line)
                .join("\n")
            : value
        );
      }
      case "list":
        return block(
          n.children
            .map((child, i) => {
              const marker = n.props.ordered
                ? `${(n.props.start ?? 1) + i}. `
                : "- ";
              return (
                marker +
                nodes(child.children ?? [])
                  .trim()
                  .replace(/\n/g, "\n" + " ".repeat(marker.length))
              );
            })
            .join("\n")
        );
      case "table":
        return table(n);
      case "vcp_tool":
        return markdown ? block(fence(n.props.raw)) : n.props.raw;
      case "vcp_role":
      case "vcp_daily_note":
        return nodes(n.children);
      case "html_block":
      case "html_inline":
        return nodes(
          new ContentParser(
            new Set(options.thinkTagNames ?? THINK_TAGS),
            [],
            false,
            false
          ).parse(n.props.content)
        );
      case "generic_html": {
        const tag = tagOf(n),
          a = n.props.attributes;
        if (HIDDEN.has(tag)) return "";
        if (thinkTags.has(tag))
          return options.includeReasoning === false
            ? ""
            : block(
                `${markdown ? "**思考**" : "思考"}\n\n${nodes(n.children)}`
              );
        if (tag === "table") return table(n);
        if (tag === "img")
          return link(
            a.alt || "[图片]",
            a.src || a["data-src"] || a["data-actualsrc"] || "",
            true
          );
        if (tag === "audio" || tag === "video") {
          const source = n.children.find(
            (c) => c.type === "generic_html" && c.props.tagName === "source"
          );
          return block(
            link(
              a.title || (tag === "audio" ? "音频" : "视频"),
              a.src ||
                (source?.type === "generic_html"
                  ? source.props.attributes.src
                  : "") ||
                ""
            )
          );
        }
        if (tag === "br") return markdown ? "  \n" : "\n";
        if (tag === "pre")
          return block(
            markdown ? fence(extractNodeText(n)) : extractNodeText(n)
          );
        if (tag === "code")
          return markdown ? inlineCode(extractNodeText(n)) : extractNodeText(n);
        if (tag === "blockquote" && onAction)
          return block(serializer(options)(n.children));
        const content = nodes(n.children);
        if (tag === "a") {
          const anchor =
            markdown && (a.id || a.name)
              ? `<a id="${escapeHtml(a.id || a.name)}"></a>`
              : "";
          return anchor + (a.href ? link(content, a.href) : content);
        }
        if (/^h[1-6]$/.test(tag))
          return block(
            (markdown ? "#".repeat(Number(tag[1])) + " " : "") + content
          );
        if (tag === "strong" || tag === "b")
          return markdown ? `**${content}**` : content;
        if (tag === "em" || tag === "i")
          return markdown ? `*${content}*` : content;
        if (["del", "s", "ins", "sup", "sub"].includes(tag)) {
          if (markdown) return `<${tag}>${content}</${tag}>`;
          if (tag === "sup") return `^(${content})`;
          if (tag === "sub") return `_(${content})`;
          return `[${tag === "ins" ? "新增" : "已删除"}: ${content}]`;
        }
        if (tag === "blockquote")
          return block(
            content
              .trim()
              .split("\n")
              .map((line) => "> " + line)
              .join("\n")
          );
        if (tag === "ul" || tag === "ol")
          return block(
            n.children
              .filter((child) => tagOf(child) === "li")
              .map((child, i) => {
                const marker =
                  tag === "ol" ? `${Number(a.start || 1) + i}. ` : "- ";
                return (
                  marker +
                  nodes(child.children ?? [])
                    .trim()
                    .replace(/\n/g, "\n" + " ".repeat(marker.length))
                );
              })
              .join("\n")
          );
        if (BLOCKS.has(tag)) return block(content);
        if (tag === "svg" || tag === "canvas")
          return block(content || "[图形]");
        return content;
      }
      default:
        return nodes(n.children ?? []);
    }
  }
  return nodes;
}
function joinFragments(left: string, right: string): string {
  if (/\n\n$/.test(left) && /^\n/.test(right))
    return left + right.replace(/^\n+/, "");
  if (/\n$/.test(left) && /^\n\n/.test(right))
    return left.replace(/\n+$/, "") + right;
  return left + right;
}

/** HTML sources retain HTML literal-text semantics; DOM ownership stays with the caller. */
export function transformHtmlElement(
  element: Element,
  options: ContentTransformOptions
): string {
  const convert = (value: Node): AstNode | null => {
    const meta = { range: { start: 0, end: 0 } };
    if (value.nodeType === 3)
      return {
        id: "",
        type: "text",
        props: { content: value.textContent ?? "" },
        meta,
      };
    if (value.nodeType !== 1) return null;
    const el = value as Element;
    return {
      id: "",
      type: "generic_html",
      props: {
        tagName: el.tagName.toLowerCase(),
        attributes: Object.fromEntries(
          Array.from(el.attributes, (a) => [a.name, a.value])
        ),
      },
      children: Array.from(el.childNodes)
        .map(convert)
        .filter((n): n is AstNode => n !== null),
      meta,
    };
  };
  return serializer(options)(
    Array.from(element.childNodes)
      .map(convert)
      .filter((n): n is AstNode => n !== null)
  ).trim();
}
function extractNodeText(n: AstNode): string {
  if (n.type === "text" || n.type === "inline_code" || n.type === "code_block")
    return n.props.content;
  if (
    n.type === "hard_break" ||
    (n.type === "generic_html" && n.props.tagName === "br")
  )
    return "\n";
  return (n.children ?? []).map(extractNodeText).join("");
}

export function transformContent(
  source: string,
  options: ContentTransformOptions
): string {
  if (!source) return "";
  // Protect configured thinking at every HTML depth before container parsing.
  const protectedThinking: Array<{ marker: string; raw: string }> = [];
  if (options.purpose === "context" && options.format === "markdown") {
    const tags = new Set(
      (options.thinkTagNames ?? THINK_TAGS).map((tag) => tag.toLowerCase())
    );
    const ranges: TokenSourceRange[] = [];
    const tokens = new Tokenizer({ vcpFuzzyModeEnabled: false }).tokenize(
      source,
      ranges
    );
    let prefix = "\uE000context";
    while (source.includes(prefix)) prefix += "_";
    let cursor = 0,
      safe = "";
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.type !== "html_open" || !tags.has(token.tagName)) continue;
      const start = ranges[i].start;
      i = htmlElementEnd(tokens, i);
      const end = ranges[i].end;
      const marker = `${prefix}${protectedThinking.length}\uE001`;
      protectedThinking.push({ marker, raw: source.slice(start, end) });
      safe += source.slice(cursor, start) + marker;
      cursor = end;
    }
    if (protectedThinking.length) source = safe + source.slice(cursor);
  }
  const restoreThinking = (value: string) => {
    for (const { marker, raw } of protectedThinking)
      value = value.replace(marker, () => raw);
    return value;
  };
  const parse = (text: string) =>
    new ContentParser(
      new Set(options.thinkTagNames ?? THINK_TAGS),
      [],
      false,
      false
    ).parse(text);
  const serialize = serializer(options);
  if (options.format === "text") return serialize(parse(source)).trim();
  if (options.input === "markdown") return restoreThinking(source);
  // Token ranges preserve Markdown, code, formulae and strict protocol literals verbatim.
  const ranges: TokenSourceRange[] = [];
  const tokens = new Tokenizer({ vcpFuzzyModeEnabled: false }).tokenize(
    source,
    ranges
  );
  let result = "",
    cursor = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type !== "html_open" && token.type !== "html_comment") continue;
    const start = ranges[i].start;
    let end = ranges[i].end;
    if (token.type === "html_open") {
      i = htmlElementEnd(tokens, i);
      end = ranges[i].end;
    }
    let fragment = source.slice(start, end);
    result += source.slice(cursor, start);
    if (token.type !== "html_comment") {
      const prefix = source.slice(
        source.lastIndexOf("\n", start - 1) + 1,
        start
      );
      const inContainer =
        !!prefix && /^(?:[ \t]|>[ \t]?|(?:[-+*]|\d+[.)])[ \t]+)+$/.test(prefix);
      const continuation = prefix.replace(
        /(?:[-+*]|\d+[.)])[ \t]+/g,
        (marker) => " ".repeat(marker.length)
      );
      if (inContainer)
        fragment = fragment
          .split("\n")
          .map((line, index) =>
            index && line.startsWith(continuation)
              ? line.slice(continuation.length)
              : line
          )
          .join("\n");
      const parsed = parse(fragment);
      const inline = !BLOCK_LEVEL_TAGS.has(token.tagName);
      const converted = serialize(
        inline
          ? parsed.flatMap((node) =>
              node.type === "paragraph" ? node.children : [node]
            )
          : parsed
      );
      result = inline
        ? result + converted
        : inContainer
          ? result + converted.trim().replace(/\n/g, "\n" + continuation)
          : joinFragments(result, converted);
    }
    cursor = end;
  }
  return restoreThinking(result + source.slice(cursor));
}

export function summarizeContent(
  source: string,
  limit: number,
  includeReasoning = false
): string {
  return truncateSummary(
    transformContent(source, {
      format: "text",
      purpose: "summary",
      includeReasoning,
    }),
    limit
  );
}

function truncateSummary(value: string, limit: number): string {
  const text = value.replace(/\s+/g, " ").trim();
  let end = 0,
    count = 0;
  for (const char of text) {
    if (count++ === limit) return text.slice(0, end) + "…";
    end += char.length;
  }
  return text;
}

export type MessageAction = Pick<
  ActionButtonNode["props"],
  "action" | "label" | "content"
>;

/** One parse supplies body, ordered actions and reasoning from the same syntax tree. */
export function projectMessageContent(
  source: string,
  limit: number
): {
  preview: string;
  actions: MessageAction[];
  hasThinking: boolean;
  thinkingPreview: string | null;
} {
  const actions: MessageAction[] = [];
  const ast = new ContentParser(new Set(THINK_TAGS), [], false, false).parse(
    source
  );
  const isThinking = (node: AstNode) =>
    node.type === "llm_think" ||
    (node.type === "generic_html" &&
      THINK_TAGS.includes(node.props.tagName.toLowerCase()));
  const thinking: AstNode[] = [];
  const collect = (nodes: readonly AstNode[]) => {
    for (const node of nodes) {
      if (
        node.type === "generic_html" &&
        HIDDEN.has(node.props.tagName.toLowerCase())
      )
        continue;
      if (isThinking(node)) thinking.push(node);
      else if (node.children) collect(node.children);
    }
  };
  collect(ast);
  const unwrap = (nodes: readonly AstNode[]): AstNode[] =>
    nodes.flatMap((node) =>
      isThinking(node)
        ? unwrap(node.children ?? [])
        : node.children
          ? [{ ...node, children: unwrap(node.children) } as AstNode]
          : [node]
    );
  const thinkingText = serializer({
    format: "text",
    purpose: "summary",
    includeReasoning: true,
  })(unwrap(thinking));
  const text = serializer(
    { format: "text", purpose: "summary", includeReasoning: false },
    (node) => {
      if (node.meta.status !== "stable") return false;
      const { action, label, content } = node.props;
      actions.push({ action, label, content });
      return true;
    }
  )(ast);
  return {
    preview: truncateSummary(text, limit),
    actions,
    hasThinking: thinking.length > 0,
    thinkingPreview: thinkingText.trim()
      ? truncateSummary(thinkingText, 60)
      : null,
  };
}
