// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { ChatMessageNode } from "@/shared/chat/types/message";

/** One heading describes the batch requested by this assistant, never the next reply. */
export function toolActivityHeading(node?: ChatMessageNode) {
  if (node?.role !== "assistant") return;
  for (let index = node.content.length - 1; index >= 0; index--) {
    const part = node.content[index];
    if (part.type === "reasoning" && part.text.trim())
      return readHeading(part.text);
  }
}

function readHeading(text: string) {
  // Only promote an explicit, complete heading. Keep ordinary reasoning in its disclosure.
  const line = text.trimStart().split(/\r?\n/, 1)[0].trim();
  const title = line.replace(/^#{1,6}\s+/, "");
  const bold = /^(\*\*|__)(.+)\1$/.exec(title);
  if (!bold && title === line) return;
  const heading = (bold?.[2] ?? title).trim();
  if (heading && heading.length <= 96 && !/\*\*|__/.test(heading))
    return heading;
}
