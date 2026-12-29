// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0

import type { AstNode } from "@/shared/rich-text/types";

// Include the children of anonymous wrappers, ignoring parser IDs and status.
function markup(node: AstNode): unknown {
  return [node.type, node.props, node.children?.map(markup)];
}

function previewKey(node: AstNode): string | undefined {
  switch (node.type) {
    case "code_block": {
      const { language, content, closed } = node.props;
      // The open fence still includes the newline consumed by its closing line.
      const source = closed === false ? content.replace(/\r?\n$/, "") : content;
      return `code:${language ?? ""}:${source}`;
    }
    case "mermaid":
      return `mermaid:${node.props.content.trimEnd()}`;
    case "html_block":
      return `${node.type}:${node.props.content}`;
    case "generic_html":
      return JSON.stringify(markup(node));
  }
}

/**
 * Final parsing can merge/split prose before a live preview. Match those
 * blocks in document order so Vue inserts/removes siblings without moving
 * a running iframe (even moving the same DOM element reloads its document).
 * Keep positional matching inside the gaps and on the usual unshifted path.
 */
export function alignFinalBlocks(previous: AstNode[], next: AstNode[]) {
  if (!previous.length || !next.length) return;
  if (previous.length === 1 && next.length === 1) return;
  const positions = new Map<string, number[]>();
  for (let i = previous.length - 1; i >= 0; i--) {
    const key = previewKey(previous[i]);
    if (key === undefined) continue;
    const indices = positions.get(key);
    if (indices) indices.push(i);
    else positions.set(key, [i]);
  }
  if (!positions.size) return;

  const matches: [number, number][] = [];
  let last = -1;
  for (let i = 0; i < next.length; i++) {
    const key = previewKey(next[i]);
    if (key === undefined) continue;
    const indices = positions.get(key);
    while (indices?.length && indices[indices.length - 1] <= last)
      indices.pop();
    const index = indices?.pop();
    if (index === undefined) continue;
    matches.push([index, i]);
    last = index;
  }
  if (!matches.some(([from, to]) => from !== to)) return;

  const aligned: (AstNode | undefined)[] = new Array(next.length);
  let oldIndex = 0;
  let newIndex = 0;
  matches.push([previous.length, next.length]);
  for (const [from, to] of matches) {
    while (oldIndex < from && newIndex < to) {
      aligned[newIndex++] = previous[oldIndex++];
    }
    if (to < next.length) aligned[to] = previous[from];
    oldIndex = from + 1;
    newIndex = to + 1;
  }
  return aligned;
}
