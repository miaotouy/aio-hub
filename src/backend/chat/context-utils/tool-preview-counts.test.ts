// Copyright 2026 miaotouy(Github@miaotouy). SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { apportionToolTokens } from "./tool-preview-counts";

describe("tool preview estimates", () => {
  it.each([
    { counts: [80, 20, 10], total: 107 },
    { counts: [80, 20, 10], total: 117 },
    { counts: [1, 1, 1], total: 2 },
    { counts: [0, 0], total: 3 },
  ])("reconciles $counts with aggregate $total", ({ counts, total }) => {
    const result = apportionToolTokens(counts, total);
    expect(result.reduce((sum, count) => sum + count, 0)).toBe(total);
    const sum = counts.reduce((value, count) => value + count, 0);
    result.forEach((count, index) => {
      expect(Number.isInteger(count) && count >= 0).toBe(true);
      const share = sum ? (counts[index] / sum) * total : total / counts.length;
      expect(Math.abs(count - share)).toBeLessThan(1);
    });
  });
});
