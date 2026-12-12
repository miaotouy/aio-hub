// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { markdownLanguage } from "@codemirror/lang-markdown";
import type { SyntaxNode } from "@lezer/common";
import { recursiveSplitText } from "./textSplitter";
import { messageOf } from "./fileQueue";

type Range = { from: number; to: number };
type DocumentParts = { ranges: Range[]; structure: string };

/** Walk only the gaps between syntax nodes that contain human-readable text. */
function markdown(text: string): DocumentParts {
  let offset = 0;
  const header = /^(---|\+\+\+)[ \t]*\r?\n/.exec(text);
  if (header) {
    const end =
      header[1] === "---"
        ? /^(?:---|\.\.\.)[ \t]*\r?$/gm
        : /^\+\+\+[ \t]*\r?$/gm;
    end.lastIndex = header[0].length;
    if (!end.exec(text))
      throw new Error("第 1 行的前置元数据缺少结束标记，请检查文档开头");
    offset = end.lastIndex;
  }
  const tree = markdownLanguage.parser.parse(text.slice(offset));
  const ranges: Range[] = [];
  function visit(node: SyntaxNode) {
    const { name } = node;
    if (name === "Link") {
      // Shortcut and collapsed references use their label as the link destination.
      const label = node.getChild("LinkLabel");
      if (
        label
          ? label.to - label.from === 2
          : node.getChildren("LinkMark").length === 2
      )
        return;
    }
    if (
      /^(?:FencedCode|CodeBlock|InlineCode|HTMLBlock|CommentBlock|Image|LinkReference|Autolink)$/.test(
        name
      )
    )
      return;
    const prose =
      /^(?:ATXHeading[1-6]|SetextHeading[12]|Paragraph|Task|TableCell|Link|Emphasis|StrongEmphasis|Strikethrough)$/.test(
        name
      );
    let pos = node.from;
    function gap(end: number) {
      if (!prose || end <= pos) return;
      const start = offset + pos;
      const value = text.slice(start, offset + end);
      // Block and inline delimiters stay local, including literal line breaks.
      let cursor = 0;
      for (const match of value.matchAll(
        /\r\n?|\n|\$[^$\r\n]+\$|https?:\/\/[^\s<>]+/gi
      )) {
        const at = match.index!;
        if (cursor < at) ranges.push({ from: start + cursor, to: start + at });
        cursor = at + match[0].length;
      }
      if (cursor < value.length)
        ranges.push({ from: start + cursor, to: start + value.length });
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      gap(child.from);
      visit(child);
      pos = child.to;
    }
    gap(node.to);
  }
  visit(tree.topNode);
  return { ranges, structure: tree.toString() };
}

const timing =
  /^(?:\d{2,}:)?[0-5]\d:[0-5]\d[.,]\d{3}[ \t]+-->[ \t]+(?:\d{2,}:)?[0-5]\d:[0-5]\d[.,]\d{3}(?:[ \t]+.*)?$/;
function subtitle(text: string, vtt: boolean): DocumentParts {
  const ranges: Range[] = [];
  const structure: string[] = [];
  const lines = Array.from(text.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g), (m) => ({
    from: m.index!,
    value: m[0].trimEnd(),
  }));
  let cues = 0;
  if (vtt && !/^WEBVTT(?:[ \t]|$)/.test(lines[0].value))
    throw new Error("第 1 行缺少 WEBVTT 文件头");
  for (let i = 0; i < lines.length;) {
    if (!lines[i].value) {
      i++;
      continue;
    }
    const start = i;
    while (i < lines.length && lines[i].value) i++;
    const first = lines[start].value.trim();
    if (
      vtt &&
      (start === 0 || /^(?:NOTE(?:[ \t]|$)|STYLE$|REGION$)/.test(first))
    ) {
      if (
        start === 0 &&
        lines.slice(start, i).some((line) => line.value.includes("-->"))
      )
        throw new Error("WEBVTT 文件头后缺少空行");
      continue;
    }
    const time = start + (first.includes("-->") ? 0 : 1);
    if (
      time + 1 >= i ||
      !timing.test(lines[time].value.trim()) ||
      (!vtt && time !== start && !/^\d+$/.test(first))
    )
      throw new Error(`第 ${start + 1} 行附近的字幕时间或正文格式有误`);
    cues++;
    structure.push(lines[time].value);
    for (let n = time + 1; n < i; n++) {
      const { from, value } = lines[n];
      if (value.includes("-->"))
        throw new Error(`第 ${n + 1} 行前缺少字幕分隔空行`);
      let cursor = 0;
      for (const tag of value.matchAll(
        /<[^>]*>|\{\\[^}]*\}|\\[Nnh]|&(?:#\d+|#x[\da-fA-F]+|\w+);/g
      )) {
        if (cursor < tag.index!)
          ranges.push({ from: from + cursor, to: from + tag.index! });
        structure.push(tag[0]);
        cursor = tag.index! + tag[0].length;
      }
      if (cursor < value.length)
        ranges.push({ from: from + cursor, to: from + value.length });
    }
  }
  if (!cues) throw new Error("未找到有效字幕条目");
  return { ranges, structure: JSON.stringify(structure) };
}

