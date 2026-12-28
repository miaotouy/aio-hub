// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { markdownLanguage } from "@codemirror/lang-markdown";

const literalNodes = new Set([
  "CodeBlock",
  "FencedCode",
  "InlineCode",
  "Link",
  "Image",
  "LinkReference",
  "Autolink",
  "HTMLTag",
  "HTMLBlock",
  "Comment",
]);

export function imagePlaceholderRanges(text: string) {
  const matches = Array.from(
    text.matchAll(/【file::(uploading:)?([^\s】]+)】/g)
  );
  if (!matches.length) return [];

  const tree = markdownLanguage.parser.parse(text);
  return matches.flatMap((match) => {
    const from = match.index;
    const to = from + match[0].length;
    if (/[a-z][a-z0-9+.-]*:\/\/[^\s<>"'\x60]*$/i.test(text.slice(0, from))) return [];
    for (
      let node = tree.resolveInner(from, 1);
      node.parent;
      node = node.parent
    ) {
      if (node.to >= to && literalNodes.has(node.name)) return [];
    }
    return [{ id: match[2], uploading: Boolean(match[1]), from, to }];
  });
}
