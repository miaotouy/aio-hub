// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatRegexRule } from "@/shared/chat/chat-regex";
import {
  applyRegexRules,
  applyRegexRulesToMessageParts,
  clearScriptCache,
  executeReplacementScript,
} from "../chatRegexUtils";

const rule = (overrides: Partial<ChatRegexRule>): ChatRegexRule => ({
  id: "script",
  enabled: true,
  regex: "hello",
  flags: "g",
  replacement: "",
  applyTo: { render: true, request: false },
  targetRoles: ["assistant"],
  replacementType: "script",
  ...overrides,
});
const context = { match: "hello", groups: [], index: 0, source: "hello" };
beforeEach(clearScriptCache);
afterEach(() => vi.restoreAllMocks());

describe("chat regex replacement scripts", () => {
  it.each([
    ["return match.toUpperCase();", "HELLO"],
    ["match.toUpperCase()", "HELLO"],
    ["match.toUpperCase();", "HELLO"],
    ['match + " return"', "hello return"],
    ["const value = match.toUpperCase(); return value;", "HELLO"],
  ])("executes expression or body %s", (script, expected) => {
    expect(executeReplacementScript(script, context)).toBe(expected);
  });

  it("preserves optional capture positions and offsets with named groups", () => {
    const input = "prefix b tail";
    const rules = [
      rule({
        regex: "(a)?(?<letter>b)",
        scriptContent: "return JSON.stringify({ groups, index, source });",
      }),
    ];
    expect(applyRegexRules(input, rules)).toBe(
      "prefix " +
        JSON.stringify({ groups: [null, "b"], index: 7, source: input }) +
        " tail"
    );
  });

  it("executes each match once and retains the original for nullish results", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const rules = [rule({ scriptContent: "(console.log(index), null)" })];
    expect(applyRegexRules("hello hello", rules)).toBe("hello hello");
    expect(log.mock.calls).toEqual([[0], [6]]);
  });

  it.each(["return (", 'throw new Error("script failed");'])(
    "preserves failed matches in rendering and reports the same failure to preview: %s",
    (script) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      expect(executeReplacementScript(script, context)).toBe("hello");
      expect(warn).toHaveBeenCalledTimes(1);
      expect(() =>
        executeReplacementScript(script, context, { throwOnError: true })
      ).toThrow();
      expect(warn).toHaveBeenCalledTimes(1);
    }
  );

  it("keeps trimStrings capture numbering when named captures are present", () => {
    expect(
      applyRegexRules("aa-bb", [
        rule({
          regex: "(a+)-(?<second>b+)",
          replacementType: "regex",
          replacement: "$1/$2/$3",
          trimStrings: ["a", "b"],
        }),
      ])
    ).toBe("//$3");
  });
});

it("applies full-body rules across thinking without changing its placement or the saved text", () => {
  const parts = [
    { id: "first", type: "text" as const, text: "a\r" },
    { id: "think", type: "reasoning" as const, text: "reason" },
    { id: "second", type: "text" as const, text: "\nbc" },
  ];
  const seen = vi.spyOn(console, "log").mockImplementation(() => {});
  const result = applyRegexRulesToMessageParts(parts, [
    rule({ regex: "\\nb", scriptContent: '(console.log(index, source), "X")' }),
    rule({ regex: "^aXc$", replacementType: "regex", replacement: "$&" }),
  ]);
  expect(seen.mock.calls).toEqual([[1, "a\nbc"]]);
  expect(result).toEqual([
    { ...parts[0], text: "aX" },
    parts[1],
    { ...parts[2], text: "c" },
  ]);
  expect(parts.map(({ text }) => text)).toEqual(["a\r", "reason", "\nbc"]);
});

it("keeps native dollar substitutions, optional captures, and source offsets across text boundaries", () => {
  const parts = [
    { id: "a", type: "text" as const, text: "ab" },
    { id: "r", type: "reasoning" as const, text: "R" },
    { id: "b", type: "text" as const, text: "cd" },
  ];
  const replacement = "$`|$&|$'|$01|$2|$21|$<last>|$$";
  const rules = [
    rule({ regex: "(b)(?<last>c)", replacementType: "regex", replacement }),
  ];
  const result = applyRegexRulesToMessageParts(parts, rules);
  const expected = "abcd".replace(/(b)(?<last>c)/g, replacement);
  expect(
    result
      .filter(({ type }) => type === "text")
      .map(({ text }) => text)
      .join("")
  ).toBe(expected);
  expect(result[1]).toEqual(parts[1]);
  expect(result[2]).toEqual({ ...parts[2], text: "d" });
});
