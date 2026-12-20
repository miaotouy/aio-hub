// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { it, expect } from "vitest";
import { normalizeChatSettings } from "@/shared/chat/settings";
import {
  describeContext,
  formatShare,
  inputShares,
} from "@/shared/chat/context-usage-display";
it("measures input independently of streamed output and local breakdown estimates", () => {
  const request = {
    input: 1200,
    output: 80,
    live: true,
    breakdown: { memory: 100, tools: 300 },
    inputReported: true,
  };
  expect(describeContext(request, null)).toEqual({
    input: 1200,
    label: "本次请求",
    estimated: false,
  });
  expect(
    describeContext(
      { ...request, live: false, inputReported: false, outputReported: true },
      null
    )
  ).toEqual({ input: 1200, label: "上次请求", estimated: true });
  const { total, rows } = inputShares(request.breakdown);
  expect(total).toBe(400);
  expect(rows.map((r) => [r.key, r.percent])).toEqual([
    ["memory", 25],
    ["tools", 75],
  ]);
});

it("defaults older settings to grouped details and retains an explicit opt-out", () => {
  expect(
    normalizeChatSettings({ uiPreferences: { contextUsageDisplay: "ring" } })
      .uiPreferences.simplifyContextUsage
  ).toBe(true);
  expect(
    normalizeChatSettings({ uiPreferences: { simplifyContextUsage: false } })
      .uiPreferences.simplifyContextUsage
  ).toBe(false);
});
it("groups each input source once without changing local totals", () => {
  const breakdown = {
    user: 10,
    assistant: 20,
    summary: 5,
    memory: 12,
    worldbook: 4,
    recall: 4,
    preset: 6,
    environment: 2,
    other: 2,
    tools: 10,
    exchange: 20,
    media: 5,
  };
  const simple = inputShares(breakdown, true);
  expect(simple.rows.map((row) => row.percent)).toEqual([
    35, 20, 10, 10, 20, 5,
  ]);
  const full = inputShares(breakdown, false);
  expect(full.total).toBe(simple.total);
  expect(full.rows).toHaveLength(12);
  expect(inputShares({}, true)).toEqual({ total: 0, rows: [] });
});
it("displays fractional and over-limit percentages without clipping to the meter", () => {
  expect(formatShare((74085 / 128000) * 100)).toBe("57.9%");
  expect(formatShare(105.28)).toBe("105.3%");
  expect(formatShare(0.01)).toBe("<0.1%");
  expect(formatShare(0)).toBe("0.0%");
});