interface Piece extends Range {
  id: number;
  text: string;
}
function groupPieces(source: string, ranges: Range[], budget: number) {
  const groups: Piece[][] = [];
  let current: Piece[] = [];
  let size = 0,
    id = 0;
  for (const range of ranges) {
    let offset = range.from;
    for (const raw of recursiveSplitText(source.slice(offset, range.to), {
      chunkSize: Math.max(1, budget - 12),
    })) {
      const text = raw.trim();
      const from = offset + raw.length - raw.trimStart().length;
      offset += raw.length;
      if (!text || !/[\p{L}\p{N}]/u.test(text)) continue;
      const cost = Array.from(text).length + String(id + 1).length + 4;
      if (size + cost > budget && current.length) {
        groups.push(current);
        current = [];
        size = 0;
      }
      current.push({ id: ++id, from, to: from + text.length, text });
      size += cost;
    }
  }
  if (current.length) groups.push(current);
  if (!groups.length) throw new Error("文件没有可翻译的正文");
  return groups;
}

export const numberedInstruction =
  "逐行翻译编号后的正文。每行按原样保留 [数字] 前缀，只输出对应的编号和译文。每个编号独占一行，禁止合并、遗漏或添加标记。";

export async function translateStructuredFile(
  source: string,
  ext: string,
  budget: number,
  translate: (text: string) => Promise<string>,
  progress: (done: number, total: number) => void
) {
  const parse =
    ext === "md" || ext === "markdown"
      ? markdown
      : (text: string) => subtitle(text, ext === "vtt");
  const { ranges, structure } = parse(source);
  const groups = groupPieces(source, ranges, budget);
  const output: string[] = [];
  let cursor = 0;
  progress(0, groups.length);
  for (const [index, group] of groups.entries()) {
    const request = group.map((item) => `[${item.id}] ${item.text}`).join("\n");
    try {
      const response = await translate(request);
      const byId = new Map<number, string>();
      for (const line of response.trim().split(/\r\n?|\n/)) {
        const match = /^\[(\d+)\][ \t]+(.+)$/.exec(line.trim());
        if (!match || !match[2].trim()) throw new Error("译文缺少编号或正文");
        const id = Number(match[1]);
        if (byId.has(id)) throw new Error(`编号 ${id} 重复`);
        if (id < group[0].id || id > group[group.length - 1].id)
          throw new Error(`多出编号 ${id}`);
        byId.set(id, match[2].trim());
      }
      for (const piece of group) {
        const value = byId.get(piece.id);
        if (!value) throw new Error(`缺少编号 ${piece.id}`);
        output.push(source.slice(cursor, piece.from), value);
        cursor = piece.to;
      }
    } catch (error) {
      const line = source.slice(0, group[0].from).split(/\r\n?|\n/).length;
      throw new Error(
        `第 ${line} 行起的第 ${index + 1} 组：${messageOf(error)}`
      );
    }
    progress(index + 1, groups.length);
  }
  output.push(source.slice(cursor));
  const result = output.join("");
  if (parse(result).structure !== structure)
    throw new Error("译文改变了文档结构或字幕标记，请重试或更换翻译渠道");
  return result;
}
