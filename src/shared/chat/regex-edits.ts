// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import type { MessageTextEdit } from "./content";

export function regexReplacementContext(match: string, args: unknown[]) {
  const named = typeof args[args.length - 1] === "object";
  const sourceIndex = args.length - (named ? 2 : 1);
  return {
    match,
    groups: args.slice(0, sourceIndex - 1) as Array<string | undefined>,
    index: args[sourceIndex - 1] as number,
    source: args[sourceIndex] as string,
    namedGroups: named
      ? (args[args.length - 1] as Record<string, string | undefined>)
      : undefined,
  };
}

type Match = ReturnType<typeof regexReplacementContext>;

function substitute(
  template: string,
  { match, groups, index, source, namedGroups }: Match
): string {
  return template.replace(
    /\$(\$|&|`|'|\d{1,2}|<[^>]*>)/g,
    (literal, token: string) => {
      switch (token) {
        case "$":
          return "$";
        case "&":
          return match;
        case "`":
          return source.slice(0, index);
        case "'":
          return source.slice(index + match.length);
      }
      if (token.startsWith("<"))
        return namedGroups ? (namedGroups[token.slice(1, -1)] ?? "") : literal;
      const group = Number(token);
      if (group > 0 && group <= groups.length) return groups[group - 1] ?? "";
      const first = Number(token[0]);
      if (token.length === 2 && first > 0 && first <= groups.length)
        return (groups[first - 1] ?? "") + token[1];
      return literal;
    }
  );
}

/** Native matching drives captures, sticky/global flags, zero-width and UTF-16 offsets. */
export function replaceWithEdits(
  source: string,
  regex: RegExp,
  replacement: string | ((context: Match) => string)
) {
  const edits: MessageTextEdit[] = [];
  const text = source.replace(regex, (match, ...args: unknown[]) => {
    const context = regexReplacementContext(match, args);
    const next =
      typeof replacement === "string"
        ? substitute(replacement, context)
        : replacement(context);
    if (next !== match)
      edits.push({
        start: context.index,
        end: context.index + match.length,
        text: next,
      });
    return next;
  });
  return { text, edits };
}
