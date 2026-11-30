// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import ignore, { type Ignore } from "ignore";

export type IgnoreScope = { base: string; matcher: Ignore };

export function isSearchIgnored(
  relative: string,
  isDirectory: boolean,
  scopes: IgnoreScope[]
) {
  for (let index = scopes.length - 1; index >= 0; index--) {
    const { base, matcher } = scopes[index];
    const local =
      relative.slice(base ? base.length + 1 : 0) + (isDirectory ? "/" : "");
    if (!ignore.isPathValid(local)) continue;
    const verdict = matcher.test(local);
    if (verdict.ignored || verdict.unignored) return verdict.ignored;
  }
  return false;
}
