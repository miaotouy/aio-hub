// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import type { CallUsage } from "@/shared/runtime/call-logs";
import { cacheUsage } from "./labels";

const usage = (patch: Partial<CallUsage> = {}): CallUsage => ({
  input: 1000,
  output: 20,
  total: 1020,
  cacheRead: null,
  cacheWrite: null,
  reasoning: null,
  status: "partial",
  ...patch,
});

it("formats reported cache reads and writes, preserving zero and missing usage", () => {
  expect(cacheUsage()).toBe("");
  expect(cacheUsage(usage())).toBe("");
  expect(cacheUsage(usage({ cacheRead: 900, cacheWrite: 100 }))).toBe(
    "缓存读取 900 (90.0%) · 缓存写入 100"
  );
  expect(cacheUsage(usage({ cacheRead: 0 }))).toBe("缓存读取 0 (0.0%)");
  expect(cacheUsage(usage({ input: null, cacheRead: 900 }))).toBe(
    "缓存读取 900"
  );
  expect(cacheUsage(usage({ input: 0, cacheRead: 0 }))).toBe("缓存读取 0");
  expect(cacheUsage(usage({ input: 100, cacheRead: 900 }))).toBe(
    "缓存读取 900"
  );
});
