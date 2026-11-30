// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { stableJson } from "./json";
import type { JsonValue } from "./tools";

it("keeps durable command identity independent of object insertion order while preserving arrays and escaped text", () => {
  const a = {
    z: [{ text: 'line\n"\\中文', flag: false }, null],
    a: { "2": 2, "10": 10 },
  };
  const b = {
    a: { "10": 10, "2": 2 },
    z: [{ flag: false, text: 'line\n"\\中文' }, null],
  };
  expect(stableJson(a)).toBe(
    '{"a":{"10":10,"2":2},"z":[{"flag":false,"text":"line\\n\\\"\\\\中文"},null]}'
  );
  expect(stableJson(b)).toBe(stableJson(a));
  expect(stableJson([1, 2])).not.toBe(stableJson([2, 1]));
});

it("retains the established identity of optional fields and sparse arrays before transport", () => {
  expect(
    stableJson({ a: undefined, b: [undefined, null] } as unknown as JsonValue)
  ).toBe('{"a":undefined,"b":[,null]}');
  expect(stableJson(new Array(3).fill(undefined) as unknown as JsonValue)).toBe(
    "[,,]"
  );
});
